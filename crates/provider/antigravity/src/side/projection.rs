//! Display-only side answers; native tool calls fail closed even after an isolation regression.

use std::collections::BTreeMap;

use provider_core::ports::agent_session::AgentSessionError;
use provider_core::protocol::side_questions::{
    MAX_ANSWER_BYTES, MAX_RECORD_BYTES, SideTurnStatus, encoded_size,
};
use provider_native::side_runner::{Panel, latest_turn_mut};
use serde_json::Value;

#[derive(Debug, Default)]
pub(super) struct Projection {
    answers: BTreeMap<u64, String>,
    started: bool,
}

impl Projection {
    pub(super) fn update(
        &mut self,
        value: &Value,
        panel: &mut Panel,
    ) -> Result<Option<SideTurnStatus>, AgentSessionError> {
        let update = value.get("update").unwrap_or(value);
        let steps = &update["mainTrajectoryUpdate"]["stepsUpdate"];
        let indices = steps["indices"].as_array();
        let values = steps["steps"].as_array();
        if indices.map(Vec::len) != values.map(Vec::len) {
            return Err(AgentSessionError::Failed);
        }
        for (index, step) in indices
            .into_iter()
            .flatten()
            .zip(values.into_iter().flatten())
        {
            self.step(index.as_u64().ok_or(AgentSessionError::Failed)?, step)?;
        }
        let answer = self
            .answers
            .values()
            .map(String::as_str)
            .collect::<Vec<_>>()
            .join("\n");
        if answer.len() > MAX_ANSWER_BYTES
            || encoded_size(&answer).map_err(|_| AgentSessionError::Failed)? > MAX_RECORD_BYTES
        {
            if let Some(topic) = panel.topic_mut() {
                topic.truncated = true;
            }
            return Err(AgentSessionError::Failed);
        }
        if let Some(topic) = panel.topic_mut() {
            let turn = latest_turn_mut(topic);
            if *turn.answer != answer {
                *turn.answer = answer;
                panel.mark_changed();
            }
        }
        if update["fullyIdle"] != true || !self.started {
            return Ok(None);
        }
        match update["executorMetadata"]["terminationReason"].as_str() {
            Some("EXECUTOR_TERMINATION_REASON_NO_TOOL_CALL") if !self.answers.is_empty() => {
                Ok(Some(SideTurnStatus::Complete))
            }
            Some("EXECUTOR_TERMINATION_REASON_USER_CANCELED") => {
                Ok(Some(SideTurnStatus::Cancelled))
            }
            Some("EXECUTOR_TERMINATION_REASON_ERROR") => Err(AgentSessionError::Failed),
            _ => Ok(None),
        }
    }

    fn step(&mut self, index: u64, step: &Value) -> Result<(), AgentSessionError> {
        if step["metadata"]["toolCall"].is_object()
            || step["plannerResponse"]["toolCalls"]
                .as_array()
                .is_some_and(|calls| !calls.is_empty())
            || matches!(step["status"].as_str(), Some("CORTEX_STEP_STATUS_ERROR"))
        {
            return Err(AgentSessionError::Failed);
        }
        match step["type"].as_str() {
            Some("CORTEX_STEP_TYPE_USER_INPUT") => self.started = true,
            Some("CORTEX_STEP_TYPE_PLANNER_RESPONSE") => {
                self.started = true;
                if let Some(text) = step["plannerResponse"]["response"]
                    .as_str()
                    .filter(|text| !text.is_empty())
                {
                    self.answers.insert(index, text.to_owned());
                }
            }
            Some("CORTEX_STEP_TYPE_ERROR_MESSAGE") => return Err(AgentSessionError::Failed),
            _ => {}
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;
