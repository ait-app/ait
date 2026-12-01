//! Account-bound quota facts for delegation; unknown mappings never imply model availability.

use std::collections::{BTreeMap, BTreeSet};

use chrono::{DateTime, Utc};
use serde_json::{Value, json};

use super::{AgentManager, AgentSessionError, COLLECTION_TIMEOUT, failure, unavailable};
use model::ErrorCode;

impl AgentManager {
    /// Read the quota account selected by `provider`, `cwd` and an optional live `agent_id`.
    /// `model` is an exact native identifier; only adapter-supplied mappings connect it to pools.
    ///
    /// # Errors
    /// Rejects unknown providers, invalid directories and mismatched session scope. Native
    /// failures return explicit unknown/error facts without substituting another account.
    pub(crate) async fn usage_for_delegation(
        &self,
        provider: &str,
        model: Option<&str>,
        cwd: Option<&str>,
        agent_id: Option<&str>,
    ) -> Result<Value, ErrorCode> {
        let client = self
            .clients
            .get(provider)
            .ok_or(ErrorCode::UnsupportedCapability)?;
        let record = agent_id
            .map(|id| self.registry.get(id).map_err(|_| ErrorCode::AgentIo))
            .transpose()?
            .flatten();
        if agent_id.is_some() && record.is_none() {
            return Err(ErrorCode::AgentNotFound);
        }
        if record
            .as_ref()
            .is_some_and(|record| record.provider != provider || record.observation.is_some())
        {
            return Err(ErrorCode::InvalidMessage);
        }
        let directory = match cwd.or_else(|| record.as_ref().map(|record| record.cwd.as_str())) {
            Some(cwd) => std::path::PathBuf::from(cwd),
            None => std::env::current_dir().map_err(|_| ErrorCode::InvalidMessage)?,
        };
        let directory = directory
            .canonicalize()
            .map_err(|_| ErrorCode::InvalidMessage)?;
        if !directory.is_dir() {
            return Err(ErrorCode::InvalidMessage);
        }
        if let Some(record) = &record
            && std::path::Path::new(&record.cwd)
                .canonicalize()
                .ok()
                .as_ref()
                != Some(&directory)
        {
            return Err(ErrorCode::InvalidMessage);
        }
        let cwd = directory.to_str().ok_or(ErrorCode::InvalidMessage)?;
        let cache = self.usage_cache.for_delegation();
        let report = if let Some(id) = agent_id {
            if let Some(agent) = self.live.get(id).filter(|agent| agent.registered) {
                tokio::time::timeout(COLLECTION_TIMEOUT, async {
                    cache
                        .read(provider, agent.session.prepare_account_usage().await, false)
                        .await
                })
                .await
                .unwrap_or_else(|_| failure(provider, AgentSessionError::Failed))
            } else {
                unavailable(provider, "The selected agent has no live account context")
            }
        } else {
            cache.host_in(client.clone(), cwd.to_owned()).await
        };
        crate::rpc::timeline::bounded(project(
            provider,
            model,
            cwd,
            agent_id.is_some(),
            &report,
            Utc::now(),
        ))
    }
}

fn text(value: &Value) -> Option<&str> {
    value
        .as_str()
        .filter(|text| !text.is_empty() && text.len() <= 256 && !text.chars().any(char::is_control))
}

fn remaining(window: &Value) -> Option<f64> {
    window["remainingPct"]
        .as_f64()
        .or_else(|| window["usedPct"].as_f64().map(|used| 100.0 - used))
        .filter(|remaining| remaining.is_finite() && (0.0..=100.0).contains(remaining))
}

fn timestamp(value: &Value) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(value.as_str()?)
        .ok()
        .map(|at| at.with_timezone(&Utc))
}

fn window(window: &Value) -> Value {
    let remaining = remaining(window);
    json!({"id":window["id"],"label":window["label"],
        "unit":if remaining.is_some() {"percent"} else {"unknown"},
        "total":remaining.map(|_|100),"absoluteTotal":null,"remaining":remaining,
        "resetsAt":window["resetsAt"],"consumptionRate":window.get("consumptionRate").cloned()
            .unwrap_or_else(||json!({"perHour":null,"unit":"percentage_points","sampledFrom":null,"sampledTo":null}))})
}

fn pool_health(windows: &[Value], complete: bool, fresh: bool) -> &'static str {
    if !fresh
        || !complete
        || windows.is_empty()
        || windows
            .iter()
            .any(|window| window["remaining"].as_f64().is_none())
    {
        "unknown"
    } else if windows
        .iter()
        .any(|window| window["remaining"].as_f64() == Some(0.0))
    {
        "limited"
    } else {
        "available"
    }
}

fn project(
    provider: &str,
    model: Option<&str>,
    cwd: &str,
    live: bool,
    report: &Value,
    now: DateTime<Utc>,
) -> Value {
    let age = timestamp(&report["fetchedAt"]).map(|at| (now - at).num_seconds().max(0));
    let mut fresh = age.is_some_and(|age| age <= 300) && report["status"] == "available";
    let native_windows = report["windows"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    if native_windows
        .iter()
        .any(|window| timestamp(&window["resetsAt"]).is_some_and(|at| at <= now))
    {
        fresh = false;
    }
    let mut claimed = BTreeSet::new();
    let mut pools = Vec::new();
    let mut mapped = Vec::new();
    let mut mapping_sources = BTreeSet::new();
    if let Some(sources) = report["pools"].as_array().filter(|pools| pools.len() <= 64) {
        let mut seen = BTreeSet::new();
        for source in sources {
            let Some(id) = text(&source["id"]).filter(|id| seen.insert((*id).to_owned())) else {
                continue;
            };
            let Some(ids) = source["windowIds"]
                .as_array()
                .filter(|ids| !ids.is_empty() && ids.len() <= 512)
            else {
                continue;
            };
            let windows: Vec<_> = ids
                .iter()
                .filter_map(|id| native_windows.iter().find(|window| window["id"] == *id))
                .map(window)
                .collect();
            for window in &windows {
                if let Some(id) = window["id"].as_str() {
                    claimed.insert(id.to_owned());
                }
            }
            let models: Vec<_> = source["modelIds"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(text)
                .take(512)
                .collect();
            let mapping_source = text(&source["mappingSource"]);
            let health = pool_health(&windows, windows.len() == ids.len(), fresh);
            if model.is_some_and(|model| models.contains(&model)) && mapping_source.is_some() {
                mapped.push((id.to_owned(), health));
                if let Some(source) = mapping_source {
                    mapping_sources.insert(source.to_owned());
                }
            }
            pools.push(json!({"id":id,"label":source["label"],"modelIds":models,
                "mappingSource":mapping_source,"health":health,"windows":windows}));
        }
    }
    let status = if report["status"] == "error" {
        "error"
    } else if mapped.is_empty() || mapped.iter().any(|(_, health)| *health == "unknown") {
        "unknown"
    } else if mapped.iter().any(|(_, health)| *health == "limited") {
        "limited"
    } else {
        "available"
    };
    let reason = match status {
        "error" => Some("quota_read_failed"),
        "limited" => Some("quota_window_exhausted"),
        "unknown" if report["status"] != "available" => Some("quota_unavailable"),
        "unknown" if !fresh => Some("quota_not_fresh"),
        "unknown" if mapped.is_empty() => Some("model_pool_mapping_unknown"),
        "unknown" => Some("quota_window_unknown"),
        _ => None,
    };
    let unmapped: Vec<_> = native_windows
        .iter()
        .filter(|window| window["id"].as_str().is_none_or(|id| !claimed.contains(id)))
        .map(window)
        .collect();
    json!({"provider":provider,"model":model,"cwd":cwd,"scope":if live {"live_agent"} else {"workspace"},
        "mapping":{"status":if mapped.is_empty() {"unknown"} else {"known"},
            "poolIds":mapped.iter().map(|(id,_)|id).collect::<Vec<_>>(),
            "source":if mapping_sources.is_empty() {None} else {Some(mapping_sources.into_iter().collect::<Vec<_>>().join(", "))}},
        "health":{"status":status,"reason":reason},"fetchedAt":report["fetchedAt"],
        "freshness":{"status":if age.is_none() {"unknown"} else if fresh {"fresh"} else {"stale"},
            "ageSeconds":age,"nextRefreshAt":report["nextRefreshAt"]},"pools":pools,"unmappedWindows":unmapped})
}

fn window_pools(report: &Value) -> BTreeMap<String, String> {
    let mut assignments = BTreeMap::new();
    let mut duplicates = BTreeSet::new();
    for pool in report["pools"].as_array().into_iter().flatten() {
        let Some(id) = text(&pool["id"]) else {
            continue;
        };
        for window in pool["windowIds"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(text)
        {
            if assignments
                .insert(window.to_owned(), id.to_owned())
                .is_some()
            {
                duplicates.insert(window.to_owned());
            }
        }
    }
    for id in duplicates {
        assignments.remove(&id);
    }
    assignments
}

/// Attach measured account-pool percentage deltas only across matching successful windows.
pub(super) fn attach_rates(report: &mut Value, previous: Option<&Value>, sampled_to: &str) {
    let assignments = window_pools(report);
    let previous_report = previous.map(|previous| &previous["report"]);
    let prior_assignments = previous_report.map(window_pools).unwrap_or_default();
    let previous_windows = previous_report.and_then(|report| report["windows"].as_array());
    let from = previous.and_then(|previous| timestamp(&previous["fetchedAt"]));
    let to = DateTime::parse_from_rfc3339(sampled_to)
        .ok()
        .map(|at| at.with_timezone(&Utc));
    let hours = from
        .zip(to)
        .and_then(|(from, to)| (to - from).to_std().ok())
        .map(|elapsed| elapsed.as_secs_f64() / 3600.0)
        .filter(|hours| *hours > 0.0);
    let Some(windows) = report["windows"].as_array_mut() else {
        return;
    };
    for window in windows {
        let id = window["id"].as_str();
        let same_pool = id
            .and_then(|id| assignments.get(id).zip(prior_assignments.get(id)))
            .is_some_and(|(current, previous)| current == previous);
        let prior = previous_windows
            .and_then(|windows| windows.iter().find(|prior| prior["id"] == window["id"]));
        let rate = prior
            .filter(|prior| {
                same_pool
                    && prior["resetsAt"] == window["resetsAt"]
                    && timestamp(&window["resetsAt"])
                        .zip(to)
                        .is_some_and(|(reset, to)| reset > to)
            })
            .and_then(remaining)
            .zip(remaining(window))
            .zip(hours)
            .filter(|((prior, current), _)| prior >= current)
            .map(|((prior, current), hours)| (prior - current) / hours)
            .filter(|rate| rate.is_finite());
        window["consumptionRate"] = json!({"perHour":rate,"unit":"percentage_points",
            "sampledFrom":if rate.is_some() {previous.map(|previous| &previous["fetchedAt"])} else {None},
            "sampledTo":rate.map(|_|sampled_to)});
    }
}

#[cfg(test)]
mod tests;
