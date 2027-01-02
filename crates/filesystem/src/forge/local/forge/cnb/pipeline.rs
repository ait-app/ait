//! CNB commit statuses as neutral checks, and the build behind them as pipeline details.

use std::collections::BTreeMap;
use std::path::Path;

use domain::workspace::protocol::workspace::{CheckStatus, ChecksStatus};
use serde_json::{Value, json};

use super::{
    ForgeContext, ForgeFailureKind, ForgeRuntimeError, LocalForge, forge_error, malformed,
    optional_number, optional_string, read, repository_arguments, string,
};
use crate::forge::ports::{CheckDetails, CheckDetailsQuery, CheckFailedJob, PullRequestCheck};

/// Marker CNB puts before a build serial in a commit status target URL.
const BUILD_LOGS: &str = "/-/build/logs/";

/// Read the commit statuses of merge request number.
///
/// # Errors
/// Returns CLI, authentication or malformed-response failures.
pub(super) fn statuses(
    forge: &LocalForge,
    cwd: &Path,
    context: &ForgeContext,
    number: u64,
) -> Result<Value, ForgeRuntimeError> {
    let mut arguments = repository_arguments(context, "pulls", "list-pull-commit-statuses");
    arguments.extend(["--number".to_owned(), number.to_string()]);
    read(forge, cwd, context, &arguments)
}

/// The aggregate state CNB reports for the head commit, if any.
pub(super) fn aggregate(statuses: &Value) -> Option<String> {
    optional_string(statuses, "state")
}

/// CNB's own aggregate is authoritative.
pub(super) fn checks_status(statuses: &Value) -> ChecksStatus {
    if statuses
        .get("statuses")
        .and_then(Value::as_array)
        .is_none_or(Vec::is_empty)
    {
        return ChecksStatus::None;
    }
    match aggregate(statuses).as_deref() {
        Some("success") => ChecksStatus::Success,
        Some("failure" | "error") => ChecksStatus::Failure,
        Some("pending" | "running" | "waiting") => ChecksStatus::Pending,
        _ => ChecksStatus::None,
    }
}

fn check_status(state: &str) -> CheckStatus {
    match state {
        "success" => CheckStatus::Success,
        "failure" | "error" => CheckStatus::Failure,
        "canceled" | "cancelled" => CheckStatus::Cancelled,
        "skipped" => CheckStatus::Skipped,
        _ => CheckStatus::Pending,
    }
}

/// One neutral check per commit status, deduplicated by context.
pub(super) fn checks(statuses: &Value) -> Vec<PullRequestCheck> {
    let mut checks = BTreeMap::new();
    for item in statuses
        .get("statuses")
        .and_then(Value::as_array)
        .map_or(&[][..], Vec::as_slice)
    {
        let Some(name) = optional_string(item, "context") else {
            continue;
        };
        let state = optional_string(item, "state").unwrap_or_default();
        checks.insert(
            name.clone(),
            PullRequestCheck {
                name,
                status: check_status(&state),
                url: optional_string(item, "target_url"),
                workflow: None,
                duration: None,
                // CNB identifies checks by build serial, which the protocol's numeric ids
                // cannot carry; details resolve from the merge request instead.
                check_run_id: None,
                workflow_run_id: None,
                traits: None,
            },
        );
    }
    checks.into_values().collect()
}

/// The build serial and log URL behind the first commit status that names a build.
pub(super) fn build(statuses: &Value) -> Option<(String, String)> {
    statuses
        .get("statuses")
        .and_then(Value::as_array)?
        .iter()
        .filter_map(|item| optional_string(item, "target_url"))
        .find_map(|url| {
            let serial = url
                .split_once(BUILD_LOGS)?
                .1
                .split(['#', '/'])
                .next()?
                .to_owned();
            (!serial.is_empty()).then_some((serial, url))
        })
}

/// A stable numeric id for a CNB string identifier: the protocol's pipeline and job ids are
/// numbers, so a 32-bit FNV-1a digest keeps them addressable across reads.
pub(super) fn numeric_id(value: &str) -> u64 {
    let mut hash: u64 = 0x811c_9dc5;
    for byte in value.bytes() {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0100_0193);
    }
    hash & 0xFFFF_FFFF
}

/// CNB build statuses for which a build is still running.
fn is_active(status: &str) -> bool {
    matches!(status, "pending" | "running" | "waiting" | "checking")
}

fn neutral(status: &str) -> &'static str {
    match status {
        "success" => "success",
        "failure" | "error" => "failed",
        "canceled" | "cancelled" => "canceled",
        "skipped" => "skipped",
        _ if is_active(status) => "running",
        _ => "unknown",
    }
}

/// The aggregate of a stage's jobs, in the order a reader cares about.
fn stage_status(jobs: &[Value]) -> &'static str {
    [
        "running", "failed", "pending", "canceled", "skipped", "success",
    ]
    .into_iter()
    .find(|candidate| {
        jobs.iter()
            .any(|job| job["status"].as_str() == Some(*candidate))
    })
    .unwrap_or("unknown")
}

/// Read the build behind the merge request's commit statuses as pipeline details.
///
/// # Errors
/// Returns missing-identity, CLI or malformed build response errors.
pub(in super::super) fn check_details(
    forge: &LocalForge,
    cwd: &Path,
    context: &ForgeContext,
    query: CheckDetailsQuery<'_>,
) -> Result<CheckDetails, ForgeRuntimeError> {
    let number = query
        .change_request_number
        .or(query.check_run_id)
        .ok_or_else(|| {
            forge_error(
                ForgeFailureKind::Invalid,
                "CNB check details require the merge request number",
            )
        })?;
    let pull = super::view(forge, cwd, context, number)?;
    let statuses = statuses(forge, cwd, context, number)?;
    let (serial, url) = build(&statuses).ok_or_else(|| {
        forge_error(
            ForgeFailureKind::Invalid,
            "CNB reports no build for this merge request",
        )
    })?;
    let mut arguments = repository_arguments(context, "build", "get-build-status");
    arguments.extend(["--sn".to_owned(), serial.clone()]);
    let build = read(forge, cwd, context, &arguments)?;
    let raw = string(&build, "status")?;
    let pipelines = build
        .get("pipelinesStatus")
        .and_then(Value::as_object)
        .ok_or_else(|| malformed("CNB build status is missing its pipelines"))?;
    let mut stages = Vec::new();
    let mut jobs = Vec::new();
    for (pipeline_id, pipeline) in pipelines {
        let stage_name = optional_string(pipeline, "name").unwrap_or_else(|| pipeline_id.clone());
        let mut stage_jobs = Vec::new();
        for stage in pipeline
            .get("stages")
            .and_then(Value::as_array)
            .map_or(&[][..], Vec::as_slice)
        {
            let stage_id = optional_string(stage, "id").unwrap_or_default();
            let state = optional_string(stage, "status").unwrap_or_default();
            stage_jobs.push(json!({
                "id": numeric_id(&format!("{pipeline_id}/{stage_id}")),
                "name": optional_string(stage, "name").unwrap_or_else(|| stage_id.clone()),
                "stage": stage_name,
                "status": neutral(&state),
                "rawStatus": state,
                "url": url,
                "allowFailure": false,
                "durationSeconds": optional_number(stage, "duration").map(|ms| ms / 1000),
            }));
        }
        jobs.extend(stage_jobs.iter().cloned());
        stages.push(json!({
            "name": stage_name,
            "status": stage_status(&stage_jobs),
            "jobs": stage_jobs,
        }));
    }
    let failed_jobs = jobs
        .iter()
        .filter(|job| job["status"] == "failed")
        .take(super::super::FAILED_JOB_LIMIT)
        .map(|job| CheckFailedJob {
            job_id: job["id"].as_u64().unwrap_or_default(),
            name: job["name"].as_str().unwrap_or_default().to_owned(),
            status: job["rawStatus"].as_str().map(str::to_owned),
            conclusion: job["rawStatus"].as_str().map(str::to_owned),
            url: job["url"].as_str().map(str::to_owned),
            log_tail: None,
            log_truncated: None,
        })
        .collect();
    Ok(CheckDetails {
        log_tail: None,
        log_truncated: None,
        steps: Vec::new(),
        check_run_id: numeric_id(&serial),
        workflow_run_id: None,
        name: format!("Build {serial}"),
        status: Some(raw.clone()),
        conclusion: Some(raw.clone()),
        url: Some(url.clone()),
        details_url: Some(url),
        output: None,
        annotations: Vec::new(),
        failed_jobs,
        truncated: jobs.len() >= super::super::CHECK_JOB_LIMIT,
        pipeline: Some(json!({
            "id": numeric_id(&serial),
            "status": neutral(&raw),
            "rawStatus": raw,
            "url": format!(
                "https://{}/{}/-/build/logs/{serial}",
                context.host, context.project_path
            ),
            "ref": super::branch(&pull, "head"),
            "sha": optional_string(&statuses, "sha"),
            "stages": stages,
        })),
    })
}
