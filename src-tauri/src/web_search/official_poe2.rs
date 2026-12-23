use std::collections::HashSet;
use std::sync::Arc;

use serde::Deserialize;

use crate::secrets::ProviderSecretId;
use crate::types::WebSearchProviderId;

use super::{
    decode_html_entities, ensure_success_response, percent_encode, require_non_empty_query,
    strip_html_tags, HttpTextClient, WebSearchError, WebSearchProvider, WebSearchResult,
    MAX_WEB_SEARCH_LIMIT,
};

const POE2_WIKI_API_BASE: &str = "https://www.poe2wiki.net/w/api.php";
const POE2_WIKI_ARTICLE_BASE: &str = "https://www.poe2wiki.net/wiki/";
const POE2_WIKI_SOURCE: &str = "poe2wiki.net";

const POE_NEWS_RSS_URL: &str = "https://www.pathofexile.com/news/rss";
const POE_NEWS_SOURCE: &str = "pathofexile.com";

#[derive(Deserialize)]
struct MediaWikiResponse {
    #[serde(default)]
    query: Option<MediaWikiQuery>,
}

#[derive(Deserialize)]
struct MediaWikiQuery {
    #[serde(default)]
    search: Vec<MediaWikiSearchItem>,
}

#[derive(Deserialize)]
struct MediaWikiSearchItem {
    title: String,
    #[serde(default)]
    snippet: String,
}

pub struct OfficialPoe2WebProvider {
    http: Arc<dyn HttpTextClient>,
}

impl OfficialPoe2WebProvider {
    pub fn new(http: Arc<dyn HttpTextClient>) -> Self {
        Self { http }
    }

    fn search_wiki(&self, query: &str, limit: usize) -> Result<Vec<WebSearchResult>, WebSearchError> {
        let encoded_query = percent_encode(query);
        let url = format!(
            "{POE2_WIKI_API_BASE}?action=query&list=search&srsearch={encoded_query}&srlimit={limit}&format=json"
        );
        let response = self.http.get(&url, &[("Accept", "application/json")])?;
        let body = ensure_success_response(response, None)?;
        let parsed: MediaWikiResponse = serde_json::from_str(&body)
            .map_err(|err| WebSearchError::Parse(format!("poe2wiki JSON parse failed: {err}")))?;

        let items = parsed.query.map(|q| q.search).unwrap_or_default();
        Ok(items
            .into_iter()
            .filter_map(|item| {
                let title = item.title.trim().to_string();
                if title.is_empty() {
                    return None;
                }
                let slug = percent_encode(&title.replace(' ', "_"));
                Some(WebSearchResult {
                    title,
                    url: format!("{POE2_WIKI_ARTICLE_BASE}{slug}"),
                    snippet: strip_html_tags(&item.snippet),
                    source: POE2_WIKI_SOURCE.to_string(),
                })
            })
            .take(limit)
            .collect())
    }

    fn search_announcements(
        &self,
        query: &str,
        limit: usize,
    ) -> Result<Vec<WebSearchResult>, WebSearchError> {
        let response = self.http.get(
            POE_NEWS_RSS_URL,
            &[("Accept", "application/rss+xml, application/xml, text/xml")],
        )?;
        let body = ensure_success_response(response, None)?;
        Ok(parse_rss_results(&body, query, limit))
    }
}

impl WebSearchProvider for OfficialPoe2WebProvider {
    fn id(&self) -> WebSearchProviderId {
        WebSearchProviderId::OfficialPoe2
    }

    fn secret_id(&self) -> Option<ProviderSecretId> {
        None
    }

    fn search(
        &self,
        query: &str,
        max_results: usize,
        _api_key: Option<&str>,
    ) -> Result<Vec<WebSearchResult>, WebSearchError> {
        let trimmed_query = require_non_empty_query(query)?;
        let limit = max_results.clamp(1, MAX_WEB_SEARCH_LIMIT);

        let wiki_result = self.search_wiki(trimmed_query, limit);
        let rss_result = self.search_announcements(trimmed_query, limit);

        match (wiki_result, rss_result) {
            (Ok(mut wiki), Ok(rss)) => {
                let mut seen_urls: HashSet<String> =
                    wiki.iter().map(|item| item.url.clone()).collect();
                for item in rss {
                    if wiki.len() >= limit {
                        break;
                    }
                    if seen_urls.insert(item.url.clone()) {
                        wiki.push(item);
                    }
                }
                wiki.truncate(limit);
                Ok(wiki)
            }
            (Ok(wiki), Err(_)) => Ok(wiki),
            (Err(_), Ok(rss)) => Ok(rss),
            (Err(wiki_err), Err(rss_err)) => Err(WebSearchError::Network(format!(
                "official PoE2 search failed (wiki: {wiki_err}; announcements: {rss_err})"
            ))),
        }
    }
}

fn parse_rss_results(xml: &str, query: &str, limit: usize) -> Vec<WebSearchResult> {
    let lower_query = query.to_ascii_lowercase();
    let keywords: Vec<String> = lower_query
        .split(|ch: char| !ch.is_alphanumeric())
        .filter(|token| token.len() >= 2)
        .map(ToOwned::to_owned)
        .collect();

    let mut keyword_matches = Vec::new();
    let mut poe2_matches = Vec::new();

    for item_xml in extract_xml_blocks(xml, "item") {
        let raw_title = extract_xml_tag(item_xml, "title").unwrap_or_default();
        let raw_link = extract_xml_tag(item_xml, "link").unwrap_or_default();
        let raw_desc = extract_xml_tag(item_xml, "description").unwrap_or_default();

        let title = strip_html_tags(unwrap_cdata(raw_title));
        let url = decode_html_entities(unwrap_cdata(raw_link).trim())
            .trim()
            .to_string();
        let snippet = strip_html_tags(unwrap_cdata(raw_desc));

        if title.is_empty() || url.is_empty() {
            continue;
        }

        let haystack = format!("{} {}", title.to_ascii_lowercase(), snippet.to_ascii_lowercase());
        let matches_keyword = if keywords.is_empty() {
            haystack.contains(&lower_query)
        } else {
            keywords.iter().any(|token| haystack.contains(token))
        };
        let matches_poe2 = haystack.contains("path of exile 2")
            || haystack.contains("poe 2")
            || haystack.contains("poe2");

        if !matches_keyword && !matches_poe2 {
            continue;
        }

        let result = WebSearchResult {
            title,
            url,
            snippet,
            source: POE_NEWS_SOURCE.to_string(),
        };
        if matches_keyword {
            keyword_matches.push(result);
        } else {
            poe2_matches.push(result);
        }
    }

    keyword_matches.extend(poe2_matches);
    keyword_matches.truncate(limit);
    keyword_matches
}

fn unwrap_cdata(value: &str) -> &str {
    let trimmed = value.trim();
    if let Some(inner) = trimmed
        .strip_prefix("<![CDATA[")
        .and_then(|s| s.strip_suffix("]]>"))
    {
        inner
    } else {
        trimmed
    }
}

fn extract_xml_blocks<'a>(xml: &'a str, tag: &str) -> Vec<&'a str> {
    let lower = xml.to_ascii_lowercase();
    let open = format!("<{tag}");
    let close = format!("</{tag}>");
    let mut blocks = Vec::new();
    let mut offset = 0;

    while let Some(rel_start) = lower[offset..].find(&open) {
        let start = offset + rel_start;
        let after_open = start + open.len();
        let Some(rel_gt) = lower[after_open..].find('>') else {
            break;
        };
        let next_char = lower.as_bytes()[after_open];
        if !matches!(next_char, b'>' | b' ' | b'\t' | b'\r' | b'\n') {
            offset = after_open;
            continue;
        }
        let content_start = after_open + rel_gt + 1;
        let Some(rel_end) = lower[content_start..].find(&close) else {
            break;
        };
        let content_end = content_start + rel_end;
        blocks.push(&xml[content_start..content_end]);
        offset = content_end + close.len();
    }

    blocks
}

fn extract_xml_tag<'a>(xml: &'a str, tag: &str) -> Option<&'a str> {
    extract_xml_blocks(xml, tag).into_iter().next()
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use crate::web_search::test_support::FakeHttpClient;
    use crate::web_search::{HttpResponse, WebSearchError, WebSearchProvider};

    use super::OfficialPoe2WebProvider;

    #[test]
    fn test_official_poe2_provider_parses_mediawiki_json_and_strips_html_tags() {
        let http = Arc::new(FakeHttpClient::with_responder(|_, url, _, _| {
            if url.starts_with("https://www.poe2wiki.net/w/api.php") {
                assert!(url.contains("srsearch=Spirit%20%26%20Buffs"));
                assert!(url.contains("srlimit=5"));
                assert!(url.contains("format=json"));
                Ok(HttpResponse {
                    status: 200,
                    body: r#"{
                        "query": {
                            "search": [
                                {
                                    "title": "Spirit Reservation",
                                    "snippet": "<span class=\"searchmatch\">Spirit</span> &amp; buffs&#39; cost&nbsp;scales with   <b>Aura</b> gems."
                                },
                                {
                                    "title": "Fire & Ice",
                                    "snippet": "Deal &lt;elemental&gt; &quot;hybrid&quot; damage."
                                }
                            ]
                        }
                    }"#
                    .to_string(),
                })
            } else if url == "https://www.pathofexile.com/news/rss" {
                Ok(HttpResponse {
                    status: 200,
                    body: "<rss><channel></channel></rss>".to_string(),
                })
            } else {
                Err(WebSearchError::Network(format!("unexpected url: {url}")))
            }
        }));

        let provider = OfficialPoe2WebProvider::new(Arc::clone(&http) as Arc<_>);
        let results = provider
            .search("Spirit & Buffs", 5, None)
            .expect("wiki search should succeed");

        assert_eq!(results.len(), 2);
        assert_eq!(results[0].title, "Spirit Reservation");
        assert_eq!(
            results[0].url,
            "https://www.poe2wiki.net/wiki/Spirit_Reservation"
        );
        assert_eq!(
            results[0].snippet,
            "Spirit & buffs' cost scales with Aura gems."
        );
        assert_eq!(results[0].source, "poe2wiki.net");

        assert_eq!(results[1].title, "Fire & Ice");
        assert_eq!(results[1].url, "https://www.poe2wiki.net/wiki/Fire_%26_Ice");
        assert_eq!(results[1].snippet, "Deal <elemental> \"hybrid\" damage.");
        assert_eq!(results[1].source, "poe2wiki.net");
    }

    #[test]
    fn test_official_poe2_provider_tolerates_announcements_failure_when_wiki_succeeds() {
        let http = Arc::new(FakeHttpClient::with_responder(|_, url, _, _| {
            if url.starts_with("https://www.poe2wiki.net/w/api.php") {
                Ok(HttpResponse {
                    status: 200,
                    body: r#"{"query":{"search":[{"title":"Spirit","snippet":"<span class=\"searchmatch\">Spirit</span> is a resource."}]}}"#.to_string(),
                })
            } else {
                Err(WebSearchError::Network("RSS feed unreachable".to_string()))
            }
        }));

        let provider = OfficialPoe2WebProvider::new(http);
        let results = provider
            .search("Spirit", 5, None)
            .expect("wiki success should tolerate RSS failure");
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].title, "Spirit");
        assert_eq!(results[0].url, "https://www.poe2wiki.net/wiki/Spirit");
        assert_eq!(results[0].snippet, "Spirit is a resource.");
        assert_eq!(results[0].source, "poe2wiki.net");

        // Also verify reverse: wiki fails, RSS succeeds with matching PoE 2 entry.
        let rss_only_http = Arc::new(FakeHttpClient::with_responder(|_, url, _, _| {
            if url.starts_with("https://www.poe2wiki.net/w/api.php") {
                Err(WebSearchError::Timeout("wiki timed out".to_string()))
            } else {
                Ok(HttpResponse {
                    status: 200,
                    body: r#"<rss><channel>
                        <item>
                            <title>Path of Exile 2 Patch 0.2.1 Notes</title>
                            <link>https://www.pathofexile.com/forum/view-thread/123</link>
                            <description><![CDATA[<p>Adjusted <b>Spirit</b> reservation costs.</p>]]></description>
                        </item>
                        <item>
                            <title>Unrelated Merchandise</title>
                            <link>https://www.pathofexile.com/forum/view-thread/456</link>
                            <description>New t-shirt available.</description>
                        </item>
                    </channel></rss>"#.to_string(),
                })
            }
        }));

        let rss_results = OfficialPoe2WebProvider::new(rss_only_http)
            .search("Spirit", 5, None)
            .expect("RSS success should tolerate wiki failure");
        assert_eq!(rss_results.len(), 1);
        assert_eq!(rss_results[0].title, "Path of Exile 2 Patch 0.2.1 Notes");
        assert_eq!(
            rss_results[0].url,
            "https://www.pathofexile.com/forum/view-thread/123"
        );
        assert_eq!(rss_results[0].snippet, "Adjusted Spirit reservation costs.");
        assert_eq!(rss_results[0].source, "pathofexile.com");

        // Both failing returns Err.
        let both_fail_http = Arc::new(FakeHttpClient::queued(vec![
            Err(WebSearchError::Network("wiki down".to_string())),
            Err(WebSearchError::Network("rss down".to_string())),
        ]));
        assert!(OfficialPoe2WebProvider::new(both_fail_http)
            .search("Spirit", 5, None)
            .is_err());
    }
}
