use std::sync::Arc;

use serde::Deserialize;

use crate::secrets::ProviderSecretId;
use crate::types::WebSearchProviderId;

use super::{
    ensure_success_response, redact_error, redact_secret, require_api_key, require_non_empty_query,
    HttpTextClient, WebSearchError, WebSearchProvider, WebSearchResult, MAX_WEB_SEARCH_LIMIT,
};

const TAVILY_SEARCH_URL: &str = "https://api.tavily.com/search";
const TAVILY_SOURCE: &str = "tavily";

#[derive(Deserialize)]
struct TavilyResponse {
    #[serde(default)]
    results: Vec<TavilyResultItem>,
}

#[derive(Deserialize)]
struct TavilyResultItem {
    #[serde(default)]
    title: String,
    #[serde(default)]
    url: String,
    #[serde(default)]
    content: String,
}

pub struct TavilySearchProvider {
    http: Arc<dyn HttpTextClient>,
}

impl TavilySearchProvider {
    pub fn new(http: Arc<dyn HttpTextClient>) -> Self {
        Self { http }
    }
}

impl WebSearchProvider for TavilySearchProvider {
    fn id(&self) -> WebSearchProviderId {
        WebSearchProviderId::Tavily
    }

    fn secret_id(&self) -> Option<ProviderSecretId> {
        Some(ProviderSecretId::Tavily)
    }

    fn search(
        &self,
        query: &str,
        max_results: usize,
        api_key: Option<&str>,
    ) -> Result<Vec<WebSearchResult>, WebSearchError> {
        let trimmed_query = require_non_empty_query(query)?;
        let key = require_api_key(WebSearchProviderId::Tavily, api_key)?;
        let limit = max_results.clamp(1, MAX_WEB_SEARCH_LIMIT);

        let payload = serde_json::json!({
            "api_key": key,
            "query": trimmed_query,
            "max_results": limit,
            "search_depth": "basic",
        });
        let body_json = serde_json::to_string(&payload)
            .map_err(|err| WebSearchError::Parse(redact_secret(&err.to_string(), Some(key))))?;

        let response = self
            .http
            .post_json(TAVILY_SEARCH_URL, &[], &body_json)
            .map_err(|err| redact_error(err, Some(key)))?;
        let body = ensure_success_response(response, Some(key))?;
        let parsed: TavilyResponse = serde_json::from_str(&body).map_err(|err| {
            WebSearchError::Parse(redact_secret(
                &format!("Tavily JSON parse failed: {err}"),
                Some(key),
            ))
        })?;

        Ok(parsed
            .results
            .into_iter()
            .filter(|item| !item.url.trim().is_empty())
            .take(limit)
            .map(|item| WebSearchResult {
                title: item.title.trim().to_string(),
                url: item.url.trim().to_string(),
                snippet: item.content.trim().to_string(),
                source: TAVILY_SOURCE.to_string(),
            })
            .collect())
    }
}
