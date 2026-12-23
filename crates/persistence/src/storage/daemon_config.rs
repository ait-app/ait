//! Atomic JSON persistence for the independent daemon's mutable configuration.

use std::collections::{BTreeSet, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use domain::storage::daemon_config::{
    DaemonConfigReload, DaemonConfigStoreError, GitWorktreeSubcommand,
};
use model::storage::daemon_config::DaemonConfigStore;
use serde_json::{Map, Value};

const MAX_CONFIG_BYTES: u64 = 4 * 1024 * 1024;
const PATCH_FIELDS: &[&str] = &[
    "relay",
    "mcp",
    "browserTools",
    "providers",
    "metadataGeneration",
    "github",
    "autoArchiveAfterMerge",
    "gitWorktreeSubcommand",
    "enableTerminalAgentHooks",
    "backgroundAgentNotifications",
    "promptSuggestions",
    "appendSystemPrompt",
    "terminalProfiles",
    "agentProfiles",
    "pluginsEnabled",
    "plugins",
];

/// File-backed daemon configuration stored at the Paseo-compatible `config.json` path.
#[derive(Debug, Clone)]
pub struct FileDaemonConfigStore {
    path: PathBuf,
    default: Value,
    state: Arc<Mutex<Option<Value>>>,
}

impl FileDaemonConfigStore {
    /// Create a lazy store with the independent server's Paseo-shaped defaults.
    #[must_use]
    pub fn with_defaults(path: PathBuf) -> Self {
        Self::new(
            path,
            serde_json::json!({
                "relay":{"enabled":false},
                "mcp":{"enabled":true,"injectIntoAgents":true,"acceptPeers":false},
                "browserTools":{"enabled":false},
                "providers":{},
                "metadataGeneration":{"providers":[]},
                "autoArchiveAfterMerge":false,
                "gitWorktreeSubcommand":GitWorktreeSubcommand::default(),
                "enableTerminalAgentHooks":false,
                "appendSystemPrompt":"",
                "cors":{"allowedOrigins":[]},
                "trustedProxies":["loopback"],
                "git":{"maxProcessesPerSecond":64,"maxProcessConcurrency":8},
                "pluginsEnabled":false,
                "plugins":{}
            }),
        )
    }

    /// Create a lazy store. The file is initialized on the first operation.
    #[must_use]
    fn new(path: PathBuf, default: Value) -> Self {
        Self {
            path,
            default,
            state: Arc::new(Mutex::new(None)),
        }
    }

    fn lock(&self) -> Result<MutexGuard<'_, Option<Value>>, DaemonConfigStoreError> {
        self.state.lock().map_err(|_| DaemonConfigStoreError::Io)
    }

    /// Read the current program and prefix arguments for `provider` without cloning the
    /// entire configuration. An empty list selects the adapter's default launcher.
    ///
    /// # Errors
    /// Returns a storage error if the configuration is unavailable or the command is invalid.
    pub fn provider_launch_command(
        &self,
        provider: &str,
    ) -> Result<Vec<String>, DaemonConfigStoreError> {
        let mut state = self.lock()?;
        launch_command(&self.current(&mut state)?["providers"][provider])
    }

    fn current<'a>(
        &'a self,
        state: &'a mut Option<Value>,
    ) -> Result<&'a Value, DaemonConfigStoreError> {
        if state.is_none() {
            let value = match read(&self.path) {
                Ok(value) => value,
                Err(DaemonConfigStoreError::Io) if !self.path.exists() => {
                    write_atomic(&self.path, &self.default)?;
                    self.default.clone()
                }
                Err(error) => return Err(error),
            };
            *state = Some(value);
        }
        state.as_ref().ok_or(DaemonConfigStoreError::Io)
    }
}

impl DaemonConfigStore for FileDaemonConfigStore {
    fn get(&self) -> Result<Value, DaemonConfigStoreError> {
        let mut state = self.lock()?;
        self.current(&mut state).cloned()
    }

    fn patch(&self, patch: &Value) -> Result<Value, DaemonConfigStoreError> {
        let patch = patch.as_object().ok_or(DaemonConfigStoreError::Invalid)?;
        let mut state = self.lock()?;
        let mut next = self.current(&mut state)?.clone();
        let next_object = next
            .as_object_mut()
            .ok_or(DaemonConfigStoreError::Invalid)?;
        for field in PATCH_FIELDS {
            if let Some(value) = patch.get(*field) {
                if matches!(
                    *field,
                    "relay" | "mcp" | "browserTools" | "providers" | "metadataGeneration"
                ) {
                    merge_field(next_object, field, value)?;
                } else {
                    next_object.insert((*field).to_owned(), value.clone());
                }
            }
        }
        remove_providers(next_object, patch.get("removeProviders"))?;
        write_atomic(&self.path, &next)?;
        *state = Some(next.clone());
        Ok(next)
    }

    fn reload(&self) -> Result<DaemonConfigReload, DaemonConfigStoreError> {
        let mut state = self.lock()?;
        let next = read(&self.path)?;
        let current = self.current(&mut state)?;
        let mut changed = Vec::new();
        diff_paths(current, &next, "", &mut changed);
        let mut applied = BTreeSet::new();
        let mut restart = BTreeSet::new();
        for path in changed {
            if let Some(mapped) = reloadable_path(&path) {
                applied.insert(mapped);
            } else {
                restart.insert(path);
            }
        }
        *state = Some(next.clone());
        Ok(DaemonConfigReload {
            config: next,
            applied_paths: applied.into_iter().collect(),
            restart_required_paths: restart.into_iter().collect(),
            override_controlled_paths: Vec::new(),
        })
    }
}

fn read(path: &Path) -> Result<Value, DaemonConfigStoreError> {
    reject_symlink(path)?;
    let metadata = path.metadata().map_err(|_| DaemonConfigStoreError::Io)?;
    if !metadata.is_file() || metadata.len() > MAX_CONFIG_BYTES {
        return Err(DaemonConfigStoreError::Invalid);
    }
    let bytes = crate::File::new(path)
        .read_limited(MAX_CONFIG_BYTES)
        .map_err(|error| match error {
            crate::Error::TooLarge => DaemonConfigStoreError::Invalid,
            crate::Error::Io(_) => DaemonConfigStoreError::Io,
        })?;
    let value: Value =
        serde_json::from_slice(&bytes).map_err(|_| DaemonConfigStoreError::Invalid)?;
    if !value.is_object() {
        return Err(DaemonConfigStoreError::Invalid);
    }
    validate_config(&value)?;
    Ok(value)
}

fn write_atomic(path: &Path, value: &Value) -> Result<(), DaemonConfigStoreError> {
    validate_config(value)?;
    reject_symlink(path)?;
    let mut bytes =
        serde_json::to_vec_pretty(value).map_err(|_| DaemonConfigStoreError::Invalid)?;
    bytes.push(b'\n');
    // The read path rejects a larger document, so a write beyond the limit is refused
    // instead of leaving a configuration file that can no longer be loaded.
    if u64::try_from(bytes.len()).map_or(true, |length| length > MAX_CONFIG_BYTES) {
        return Err(DaemonConfigStoreError::Invalid);
    }
    crate::File::new(path)
        .write(&bytes)
        .map_err(|_| DaemonConfigStoreError::Io)
}

// Accept a host program name or an absolute path. Relative paths would run a different
// executable in each workspace, including during automatic model discovery.
fn launch_command(provider: &Value) -> Result<Vec<String>, DaemonConfigStoreError> {
    let Some(value) = provider.get("launchCommand") else {
        return Ok(Vec::new());
    };
    let text = value.as_str().ok_or(DaemonConfigStoreError::Invalid)?;
    if text.len() > 4096 || text.contains(['\0', '\r', '\n']) {
        return Err(DaemonConfigStoreError::Invalid);
    }
    if text.trim().is_empty() {
        return Ok(Vec::new());
    }
    let words = shell_words::split(text).map_err(|_| DaemonConfigStoreError::Invalid)?;
    let program = words.first().ok_or(DaemonConfigStoreError::Invalid)?;
    let path = Path::new(program);
    if program.trim().is_empty()
        || (!path.is_absolute() && path.file_name() != Some(path.as_os_str()))
    {
        return Err(DaemonConfigStoreError::Invalid);
    }
    Ok(words)
}

fn validate_config(value: &Value) -> Result<(), DaemonConfigStoreError> {
    let config = value.as_object().ok_or(DaemonConfigStoreError::Invalid)?;
    let mcp = object_field(config, "mcp")?;
    boolean_field(mcp, "injectIntoAgents", true)?;
    boolean_field(mcp, "enabled", false)?;
    boolean_field(mcp, "acceptPeers", false)?;
    let browser = object_field(config, "browserTools")?;
    boolean_field(browser, "enabled", true)?;
    let providers = object_field(config, "providers")?;
    if providers.iter().any(|(id, provider)| {
        id.is_empty()
            || !provider.is_object()
            || launch_command(provider).is_err()
            || provider
                .get("promptSuggestions")
                .is_some_and(|value| !value.is_boolean())
            || invalid_presets(provider)
    }) {
        return Err(DaemonConfigStoreError::Invalid);
    }
    let metadata = object_field(config, "metadataGeneration")?;
    let candidates = metadata
        .get("providers")
        .and_then(Value::as_array)
        .ok_or(DaemonConfigStoreError::Invalid)?;
    if candidates.iter().any(|candidate| {
        candidate
            .as_object()
            .and_then(|candidate| candidate.get("provider"))
            .and_then(Value::as_str)
            .is_none_or(str::is_empty)
    }) {
        return Err(DaemonConfigStoreError::Invalid);
    }
    if let Some(github) = config.get("github") {
        let options = github.as_object().ok_or(DaemonConfigStoreError::Invalid)?;
        for (key, val) in options {
            let valid = match key.as_str() {
                "prFollow" => matches!(val.as_str(), Some("off" | "notify" | "autofix")),
                "maxAttempts" => val.as_u64().is_some_and(|n| (1..=10).contains(&n)),
                "templates" => val.as_object().is_some_and(|map| {
                    map.len() <= 10
                        && map
                            .values()
                            .all(|v| v.as_str().is_some_and(|s| s.len() <= 32_768))
                }),
                _ => false,
            };
            if !valid {
                return Err(DaemonConfigStoreError::Invalid);
            }
        }
    }
    boolean_field(config, "autoArchiveAfterMerge", true)?;
    GitWorktreeSubcommand::from_config(value)?;
    boolean_field(config, "enableTerminalAgentHooks", true)?;
    // Absent in files written before these settings existed; absent means on.
    boolean_field(config, "backgroundAgentNotifications", false)?;
    boolean_field(config, "promptSuggestions", false)?;
    if !config
        .get("appendSystemPrompt")
        .is_some_and(Value::is_string)
    {
        return Err(DaemonConfigStoreError::Invalid);
    }
    if let Some(relay) = config.get("relay") {
        boolean_field(
            relay.as_object().ok_or(DaemonConfigStoreError::Invalid)?,
            "enabled",
            true,
        )?;
    }
    if let Some(git) = config.get("git") {
        let git = git.as_object().ok_or(DaemonConfigStoreError::Invalid)?;
        positive_integer_field(git, "maxProcessesPerSecond")?;
        positive_integer_field(git, "maxProcessConcurrency")?;
    }
    if config
        .get("catalogRefreshTimeoutMs")
        .is_some_and(|value| value.as_u64().is_none_or(|value| value == 0))
    {
        return Err(DaemonConfigStoreError::Invalid);
    }
    Ok(())
}

/// Whether one provider entry carries Ait-managed presets the domain record rejects.
///
/// The storage layer owns durability, so it enforces the same bounds the editor does rather
/// than trusting every caller to validate first.
fn invalid_presets(provider: &Value) -> bool {
    provider.get("modelPresets").is_some_and(|presets| {
        let Ok(presets) =
            serde_json::from_value::<Vec<domain::preset::ProviderPreset>>(presets.clone())
        else {
            return true;
        };
        domain::preset::validate_presets(&presets).is_err()
    })
}

fn object_field<'a>(
    object: &'a Map<String, Value>,
    field: &str,
) -> Result<&'a Map<String, Value>, DaemonConfigStoreError> {
    object
        .get(field)
        .and_then(Value::as_object)
        .ok_or(DaemonConfigStoreError::Invalid)
}

fn boolean_field(
    object: &Map<String, Value>,
    field: &str,
    required: bool,
) -> Result<(), DaemonConfigStoreError> {
    match object.get(field) {
        Some(Value::Bool(_)) => Ok(()),
        None if !required => Ok(()),
        _ => Err(DaemonConfigStoreError::Invalid),
    }
}

fn positive_integer_field(
    object: &Map<String, Value>,
    field: &str,
) -> Result<(), DaemonConfigStoreError> {
    if object
        .get(field)
        .and_then(Value::as_u64)
        .is_some_and(|value| value > 0)
    {
        Ok(())
    } else {
        Err(DaemonConfigStoreError::Invalid)
    }
}

fn reject_symlink(path: &Path) -> Result<(), DaemonConfigStoreError> {
    match path.symlink_metadata() {
        Ok(metadata) if metadata.file_type().is_symlink() => Err(DaemonConfigStoreError::Io),
        Ok(_) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err(DaemonConfigStoreError::Io),
    }
}

fn merge_field(
    config: &mut Map<String, Value>,
    field: &str,
    patch: &Value,
) -> Result<(), DaemonConfigStoreError> {
    let patch = patch.as_object().ok_or(DaemonConfigStoreError::Invalid)?;
    let current = config
        .entry(field.to_owned())
        .or_insert_with(|| Value::Object(Map::new()));
    deep_merge(current, patch)
}

fn deep_merge(
    target: &mut Value,
    patch: &Map<String, Value>,
) -> Result<(), DaemonConfigStoreError> {
    let target = target
        .as_object_mut()
        .ok_or(DaemonConfigStoreError::Invalid)?;
    for (key, value) in patch {
        if let (Some(current), Some(nested)) = (target.get_mut(key), value.as_object())
            && current.is_object()
        {
            deep_merge(current, nested)?;
        } else {
            target.insert(key.clone(), value.clone());
        }
    }
    Ok(())
}

fn remove_providers(
    config: &mut Map<String, Value>,
    remove: Option<&Value>,
) -> Result<(), DaemonConfigStoreError> {
    let Some(remove) = remove else {
        return Ok(());
    };
    let remove: HashSet<&str> = remove
        .as_array()
        .ok_or(DaemonConfigStoreError::Invalid)?
        .iter()
        .map(Value::as_str)
        .collect::<Option<_>>()
        .ok_or(DaemonConfigStoreError::Invalid)?;
    if let Some(providers) = config.get_mut("providers").and_then(Value::as_object_mut) {
        providers.retain(|provider, _| !remove.contains(provider.as_str()));
    }
    if let Some(providers) = config
        .get_mut("metadataGeneration")
        .and_then(Value::as_object_mut)
        .and_then(|metadata| metadata.get_mut("providers"))
        .and_then(Value::as_array_mut)
    {
        providers.retain(|entry| {
            entry
                .get("provider")
                .and_then(Value::as_str)
                .is_none_or(|provider| !remove.contains(provider))
        });
    }
    Ok(())
}

fn diff_paths(previous: &Value, next: &Value, prefix: &str, changed: &mut Vec<String>) {
    if previous == next {
        return;
    }
    let (Some(previous), Some(next)) = (previous.as_object(), next.as_object()) else {
        if !prefix.is_empty() {
            changed.push(prefix.to_owned());
        }
        return;
    };
    let keys: BTreeSet<&str> = previous
        .keys()
        .chain(next.keys())
        .map(String::as_str)
        .collect();
    for key in keys {
        let path = if prefix.is_empty() {
            key.to_owned()
        } else {
            format!("{prefix}.{key}")
        };
        match (previous.get(key), next.get(key)) {
            (Some(left), Some(right)) => diff_paths(left, right, &path, changed),
            _ => changed.push(path),
        }
    }
}

fn reloadable_path(path: &str) -> Option<String> {
    let (root, suffix) = path.split_once('.').unwrap_or((path, ""));
    let owner = match root {
        "relay"
        | "mcp"
        | "browserTools"
        | "hostnames"
        | "cors"
        | "trustedProxies"
        | "git"
        | "github"
        | "autoArchiveAfterMerge"
        | "gitWorktreeSubcommand"
        | "enableTerminalAgentHooks"
        | "backgroundAgentNotifications"
        | "promptSuggestions"
        | "appendSystemPrompt"
        | "terminalProfiles"
        | "agentProfiles" => {
            format!("daemon.{path}")
        }
        "app" => format!("app.{suffix}"),
        "providers" | "catalogRefreshTimeoutMs" | "metadataGeneration" | "skills" => {
            format!("agents.{path}")
        }
        "pluginsEnabled" => "pluginsEnabled".to_owned(),
        _ => return None,
    };
    Some(owner)
}

#[cfg(test)]
mod tests;
