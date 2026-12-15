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

mod api;

use super::{Error, PROVIDER, storage, thinking};
use api::Api;

const MAX_CONNECTIONS: usize = 64;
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
    Save {
        connection: Connection,
        #[serde(rename = "replaceId")]
        replace_id: Option<Uuid>,
    },
    Delete {
        id: Uuid,
    },
    Refresh {
        id: Uuid,
    },
    Test {
        connection: Connection,
    },
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Connection {
    #[serde(default)]
    api: Api,
    name: String,
    base_url: String,
    // Present only for manual connections, including single-model files from older hosts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    model: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    additional_models: Vec<String>,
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
        pinned
            .into_iter()
            .chain(self.connection.additional_models.iter().map(String::as_str))
            .chain(
                self.catalog
                    .models
                    .iter()
                    .map(String::as_str)
                    .filter(move |name| {
                        Some(*name) != pinned
                            && !self
                                .connection
                                .additional_models
                                .iter()
                                .any(|pin| pin == name)
                    }),
            )
    }

    // Keep invalid entries visible in settings for repair, but never offer them for inference.
    fn selectable_names(&self) -> impl Iterator<Item = &str> {
        let valid = self.connection.validate().is_ok();
        self.names()
            .filter(move |name| valid && self.connection.valid_model(name))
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
            "api":self.connection.api, "model":models.first(), "models":models,
            "manual":self.connection.model.is_some(), "additionalModels":self.connection.additional_models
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
        let mut seen = HashSet::new();
        if self.model.is_none() && !self.additional_models.is_empty()
            || self.additional_models.len() >= MAX_MODELS
            || self
                .model
                .iter()
                .chain(&self.additional_models)
                .any(|s| !self.valid_model(s) || !seen.insert(s))
            || matches!(self.api, Api::GoogleVertex)
                && (self.base_url.contains("{location}")
                    || self.api_key == "gcp-vertex-credentials"
                    || self.api_key.starts_with('<'))
            || !url.has_host()
            || !(url.scheme() == "https" || (url.scheme() == "http" && local))
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || !valid_field(&self.name, 128)
            || !valid_field(&self.base_url, 2048)
            || !valid_field(&self.api_key, 8192)
            || !self.api_key.is_ascii()
        {
            return Err(Error::Rejected);
        }
        Ok(())
    }

    fn valid_model(&self, name: &str) -> bool {
        // An endpoint may echo credentials, even in a successful response.
        valid_field(name, 512)
            && self.api.valid_model(name)
            && name != self.api_key
            && !(self.api_key.len() >= 8 && name.contains(&self.api_key))
    }

    fn target(&self, model: &str) -> Model {
        Model {
            // DeepSeek uses its own Chat Completions dialect even through a custom gateway.
            provider: if matches!(self.api, Api::Deepseek) {
                "deepseek"
            } else {
                PROVIDER
            }
            .into(),
            api: self.api.transport().into(),
            base_url: self.api.base(&self.base_url).to_owned(),
            // Messages requires max_tokens. Other APIs can use the server's default.
            max_tokens: if matches!(self.api, Api::AnthropicMessages) {
                4096
            } else {
                0
            },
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
            max_tokens: Some(16),
            timeout_ms: Some(15_000),
            ..StreamOptions::default()
        };
        let options = api::options(&model, self.api_key, options);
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

    fn check_target(
        entries: &[Entry],
        name: &str,
        expected: Option<Uuid>,
    ) -> Result<Option<usize>, Error> {
        let name = name.to_lowercase();
        if entries
            .iter()
            .any(|entry| Some(entry.id) != expected && entry.connection.name.to_lowercase() == name)
        {
            return Err(Error::Rejected);
        }
        match expected {
            Some(id) => entries
                .iter()
                .position(|entry| entry.id == id)
                .map(Some)
                .ok_or(Error::Rejected),
            None if entries.len() < MAX_CONNECTIONS => Ok(None),
            None => Err(Error::Rejected),
        }
    }

    /// Check the saved catalogs without contacting a provider.
    pub(super) async fn available(&self) -> Result<bool, Error> {
        Ok(self
            .entries()
            .await?
            .iter()
            .any(|entry| entry.selectable_names().next().is_some()))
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
            Action::Save {
                connection,
                replace_id,
            } => {
                Self::check_target(&self.entries().await?, &connection.name, replace_id)?;
                let catalog = if connection.model.is_some() {
                    connection.validate()?;
                    Catalog::default()
                } else {
                    connection.fetch_models().await?
                };
                self.update(move |entries| {
                    // Discovery runs outside the writer gate. Recheck under the gate so a
                    // concurrent save or a stale settings sheet cannot replace another key.
                    let index = Self::check_target(entries, &connection.name, replace_id)?;
                    let entry = Entry {
                        id: Uuid::new_v4(),
                        connection,
                        catalog,
                    };
                    if let Some(index) = index {
                        entries[index] = entry;
                    } else {
                        entries.push(entry);
                    }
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
            for name in entry.selectable_names() {
                let mut row = json!({
                    "provider":PROVIDER, "id":entry.model_id(name),
                    "label":format!("{} · {name}",entry.connection.name),
                    "contextWindowMaxTokens":entry.window(name),
                    "metadata":{"connectionId":entry.id, "connectionName":entry.connection.name, "remoteModelId":name},
                    "isDefault":models.is_empty(), "isSelectable":true
                });
                thinking::describe(&mut row, &entry.connection.target(name));
                models.push(row);
            }
        }
        Ok(models)
    }

    /// Resolve the exact saved model, or the first usable one when no ID was requested.
    pub(super) async fn select(&self, id: Option<&str>) -> Result<Selection, Error> {
        let wanted = id
            .map(Uuid::parse_str)
            .transpose()
            .map_err(|_| Error::Rejected)?;
        for entry in self.entries().await? {
            let selected = entry.selectable_names().find_map(|name| {
                let model_id = entry.model_id(name);
                wanted
                    .is_none_or(|id| id == model_id)
                    .then_some((model_id, name))
            });
            if let Some((model_id, name)) = selected {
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
    pub(super) fn options(&self, options: StreamOptions) -> StreamOptions {
        api::options(&self.model, self.key.expose_secret().to_owned(), options)
    }
}

#[cfg(test)]
mod tests;
