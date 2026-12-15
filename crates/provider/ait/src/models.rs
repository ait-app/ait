//! Only this adapter reads credentials. Public model ids identify an immutable endpoint binding.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, LazyLock};
use std::time::Duration;

use pi_ai::{Context, Message, Model, StopReason, StreamOptions, UserContent, UserMessage};
use secrecy::{ExposeSecret, SecretString};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::sync::Mutex;
use url::Url;
use uuid::Uuid;

use super::{Error, PROVIDER, storage, thinking};

const MAX_RESPONSE_BYTES: usize = 2 * 1024 * 1024;
const MAX_MODELS: usize = 4096;
const DEFAULT_WINDOW: u64 = 32_768;

// A compatible gateway can serve names from several vendors. Use the smallest
// matching catalog window when the endpoint doesn't publish one of its own.
static WINDOWS: LazyLock<HashMap<&str, u64>> = LazyLock::new(|| {
    let mut windows = HashMap::new();
    for model in pi_ai::models::builtin_models() {
        if model.context_window > 0 {
            windows
                .entry(model.id.as_str())
                .and_modify(|size: &mut u64| *size = (*size).min(model.context_window))
                .or_insert(model.context_window);
        }
    }
    windows
});

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
enum Action {
    List,
    Save { connection: Connection },
    Delete { id: Uuid },
    Refresh { id: Uuid },
    Test { connection: Connection },
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Connection {
    name: String,
    base_url: String,
    // Present only for manual connections, including single-model files from older hosts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    model: Option<String>,
    api_key: String,
}

#[derive(Deserialize, Serialize)]
struct Entry {
    id: Uuid,
    connection: Connection,
    #[serde(flatten)]
    catalog: Catalog,
}

#[derive(Default, Deserialize, Serialize)]
struct Catalog {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    models: Vec<String>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    windows: HashMap<String, u64>,
}

impl Entry {
    fn window(&self, name: &str) -> u64 {
        self.catalog
            .windows
            .get(name)
            .or_else(|| WINDOWS.get(name))
            .copied()
            .unwrap_or(DEFAULT_WINDOW)
    }

    fn names(&self) -> impl Iterator<Item = &str> {
        let pinned = self.connection.model.as_deref();
        pinned.into_iter().chain(
            self.catalog
                .models
                .iter()
                .map(String::as_str)
                .filter(move |name| Some(*name) != pinned),
        )
    }

    // Scope each model to its immutable connection. Reordering, removing and rediscovering
    // a model must not make an existing session silently use a different endpoint or model.
    fn model_id(&self, name: &str) -> Uuid {
        if self.connection.model.as_deref() == Some(name) {
            return self.id;
        }
        let digest = Sha256::new()
            .chain_update(self.id.as_bytes())
            .chain_update(name)
            .finalize();
        let mut bytes = [0; 16];
        bytes.copy_from_slice(&digest[..16]);
        uuid::Builder::from_custom_bytes(bytes).into_uuid()
    }

    fn public(&self) -> Value {
        let models: Vec<_> = self.names().collect();
        json!({
            "id":self.id, "name":self.connection.name, "baseUrl":self.connection.base_url,
            "model":models.first(), "models":models
        })
    }
}

fn valid_field(value: &str, max: usize) -> bool {
    !value.is_empty()
        && value.len() <= max
        && value.trim() == value
        && !value.chars().any(char::is_control)
}

impl Connection {
    fn validate(&self) -> Result<(), Error> {
        let url = Url::parse(&self.base_url).map_err(|_| Error::Rejected)?;
        let local = match url.host() {
            Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
            Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
            Some(url::Host::Domain(name)) => name == "localhost",
            None => false,
        };
        if !url.has_host()
            || !(url.scheme() == "https" || (url.scheme() == "http" && local))
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || !valid_field(&self.name, 128)
            || !valid_field(&self.base_url, 2048)
            || !valid_field(&self.api_key, 8192)
            || self.model.as_deref().is_some_and(|s| !self.valid_model(s))
            || !self.api_key.is_ascii()
        {
            return Err(Error::Rejected);
        }
        Ok(())
    }

    fn valid_model(&self, name: &str) -> bool {
        // An endpoint may echo credentials, even in a successful response.
        valid_field(name, 512)
            && name != self.api_key
            && !(self.api_key.len() >= 8 && name.contains(&self.api_key))
    }

    async fn fetch_models(&self) -> Result<Catalog, Error> {
        self.validate()?;
        let url = format!("{}/models", self.base_url.trim_end_matches('/'));
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(15))
            .build()
            .map_err(|_| Error::Failed)?;
        let mut response = client
            .get(url)
            .bearer_auth(&self.api_key)
            .header(reqwest::header::ACCEPT, "application/json")
            .send()
            .await
            .map_err(|_| Error::Failed)?;
        if !response.status().is_success() {
            return Err(Error::Failed);
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| Error::Failed)? {
            if chunk.len() > MAX_RESPONSE_BYTES - bytes.len() {
                return Err(Error::Failed);
            }
            bytes.extend_from_slice(&chunk);
        }
        let body: Value = serde_json::from_slice(&bytes).map_err(|_| Error::Failed)?;
        let rows = body["data"].as_array().ok_or(Error::Failed)?;
        let mut seen = HashSet::new();
        let mut catalog = Catalog::default();
        for row in rows {
            let Some(id) = row["id"].as_str() else {
                continue;
            };
            if self.valid_model(id) && seen.insert(id) {
                if catalog.models.len() >= MAX_MODELS {
                    return Err(Error::Failed);
                }
                catalog.models.push(id.to_owned());
                if let Some(window) = [
                    "context_length",
                    "context_window",
                    "contextWindow",
                    "max_model_len",
                ]
                .iter()
                .filter_map(|key| row[*key].as_u64())
                .find(|size| (1_024..=16_777_216).contains(size))
                {
                    catalog.windows.insert(id.to_owned(), window);
                }
            }
        }
        if catalog.models.is_empty() {
            return Err(Error::Failed);
        }
        Ok(catalog)
    }

    fn target(&self, model: &str) -> Model {
        Model {
            provider: PROVIDER.into(),
            api: "openai-completions".into(),
            base_url: self.base_url.trim_end_matches('/').to_owned(),
            id: model.to_owned(),
            name: self.name.clone(),
            input: vec!["text".into()],
            ..Model::default()
        }
    }

    async fn test(self) -> Result<(), Error> {
        let Some(name) = self.model.as_deref() else {
            self.fetch_models().await?;
            return Ok(());
        };
        self.validate()?;
        let model = self.target(name);
        let context = Context {
            messages: vec![Message::User(UserMessage {
                content: UserContent::Text("Reply OK.".into()),
                timestamp: pi_ai::now_ms(),
            })],
            ..Context::default()
        };
        let options = StreamOptions {
            api_key: Some(self.api_key),
            max_tokens: Some(16),
            max_retries: Some(0),
            timeout_ms: Some(15_000),
            ..StreamOptions::default()
        };
        let cancel = options.cancel.clone().drop_guard();
        let reply = tokio::time::timeout(
            Duration::from_secs(20),
            pi_ai::complete(&model, &context, options),
        )
        .await
        .map_err(|_| Error::Failed)?;
        drop(cancel);
        if matches!(reply.stop_reason, StopReason::Stop | StopReason::Length) {
            Ok(())
        } else {
            Err(Error::Failed)
        }
    }
}

pub(super) struct Selection {
    pub(super) id: String,
    pub(super) model: Model,
    key: SecretString,
}

#[derive(Debug, Clone)]
pub(super) struct Connections {
    path: PathBuf,
    gate: Arc<Mutex<()>>,
}

impl Connections {
    pub(super) fn new(path: PathBuf) -> Self {
        Self {
            path,
            gate: Arc::default(),
        }
    }

    async fn entries(&self) -> Result<Vec<Entry>, Error> {
        match tokio::fs::read(&self.path).await {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| Error::Failed),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
            Err(_) => Err(Error::Failed),
        }
    }

    /// Return whether at least one model is configured, without contacting a remote server.
    pub(super) async fn available(&self) -> Result<bool, Error> {
        Ok(self
            .entries()
            .await?
            .iter()
            .any(|entry| entry.names().next().is_some()))
    }

    /// Apply a single settings action. Network requests never hold the file writer lock.
    pub(super) async fn configure(&self, request: Value) -> Result<Vec<Value>, Error> {
        let action: Action = serde_json::from_value(request).map_err(|_| Error::Rejected)?;
        match action {
            Action::Test { connection } => {
                connection.test().await?;
                Ok(Vec::new())
            }
            Action::List => Ok(self.entries().await?.iter().map(Entry::public).collect()),
            Action::Save { connection } => {
                let catalog = if connection.model.is_some() {
                    connection.validate()?;
                    Catalog::default()
                } else {
                    connection.fetch_models().await?
                };
                self.update(move |entries| {
                    if entries.len() >= 64
                        || entries.iter().any(|e| e.connection.name == connection.name)
                    {
                        return Err(Error::Rejected);
                    }
                    entries.push(Entry {
                        id: Uuid::new_v4(),
                        connection,
                        catalog,
                    });
                    Ok(())
                })
                .await
            }
            Action::Refresh { id } => {
                let entry = self
                    .entries()
                    .await?
                    .into_iter()
                    .find(|entry| entry.id == id)
                    .ok_or(Error::Rejected)?;
                let catalog = entry.connection.fetch_models().await?;
                self.update(move |entries| {
                    let entry = entries
                        .iter_mut()
                        .find(|entry| entry.id == id)
                        .ok_or(Error::Rejected)?;
                    entry.catalog = catalog;
                    Ok(())
                })
                .await
            }
            Action::Delete { id } => {
                self.update(move |entries| {
                    entries.retain(|entry| entry.id != id);
                    Ok(())
                })
                .await
            }
        }
    }

    async fn update(
        &self,
        change: impl FnOnce(&mut Vec<Entry>) -> Result<(), Error>,
    ) -> Result<Vec<Value>, Error> {
        let _lock = self.gate.lock().await;
        let mut entries = self.entries().await?;
        change(&mut entries)?;
        if entries
            .iter()
            .map(|entry| entry.names().count())
            .sum::<usize>()
            > MAX_MODELS
        {
            return Err(Error::Rejected);
        }
        storage::save(&self.path, &entries).await?;
        Ok(entries.iter().map(Entry::public).collect())
    }

    /// Build the picker from local snapshots. Discovery across workspaces does no network I/O.
    pub(super) async fn catalog(&self) -> Result<Vec<Value>, Error> {
        let mut models = Vec::new();
        for entry in self.entries().await? {
            for name in entry.names() {
                let mut row = json!({
                    "provider":PROVIDER, "id":entry.model_id(name),
                    "label":format!("{} · {name}",entry.connection.name),
                    "contextWindowMaxTokens":entry.window(name),
                    "isDefault":models.is_empty(), "isSelectable":true
                });
                thinking::describe(&mut row, &entry.connection.base_url, name);
                models.push(row);
            }
        }
        Ok(models)
    }

    /// Resolve the exact saved model, or the first one when creating without a selection.
    pub(super) async fn select(&self, id: Option<&str>) -> Result<Selection, Error> {
        let wanted = id
            .map(Uuid::parse_str)
            .transpose()
            .map_err(|_| Error::Rejected)?;
        for entry in self.entries().await? {
            let selected = entry.names().find_map(|name| {
                let model_id = entry.model_id(name);
                wanted
                    .is_none_or(|id| id == model_id)
                    .then_some((model_id, name))
            });
            if let Some((model_id, name)) = selected {
                entry.connection.validate()?;
                if !entry.connection.valid_model(name) {
                    return Err(Error::Rejected);
                }
                let mut model = entry.connection.target(name);
                model.context_window = entry.window(name);
                return Ok(Selection {
                    id: model_id.to_string(),
                    model,
                    key: entry.connection.api_key.into(),
                });
            }
        }
        Err(Error::Rejected)
    }
}

impl Selection {
    pub(super) fn options(&self, mut options: StreamOptions) -> StreamOptions {
        options.api_key = Some(self.key.expose_secret().to_owned());
        options.max_retries = Some(0);
        options
    }
}

#[cfg(test)]
mod tests;
