//! Select the minimum replay needed by an ACP operation. The server sends all
//! updates even for an attachment that only needs identity and configuration.
use provider_core::ports::agent_session::{AgentSessionError as Error, AgentTurnEvent};
use provider_native::acp_config;
use serde_json::Value;
use std::collections::{BTreeSet, VecDeque};

use super::Stream;

#[derive(Debug, Clone, Copy)]
pub(crate) enum Scope<'a> {
    Full,
    Writer,
    Page(Option<&'a str>),
    Settle(&'a BTreeSet<String>),
}

/// In a settlement keep a small complete history when possible. Otherwise publish
/// only newly verified rows and leave older cached rows and their frontier intact.
pub(super) struct Replay<'a> {
    stream: Stream,
    scope: Scope<'a>,
    completed: VecDeque<AgentTurnEvent>,
    child_bytes: usize,
    found: bool,
    current: bool,
}

impl<'a> Replay<'a> {
    pub(super) fn new(mut stream: Stream, scope: Scope<'a>) -> Self {
        // Once the known inputs alone fill a window, skip projection of the old
        // prefix from the start. Its identities still verify the accepted turn.
        stream.partial = matches!(scope, Scope::Settle(previous) if previous.len() >= 100);
        Self {
            stream,
            scope,
            completed: VecDeque::new(),
            child_bytes: 0,
            found: false,
            current: false,
        }
    }

    /// Drain ACP updates even after finding the requested page boundary. The
    /// response still owns native load success, rejection and configuration.
    pub(super) fn consume(&mut self, id: &str, message: &Value) -> Result<(), Error> {
        if self.found {
            return Ok(());
        }
        let update = &message["params"]["update"];
        if message["method"] == "opencode/session/child_update"
            || (message["method"] == "session/update"
                && update.pointer("/_meta/opencode~1child-session").is_some())
        {
            if matches!(self.scope, Scope::Writer | Scope::Page(_)) {
                return Ok(());
            }
            self.child_bytes = self.child_bytes.saturating_add(
                serde_json::to_vec(message)
                    .map_err(|_| Error::Failed)?
                    .len(),
            );
            if self.stream.child_frames.len() >= 256 || self.child_bytes > 512 * 1024 {
                // Auxiliary child display is never a condition of parent admission.
                if matches!(self.scope, Scope::Settle(_)) {
                    return Ok(());
                }
                return Err(Error::Failed);
            }
            self.stream.child_frames.push(message.clone());
            return Ok(());
        }
        if message["method"] != "session/update" || message["params"]["sessionId"] != id {
            return Ok(());
        }
        if !matches!(self.scope, Scope::Page(_) | Scope::Settle(_)) {
            let linked = self.stream.links.update(update);
            if matches!(self.scope, Scope::Full) {
                linked?;
            }
        }
        if matches!(self.scope, Scope::Writer | Scope::Settle(_)) {
            self.identity(update)?;
            if matches!(self.scope, Scope::Writer) || (self.stream.partial && !self.current) {
                return Ok(());
            }
        }
        if let Err(error) = self.stream.update(update) {
            if !matches!(self.scope, Scope::Settle(_)) || self.current {
                return Err(error);
            }
            self.discard_prefix();
            return Ok(());
        }
        self.drain();
        Ok(())
    }

    fn identity(&mut self, update: &Value) -> Result<(), Error> {
        let identity = match update["sessionUpdate"].as_str() {
            Some("user_message_chunk") => acp_config::text(update, "messageId")?,
            Some("session_info_update") if update["_meta"]["opencode/compaction"].is_object() => {
                acp_config::text(&update["_meta"]["opencode/compaction"], "messageId")?
            }
            _ => return Ok(()),
        };
        if self
            .stream
            .replay_ids
            .last()
            .is_none_or(|last| last != identity)
        {
            self.stream.replay_ids.push(identity.to_owned());
        }
        if let Scope::Settle(previous) = self.scope
            && !previous.contains(identity)
        {
            self.current = true;
        }
        Ok(())
    }

    fn discard_prefix(&mut self) {
        self.completed.clear();
        self.stream.discard_projection();
        self.stream.partial = true;
    }

    fn drain(&mut self) {
        while let Some(event) = self.stream.events.pop_front() {
            let AgentTurnEvent::Timeline(entry) = &event else {
                continue;
            };
            if let Scope::Page(Some(before)) = self.scope
                && entry.key == before
            {
                self.found = true;
                break;
            }
            self.completed.push_back(event);
            if self.completed.len() > 100 {
                match self.scope {
                    Scope::Page(_) => {
                        self.completed.pop_front();
                        self.stream.partial = true;
                    }
                    Scope::Settle(_) if !self.current => self.discard_prefix(),
                    _ => {}
                }
            }
        }
    }

    pub(super) fn finish(mut self) -> Result<Stream, Error> {
        if !self.found {
            self.stream.flush();
            self.drain();
        }
        if matches!(self.scope, Scope::Page(Some(_))) && !self.found {
            return Err(Error::Rejected);
        }
        self.stream.events = self.completed;
        Ok(self.stream)
    }
}
