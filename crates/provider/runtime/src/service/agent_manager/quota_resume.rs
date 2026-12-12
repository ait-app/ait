//! A one-shot continuation belongs to one terminal failure, never to the whole account.

use std::time::Duration;

use chrono::{DateTime, Utc};
use domain::agent_runtime::{AgentRuntimeStatus, PersistedAgentRuntimeRecord};
use provider_core::ports::diagnostics::Category;
use serde_json::{Value, json};

use super::LiveAgent;

const FACT: &str = "quotaFailure";

#[derive(Debug)]
pub(super) struct Failure {
    /// Correlates the durable failure notice with the active continuation offer.
    pub(super) id: uuid::Uuid,
    reset: Option<DateTime<Utc>>,
    window: Option<String>,
}

pub(super) fn settle(record: &mut PersistedAgentRuntimeRecord, agent: &LiveAgent, ended: bool) {
    if ended
        && record.last_status == AgentRuntimeStatus::Error
        && record.persistence.is_some()
        && let Some(failure) = &agent.quota_failure
        && let Some(info) = &mut record.runtime_info
    {
        info.extra.get_or_insert_with(Default::default).insert(
            FACT.to_owned(),
            json!({"id":failure.id.to_string(), "resetsAt": failure.reset, "window":failure.window}),
        );
    }
}

pub(super) fn clear(record: &mut PersistedAgentRuntimeRecord) {
    if let Some(extra) = record
        .runtime_info
        .as_mut()
        .and_then(|info| info.extra.as_mut())
    {
        extra.remove(FACT);
    }
}

pub(crate) fn current(record: &PersistedAgentRuntimeRecord, failure: &str) -> bool {
    record.last_status == AgentRuntimeStatus::Error
        && record.archived_at.is_none()
        && record.persistence.is_some()
        && !record.internal
        && record.observation.is_none()
        && record
            .runtime_info
            .as_ref()
            .and_then(|info| info.extra.as_ref())
            .and_then(|extra| extra.get(FACT))
            .and_then(|fact| fact["id"].as_str())
            == Some(failure)
}

/// Prefer the window that rejected this turn. A bare rate-limit or quota code also covers
/// temporary throttling and billing errors, so require corroboration from this session.
pub(super) async fn detect(agent: &LiveAgent) -> Option<Failure> {
    let diagnostic = agent.failure_diagnostic?;
    if agent.record.internal
        || agent.interruption_requested
        || agent.turn.is_none()
        || diagnostic.will_retry == Some(true)
        || !matches!(diagnostic.category, Category::Quota | Category::RateLimit)
    {
        return None;
    }
    let limit = agent.session.rejected_window();
    let reset = limit
        .and_then(|limit| limit.resets_at)
        .and_then(|timestamp| DateTime::from_timestamp(timestamp, 0))
        .filter(|time| *time > Utc::now());
    let mut failure = Failure {
        id: uuid::Uuid::new_v4(),
        reset,
        window: limit.and_then(|limit| limit.window).map(str::to_owned),
    };
    if reset.is_some() {
        return Some(failure);
    }

    // A failed writer is about to close. Bound the final read and respect its account backoff.
    let report = tokio::time::timeout(Duration::from_secs(3), async {
        agent
            .usage_cache
            .read(
                &agent.record.provider,
                agent.session.prepare_account_usage().await,
                true,
            )
            .await
    })
    .await
    .ok();
    if let Some((reset, window)) = report.as_ref().and_then(|report| {
        exhausted(report, Utc::now(), |window| {
            agent.session.is_plan_window(window)
        })
    }) {
        failure.reset = reset;
        failure.window = window.or(failure.window);
        return Some(failure);
    }
    diagnostic.subscription_limit.then_some(failure)
}

/// Both the short and weekly windows may block a turn. A separate model, product or review
/// pool hitting its limit is not evidence about this conversation.
fn exhausted(
    report: &Value,
    now: DateTime<Utc>,
    applies: impl Fn(&Value) -> bool,
) -> Option<(Option<DateTime<Utc>>, Option<String>)> {
    if report["status"] != "available" {
        return None;
    }
    report["windows"]
        .as_array()?
        .iter()
        .filter(|window| {
            applies(window)
                && (window["usedPct"].as_f64().is_some_and(|used| used >= 100.0)
                    || window["remainingPct"].as_f64() == Some(0.0))
        })
        .filter_map(|window| {
            // A full window with no reset can still offer a user-chosen time.
            // A window whose reset already passed is stale and proves nothing.
            let reset = window["resetsAt"]
                .as_str()
                .and_then(|time| time.parse::<DateTime<Utc>>().ok());
            reset
                .is_none_or(|time| time > now)
                .then_some((reset, window))
        })
        .max_by_key(|(time, _)| *time)
        .map(|(reset, window)| {
            let short = window["shortLabel"].as_str().filter(|label| {
                label.len() <= 8 && label.chars().all(|c| c.is_ascii_alphanumeric())
            });
            (reset, short.map(str::to_owned))
        })
}

#[cfg(test)]
mod tests;
