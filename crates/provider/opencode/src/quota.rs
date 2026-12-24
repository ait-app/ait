//! Read `OpenCode Go` subscription usage from the native `OpenCode` authentication context.

use std::path::{Path, PathBuf};
use std::time::Duration;

use chrono::{DateTime, SecondsFormat, Utc};
use secrecy::{ExposeSecret, SecretString};
use serde_json::{Value, json};
use tokio::io::AsyncReadExt;

use super::{PROVIDER, client::OpenCodeClient, launcher};
use provider_core::ports::account_usage::{PreparedUsage, UsageIdentity};
use provider_core::ports::agent_session::AgentSessionError;
use provider_native::metadata_process::Process;

const DEFAULT_USAGE_ENDPOINT: &str = "https://opencode.ai/zen/go/v1/usage";
const AUTH_EXPORT_TIMEOUT: Duration = Duration::from_secs(10);
const HTTP_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_AUTH_EXPORT_BYTES: u64 = 256 * 1024;
const MAX_AUTH_FILE_BYTES: u64 = 64 * 1024;
const MAX_RESPONSE_BYTES: usize = 64 * 1024;
const MAX_TOKEN_LEN: usize = 4096;
const MAX_LABEL_LEN: usize = 128;
const MAX_RETRY_AFTER_SECS: i64 = 86_400;

#[derive(Clone)]
struct ResolvedCredential {
    token: SecretString,
    account_label: Option<String>,
    expired_at: Option<String>,
}

impl ResolvedCredential {
    fn identity(&self) -> UsageIdentity {
        let secret = self.token.expose_secret().as_bytes();
        let mut material = Vec::with_capacity(secret.len() + 8);
        material.extend_from_slice(secret);
        material.push(0);
        material.push(u8::from(self.expired_at.is_some()));
        UsageIdentity::from_native(PROVIDER, &material)
    }
}

/// Cheap local credential fingerprint without spawning processes or reading remote state.
///
/// Returns `Some` only when explicit environment API keys determine the active account;
/// CLI-managed credentials return `None` so `prepare` performs one authoritative inspection.
pub(super) fn login_key(client: &OpenCodeClient) -> Option<UsageIdentity> {
    credential_from_env(client).map(|cred| cred.identity())
}

/// Whether an `OpenCode Go` usage window applies to a session running `model`.
///
/// Only confirmed `opencode-go/...` models are backed by the Go rolling, weekly and monthly pools;
/// unknown or third-party models return `false` so unrelated rate limits never borrow Go resets.
pub(super) fn is_go_plan_window(model: Option<&str>, window: &Value) -> bool {
    model.is_some_and(|id| id.starts_with("opencode-go/"))
        && matches!(
            window["id"].as_str(),
            Some("rolling" | "weekly" | "monthly")
        )
}

/// Prepare a lazy `OpenCode Go` usage read bound to the current `OpenCode` credential context.
///
/// Only queries the fixed official HTTPS endpoint and never follows redirects.
///
/// # Errors
///
/// Returns [`AgentSessionError::Unavailable`] when no `OpenCode` credential is configured, or
/// [`AgentSessionError::Failed`] when reading native `OpenCode` 2.x credentials fails.
pub(super) async fn prepare<'a>(
    client: &'a OpenCodeClient,
    cwd: Option<&str>,
) -> Result<PreparedUsage<'a>, AgentSessionError> {
    let credential = resolve_credential(client, cwd).await?;
    let identity = Some(credential.identity());
    let (endpoint, https_only) = usage_endpoint(client);
    Ok(PreparedUsage {
        identity,
        report: Box::pin(async move {
            if let Some(expires_at) = credential.expired_at {
                return Ok(expired_report(
                    credential.account_label.as_deref(),
                    &expires_at,
                ));
            }
            fetch_from(
                &credential.token,
                credential.account_label.as_deref(),
                &endpoint,
                HTTP_TIMEOUT,
                https_only,
            )
            .await
        }),
    })
}

fn usage_endpoint(client: &OpenCodeClient) -> (String, bool) {
    #[cfg(test)]
    if let Some(endpoint) = &client.usage_endpoint {
        return (endpoint.clone(), false);
    }
    let _ = client;
    (DEFAULT_USAGE_ENDPOINT.to_owned(), true)
}

async fn resolve_credential(
    client: &OpenCodeClient,
    cwd: Option<&str>,
) -> Result<ResolvedCredential, AgentSessionError> {
    if let Some(cred) = credential_from_env(client) {
        return Ok(cred);
    }
    let resolved_cwd = match cwd {
        Some(dir) if Path::new(dir).is_dir() => dir.to_owned(),
        Some(_) => return Err(AgentSessionError::Rejected),
        None => std::env::current_dir()
            .map_err(|_| AgentSessionError::Unavailable)?
            .to_string_lossy()
            .into_owned(),
    };
    let version = launcher::version(client, &resolved_cwd).await?;
    // Removed with OpenCode 1.x support in 0.4.0 (docs/plans/README.md, compatibility cleanup).
    if version.starts_with("1.") {
        // Re-verify the live binary before trusting legacy `auth.json`, so an in-place upgrade
        // from 1.x to 2.x immediately switches to `opencode auth export` on the next refresh.
        let confirmed = launcher::refresh_version(client, &resolved_cwd).await?;
        if confirmed.starts_with("1.") {
            return credential_from_auth_file(client)
                .await
                .ok_or(AgentSessionError::Unavailable);
        }
    }
    // OpenCode 2.x owns credentials via `opencode auth export`. Never fall back to a
    // potentially stale legacy `auth.json` when export fails or returns no active entry.
    credential_from_auth_export(client, &resolved_cwd).await
}

fn env_var(client: &OpenCodeClient, key: &str) -> Option<String> {
    if let Some(value) = client.environment.get(key) {
        let trimmed = value.trim();
        return (!trimmed.is_empty()).then(|| trimmed.to_owned());
    }
    std::env::var(key)
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

fn credential_from_env(client: &OpenCodeClient) -> Option<ResolvedCredential> {
    for key in ["OPENCODE_GO_API_KEY", "OPENCODE_API_KEY"] {
        if let Some(secret) = env_var(client, key).and_then(|raw| sanitize_token(&raw)) {
            return Some(ResolvedCredential {
                token: SecretString::from(secret),
                account_label: None,
                expired_at: None,
            });
        }
    }
    None
}

async fn credential_from_auth_export(
    client: &OpenCodeClient,
    cwd: &str,
) -> Result<ResolvedCredential, AgentSessionError> {
    let mut command = tokio::process::Command::new(&client.program);
    command
        .args(["auth", "export"])
        .envs(&client.environment)
        .current_dir(cwd);
    let process = Process::spawn(&mut command).map_err(|_| AgentSessionError::Failed)?;
    let output = tokio::time::timeout(AUTH_EXPORT_TIMEOUT, process.output(MAX_AUTH_EXPORT_BYTES))
        .await
        .map_err(|_| AgentSessionError::Failed)??;
    let raw = SecretString::from(output);
    parse_auth_export(raw.expose_secret(), Utc::now())
}

fn parse_auth_export(
    raw: &str,
    now: DateTime<Utc>,
) -> Result<ResolvedCredential, AgentSessionError> {
    let entries: Value = serde_json::from_str(raw).map_err(|_| AgentSessionError::Failed)?;
    let items = entries.as_array().ok_or(AgentSessionError::Failed)?;
    for target in ["opencode-go", "opencode"] {
        for item in items {
            if item["integrationID"].as_str() != Some(target) {
                continue;
            }
            if item["active"].as_bool() == Some(false) {
                continue;
            }
            if let Some(cred) = extract_credential_value(&item["value"], now) {
                return Ok(cred);
            }
        }
    }
    Err(AgentSessionError::Unavailable)
}

async fn credential_from_auth_file(client: &OpenCodeClient) -> Option<ResolvedCredential> {
    let path = auth_file_path(client)?;
    let metadata = tokio::fs::metadata(&path).await.ok()?;
    if !metadata.is_file() || metadata.len() > MAX_AUTH_FILE_BYTES {
        return None;
    }
    let file = tokio::fs::File::open(&path).await.ok()?;
    let mut bytes = Vec::new();
    file.take(MAX_AUTH_FILE_BYTES + 1)
        .read_to_end(&mut bytes)
        .await
        .ok()?;
    if bytes.len() as u64 > MAX_AUTH_FILE_BYTES {
        return None;
    }
    parse_auth_file(&bytes, Utc::now())
}

fn auth_file_path(client: &OpenCodeClient) -> Option<PathBuf> {
    if let Some(xdg_data) = env_var(client, "XDG_DATA_HOME") {
        let path = PathBuf::from(xdg_data);
        if path.is_absolute() {
            return Some(path.join("opencode/auth.json"));
        }
    }
    let home = PathBuf::from(env_var(client, "HOME")?);
    home.is_absolute()
        .then(|| home.join(".local/share/opencode/auth.json"))
}

fn parse_auth_file(bytes: &[u8], now: DateTime<Utc>) -> Option<ResolvedCredential> {
    let root: Value = serde_json::from_slice(bytes).ok()?;
    let object = root.as_object()?;
    for target in ["opencode-go", "opencode"] {
        if let Some(entry) = object.get(target)
            && let Some(cred) = extract_credential_value(entry, now)
        {
            return Some(cred);
        }
    }
    None
}

fn extract_credential_value(value: &Value, now: DateTime<Utc>) -> Option<ResolvedCredential> {
    let object = value.as_object()?;
    let kind = object.get("type").and_then(Value::as_str);
    let token = match kind {
        Some("oauth") => token_field(object.get("access")),
        Some("api") => token_field(object.get("key")),
        _ => token_field(object.get("access")).or_else(|| token_field(object.get("key"))),
    }?;
    let account_label = object
        .get("metadata")
        .and_then(|meta| meta.get("email"))
        .and_then(Value::as_str)
        .and_then(sanitize_label);
    let expired_at = object
        .get("expires")
        .and_then(Value::as_i64)
        .filter(|ms| *ms > 0)
        .and_then(DateTime::<Utc>::from_timestamp_millis)
        .filter(|expires| *expires <= now)
        .map(|expires| expires.to_rfc3339_opts(SecondsFormat::AutoSi, true));
    Some(ResolvedCredential {
        token: SecretString::from(token),
        account_label,
        expired_at,
    })
}

fn token_field(value: Option<&Value>) -> Option<String> {
    value.and_then(Value::as_str).and_then(sanitize_token)
}

fn sanitize_token(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    (!trimmed.is_empty()
        && trimmed.len() <= MAX_TOKEN_LEN
        && !trimmed.chars().any(char::is_control))
    .then(|| trimmed.to_owned())
}

fn sanitize_label(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    (!trimmed.is_empty()
        && trimmed.len() <= MAX_LABEL_LEN
        && !trimmed.chars().any(char::is_control))
    .then(|| trimmed.to_owned())
}

async fn fetch_from(
    token: &SecretString,
    account_label: Option<&str>,
    endpoint: &str,
    timeout: Duration,
    https_only: bool,
) -> Result<Value, AgentSessionError> {
    let http = reqwest::Client::builder()
        .https_only(https_only)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(timeout)
        .build()
        .map_err(|_| AgentSessionError::Failed)?;
    let response = http
        .get(endpoint)
        .bearer_auth(token.expose_secret())
        .send()
        .await
        .map_err(|_| AgentSessionError::Failed)?;
    let status = response.status().as_u16();
    if status == 404 {
        return Err(AgentSessionError::Unavailable);
    }
    if matches!(status, 401 | 403) {
        return Ok(rejected_report(account_label, status));
    }
    if status == 429 {
        let retry_at = retry_after_timestamp(response.headers(), Utc::now());
        return Ok(rate_limited_report(account_label, retry_at.as_deref()));
    }
    if !response.status().is_success() {
        return Err(AgentSessionError::Failed);
    }
    let mut response = response;
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| AgentSessionError::Failed)?
    {
        if bytes.len().saturating_add(chunk.len()) > MAX_RESPONSE_BYTES {
            return Err(AgentSessionError::Failed);
        }
        bytes.extend_from_slice(&chunk);
    }
    let native: Value = serde_json::from_slice(&bytes).map_err(|_| AgentSessionError::Failed)?;
    project(&native, account_label)
}

fn retry_after_timestamp(
    headers: &reqwest::header::HeaderMap,
    now: DateTime<Utc>,
) -> Option<String> {
    let raw = headers
        .get(reqwest::header::RETRY_AFTER)?
        .to_str()
        .ok()?
        .trim();
    let max_at = now + chrono::TimeDelta::seconds(MAX_RETRY_AFTER_SECS);
    if let Ok(seconds) = raw.parse::<u64>() {
        let clamped = i64::try_from(seconds).unwrap_or(MAX_RETRY_AFTER_SECS);
        let at = now + chrono::TimeDelta::seconds(clamped.min(MAX_RETRY_AFTER_SECS));
        return Some(at.to_rfc3339_opts(SecondsFormat::AutoSi, true));
    }
    let parsed = DateTime::parse_from_rfc2822(raw).ok()?.with_timezone(&Utc);
    if parsed <= now {
        return None;
    }
    Some(
        parsed
            .min(max_at)
            .to_rfc3339_opts(SecondsFormat::AutoSi, true),
    )
}

fn project(native: &Value, account_label: Option<&str>) -> Result<Value, AgentSessionError> {
    let usage = native
        .get("usage")
        .and_then(Value::as_object)
        .ok_or(AgentSessionError::Failed)?;
    let mut windows = Vec::with_capacity(3);
    for (key, id, label, short) in [
        ("rolling", "rolling", "Rolling", "5h"),
        ("weekly", "weekly", "Weekly", "wk"),
        ("monthly", "monthly", "Monthly", "mo"),
    ] {
        let Some(window) = usage.get(key).and_then(Value::as_object) else {
            continue;
        };
        let Some(percent_val) = window.get("percent") else {
            continue;
        };
        if percent_val.is_null() {
            continue;
        }
        let used = percent_val
            .as_f64()
            .filter(|n| n.is_finite() && (0.0..=100.0).contains(n))
            .ok_or(AgentSessionError::Failed)?;
        let remaining = (100.0 - used).clamp(0.0, 100.0);
        let reset = window
            .get("resetsAt")
            .and_then(Value::as_str)
            .and_then(|raw| DateTime::parse_from_rfc3339(raw).ok())
            .map(|at| {
                at.with_timezone(&Utc)
                    .to_rfc3339_opts(SecondsFormat::AutoSi, true)
            });
        let tone = if used > 90.0 {
            "danger"
        } else if used >= 70.0 {
            "warning"
        } else {
            "ok"
        };
        windows.push(json!({
            "id": id,
            "label": label,
            "shortLabel": short,
            "summary": windows.is_empty(),
            "usedPct": used,
            "remainingPct": remaining,
            "resetsAt": reset,
            "tone": tone,
        }));
    }
    if windows.is_empty() {
        return Err(AgentSessionError::Failed);
    }
    let mut report = base_report("available", account_label);
    report["windows"] = json!(windows);
    report["balances"] = json!([]);
    report["details"] = json!([]);
    report["error"] = Value::Null;
    report["nextRefreshAt"] = Value::Null;
    Ok(report)
}

fn base_report(status: &str, account_label: Option<&str>) -> Value {
    let mut report = json!({
        "providerId": PROVIDER,
        "displayName": "OpenCode",
        "status": status,
        "planLabel": "Go",
        "windows": [],
        "sourceLabel": "OpenCode Go",
        "fetchedAt": Utc::now().to_rfc3339(),
    });
    if let Some(label) = account_label {
        report["accountLabel"] = json!(label);
    }
    report
}

fn rejected_report(account_label: Option<&str>, status: u16) -> Value {
    let mut report = base_report("error", account_label);
    report["error"] = json!(
        "OpenCode Go rejected the stored credentials. Run `opencode auth login` and refresh."
    );
    report["problem"] = json!({
        "kind": "rejected",
        "status": status,
        "refreshedBy": "opencode auth login",
    });
    report
}

fn expired_report(account_label: Option<&str>, expires_at: &str) -> Value {
    let mut report = base_report("error", account_label);
    report["error"] =
        json!("OpenCode Go authentication expired. Run `opencode auth login` and refresh.");
    report["problem"] = json!({
        "kind": "expired",
        "expiresAt": expires_at,
        "refreshedBy": "opencode auth login",
    });
    report
}

fn rate_limited_report(account_label: Option<&str>, next_refresh_at: Option<&str>) -> Value {
    let mut report = base_report("error", account_label);
    report["error"] = json!("OpenCode Go usage request was rate limited.");
    report["nextRefreshAt"] = json!(next_refresh_at);
    report
}

#[cfg(test)]
mod tests;
