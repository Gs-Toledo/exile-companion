use std::path::PathBuf;
#[cfg(feature = "onnx-embeddings")]
use std::sync::Mutex;

#[cfg(feature = "onnx-embeddings")]
use fastembed::{AutoDevicePolicy, EmbeddingModel, TextEmbedding, TextInitOptions};

use super::{QueryEmbedder, RagError, DEFAULT_EMBEDDING_DIM, DEFAULT_EMBEDDING_MODEL_ID};

pub struct DisabledQueryEmbedder;

impl QueryEmbedder for DisabledQueryEmbedder {
    fn model_id(&self) -> &str {
        DEFAULT_EMBEDDING_MODEL_ID
    }

    fn dimensions(&self) -> usize {
        DEFAULT_EMBEDDING_DIM
    }

    fn embed_query(&self, _query: &str) -> Result<Vec<f32>, RagError> {
        Err(RagError::Embedder(
            "Vector embeddings are disabled".to_string(),
        ))
    }
}

pub struct LazyFastEmbedQueryEmbedder {
    #[allow(dead_code)]
    cache_dir: PathBuf,
    #[cfg(feature = "onnx-embeddings")]
    model: Mutex<Option<TextEmbedding>>,
}

impl LazyFastEmbedQueryEmbedder {
    pub fn new(cache_dir: PathBuf) -> Self {
        Self {
            cache_dir,
            #[cfg(feature = "onnx-embeddings")]
            model: Mutex::new(None),
        }
    }

    #[cfg(feature = "onnx-embeddings")]
    fn load_model(&self) -> Result<TextEmbedding, RagError> {
        let options = TextInitOptions::new(EmbeddingModel::MultilingualE5Small)
            .with_cache_dir(self.cache_dir.clone())
            .with_show_download_progress(false)
            .with_auto_device(AutoDevicePolicy::PreferCPU);
        TextEmbedding::try_new(options).map_err(|err| RagError::Embedder(err.to_string()))
    }
}

impl QueryEmbedder for LazyFastEmbedQueryEmbedder {
    fn model_id(&self) -> &str {
        DEFAULT_EMBEDDING_MODEL_ID
    }

    fn dimensions(&self) -> usize {
        DEFAULT_EMBEDDING_DIM
    }

    fn embed_query(&self, query: &str) -> Result<Vec<f32>, RagError> {
        #[cfg(feature = "onnx-embeddings")]
        {
            let mut guard = self.model.lock().map_err(|_| RagError::LockPoisoned)?;
            if guard.is_none() {
                *guard = Some(self.load_model()?);
            }
            let model = guard
                .as_mut()
                .ok_or_else(|| RagError::Embedder("Embedder failed to initialize".to_string()))?;
            let prefixed = format!("query: {query}");
            let mut vectors = model
                .embed(vec![prefixed], None)
                .map_err(|err| RagError::Embedder(err.to_string()))?;
            let vector = vectors
                .pop()
                .ok_or_else(|| RagError::Embedder("Embedder returned no vectors".to_string()))?;
            if vector.len() != DEFAULT_EMBEDDING_DIM {
                return Err(RagError::Embedder(format!(
                    "Expected embedding dimension {DEFAULT_EMBEDDING_DIM}, got {}",
                    vector.len()
                )));
            }
            Ok(vector)
        }

        #[cfg(not(feature = "onnx-embeddings"))]
        {
            let _ = query;
            Err(RagError::Embedder(
                "ONNX embeddings feature is disabled in this build".to_string(),
            ))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{DisabledQueryEmbedder, LazyFastEmbedQueryEmbedder};
    use crate::rag::{QueryEmbedder, DEFAULT_EMBEDDING_DIM, DEFAULT_EMBEDDING_MODEL_ID};
    use std::path::PathBuf;

    #[test]
    fn disabled_embedder_returns_error_without_io() {
        let embedder = DisabledQueryEmbedder;
        assert_eq!(embedder.model_id(), DEFAULT_EMBEDDING_MODEL_ID);
        assert_eq!(embedder.dimensions(), DEFAULT_EMBEDDING_DIM);
        assert!(embedder.embed_query("spirit").is_err());
    }

    #[test]
    fn lazy_embedder_construction_does_not_initialize_or_download() {
        let embedder =
            LazyFastEmbedQueryEmbedder::new(PathBuf::from("Z:/nonexistent-exile-cache-dir"));
        assert_eq!(embedder.model_id(), DEFAULT_EMBEDDING_MODEL_ID);
        assert_eq!(embedder.dimensions(), DEFAULT_EMBEDDING_DIM);
        #[cfg(feature = "onnx-embeddings")]
        assert!(embedder.model.lock().expect("lock").is_none());
    }
}
