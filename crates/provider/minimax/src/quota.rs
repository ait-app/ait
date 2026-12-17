//! Read the same native account status as mcode's /usage without creating a model turn.

use std::path::{Path, PathBuf};
use std::time::Duration;

use chrono::{DateTime, SecondsFormat, Utc};
use serde_json::{Value, json};
use tokio::io::AsyncReadExt;

use super::{MiniMaxClient, PROVIDER};
use provider_core::ports::account_usage::{PreparedUsage, UsageIdentity};
use provider_core::ports::agent_session::{AgentSessionError, AgentSessionSpec};
use provider_core::ports::environment::AgentEnvironment;
use provider_native::{metadata_process, sandbox, workspace};

/// ACP /status omits quotas, and /usage is a TUI command only. Use the installed npm
/// package's named runtime exports, leaving region selection and authentication to mcode.
/// Never send /usage as a prompt: an unrecognized slash command can start inference.
const ACCOUNT_STATUS: &str = r#"
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const root = process.argv[1];
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
if (pkg.name !== "@minimax-ai/code" || pkg.bin?.mcode !== "./cli.js") process.exit(2);
const chunks = join(root, "chunks");
const files = readdirSync(chunks);
function load(prefix) {
    const names = files.filter(name => name.startsWith(prefix + "-") && name.endsWith(".js"));
    if (names.length !== 1) process.exit(2);
    return import(pathToFileURL(join(chunks, names[0])));
}
const { prepareTuiDataDir } = await load("data-dir");
const dataDir = await prepareTuiDataDir();
const { createTuiRuntime, shutdownTuiRuntime } = await load("lifecycle");
const runtime = await createTuiRuntime({
    dataDir, workspaceDir: process.cwd(), version: pkg.version, surface: "acp",
    permissionModeScope: "process", diagnosticUploadsEnabled: false, backgroundNetworkEnabled: false
});
try {
    const { managedTokenPresent, tokenPlanQuotaState, tokenPlanQuota,
        tokenPlanSummary } = await runtime.adapter.getAccountStatus(undefined,
            { includeMembership: true, forceRefresh: true });
    process.stdout.write(JSON.stringify({ managedTokenPresent, tokenPlanQuotaState,
        tokenPlanQuota, tier: tokenPlanSummary?.tier, credits: tokenPlanSummary?.creditBalance }));
} finally {
    await shutdownTuiRuntime(runtime);
}
"#;

/// Resolve only the selected npm executable. A wrapper can change profiles, so never fall
/// back to another installation or look up a package in the user's project.
fn package_root(client: &MiniMaxClient) -> Option<PathBuf> {
    let program = &client.program;
    let entry = if program.components().count() > 1 {
        program.canonicalize().ok()?
    } else {
        let paths = client.environment.variable("PATH")?;
        std::env::split_paths(&paths)
            .map(|path| path.join(program))
            .find(|path| provider_native::configuration::executable(path))?
            .canonicalize()
            .ok()?
    };
    let root = entry.parent()?;
    (entry.file_name()? == "cli.js"
        && root.join("package.json").is_file()
        && root.join("chunks").is_dir())
    .then(|| root.to_owned())
}

/// Only a known local mcode profile can supply a cache key. Other credential authorities
/// can still report host usage through the native runtime, without reusing history.
fn profile(environment: &AgentEnvironment) -> Option<PathBuf> {
    if [
        "MCODE_AUTH_PROVIDER",
        "MCODE_AUTH_BROKER_ENDPOINT",
        "MAVIS_MANAGED_RUNTIME",
        "MAVIS_ACCESS_TOKEN",
        "MAVIS_MATRIX_ACCESS_TOKEN",
        "MAVIS_BUILD_ENV",
    ]
    .iter()
    .any(|key| environment.variable(key).is_some())
    {
        return None;
    }
    for key in ["MINIMAX_DATA_DIR", "MAVIS_DATA_DIR"] {
        if let Some(path) = environment.variable(key).filter(|s| !s.trim().is_empty()) {
            let path = PathBuf::from(path.trim());
            return path.is_absolute().then_some(path);
        }
    }
    let home = PathBuf::from(environment.variable("HOME")?);
    if !home.is_absolute() {
        return None;
    }
    let profile = environment.variable("MINIMAX_PROFILE").unwrap_or_default();
    match profile.as_str() {
        "" | "default" => Some(home.join(".minimax")),
        name if name.len() <= 64 && !name.contains(['/', '\\']) => {
            Some(home.join(format!(".minimax-{name}")))
        }
        _ => None,
    }
}

/// Fingerprint only mcode's non-secret OAuth state. Its generation changes on login,
/// logout and credential refresh. Never open the credential store or infer an account
/// from the profile name alone.
pub(super) async fn login_key(client: &MiniMaxClient) -> Option<UsageIdentity> {
    let root = package_root(client)?;
    profile_key(&client.environment, &root).await
}

async fn profile_key(environment: &AgentEnvironment, root: &Path) -> Option<UsageIdentity> {
    const MAX_STATE: u64 = 8192;
    let directory = profile(environment)?.join("auth/prod");
    let selected = environment.variable("MAVIS_REGION");
    let mut identity = None;
    for region in ["cn", "en"] {
        if selected.as_deref().is_some_and(|value| value != region) {
            continue;
        }
        let path = directory.join(region).join("mcode-public/auth-state.json");
        match tokio::fs::metadata(&path).await {
            Ok(metadata) if metadata.is_file() && metadata.len() <= MAX_STATE => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            _ => return None,
        }
        let file = tokio::fs::File::open(&path).await.ok()?;
        let mut bytes = Vec::new();
        file.take(MAX_STATE + 1)
            .read_to_end(&mut bytes)
            .await
            .ok()?;
        if bytes.len() as u64 > MAX_STATE {
            return None;
        }
        let state: Value = serde_json::from_slice(&bytes).ok()?;
        if state["status"] != "authenticated" {
            continue;
        }
        if identity.is_some()
            || state["region"] != region
            || !state["generation"].is_u64()
            || !state["expiresAtMs"].is_i64()
        {
            return None;
        }
        bytes.extend_from_slice(root.as_os_str().as_encoded_bytes());
        bytes.push(0);
        bytes.extend_from_slice(path.as_os_str().as_encoded_bytes());
        identity = Some(UsageIdentity::from_native(PROVIDER, &bytes));
    }
    identity
}

/// Bind the lazy query to the caller's working directory, environment and write policy.
pub(super) async fn prepare<'a>(
    client: &'a MiniMaxClient,
    cwd: Option<&str>,
    session: Option<&AgentSessionSpec>,
) -> Result<PreparedUsage<'a>, AgentSessionError> {
    let root = package_root(client).ok_or(AgentSessionError::Unavailable)?;
    let identity = profile_key(&client.environment, &root).await;
    let mut command = sandbox::command(
        Path::new("node"),
        session.and_then(|spec| spec.confinement.as_ref()),
        sandbox::MINIMAX_STATE,
        &|name| client.environment.variable(name),
    )?;
    command
        .args(["--input-type=module", "--eval", ACCOUNT_STATUS, "--"])
        .arg(root)
        .envs(client.environment.entries());
    if let Some(cwd) = session.map(|spec| spec.cwd.as_str()).or(cwd) {
        command.current_dir(cwd);
    }
    workspace::export(
        &mut command,
        session.and_then(|spec| spec.workspace_id.as_deref()),
    );
    let expected = identity.clone();
    Ok(PreparedUsage {
        identity,
        report: Box::pin(async move {
            let (status, bytes) = tokio::time::timeout(
                Duration::from_secs(20),
                metadata_process::bounded_output(&mut command, 16 * 1024),
            )
            .await
            .map_err(|_| AgentSessionError::Failed)??;
            if status.code() == Some(2) {
                return Err(AgentSessionError::Unavailable);
            }
            if !status.success() || login_key(client).await != expected {
                return Err(AgentSessionError::Failed);
            }
            let native = serde_json::from_slice(&bytes).map_err(|_| AgentSessionError::Failed)?;
            project(&native)
        }),
    })
}

fn project(native: &Value) -> Result<Value, AgentSessionError> {
    if native["managedTokenPresent"] == false || native["tokenPlanQuotaState"] == "not-subscribed" {
        return Err(AgentSessionError::Unavailable);
    }
    if native["tokenPlanQuotaState"] != "available" || native["managedTokenPresent"] != true {
        return Err(AgentSessionError::Failed);
    }
    let quota = &native["tokenPlanQuota"];
    let windows = plan_windows(quota)?;
    let mut details = Vec::new();
    if quota["weekly"]["unlimited"] == true {
        details.push(json!({"id":"weekly","label":"Weekly","value":"Unlimited"}));
    }
    if windows.is_empty() && details.is_empty() {
        return Err(AgentSessionError::Failed);
    }
    let plan = native["tier"].as_str().map(str::trim).filter(|tier| {
        !tier.is_empty() && tier.len() <= 128 && !tier.chars().any(char::is_control)
    });
    let credits = native["credits"]
        .as_f64()
        .or_else(|| native["credits"].as_str()?.trim().parse::<f64>().ok())
        .filter(|n| n.is_finite() && *n >= 0.0);
    let mut balances = Vec::new();
    if let Some(remaining) = credits {
        balances
            .push(json!({"id":"credits","label":"Credits","unit":"credits","remaining":remaining}));
    }
    Ok(
        json!({"providerId":PROVIDER,"displayName":"MiniMax Code","status":"available",
        "planLabel":plan,"windows":windows,"balances":balances,"details":details,
        "sourceLabel":"MiniMax Code /usage","fetchedAt":Utc::now().to_rfc3339()}),
    )
}

/// mcode hides an unlimited five-hour allowance. Pin the first measured window by default,
/// so a weekly-only plan still has a summary without inventing a percentage.
fn plan_windows(quota: &Value) -> Result<Vec<Value>, AgentSessionError> {
    let mut windows = Vec::with_capacity(2);
    for (key, id, label, short) in [
        ("fiveHour", "five_hour", "5 hours", "5h"),
        ("weekly", "weekly", "Weekly", "wk"),
    ] {
        let window = &quota[key];
        if window["unlimited"] == true || window["remainingPercent"].is_null() {
            continue;
        }
        let remaining = window["remainingPercent"]
            .as_f64()
            .filter(|n| (0.0..=100.0).contains(n))
            .ok_or(AgentSessionError::Failed)?;
        let used = 100.0 - remaining;
        let reset = window["resetAtMs"]
            .as_i64()
            .filter(|ms| *ms > 0)
            .and_then(DateTime::<Utc>::from_timestamp_millis)
            .map(|at| at.to_rfc3339_opts(SecondsFormat::AutoSi, true));
        windows.push(json!({"id":id,"label":label,"shortLabel":short,
            "summary":windows.is_empty(),"usedPct":used,"remainingPct":remaining,
            "resetsAt":reset,
            "tone":if used > 90.0 {"danger"} else if used >= 70.0 {"warning"} else {"ok"}}));
    }
    Ok(windows)
}

#[cfg(test)]
mod tests;
