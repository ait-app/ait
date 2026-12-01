//! Native identities and bounded child history; tool completion never completes a child.
use std::collections::{BTreeMap, BTreeSet};
use std::hash::{Hash, Hasher};

use provider_core::ports::{
    agent_session::AgentSessionError,
    controls::{NativeSubagent, SubagentEvent},
};
use provider_core::protocol::timeline::NativeItem;
use serde_json::{Value, json};

/// Discover only structured native invoke results, never assistant text or shell output.
pub(super) fn discover(value: &Value) -> Vec<(String, String)> {
    steps(value)
        .into_iter()
        .flat_map(|(_, step)| {
            let invoke = &step["invokeSubagent"];
            invoke["results"]
                .as_array()
                .into_iter()
                .flatten()
                .enumerate()
                .filter_map(|(index, result)| {
                    let id = result["conversationId"].as_str()?;
                    super::valid_id(id).ok()?;
                    let spec = &invoke["subagents"][index];
                    let title = spec["role"]
                        .as_str()
                        .or_else(|| spec["typeName"].as_str())
                        .unwrap_or("AGY subagent");
                    Some((id.to_owned(), title.chars().take(512).collect()))
                })
                .collect::<Vec<_>>()
        })
        .collect()
}

/// Verified native owner context, separate from an arbitrary returned child title.
#[derive(Clone, Copy, Debug)]
pub(super) struct Parent<'a> {
    pub(super) id: &'a str,
    pub(super) root: &'a str,
    pub(super) cwd: &'a str,
}

/// Require both the native spawn result and the native metadata to agree on ancestry.
pub(super) fn descriptor(
    id: &str,
    parent: Parent<'_>,
    title: &str,
    metadata: &Value,
) -> Result<NativeSubagent, AgentSessionError> {
    let Parent {
        id: parent,
        root,
        cwd,
    } = parent;
    super::valid_id(id)?;
    let metadata = &metadata["metadata"];
    if id == parent
        || id == root
        || metadata["parentConversationId"] != parent
        || metadata["rootConversationId"] != root
    {
        return Err(AgentSessionError::Rejected);
    }
    let created = metadata["createdAt"].as_str().unwrap_or_default();
    if chrono::DateTime::parse_from_rfc3339(created).is_err() {
        return Err(AgentSessionError::Failed);
    }
    Ok(NativeSubagent {
        id: id.into(),
        parent_id: parent.into(),
        cwd: cwd.into(),
        persistence: None,
        descriptor: json!({"id":id,"provider":"antigravity","title":title,"description":title,
            "status":"running","cwd":cwd,"createdAt":created,"updatedAt":created}),
    })
}

#[derive(Debug, Default)]
pub(super) struct Projection {
    children: BTreeMap<String, Child>,
}

#[derive(Debug)]
struct Child {
    descriptor: NativeSubagent,
    steps: BTreeMap<usize, Value>,
    completed: BTreeSet<usize>,
    calls: BTreeSet<String>,
}

impl Projection {
    pub(super) fn len(&self) -> usize {
        self.children.len()
    }
    pub(super) fn contains(&self, id: &str) -> bool {
        self.children.contains_key(id)
    }
    pub(super) fn insert(&mut self, descriptor: NativeSubagent) {
        self.children.insert(
            descriptor.id.clone(),
            Child {
                descriptor,
                steps: BTreeMap::new(),
                completed: BTreeSet::new(),
                calls: BTreeSet::new(),
            },
        );
    }
    /// Native call identities are retained without arguments, signatures or response text.
    pub(super) fn calls(&self, id: &str) -> BTreeSet<String> {
        self.children
            .get(id)
            .map_or_else(BTreeSet::new, |child| child.calls.clone())
    }
    pub(super) fn disconnect(&mut self, id: &str) -> Vec<SubagentEvent> {
        let Some(child) = self.children.get_mut(id) else {
            return Vec::new();
        };
        // No native terminal was observed; do not invent completion or cancellation.
        child.descriptor.descriptor["observationState"] = json!("unknown");
        child.descriptor.descriptor["observationStale"] = json!(true);
        child.descriptor.descriptor["updatedAt"] = json!(chrono::Utc::now().to_rfc3339());
        vec![SubagentEvent::Upsert(child.descriptor.clone())]
    }
    pub(super) fn update(&mut self, id: &str, value: &Value) -> Vec<SubagentEvent> {
        let Some(child) = self.children.get_mut(id) else {
            return Vec::new();
        };
        let mut events = Vec::new();
        for (index, step) in steps(value) {
            if let Some(call) = step["metadata"]["toolCall"]["id"].as_str()
                && call.len() <= 512
                && child.calls.len() < 10_000
            {
                child.calls.insert(call.to_owned());
            }
            if index >= 100_000
                || child.completed.contains(&index)
                || child.steps.get(&index) == Some(step)
            {
                continue;
            }
            child.steps.insert(index, step.clone());
            let Some(entry) = project(id, index, step) else {
                continue;
            };
            if terminal_step(step) {
                child.completed.insert(index);
                child.steps.remove(&index);
                events.push(SubagentEvent::Timeline {
                    id: id.into(),
                    entry,
                });
            } else if entry.item["type"] == "tool_call" {
                // Tool observations replace snapshots. Text is committed once at native completion.
                events.push(SubagentEvent::Progress {
                    id: id.into(),
                    observation: observation(&entry),
                    entry,
                });
            }
        }
        let update = value.get("update").unwrap_or(value);
        if let Some(status) = status(update)
            && child.descriptor.descriptor["status"] != status
        {
            child.descriptor.descriptor["status"] = json!(status);
            child.descriptor.descriptor["updatedAt"] = json!(chrono::Utc::now().to_rfc3339());
            events.push(SubagentEvent::Upsert(child.descriptor.clone()));
        }
        events
    }
}

fn status(update: &Value) -> Option<&'static str> {
    if update["status"] == "CASCADE_RUN_STATUS_RUNNING" {
        return Some("running");
    }
    if update["fullyIdle"] != true {
        return None;
    }
    match update["executorMetadata"]["terminationReason"].as_str()? {
        "EXECUTOR_TERMINATION_REASON_NO_TOOL_CALL" => Some("completed"),
        "EXECUTOR_TERMINATION_REASON_ERROR" => Some("failed"),
        "EXECUTOR_TERMINATION_REASON_USER_CANCELED" => Some("canceled"),
        _ => None,
    }
}

fn steps(value: &Value) -> Vec<(usize, &Value)> {
    if let Some(steps) = value["trajectory"]["steps"].as_array() {
        return steps.iter().enumerate().collect();
    }
    let update = value.get("update").unwrap_or(value);
    let updates = &update["mainTrajectoryUpdate"]["stepsUpdate"];
    updates["indices"]
        .as_array()
        .into_iter()
        .flatten()
        .zip(updates["steps"].as_array().into_iter().flatten())
        .filter_map(|(index, step)| Some((usize::try_from(index.as_u64()?).ok()?, step)))
        .collect()
}

fn terminal_step(step: &Value) -> bool {
    matches!(
        step["status"].as_str(),
        Some(
            "CORTEX_STEP_STATUS_DONE"
                | "CORTEX_STEP_STATUS_ERROR"
                | "CORTEX_STEP_STATUS_CANCELED"
                | "CORTEX_STEP_STATUS_INTERRUPTED"
        )
    )
}

fn project(id: &str, index: usize, step: &Value) -> Option<NativeItem> {
    let metadata = &step["metadata"];
    let timestamp = metadata["createdAt"].as_str()?;
    chrono::DateTime::parse_from_rfc3339(timestamp).ok()?;
    let key = format!("native:antigravity:{id}:step:{index}");
    let item = match step["type"].as_str()? {
        "CORTEX_STEP_TYPE_USER_INPUT" => {
            let text = step["userInput"]["items"]
                .as_array()?
                .iter()
                .filter_map(|item| item["text"].as_str())
                .collect::<Vec<_>>()
                .join("\n");
            json!({"type":"user_message","messageId":key,"text":text})
        }
        "CORTEX_STEP_TYPE_PLANNER_RESPONSE" => {
            let text = step["plannerResponse"]["response"].as_str()?;
            json!({"type":"assistant_message","messageId":key,"text":text})
        }
        _ => {
            let call = &metadata["toolCall"];
            let name = call["name"].as_str()?;
            let call_id = call["id"].as_str()?;
            let state = match step["status"].as_str()? {
                "CORTEX_STEP_STATUS_DONE" => "completed",
                "CORTEX_STEP_STATUS_ERROR" => "failed",
                "CORTEX_STEP_STATUS_CANCELED" | "CORTEX_STEP_STATUS_INTERRUPTED" => "canceled",
                _ => "running",
            };
            json!({"type":"tool_call","callId":call_id,"name":name,"status":state,
                "detail":{"type":"unknown","input":call["argumentsJson"].as_str().and_then(|args| serde_json::from_str::<Value>(args).ok())}})
        }
    };
    Some(NativeItem {
        key,
        turn_id: metadata["executionId"].as_str().map(str::to_owned),
        timestamp: timestamp.into(),
        item,
    })
}

#[cfg(test)]
mod tests;

fn observation(entry: &NativeItem) -> String {
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    entry.item.to_string().hash(&mut hash);
    format!("{}:{:x}", entry.key, hash.finish())
}
