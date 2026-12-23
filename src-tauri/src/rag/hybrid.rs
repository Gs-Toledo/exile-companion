use std::collections::HashMap;

pub const DEFAULT_RRF_K: f64 = 60.0;

pub fn decode_f32_le_blob(bytes: &[u8], expected_dim: usize) -> Option<Vec<f32>> {
    if expected_dim == 0 || bytes.len() != expected_dim.checked_mul(4)? {
        return None;
    }

    let mut values = Vec::with_capacity(expected_dim);
    for &chunk in bytes.as_chunks::<4>().0 {
        let value = f32::from_le_bytes(chunk);
        if !value.is_finite() {
            return None;
        }
        values.push(value);
    }
    Some(values)
}

pub fn encode_f32_le_blob(values: &[f32]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(values.len() * 4);
    for value in values {
        bytes.extend_from_slice(&value.to_le_bytes());
    }
    bytes
}

pub fn cosine_similarity(a: &[f32], b: &[f32]) -> Option<f32> {
    if a.is_empty() || a.len() != b.len() {
        return None;
    }

    let mut dot = 0.0_f64;
    let mut norm_a = 0.0_f64;
    let mut norm_b = 0.0_f64;

    for (&x, &y) in a.iter().zip(b.iter()) {
        if !x.is_finite() || !y.is_finite() {
            return None;
        }
        let xf = f64::from(x);
        let yf = f64::from(y);
        dot += xf * yf;
        norm_a += xf * xf;
        norm_b += yf * yf;
    }

    if norm_a == 0.0 || norm_b == 0.0 {
        return None;
    }

    let similarity = dot / (norm_a.sqrt() * norm_b.sqrt());
    similarity.is_finite().then_some(similarity as f32)
}

pub fn fuse_rrf(fts_ids: &[String], vec_ids: &[String], k: f64) -> Vec<(String, f64)> {
    let mut scores: HashMap<&str, f64> = HashMap::new();

    for (idx, id) in fts_ids.iter().enumerate() {
        *scores.entry(id.as_str()).or_insert(0.0) += 1.0 / (k + (idx as f64 + 1.0));
    }
    for (idx, id) in vec_ids.iter().enumerate() {
        *scores.entry(id.as_str()).or_insert(0.0) += 1.0 / (k + (idx as f64 + 1.0));
    }

    let mut ranked: Vec<(String, f64)> = scores
        .into_iter()
        .map(|(id, score)| (id.to_string(), score))
        .collect();
    ranked.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    ranked
}

#[cfg(test)]
mod tests {
    use super::{
        cosine_similarity, decode_f32_le_blob, encode_f32_le_blob, fuse_rrf, DEFAULT_RRF_K,
    };

    #[test]
    fn test_blob_roundtrip_and_invalid_lengths() {
        let original = vec![0.25_f32, -1.5, 3.0];
        let encoded = encode_f32_le_blob(&original);
        assert_eq!(encoded.len(), original.len() * 4);

        let decoded = decode_f32_le_blob(&encoded, 3).expect("valid blob should decode");
        assert_eq!(decoded, original);

        assert!(decode_f32_le_blob(&encoded, 4).is_none());
        assert!(decode_f32_le_blob(&[1, 2, 3], 1).is_none());
        assert!(decode_f32_le_blob(&[], 0).is_none());
    }

    #[test]
    fn test_cosine_similarity_handles_mismatch_and_zero_norm() {
        let unit_x = [1.0_f32, 0.0, 0.0];
        let unit_y = [0.0_f32, 1.0, 0.0];
        let diag = [1.0_f32, 1.0, 0.0];

        assert!((cosine_similarity(&unit_x, &unit_x).unwrap() - 1.0).abs() < 1e-6);
        assert!(cosine_similarity(&unit_x, &unit_y).unwrap().abs() < 1e-6);
        assert!(
            (cosine_similarity(&unit_x, &diag).unwrap() - std::f32::consts::FRAC_1_SQRT_2).abs()
                < 1e-6
        );

        assert!(cosine_similarity(&[], &[]).is_none());
        assert!(cosine_similarity(&[1.0, 0.0], &[1.0, 0.0, 0.0]).is_none());
        assert!(cosine_similarity(&[0.0, 0.0], &[1.0, 0.0]).is_none());
        assert!(cosine_similarity(&[f32::NAN, 1.0], &[1.0, 1.0]).is_none());
        assert!(cosine_similarity(&[f32::INFINITY, 1.0], &[1.0, 1.0]).is_none());
    }

    #[test]
    fn test_rrf_combines_fts_and_vector_rankings_deterministically() {
        let fts = vec!["a".to_string(), "b".to_string(), "c".to_string()];
        let vec_hits = vec!["b".to_string(), "d".to_string(), "a".to_string()];

        let fused = fuse_rrf(&fts, &vec_hits, DEFAULT_RRF_K);
        let ids: Vec<&str> = fused.iter().map(|(id, _)| id.as_str()).collect();
        // 'b' has 1/62 + 1/61 > 'a' which has 1/61 + 1/63
        assert_eq!(ids, vec!["b", "a", "d", "c"]);

        let expected_b = 1.0 / 62.0 + 1.0 / 61.0;
        let expected_a = 1.0 / 61.0 + 1.0 / 63.0;
        assert!((fused[0].1 - expected_b).abs() < 1e-12);
        assert!((fused[1].1 - expected_a).abs() < 1e-12);

        // Equal scores tie-break deterministically by chunk ID ascending.
        let tied = fuse_rrf(&["z".to_string()], &["a".to_string()], DEFAULT_RRF_K);
        let tied_ids: Vec<&str> = tied.iter().map(|(id, _)| id.as_str()).collect();
        assert_eq!(tied_ids, vec!["a", "z"]);
    }
}
