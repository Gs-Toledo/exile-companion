pub mod brave;
pub mod official_poe2;
pub mod tavily;

use std::collections::HashMap;
use std::fmt::Write as _;
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::secrets::{ProviderSecretId, SecretStore};
use crate::types::WebSearchProviderId;

use self::brave::BraveSearchProvider;
use self::official_poe2::OfficialPoe2WebProvider;
use self::tavily::TavilySearchProvider;

pub const DEFAULT_WEB_SEARCH_LIMIT: usize = 5;
pub const MAX_WEB_SEARCH_LIMIT: usize = 10;

const HTTP_USER_AGENT: &str = "ExileCompanion/0.1.0";
const HTTP_TIMEOUT: Duration = Duration::from_secs(10);
const ERROR_SNIPPET_MAX_CHARS: usize = 200;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebSearchResult {
    pub title: String,
    pub url: String,
    pub snippet: String,
    pub source: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebSearchResponse {
    pub provider: WebSearchProviderId,
    pub results: Vec<WebSearchResult>,
}

#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum WebSearchError {
    #[error("search query cannot be empty")]
    EmptyQuery,
    #[error("missing API key for web search provider: {0}")]
    MissingApiKey(WebSearchProviderId),
    #[error("web search provider is not registered: {0}")]
    ProviderNotRegistered(WebSearchProviderId),
    #[error("web search rate limited: {0}")]
    RateLimited(String),
    #[error("web search request timed out: {0}")]
    Timeout(String),
    #[error("web search network error: {0}")]
    Network(String),
    #[error("web search response parse error: {0}")]
    Parse(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HttpResponse {
    pub status: u16,
    pub body: String,
}

pub trait HttpTextClient: Send + Sync {
    fn get(&self, url: &str, headers: &[(&str, &str)]) -> Result<HttpResponse, WebSearchError>;
    fn post_json(
        &self,
        url: &str,
        headers: &[(&str, &str)],
        body_json: &str,
    ) -> Result<HttpResponse, WebSearchError>;
}

pub struct ReqwestHttpClient {
    client: reqwest::blocking::Client,
}

impl ReqwestHttpClient {
    pub fn new() -> Result<Self, WebSearchError> {
        let client = reqwest::blocking::Client::builder()
            .timeout(HTTP_TIMEOUT)
            .user_agent(HTTP_USER_AGENT)
            .build()
            .map_err(|err| WebSearchError::Network(err.to_string()))?;
        Ok(Self { client })
    }

    fn execute(request: reqwest::blocking::RequestBuilder) -> Result<HttpResponse, WebSearchError> {
        let response = request.send().map_err(map_reqwest_error)?;
        let status = response.status().as_u16();
        let body = response.text().map_err(map_reqwest_error)?;
        Ok(HttpResponse { status, body })
    }
}

fn map_reqwest_error(err: reqwest::Error) -> WebSearchError {
    if err.is_timeout() {
        WebSearchError::Timeout(err.to_string())
    } else {
        WebSearchError::Network(err.to_string())
    }
}

impl HttpTextClient for ReqwestHttpClient {
    fn get(&self, url: &str, headers: &[(&str, &str)]) -> Result<HttpResponse, WebSearchError> {
        let mut request = self.client.get(url);
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        Self::execute(request)
    }

    fn post_json(
        &self,
        url: &str,
        headers: &[(&str, &str)],
        body_json: &str,
    ) -> Result<HttpResponse, WebSearchError> {
        let mut request = self
            .client
            .post(url)
            .header("Content-Type", "application/json");
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        Self::execute(request.body(body_json.to_string()))
    }
}

pub fn redact_secret(text: &str, secret: Option<&str>) -> String {
    if let Some(raw) = secret {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return text.replace(trimmed, "[REDACTED]");
        }
    }
    text.to_string()
}

pub(crate) fn redact_error(err: WebSearchError, secret: Option<&str>) -> WebSearchError {
    match err {
        WebSearchError::RateLimited(msg) => {
            WebSearchError::RateLimited(redact_secret(&msg, secret))
        }
        WebSearchError::Timeout(msg) => WebSearchError::Timeout(redact_secret(&msg, secret)),
        WebSearchError::Network(msg) => WebSearchError::Network(redact_secret(&msg, secret)),
        WebSearchError::Parse(msg) => WebSearchError::Parse(redact_secret(&msg, secret)),
        other => other,
    }
}

pub(crate) fn require_non_empty_query(query: &str) -> Result<&str, WebSearchError> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Err(WebSearchError::EmptyQuery);
    }
    Ok(trimmed)
}

pub(crate) fn require_api_key(
    provider_id: WebSearchProviderId,
    api_key: Option<&str>,
) -> Result<&str, WebSearchError> {
    match api_key.map(str::trim) {
        Some(key) if !key.is_empty() => Ok(key),
        _ => Err(WebSearchError::MissingApiKey(provider_id)),
    }
}

pub(crate) fn format_http_error(status: u16, body: &str, secret: Option<&str>) -> String {
    // Redact before slicing so a secret straddling the truncation boundary can never leak a prefix.
    let redacted = redact_secret(body, secret);
    let trimmed = redacted.trim();
    let snippet: String = trimmed.chars().take(ERROR_SNIPPET_MAX_CHARS).collect();
    if snippet.is_empty() {
        format!("HTTP {status}")
    } else {
        format!("HTTP {status}: {snippet}")
    }
}

pub(crate) fn ensure_success_response(
    response: HttpResponse,
    secret: Option<&str>,
) -> Result<String, WebSearchError> {
    if response.status == 429 {
        return Err(WebSearchError::RateLimited(format_http_error(
            response.status,
            &response.body,
            secret,
        )));
    }
    if !(200..300).contains(&response.status) {
        return Err(WebSearchError::Network(format_http_error(
            response.status,
            &response.body,
            secret,
        )));
    }
    Ok(response.body)
}

pub(crate) fn percent_encode(input: &str) -> String {
    let mut encoded = String::with_capacity(input.len());
    for byte in input.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                encoded.push(byte as char);
            }
            other => {
                let _ = write!(&mut encoded, "%{other:02X}");
            }
        }
    }
    encoded
}

fn is_block_break_tag(raw_tag: &str) -> bool {
    let tag = raw_tag.trim().to_ascii_lowercase();
    matches!(tag.as_str(), "br" | "br/" | "br /" | "p" | "/p" | "div" | "/div" | "li" | "/li")
        || tag.starts_with("br ")
        || tag.starts_with("p ")
        || tag.starts_with("div ")
        || tag.starts_with("li ")
}

pub(crate) fn decode_html_entities(input: &str) -> String {
    let mut output = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(ch) = rest.chars().next() {
        if ch == '&' {
            if let Some(semi_idx) = rest.find(';') {
                if semi_idx <= 10 {
                    let entity = &rest[..=semi_idx];
                    let decoded = match entity {
                        "&amp;" => Some('&'),
                        "&lt;" => Some('<'),
                        "&gt;" => Some('>'),
                        "&quot;" => Some('"'),
                        "&#39;" | "&apos;" => Some('\''),
                        "&nbsp;" => Some(' '),
                        _ => None,
                    };
                    if let Some(replacement) = decoded {
                        output.push(replacement);
                        rest = &rest[semi_idx + 1..];
                        continue;
                    }
                }
            }
        }
        output.push(ch);
        rest = &rest[ch.len_utf8()..];
    }
    output
}

pub fn strip_html_tags(input: &str) -> String {
    let mut without_tags = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(ch) = rest.chars().next() {
        if ch == '<' {
            if let Some(end_idx) = rest.find('>') {
                let raw_tag = &rest[1..end_idx];
                if is_block_break_tag(raw_tag) {
                    without_tags.push(' ');
                }
                rest = &rest[end_idx + 1..];
                continue;
            }
        }
        without_tags.push(ch);
        rest = &rest[ch.len_utf8()..];
    }

    let decoded = decode_html_entities(&without_tags);
    decoded.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub trait WebSearchProvider: Send + Sync {
    fn id(&self) -> WebSearchProviderId;
    fn secret_id(&self) -> Option<ProviderSecretId>;
    fn search(
        &self,
        query: &str,
        max_results: usize,
        api_key: Option<&str>,
    ) -> Result<Vec<WebSearchResult>, WebSearchError>;
}

#[derive(Default)]
pub struct WebSearchRouter {
    providers: HashMap<WebSearchProviderId, Arc<dyn WebSearchProvider>>,
}

impl WebSearchRouter {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn register(&mut self, provider: Arc<dyn WebSearchProvider>) {
        self.providers.insert(provider.id(), provider);
    }

    pub fn with_default_providers(http: Arc<dyn HttpTextClient>) -> Self {
        let mut router = Self::new();
        router.register(Arc::new(OfficialPoe2WebProvider::new(Arc::clone(&http))));
        router.register(Arc::new(TavilySearchProvider::new(Arc::clone(&http))));
        router.register(Arc::new(BraveSearchProvider::new(http)));
        router
    }

    pub fn search(
        &self,
        provider_id: WebSearchProviderId,
        query: &str,
        max_results: usize,
        secrets: &dyn SecretStore,
    ) -> Result<WebSearchResponse, WebSearchError> {
        let trimmed_query = require_non_empty_query(query)?;
        let limit = max_results.clamp(1, MAX_WEB_SEARCH_LIMIT);
        let provider = self
            .providers
            .get(&provider_id)
            .ok_or(WebSearchError::ProviderNotRegistered(provider_id))?;

        let results = if let Some(secret_id) = provider.secret_id() {
            let stored = secrets
                .get_secret(secret_id)
                .map_err(|err| WebSearchError::Network(format!("failed to read API key: {err}")))?;
            let api_key = require_api_key(provider_id, stored.as_deref())?;
            provider.search(trimmed_query, limit, Some(api_key))?
        } else {
            provider.search(trimmed_query, limit, None)?
        };

        Ok(WebSearchResponse {
            provider: provider_id,
            results,
        })
    }
}

#[cfg(test)]
pub(crate) mod test_support {
    use std::collections::VecDeque;
    use std::sync::Mutex;

    use super::{HttpResponse, HttpTextClient, WebSearchError};

    #[derive(Debug, Clone)]
    pub struct RecordedRequest {
        pub url: String,
        pub body: Option<String>,
    }

    type ResponderFn = Box<
        dyn Fn(&str, &str, &[(&str, &str)], Option<&str>) -> Result<HttpResponse, WebSearchError>
            + Send
            + Sync,
    >;

    pub struct FakeHttpClient {
        requests: Mutex<Vec<RecordedRequest>>,
        responder: ResponderFn,
    }

    impl FakeHttpClient {
        pub fn with_responder<F>(responder: F) -> Self
        where
            F: Fn(
                    &str,
                    &str,
                    &[(&str, &str)],
                    Option<&str>,
                ) -> Result<HttpResponse, WebSearchError>
                + Send
                + Sync
                + 'static,
        {
            Self {
                requests: Mutex::new(Vec::new()),
                responder: Box::new(responder),
            }
        }

        pub fn queued(responses: Vec<Result<HttpResponse, WebSearchError>>) -> Self {
            let queue = Mutex::new(VecDeque::from(responses));
            Self::with_responder(move |_, _, _, _| {
                queue
                    .lock()
                    .expect("queue lock")
                    .pop_front()
                    .unwrap_or_else(|| Err(WebSearchError::Network("no queued response".into())))
            })
        }

        pub fn requests(&self) -> Vec<RecordedRequest> {
            self.requests.lock().expect("requests lock").clone()
        }
    }

    impl HttpTextClient for FakeHttpClient {
        fn get(&self, url: &str, headers: &[(&str, &str)]) -> Result<HttpResponse, WebSearchError> {
            self.requests.lock().expect("requests lock").push(RecordedRequest {
                url: url.to_string(),
                body: None,
            });
            (self.responder)("GET", url, headers, None)
        }

        fn post_json(
            &self,
            url: &str,
            headers: &[(&str, &str)],
            body_json: &str,
        ) -> Result<HttpResponse, WebSearchError> {
            self.requests.lock().expect("requests lock").push(RecordedRequest {
                url: url.to_string(),
                body: Some(body_json.to_string()),
            });
            (self.responder)("POST", url, headers, Some(body_json))
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use crate::secrets::{InMemorySecretStore, ProviderSecretId, SecretStore};
    use crate::types::WebSearchProviderId;

    use super::brave::BraveSearchProvider;
    use super::tavily::TavilySearchProvider;
    use super::test_support::FakeHttpClient;
    use super::{HttpResponse, WebSearchError, WebSearchProvider, WebSearchRouter};

    #[test]
    fn test_tavily_and_brave_providers_parse_results_and_redact_keys_on_error() {
        let tavily_key = "tvly-super-secret-boundary-key-987654";
        let brave_key = "BSA-super-secret-boundary-key-123456";

        // 1. Missing or blank API keys fail fast.
        let empty_http = Arc::new(FakeHttpClient::queued(vec![]));
        let tavily_missing = TavilySearchProvider::new(Arc::clone(&empty_http) as Arc<_>);
        let brave_missing = BraveSearchProvider::new(Arc::clone(&empty_http) as Arc<_>);
        assert_eq!(
            tavily_missing.search("spirit", 5, None),
            Err(WebSearchError::MissingApiKey(WebSearchProviderId::Tavily))
        );
        assert_eq!(
            tavily_missing.search("spirit", 5, Some("   ")),
            Err(WebSearchError::MissingApiKey(WebSearchProviderId::Tavily))
        );
        assert_eq!(
            brave_missing.search("spirit", 5, None),
            Err(WebSearchError::MissingApiKey(WebSearchProviderId::Brave))
        );
        assert_eq!(
            brave_missing.search("spirit", 5, Some("\t")),
            Err(WebSearchError::MissingApiKey(WebSearchProviderId::Brave))
        );
        assert!(empty_http.requests().is_empty());

        // 2. Successful parsing for both providers and request shapes.
        let ok_http = Arc::new(FakeHttpClient::with_responder(|method, url, headers, body| {
            if url.starts_with("https://api.tavily.com/search") {
                assert_eq!(method, "POST");
                let parsed: serde_json::Value =
                    serde_json::from_str(body.expect("tavily body")).expect("valid json");
                assert_eq!(parsed["api_key"], "tvly-super-secret-boundary-key-987654");
                assert_eq!(parsed["query"], "poe2 spirit");
                assert_eq!(parsed["max_results"], 3);
                assert_eq!(parsed["search_depth"], "basic");
                Ok(HttpResponse {
                    status: 200,
                    body: r#"{"results":[{"title":"Spirit Guide","url":"https://example.com/spirit","content":"Reserve buffs with Spirit."}]}"#.to_string(),
                })
            } else {
                assert_eq!(method, "GET");
                assert!(url.contains("https://api.search.brave.com/res/v1/web/search?q=poe2%20spirit&count=3"));
                assert!(headers.contains(&("Accept", "application/json")));
                assert!(headers.contains(&("X-Subscription-Token", "BSA-super-secret-boundary-key-123456")));
                Ok(HttpResponse {
                    status: 200,
                    body: r#"{"web":{"results":[{"title":"Brave Spirit","url":"https://brave.example/spirit","description":"Brave snippet for Spirit."}]}}"#.to_string(),
                })
            }
        }));
        let tavily = TavilySearchProvider::new(Arc::clone(&ok_http) as Arc<_>);
        let brave = BraveSearchProvider::new(Arc::clone(&ok_http) as Arc<_>);

        let tavily_results = tavily
            .search("poe2 spirit", 3, Some(tavily_key))
            .expect("tavily search should succeed");
        assert_eq!(tavily_results.len(), 1);
        assert_eq!(tavily_results[0].title, "Spirit Guide");
        assert_eq!(tavily_results[0].url, "https://example.com/spirit");
        assert_eq!(tavily_results[0].snippet, "Reserve buffs with Spirit.");
        assert_eq!(tavily_results[0].source, "tavily");

        let brave_results = brave
            .search("poe2 spirit", 3, Some(brave_key))
            .expect("brave search should succeed");
        assert_eq!(brave_results.len(), 1);
        assert_eq!(brave_results[0].title, "Brave Spirit");
        assert_eq!(brave_results[0].url, "https://brave.example/spirit");
        assert_eq!(brave_results[0].snippet, "Brave snippet for Spirit.");
        assert_eq!(brave_results[0].source, "brave");

        // 3. HTTP 429 maps to RateLimited and redacts echoed key.
        let rate_http = Arc::new(FakeHttpClient::queued(vec![
            Ok(HttpResponse {
                status: 429,
                body: format!("rate limit exceeded for key {tavily_key}"),
            }),
            Ok(HttpResponse {
                status: 429,
                body: format!("rate limit exceeded for key {brave_key}"),
            }),
        ]));
        let tavily_429 = TavilySearchProvider::new(Arc::clone(&rate_http) as Arc<_>)
            .search("spirit", 3, Some(tavily_key))
            .expect_err("429 should error");
        match tavily_429 {
            WebSearchError::RateLimited(msg) => {
                assert!(msg.contains("[REDACTED]"));
                assert!(!msg.contains(tavily_key));
            }
            other => panic!("expected RateLimited, got {other:?}"),
        }
        let brave_429 = BraveSearchProvider::new(Arc::clone(&rate_http) as Arc<_>)
            .search("spirit", 3, Some(brave_key))
            .expect_err("429 should error");
        match brave_429 {
            WebSearchError::RateLimited(msg) => {
                assert!(msg.contains("[REDACTED]"));
                assert!(!msg.contains(brave_key));
            }
            other => panic!("expected RateLimited, got {other:?}"),
        }

        // 4. HTTP 500 redacts echoed key BEFORE 200-char truncation boundary (no partial prefix leak).
        // Secret spans chars 185..222 (straddling 200), while "[REDACTED]" fits inside 185..195.
        let padding = "x".repeat(185);
        let err_http = Arc::new(FakeHttpClient::queued(vec![
            Ok(HttpResponse {
                status: 500,
                body: format!("{padding}{tavily_key} trailing server error"),
            }),
            Ok(HttpResponse {
                status: 500,
                body: format!("{padding}{brave_key} trailing server error"),
            }),
        ]));

        let tavily_500 = TavilySearchProvider::new(Arc::clone(&err_http) as Arc<_>)
            .search("spirit", 3, Some(tavily_key))
            .expect_err("500 should error");
        match tavily_500 {
            WebSearchError::Network(msg) => {
                assert!(msg.contains("[REDACTED]"), "got: {msg}");
                assert!(!msg.contains(tavily_key), "full key leaked: {msg}");
                assert!(
                    !msg.contains(&tavily_key[..8]),
                    "key prefix leaked near truncation boundary: {msg}"
                );
            }
            other => panic!("expected Network, got {other:?}"),
        }

        let brave_500 = BraveSearchProvider::new(Arc::clone(&err_http) as Arc<_>)
            .search("spirit", 3, Some(brave_key))
            .expect_err("500 should error");
        match brave_500 {
            WebSearchError::Network(msg) => {
                assert!(msg.contains("[REDACTED]"), "got: {msg}");
                assert!(!msg.contains(brave_key), "full key leaked: {msg}");
                assert!(
                    !msg.contains(&brave_key[..8]),
                    "key prefix leaked near truncation boundary: {msg}"
                );
            }
            other => panic!("expected Network, got {other:?}"),
        }
    }

    #[test]
    fn test_web_search_router_rejects_empty_query_and_routes_by_provider() {
        let http = Arc::new(FakeHttpClient::with_responder(|_, url, _, _| {
            if url.contains("poe2wiki.net") {
                Ok(HttpResponse {
                    status: 200,
                    body: r#"{"query":{"search":[{"title":"Spirit","snippet":"Wiki spirit"}]}}"#
                        .to_string(),
                })
            } else if url.contains("pathofexile.com/news/rss") {
                Ok(HttpResponse {
                    status: 200,
                    body: "<rss><channel></channel></rss>".to_string(),
                })
            } else if url.contains("api.tavily.com") {
                Ok(HttpResponse {
                    status: 200,
                    body: r#"{"results":[{"title":"Tavily Hit","url":"https://t.example","content":"Tavily content"}]}"#.to_string(),
                })
            } else if url.contains("api.search.brave.com") {
                Ok(HttpResponse {
                    status: 200,
                    body: r#"{"web":{"results":[{"title":"Brave Hit","url":"https://b.example","description":"Brave desc"}]}}"#.to_string(),
                })
            } else {
                Err(WebSearchError::Network(format!("unexpected url: {url}")))
            }
        }));

        let router = WebSearchRouter::with_default_providers(Arc::clone(&http) as Arc<_>);
        let secrets = InMemorySecretStore::new();

        assert_eq!(
            router.search(WebSearchProviderId::OfficialPoe2, "", 5, &secrets),
            Err(WebSearchError::EmptyQuery)
        );
        assert_eq!(
            router.search(WebSearchProviderId::OfficialPoe2, "   \t\n ", 5, &secrets),
            Err(WebSearchError::EmptyQuery)
        );

        let official = router
            .search(WebSearchProviderId::OfficialPoe2, "Spirit", 5, &secrets)
            .expect("official search requires no API key");
        assert_eq!(official.provider, WebSearchProviderId::OfficialPoe2);
        assert_eq!(official.results.len(), 1);
        assert_eq!(official.results[0].source, "poe2wiki.net");

        assert_eq!(
            router.search(WebSearchProviderId::Tavily, "Spirit", 5, &secrets),
            Err(WebSearchError::MissingApiKey(WebSearchProviderId::Tavily))
        );
        assert_eq!(
            router.search(WebSearchProviderId::Brave, "Spirit", 5, &secrets),
            Err(WebSearchError::MissingApiKey(WebSearchProviderId::Brave))
        );

        secrets
            .set_secret(ProviderSecretId::Tavily, "tvly-router-key")
            .expect("store tavily key");
        secrets
            .set_secret(ProviderSecretId::Brave, "brave-router-key")
            .expect("store brave key");

        let tavily = router
            .search(WebSearchProviderId::Tavily, "Spirit", 50, &secrets)
            .expect("tavily route should succeed");
        assert_eq!(tavily.provider, WebSearchProviderId::Tavily);
        assert_eq!(tavily.results[0].source, "tavily");

        let brave = router
            .search(WebSearchProviderId::Brave, "Spirit", 0, &secrets)
            .expect("brave route should succeed");
        assert_eq!(brave.provider, WebSearchProviderId::Brave);
        assert_eq!(brave.results[0].source, "brave");

        let requests = http.requests();
        let tavily_req = requests
            .iter()
            .find(|r| r.url.contains("api.tavily.com"))
            .expect("tavily request recorded");
        let tavily_json: serde_json::Value =
            serde_json::from_str(tavily_req.body.as_deref().expect("body")).expect("json");
        assert_eq!(tavily_json["max_results"], 10);

        let brave_req = requests
            .iter()
            .find(|r| r.url.contains("api.search.brave.com"))
            .expect("brave request recorded");
        assert!(brave_req.url.contains("count=1"));
    }
}
