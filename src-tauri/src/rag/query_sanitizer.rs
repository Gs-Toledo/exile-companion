use std::collections::HashSet;

const MAX_FTS_TOKENS: usize = 24;

pub fn sanitize_fts5_query(raw: &str) -> Option<String> {
    let mut seen = HashSet::new();
    let mut tokens = Vec::new();

    for token in raw.split(|c: char| !c.is_alphanumeric()) {
        if token.is_empty() {
            continue;
        }
        let key = token.to_lowercase();
        if seen.insert(key) {
            tokens.push(format!("\"{token}\""));
            if tokens.len() == MAX_FTS_TOKENS {
                break;
            }
        }
    }

    if tokens.is_empty() {
        None
    } else {
        Some(tokens.join(" OR "))
    }
}

#[cfg(test)]
mod tests {
    use super::sanitize_fts5_query;
    use rusqlite::Connection;

    #[test]
    fn test_fts5_sanitizer_handles_poe2_punctuation_and_operators() {
        let conn = Connection::open_in_memory().expect("in-memory sqlite should open");
        conn.execute_batch(
            "CREATE VIRTUAL TABLE chunks_fts USING fts5(
                chunk_id UNINDEXED,
                title,
                entity_name,
                content,
                category,
                tokenize='unicode61'
            );
            INSERT INTO chunks_fts VALUES (
                'c1',
                'Minion Skills and Spirit',
                'Sceptre',
                '+2 to Level of all Minion Skills and 100% increased Armour/Evasion. CoC - Cast on Crit.',
                'mechanics'
            );",
        )
        .expect("fts table setup should succeed");

        let cases = [
            (
                "+2 to Level of all Minion Skills",
                Some("\"2\" OR \"to\" OR \"Level\" OR \"of\" OR \"all\" OR \"Minion\" OR \"Skills\""),
            ),
            (
                "100% increased Armour/Evasion",
                Some("\"100\" OR \"increased\" OR \"Armour\" OR \"Evasion\""),
            ),
            (
                "CoC - Cast on Crit",
                Some("\"CoC\" OR \"Cast\" OR \"on\" OR \"Crit\""),
            ),
            ("\"unclosed quote", Some("\"unclosed\" OR \"quote\"")),
            ("NOT AND NEAR", Some("\"NOT\" OR \"AND\" OR \"NEAR\"")),
            ("***", None),
            ("", None),
        ];

        for (raw, expected) in cases {
            let sanitized = sanitize_fts5_query(raw);
            assert_eq!(sanitized.as_deref(), expected, "raw input: {raw:?}");

            if let Some(expr) = sanitized {
                let count: i64 = conn
                    .query_row(
                        "SELECT COUNT(*) FROM chunks_fts WHERE chunks_fts MATCH ?1",
                        [&expr],
                        |row| row.get(0),
                    )
                    .unwrap_or_else(|err| {
                        panic!("sanitized query {expr:?} for {raw:?} failed FTS5 MATCH: {err}")
                    });
                assert!(count >= 0);
            }
        }
    }

    #[test]
    fn test_fts5_sanitizer_deduplicates_preserves_unicode_and_caps_tokens() {
        let deduped = sanitize_fts5_query("Spirit spirit Espírito espíritu");
        assert_eq!(
            deduped.as_deref(),
            Some("\"Spirit\" OR \"Espírito\" OR \"espíritu\"")
        );

        let long_query = (1..=40)
            .map(|i| format!("term{i}"))
            .collect::<Vec<_>>()
            .join(" ");
        let capped = sanitize_fts5_query(&long_query).expect("long query should yield tokens");
        let token_count = capped.split(" OR ").count();
        assert_eq!(token_count, 24);
    }
}
