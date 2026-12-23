use std::sync::Arc;

use serde::Deserialize;

use crate::secrets::ProviderSecretId;
use crate::types::WebSearchProviderId;

use super::{
    ensure_success_response, percent_encode, redact_error, redact_secret, require_api_key,
    require_non_empty_query, HttpTextClient, WebSearchError, WebSearchProvider, WebSearchResult,
    MAX_WEB_SEARCH_LIMIT,
};

const BRAVE_SEARCH_URL: &str = "https://api.search.brave.com/res/v1/web/search";
const BRAVE_SOURCE: &str = "brave";

#[derive(Deserialize)]
struct BraveResponse {
    #[serde(default)]
    web: Option<BraveWebSection>,
}

#[derive(Deserialize)]
struct BraveWebSection {
    #[serde(default)]
    results: Vec<BraveResultItem>,
}

#[derive(Deserialize)]
struct BraveResultItem {
    #[serde(default)]
    title: String,
    #[serde(default)]
    url: String,
    #[serde(default)]
    description: String,
}

pub struct BraveSearchProvider {
    http: Arc<dyn HttpTextClient>,
}

impl BraveSearchProvider {
    pub fn new(http: Arc<dyn HttpTextClient>) -> Self {
        Self { http }
    }
}

impl WebSearchProvider for BraveSearchProvider {
    fn id(&self) -> WebSearchProviderId {
        WebSearchProviderId::Brave
    }

    fn secret_id(&self) -> Option<ProviderSecretId> {
        Some(ProviderSecretId::Brave)
    }

    fn search(
        &self,
        query: &str,
        max_results: usize,
        api_key: Option<&str>,
    ) -> Result<Vec<WebSearchResult>, WebSearchError> {
        let trimmed_query = require_non_empty_query(query)?;
        let key = require_api_key(WebSearchProviderId::Brave, api_key)?;
        let limit = max_results.clamp(1, MAX_WEB_SEARCH_LIMIT);

        let url = format!(
            "{BRAVE_SEARCH_URL}?q={}&count={limit}",
            percent_encode(trimmed_query)
        );
        let headers = [("Accept", "application/json"), ("X-Subscription-Token", key)];

        let response = self
            .http
            .get(&url, &headers)
            .map_err(|err| redact_error(err, Some(key)))?;
        let body = ensure_success_response(response, Some(key))?;
        let parsed: BraveResponse = serde_json::from_str(&body).map_err(|err| {
            WebSearchError::Parse(redact_secret(
                &format!("Brave JSON parse failed: {err}"),
                Some(key),
            ))
        })?;

        let results = parsed.web.map(|w| w.results).unwrap_or_default();
        Ok(results
            .into_iter()
            .filter(|item| !item.url.trim().is_empty())
            .take(limit)
            .map(|item| WebSearchResult {
                title: item.title.trim().to_string(),
                url: item.url.trim().to_string(),
                snippet: item.description.trim().to_string(),
                source: BRAVE_SOURCE.to_string(),
            })
            .collect())
    }
}
