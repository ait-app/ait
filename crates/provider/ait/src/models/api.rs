//! Translate the supported connection types into Pi transports and bounded catalog requests.

use std::collections::HashSet;
use std::time::Duration;

use pi_ai::{Model, StreamOptions};
use reqwest::{Client, RequestBuilder, header::ACCEPT};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{Catalog, Connection, Error, MAX_MODELS, MAX_RESPONSE_BYTES};

#[derive(Clone, Copy, Default, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(super) enum Api {
    #[default]
    OpenaiCompletions,
    OpenaiResponses,
    Deepseek,
    AnthropicMessages,
    AzureOpenaiResponses,
    GoogleGenerativeAi,
    GoogleVertex,
    BedrockConverseStream,
}

impl Api {
    pub(super) fn transport(self) -> &'static str {
        match self {
            Self::OpenaiCompletions | Self::Deepseek => "openai-completions",
            Self::OpenaiResponses => "openai-responses",
            Self::AnthropicMessages => "anthropic-messages",
            Self::AzureOpenaiResponses => "azure-openai-responses",
            Self::GoogleGenerativeAi => "google-generative-ai",
            Self::GoogleVertex => "google-vertex",
            Self::BedrockConverseStream => "bedrock-converse-stream",
        }
    }

    pub(super) fn base(self, url: &str) -> &str {
        let url = url.trim_end_matches('/');
        match self {
            Self::AnthropicMessages => url.strip_suffix("/v1").unwrap_or(url),
            _ => url,
        }
    }

    pub(super) fn valid_model(self, id: &str) -> bool {
        match self {
            // Pi inserts these ids directly into the URL path.
            Self::GoogleGenerativeAi | Self::GoogleVertex => id.split('/').all(|part| {
                !matches!(part, "" | "." | "..")
                    && part
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"._-@".contains(&c))
            }),
            _ => true,
        }
    }

    fn request(
        self,
        client: &Client,
        base: &str,
        key: &str,
        cursor: Option<&str>,
    ) -> Result<RequestBuilder, Error> {
        let request = match self {
            Self::OpenaiCompletions | Self::OpenaiResponses | Self::Deepseek => {
                client.get(format!("{base}/models")).bearer_auth(key)
            }
            Self::AnthropicMessages => client
                .get(format!("{base}/v1/models"))
                .header("x-api-key", key)
                .header("anthropic-version", "2023-06-01")
                .query(&[("after_id", cursor)]),
            Self::GoogleGenerativeAi => client
                .get(format!("{base}/models"))
                .header("x-goog-api-key", key)
                .query(&[("pageToken", cursor)]),
            // Azure deployment names, Vertex express keys and Bedrock inference profiles
            // cannot be inferred from a runtime endpoint's public model catalog.
            Self::AzureOpenaiResponses | Self::GoogleVertex | Self::BedrockConverseStream => {
                return Err(Error::Rejected);
            }
        };
        Ok(request.header(ACCEPT, "application/json"))
    }

    fn rows(self, body: &Value) -> Result<&[Value], Error> {
        let field = if matches!(self, Self::GoogleGenerativeAi) {
            "models"
        } else {
            "data"
        };
        body[field]
            .as_array()
            .map(Vec::as_slice)
            .ok_or(Error::Failed)
    }

    fn model_id(self, row: &Value) -> Option<&str> {
        if matches!(self, Self::GoogleGenerativeAi) {
            if let Some(methods) = row["supportedGenerationMethods"].as_array()
                && !methods
                    .iter()
                    .any(|method| method == "generateContent" || method == "streamGenerateContent")
            {
                return None;
            }
            return row["name"].as_str()?.strip_prefix("models/");
        }
        row["id"].as_str()
    }

    fn next(self, body: &Value) -> Result<Option<String>, Error> {
        match self {
            Self::AnthropicMessages if body["has_more"] == true => body["last_id"]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(|s| Some(s.to_owned()))
                .ok_or(Error::Failed),
            Self::GoogleGenerativeAi => Ok(body["nextPageToken"]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(str::to_owned)),
            _ => Ok(None),
        }
    }
}

async fn page(request: RequestBuilder, remaining: &mut usize) -> Result<Value, Error> {
    let mut response = request.send().await.map_err(|_| Error::Failed)?;
    if !response.status().is_success() {
        return Err(Error::Failed);
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| Error::Failed)? {
        *remaining = remaining.checked_sub(chunk.len()).ok_or(Error::Failed)?;
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| Error::Failed)
}

impl Connection {
    pub(super) async fn fetch_models(&self) -> Result<Catalog, Error> {
        self.validate()?;
        tokio::time::timeout(Duration::from_secs(15), self.discover())
            .await
            .map_err(|_| Error::Failed)?
    }

    async fn discover(&self) -> Result<Catalog, Error> {
        let client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| Error::Failed)?;
        let base = self.api.base(&self.base_url);
        let mut remaining = MAX_RESPONSE_BYTES;
        let mut catalog = Catalog::default();
        let mut seen = HashSet::new();
        let mut cursors = HashSet::new();
        let mut cursor = None;
        loop {
            let request = self
                .api
                .request(&client, base, &self.api_key, cursor.as_deref())?;
            let body = page(request, &mut remaining).await?;
            for row in self.api.rows(&body)? {
                if let Some(id) = self.api.model_id(row)
                    && self.valid_model(id)
                    && seen.insert(id.to_owned())
                {
                    catalog.add(id, row)?;
                }
            }
            let Some(next) = self.api.next(&body)? else {
                break;
            };
            if cursors.len() >= 63 || !cursors.insert(next.clone()) {
                return Err(Error::Failed);
            }
            cursor = Some(next);
        }
        if catalog.models.is_empty() {
            return Err(Error::Failed);
        }
        Ok(catalog)
    }
}

impl Catalog {
    fn add(&mut self, id: &str, row: &Value) -> Result<(), Error> {
        if self.models.len() >= MAX_MODELS {
            return Err(Error::Failed);
        }
        self.models.push(id.to_owned());
        if let Some(window) = [
            "context_length",
            "context_window",
            "contextWindow",
            "max_model_len",
            "inputTokenLimit",
        ]
        .iter()
        .filter_map(|key| row[*key].as_u64())
        .find(|size| (1_024..=16_777_216).contains(size))
        {
            self.windows.insert(id.to_owned(), window);
        }
        Ok(())
    }
}

/// A host may already have cloud credentials and routing overrides. Pin both the
/// connectivity check and each inference request to the user's saved destination.
pub(super) fn options(model: &Model, key: String, mut options: StreamOptions) -> StreamOptions {
    options.max_retries = Some(0);
    match model.api.as_str() {
        "azure-openai-responses" => {
            options.azure.base_url = Some(model.base_url.clone());
            options.azure.deployment_name = Some(model.id.clone());
            options.azure.api_version = Some("v1".into());
        }
        "bedrock-converse-stream" => {
            options.env.insert(
                "AWS_ENDPOINT_URL_BEDROCK_RUNTIME".into(),
                model.base_url.clone(),
            );
            options
                .env
                .insert("AWS_BEDROCK_SKIP_AUTH".into(), "0".into());
            options.bedrock.bearer_token = Some(key.clone());
        }
        _ => {}
    }
    options.api_key = Some(key);
    options
}
