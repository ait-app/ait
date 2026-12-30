//! Native account quota queries, separate from a conversation's cumulative token usage.

use std::collections::BTreeSet;
use std::ffi::OsStr;
use std::path::Path;

use serde_json::{Value, json};

use super::{AntigravityClient, PROVIDER, acp::version, transport};
use provider_core::ports::account_usage::{PreparedUsage, UsageIdentity};
use provider_core::ports::agent_session::AgentSessionError;
use tokio::io::AsyncReadExt;

/// First AGY release with the `agy usage` subcommand.
const USAGE_COMMAND_VERSION: (u64, u64, u64) = (1, 5, 22);

const NO_WINDOWS: &str = "Antigravity CLI did not report quota windows for this account.";
const OUTDATED_CLI: &str = "This Antigravity CLI (agy) cannot report quota without a sign-in prompt. \
     Upgrade agy to 1.5.22 or newer.";

/// Read the bounded native OAuth state of the client's launch `HOME`.
async fn token_file(client: &AntigravityClient) -> Option<Vec<u8>> {
    let home = client
        .environment
        .variable("HOME")
        .or_else(|| client.environment.variable("USERPROFILE"))?;
    let path = Path::new(&home).join(".gemini/antigravity-cli/antigravity-oauth-token");
    let file = tokio::fs::File::open(path).await.ok()?;
    let mut bytes = Vec::new();
    file.take(64 * 1024 + 1)
        .read_to_end(&mut bytes)
        .await
        .ok()?;
    (bytes.len() <= 64 * 1024).then_some(bytes)
}

/// Fingerprint native account identity without exporting credentials or relying on a workspace name.
pub(super) async fn identity(client: &AntigravityClient) -> Option<UsageIdentity> {
    let value: Value = serde_json::from_slice(&token_file(client).await?).ok()?;
    account_identity(&value)
}

/// Fingerprint the signed-in token file itself, which AGY rewrites on every login change.
///
/// Returns nothing without a signed-in account, so unknown logins never reuse a snapshot.
pub(super) async fn login_key(client: &AntigravityClient) -> Option<UsageIdentity> {
    let bytes = token_file(client).await?;
    account_identity(&serde_json::from_slice(&bytes).ok()?)?;
    Some(UsageIdentity::from_native(
        PROVIDER,
        &[b"login\0".as_slice(), &bytes].concat(),
    ))
}

fn account_identity(value: &Value) -> Option<UsageIdentity> {
    let email = value["id_token_email"]
        .as_str()
        .filter(|email| !email.is_empty() && email.len() <= 512)?;
    let method = value["auth_method"]
        .as_str()
        .filter(|method| !method.is_empty() && method.len() <= 128)?;
    if !value["token"].is_object() {
        return None;
    }
    let material = serde_json::to_vec(&(method, email)).ok()?;
    Some(UsageIdentity::from_native(PROVIDER, &material))
}

/// Bind a lazy quota read to the same native account and effective launch environment.
pub(super) async fn prepare<'a>(client: &'a AntigravityClient, cwd: &str) -> PreparedUsage<'a> {
    let prepared_identity = identity(client).await;
    let expected = prepared_identity.clone();
    let cwd = cwd.to_owned();
    PreparedUsage {
        identity: prepared_identity,
        report: Box::pin(async move {
            let report = read(client, Path::new(&cwd)).await?;
            if identity(client).await != expected {
                return Err(AgentSessionError::Failed);
            }
            Ok(report)
        }),
    }
}

/// Read quotas with the client's native launch environment and the supplied working directory.
///
/// Returns only quota display fields; a CLI older than [`USAGE_COMMAND_VERSION`] reports no
/// quota. Spawn, timeout, native failure and malformed output errors use `AgentSessionError`;
/// no credentials or raw native diagnostics leave this adapter.
pub(super) async fn read(
    client: &AntigravityClient,
    cwd: &Path,
) -> Result<Value, AgentSessionError> {
    // A background refresh must never open a browser. `agy usage` exits with an error when the
    // saved login cannot be used. Print mode (`--print /usage`) starts interactive OAuth
    // instead, even when its token refresh only timed out. A release without the subcommand is
    // not asked: what it does with these arguments is unverified.
    if version::probe(client, cwd)
        .await
        .predates(USAGE_COMMAND_VERSION)
    {
        return Ok(report(&[], &[], OUTDATED_CLI));
    }
    // The subcommand returns quota JSON with zero turns and no conversation.
    let bytes = transport::query(
        client,
        cwd,
        &["usage", "--output-format", "json"].map(OsStr::new),
    )
    .await?;
    let report = serde_json::from_slice(&bytes)
        .map_err(|_| AgentSessionError::Failed)
        .and_then(|response| project(&response));
    if report.is_err() {
        tracing::warn!("AGY usage output did not match the native command structure");
    }
    report
}

fn project(response: &Value) -> Result<Value, AgentSessionError> {
    if response["status"] != "SUCCESS"
        || response["command"]["name"] != "usage"
        || response["num_turns"].as_u64() != Some(0)
    {
        return Err(AgentSessionError::Failed);
    }
    let groups = response["command"]["data"]["groups"]
        .as_array()
        .filter(|groups| groups.len() <= 64)
        .ok_or(AgentSessionError::Failed)?;
    let mut ids = BTreeSet::new();
    let mut windows = Vec::new();
    let mut pools = Vec::new();
    for group in groups {
        let name = text(&group["name"])?;
        let buckets = group["buckets"]
            .as_array()
            .filter(|buckets| buckets.len() <= 512 - windows.len())
            .ok_or(AgentSessionError::Failed)?;
        let mut window_ids = Vec::new();
        for bucket in buckets {
            let id = text(&bucket["id"])?;
            if !ids.insert(id) {
                return Err(AgentSessionError::Failed);
            }
            let projected = window(name, id, bucket)?;
            window_ids.push(id);
            windows.push(projected);
        }
        pools.push(json!({"id":name,"label":name,"modelIds":[],
            "mappingSource":null,"windowIds":window_ids}));
    }
    Ok(report(&windows, &pools, NO_WINDOWS))
}

/// Quota report of `windows` grouped into `pools`; without windows, `missing` says why.
fn report(windows: &[Value], pools: &[Value], missing: &str) -> Value {
    let empty = windows.is_empty();
    let mut report = json!({
        "providerId":PROVIDER,"displayName":"Antigravity",
        "status":if empty {"unavailable"} else {"available"},
        "planLabel":null,"windows":windows,"pools":pools,"balances":[],"details":[],"error":null,
        "sourceLabel":"Antigravity CLI /usage",
        "fetchedAt":chrono::Utc::now().to_rfc3339(),"nextRefreshAt":null
    });
    if empty {
        report["problem"] = json!({"kind":"no_quota","detail":missing});
    }
    report
}

fn window(group: &str, id: &str, bucket: &Value) -> Result<Value, AgentSessionError> {
    let period = text(&bucket["window"])?;
    // Protobuf JSON omits zero values, so an exhausted bucket has no remaining fraction.
    // A bucket used beyond its allowance reports a fraction outside `0..=1`. It reads as the
    // nearest bound: rejecting it would hide every other window of the report.
    let remaining = bucket
        .get("remaining_fraction")
        .map_or(Some(0.0), Value::as_f64)
        .ok_or(AgentSessionError::Failed)?
        .clamp(0.0, 1.0)
        * 100.0;
    let reset = if bucket["reset_time"].is_null() {
        None
    } else {
        let reset = text(&bucket["reset_time"])?;
        let at =
            chrono::DateTime::parse_from_rfc3339(reset).map_err(|_| AgentSessionError::Failed)?;
        // An unset protobuf timestamp (the Unix epoch) means the window has no pending reset.
        (at.timestamp() > 0).then_some(reset)
    };
    let (label, short) = match period {
        "5h" => ("5 hours", "5h"),
        "weekly" => ("Weekly", "wk"),
        other => (other, other),
    };
    let used = 100.0 - remaining;
    Ok(
        json!({"id":id,"label":format!("{group} · {label}"),"shortLabel":short,
        "summary":period == "5h","usedPct":used,"remainingPct":remaining,"resetsAt":reset,
        "tone":if used > 90.0 {"danger"} else if used >= 70.0 {"warning"} else {"ok"}}),
    )
}

fn text(value: &Value) -> Result<&str, AgentSessionError> {
    value
        .as_str()
        .filter(|text| {
            !text.trim().is_empty() && text.len() <= 256 && !text.chars().any(char::is_control)
        })
        .ok_or(AgentSessionError::Failed)
}

#[cfg(test)]
mod tests;
