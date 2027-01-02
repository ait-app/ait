//! Native controls run beside foreground input; they never become an inference prompt.

use serde_json::{Value, json};

use super::{CodexSession, discovery};
use provider_core::ports::agent_session::{AgentSessionError, AgentTurnEvent};
use provider_core::protocol::{prompt::AgentPrompt, timeline::NativeItem};
use provider_native::usage::requests::CodexRequests;

pub(super) fn split(text: &str) -> Option<(&str, &str)> {
    let command = text.trim().strip_prefix('/')?;
    let (name, args) = command
        .split_once(char::is_whitespace)
        .unwrap_or((command, ""));
    (!name.is_empty() && !name.contains('/')).then_some((name, args.trim()))
}

pub(super) fn out_of_band(text: &str) -> bool {
    split(text).is_some_and(|(name, _)| matches!(name, "compact" | "goal"))
}

impl CodexSession {
    pub(super) async fn execute_command(
        &mut self,
        prompt: &AgentPrompt,
    ) -> Result<(), AgentSessionError> {
        prompt.validate()?;
        if self.history
            || !prompt.images.is_empty()
            || !prompt.attachments.is_empty()
            || prompt.output_schema.is_some()
        {
            return Err(AgentSessionError::Rejected);
        }
        let (name, args) = split(&prompt.text).ok_or(AgentSessionError::Rejected)?;
        let (method, mut params, message) = match name {
            "compact" if args.is_empty() && self.manual_compactions == 0 => (
                Some("thread/compact/start"),
                json!({"threadId":self.id}),
                "Context compaction requested.".to_owned(),
            ),
            "goal" if self.client.goals() => goal(&self.id, args),
            _ => return Err(AgentSessionError::Rejected),
        };
        let message_id = prompt
            .client_message_id
            .as_deref()
            .ok_or(AgentSessionError::Rejected)?;
        if name == "goal" && method.is_some() {
            params["origin"] = json!("user");
        }
        let entry = NativeItem {
            key: format!("native:codex:control:{message_id}"),
            turn_id: self
                .active_turn
                .clone()
                .or_else(|| self.last_anchor.clone()),
            timestamp: discovery::timestamp(),
            item: json!({"type":"assistant_message","messageId":format!("control:{message_id}"),"text":message}),
        };
        // Controls have a client receipt but no native user turn to rewind. Codex
        // never echoes this input, so persist the same pair that live clients see.
        let command = NativeItem {
            key: format!("native:codex:command:{message_id}"),
            turn_id: entry.turn_id.clone(),
            timestamp: entry.timestamp.clone(),
            item: json!({
                "type": "user_message",
                "clientMessageId": message_id,
                "text": prompt.text,
            }),
        };
        // Capacity validation precedes any native mutation, so rejection is definitive.
        let mut notes = self.notes.clone();
        notes.push(command.clone())?;
        notes.push(entry.clone())?;
        let goal_wait = method == Some("thread/goal/set")
            && params["status"] == "active"
            && self.active_turn.is_none();
        if let Some(method) = method {
            let response = self
                .transport
                .as_mut()
                .ok_or(AgentSessionError::Failed)?
                .request(method, params)
                .await?;
            if name == "goal" {
                if method == "thread/goal/clear" {
                    self.observe_goal(&Value::Null);
                } else if let Some(goal) = response.get("goal") {
                    self.observe_goal(goal);
                }
            }
        }
        if name == "compact" {
            self.manual_compactions += 1;
        }
        if name == "goal" && method.is_some() {
            self.pending_goal_start = goal_wait;
        }
        self.notes = notes;
        self.stream
            .events
            .push_back(AgentTurnEvent::Timeline(command));
        self.stream
            .events
            .push_back(AgentTurnEvent::Timeline(entry));
        Ok(())
    }

    pub(super) fn control_event(
        &mut self,
        method: &str,
        params: &Value,
    ) -> Result<Option<AgentTurnEvent>, AgentSessionError> {
        if method == "thread/settings/updated" {
            let effort = match params["threadSettings"].get("effort") {
                Some(Value::String(id)) if super::valid_effort(id) => Some(id.as_str()),
                Some(Value::Null) => None,
                _ => return Ok(None),
            };
            if self.info.thinking_option_id.as_deref() != effort {
                self.info.thinking_option_id = effort.map(str::to_owned);
                return Ok(Some(AgentTurnEvent::RuntimeInfo(self.info.clone())));
            }
            return Ok(None);
        }
        if matches!(method, "thread/goal/updated" | "thread/goal/cleared") {
            if params["threadId"].as_str() != Some(self.id.as_str()) {
                return Ok(None);
            }
            let goal = if method == "thread/goal/cleared" {
                &Value::Null
            } else {
                &params["goal"]
            };
            self.observe_goal(goal);
            return Ok(self.stream.events.pop_front());
        }
        if method == "turn/plan/updated" {
            self.plan_progress(params)?;
            return Ok(self.stream.events.pop_front());
        }
        if method == "thread/compacted" {
            let turn = params["turnId"].as_str();
            if self.manual_compactions == 0
                && (self.active_turn.is_none()
                    || turn.is_some_and(|turn| self.active_turn.as_deref() != Some(turn)))
            {
                return Ok(None);
            }
            self.manual_compactions = 0;
            return self.stream.compacted(turn.or(self.active_turn.as_deref()));
        }
        if method == "thread/tokenUsage/updated" {
            // Usage of another turn, such as the previous turn's usage that a resumed app server
            // reports again, belongs to no call here and only advances the cursor.
            let turn = match params["turnId"].as_str().filter(|turn| !turn.is_empty()) {
                Some(turn) => self.active_turn.as_deref().filter(|active| *active == turn),
                None => self.active_turn.as_deref(),
            };
            // Queued behind the snapshot; `turn/completed` queues the terminal event after it.
            if let Some(mut request) = self.requests.observe(&params["tokenUsage"], turn, None) {
                request.metrics.generation = self.timing.take(turn);
                self.stream
                    .events
                    .push_back(AgentTurnEvent::RequestUsage(request));
            }
            return Ok(
                provider_native::usage::codex(&params["tokenUsage"]).map(AgentTurnEvent::Usage)
            );
        }
        if method == "turn/started" {
            self.pending_goal_start = false;
            // Also a turn this session did not start, such as a goal continuation.
            self.unsaved = false;
            let id = params["turn"]["id"]
                .as_str()
                .filter(|id| !id.is_empty() && id.len() <= 512)
                .ok_or(AgentSessionError::Failed)?;
            if self.active_turn.as_deref() == Some(id) {
                return Ok(None);
            }
            if self.active_turn.is_some() {
                return Err(AgentSessionError::Failed);
            }
            self.active_turn = Some(id.to_owned());
            self.last_message = None;
            self.prediction.invalidate();
            return Ok(Some(AgentTurnEvent::Started(id.to_owned())));
        }
        if method == "item/started"
            && params["item"]["type"] == "contextCompaction"
            && self.manual_compactions > 0
        {
            return self.stream.progress(method, params);
        }
        if method == "item/completed"
            && params["item"]["type"] == "contextCompaction"
            && self.manual_compactions > 0
        {
            if !self.stream.complete(&params["item"])? {
                return Ok(None);
            }
            self.manual_compactions -= 1;
            let turn = params["turnId"].as_str().ok_or(AgentSessionError::Failed)?;
            return discovery::timeline_item(&params["item"], turn, &discovery::timestamp())
                .map(|entry| entry.map(AgentTurnEvent::Timeline));
        }
        Ok(None)
    }

    /// Retain only confirmed native facts and notify clients through the existing runtime stream.
    pub(super) fn observe_goal(&mut self, native: &Value) {
        if let Some(goal) = provider_native::goal::snapshot(native, true) {
            if goal["status"] != "active" {
                self.pending_goal_start = false;
            }
            let extra = self.info.extra.get_or_insert_with(Default::default);
            if extra.get("goal") != Some(&goal) {
                extra.insert("goal".to_owned(), goal);
                self.stream
                    .events
                    .push_back(AgentTurnEvent::RuntimeInfo(self.info.clone()));
            }
        }
    }

    /// Queue the request segment of a sub-agent thread's `thread/tokenUsage/updated`.
    ///
    /// The segment belongs to the active parent turn. Usage read outside that turn, or of a
    /// child turn the child is no longer running, only advances that child's cursor. Threads
    /// that are not children of this session are ignored.
    pub(super) fn child_token_usage(&mut self, params: &Value) {
        let Some(thread) = params["threadId"]
            .as_str()
            .filter(|thread| self.children.contains(thread))
        else {
            return;
        };
        let current = params["turnId"]
            .as_str()
            .filter(|turn| !turn.is_empty())
            .is_none_or(|turn| self.children.turn(thread) == Some(turn));
        let turn = self.active_turn.as_deref().filter(|_| current);
        if !self.child_requests.contains_key(thread) {
            self.child_requests
                .insert(thread.to_owned(), CodexRequests::default());
        }
        let Some(cursor) = self.child_requests.get_mut(thread) else {
            return;
        };
        if let Some(request) = cursor.observe(&params["tokenUsage"], turn, Some(thread)) {
            self.stream
                .events
                .push_back(AgentTurnEvent::RequestUsage(request));
        }
    }
}

fn goal(thread: &str, args: &str) -> (Option<&'static str>, Value, String) {
    if let Some(objective) = args
        .strip_prefix("set ")
        .map(str::trim)
        .filter(|text| !text.is_empty())
    {
        return (
            Some("thread/goal/set"),
            json!({"threadId":thread,"objective":objective}),
            "Goal updated.".to_owned(),
        );
    }
    match args.to_ascii_lowercase().as_str() {
        "" | "set" => (
            None,
            Value::Null,
            "Usage: /goal <objective>|pause|resume|clear".to_owned(),
        ),
        "pause" => (
            Some("thread/goal/set"),
            json!({"threadId":thread,"status":"paused"}),
            "Goal paused.".to_owned(),
        ),
        "resume" => (
            Some("thread/goal/set"),
            json!({"threadId":thread,"status":"active"}),
            "Goal resumed.".to_owned(),
        ),
        "clear" => (
            Some("thread/goal/clear"),
            json!({"threadId":thread}),
            "Goal cleared.".to_owned(),
        ),
        _ => (
            Some("thread/goal/set"),
            json!({"threadId":thread,"objective":args,"status":"active"}),
            format!("Goal set: {args}"),
        ),
    }
}

#[cfg(test)]
mod tests;

pub(super) async fn input(
    transport: &mut super::Transport,
    cwd: &str,
    prompt: &AgentPrompt,
    environment: &provider_core::ports::environment::AgentEnvironment,
) -> Result<Vec<Value>, AgentSessionError> {
    let mut input = prompt.codex_input()?;
    let Some((name, args)) = split(&prompt.text) else {
        return Ok(input);
    };
    let command = if let Some(name) = name.strip_prefix("prompts:") {
        let Ok(directory) = super::prompts::directory(environment) else {
            return Ok(input);
        };
        let command_name = format!("prompts:{name}");
        if !super::prompts::list(&directory)
            .unwrap_or_default()
            .iter()
            .any(|command| command["name"] == command_name)
        {
            return Ok(input);
        }
        let text = super::prompts::invoke(&directory, name, args)?;
        vec![json!({"type":"text","text":text,"text_elements":[]})]
    } else {
        let response = transport
            .request("skills/list", json!({"cwds":[cwd],"forceReload":true}))
            .await;
        let skills = response.and_then(|response| super::controls::skills(&response, cwd));
        let Some(skill) = skills
            .ok()
            .and_then(|skills| skills.into_iter().find(|skill| skill.name == name))
        else {
            return Ok(input);
        };
        let text = if args.is_empty() {
            format!("${name}")
        } else {
            format!("${name} {args}")
        };
        vec![
            json!({"type":"skill","name":skill.name,"path":skill.path}),
            json!({"type":"text","text":text,"text_elements":[]}),
        ]
    };
    let index = prompt
        .attachments
        .iter()
        .filter(|attachment| attachment["contextKind"] == "chat_history")
        .count();
    input.splice(index..=index, command);
    Ok(input)
}
