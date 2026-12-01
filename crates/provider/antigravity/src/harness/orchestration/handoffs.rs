//! Native-order, execution-keyed handoffs; a model update never creates a child Agent.
use provider_core::protocol::timeline::NativeItem;
use serde_json::json;

use super::Observation;

impl Observation {
    /// Revisit native execution boundaries when late metadata arrives, emitting each once.
    pub(in crate::harness) fn handoffs(&mut self) -> Vec<NativeItem> {
        if !std::mem::take(&mut self.handoffs_dirty) {
            return Vec::new();
        }
        self.refresh_roles();
        let Some(conversation) = &self.conversation else {
            return Vec::new();
        };
        let mut ordered = self
            .executions
            .iter()
            .filter_map(|(id, execution)| {
                let (first, _) = execution.range?;
                Some((first, id, execution))
            })
            .collect::<Vec<_>>();
        ordered.sort_by_key(|(first, _, _)| *first);
        let mut previous = None;
        let mut result = Vec::new();
        for (first, id, execution) in ordered {
            let Some(role) = execution.role.as_deref() else {
                continue;
            };
            if let Some(previous) = previous
                && previous != role
                && let Some((_, timestamp)) = &execution.timestamp
            {
                let key = format!("native:antigravity:{conversation}:handoff:{id}");
                if self.handoffs.insert(key.clone()) {
                    result.push(NativeItem { key, turn_id: Some(id.clone()), timestamp: timestamp.to_owned(),
                        item: json!({"type":"notification","level":"info",
                            "message":if role == "executor" { "转入执行阶段" } else { "回到规划阶段" },
                            "metadata":{"orchestrationExecutionId":id,"role":role,
                                "orchestrationStepIndex":first,"nativeTrajectoryId":self.trajectory}}) });
                }
            }
            previous = Some(if role == "planner" {
                "planner"
            } else {
                "executor"
            });
        }
        result
    }

    fn refresh_roles(&mut self) {
        let all = std::mem::take(&mut self.roles_dirty);
        let changed = self
            .executions
            .iter()
            .filter_map(|(id, execution)| {
                let (_, last) = execution.range?;
                if !all && !execution.dirty {
                    return None;
                }
                let role = self
                    .facts_at(last, false)
                    .and_then(|facts| facts["execution"]["role"].as_str().map(str::to_owned));
                Some((id.clone(), role))
            })
            .collect::<Vec<_>>();
        for (id, role) in changed {
            if let Some(execution) = self.executions.get_mut(&id) {
                execution.role = role;
                execution.dirty = false;
            }
        }
    }
}

#[cfg(test)]
mod tests;
