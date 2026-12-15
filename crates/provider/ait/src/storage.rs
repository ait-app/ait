//! Host-private checkpoints outlive the embedded writer. A disconnected client never
//! authorizes replaying a model call, a pending approval or a filesystem mutation.

use std::collections::HashSet;
use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, ensure};
use pi_ai::{ContentBlock, Message, Model, StopReason, ToolResultMessage};
use pi_embedded::{
    InvocationPhase, MemorySessionStore, SessionSnapshot, SessionStatus, SessionStore,
    SessionSummary,
};
use serde::{Deserialize, Serialize};
use tempfile::NamedTempFile;
use tokio::sync::Mutex;
use uuid::Uuid;

use super::Error;

pub(super) async fn save(path: &Path, value: &impl Serialize) -> Result<(), Error> {
    let path = path.to_owned();
    let bytes = serde_json::to_vec(value).map_err(|_| Error::Failed)?;
    tokio::task::spawn_blocking(move || -> Result<()> {
        let dir = path.parent().context("missing state directory")?;
        std::fs::create_dir_all(dir)?;
        let mut file = NamedTempFile::new_in(dir)?;
        file.write_all(&bytes)?;
        file.as_file().sync_all()?;
        file.persist(&path)?;
        #[cfg(unix)]
        File::open(dir)?.sync_all()?;
        Ok(())
    })
    .await
    .map_err(|_| Error::Failed)?
    .map_err(|_| Error::Failed)
}

#[derive(Serialize, Deserialize)]
struct Checkpoint {
    cwd: String,
    connection: String,
    snapshot: SessionSnapshot,
}

#[derive(Debug)]
pub(super) struct State {
    path: PathBuf,
    id: String,
    pub(super) cwd: String,
    _lease: File,
}

impl State {
    pub(super) fn acquire(root: &Path, cwd: String, id: Uuid) -> Result<Self, Error> {
        let dir = root.join("sessions");
        std::fs::create_dir_all(&dir).map_err(|_| Error::Failed)?;
        let lease = File::options()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(dir.join(format!("{id}.lock")))
            .map_err(|_| Error::Failed)?;
        lease.try_lock().map_err(|_| Error::Busy)?;
        Ok(Self {
            path: dir.join(format!("{id}.json")),
            id: id.to_string(),
            cwd,
            _lease: lease,
        })
    }

    pub(super) async fn load(&self) -> Result<(String, SessionSnapshot), Error> {
        let bytes = tokio::fs::read(&self.path)
            .await
            .map_err(|_| Error::Failed)?;
        let saved: Checkpoint = serde_json::from_slice(&bytes).map_err(|_| Error::Failed)?;
        if saved.cwd != self.cwd || saved.snapshot.id != self.id || saved.snapshot.version != 1 {
            return Err(Error::Rejected);
        }
        // A conversation cut must retain a complete user turn and its tool batch.
        let start = saved.snapshot.context_start;
        match saved.snapshot.context_summary.as_deref() {
            None if start == 0 => {}
            Some(text)
                if start > 0
                    && !text.trim().is_empty()
                    && matches!(saved.snapshot.messages.get(start), Some(Message::User(_))) => {}
            _ => return Err(Error::Rejected),
        }
        Ok((saved.connection, saved.snapshot))
    }
}

// Pi appends finalized messages and invocations. Compaction advances context_start;
// a result changes the invocation to Completed before its tool message is appended.
// Track every outstanding call, including earlier calls in the same batch.
#[derive(PartialEq, Eq)]
struct RecoveryPoint {
    status: SessionStatus,
    needs_response: bool,
    messages: usize,
    context_start: usize,
    outstanding: Vec<(usize, InvocationPhase, Option<bool>)>,
}

impl From<&SessionSnapshot> for RecoveryPoint {
    fn from(snapshot: &SessionSnapshot) -> Self {
        Self {
            status: snapshot.status,
            needs_response: snapshot.needs_response,
            messages: snapshot.messages.len(),
            context_start: snapshot.context_start,
            outstanding: snapshot
                .invocations
                .iter()
                .enumerate()
                .filter(|(_, call)| call.phase != InvocationPhase::Completed)
                .map(|(index, call)| (index, call.phase, call.approved))
                .collect(),
        }
    }
}

// One store per live writer. Pi's disposal marker is local to the writer; the last durable
// revision remains available to the next writer, which has to acquire the exclusive lease.
pub(super) struct Store {
    state: std::sync::Arc<State>,
    connection: String,
    memory: MemorySessionStore,
    durable: Mutex<Option<RecoveryPoint>>,
}

impl Store {
    pub(super) async fn new(
        state: std::sync::Arc<State>,
        connection: String,
        prior: Option<SessionSnapshot>,
        model: &Model,
    ) -> Result<Self, Error> {
        let memory = MemorySessionStore::new();
        if let Some(mut prior) = prior {
            recover(&mut prior);
            prior.model = model.clone();
            memory.save(&prior, None).await.map_err(|_| Error::Failed)?;
        }
        Ok(Self {
            state,
            connection,
            memory,
            durable: Mutex::new(None),
        })
    }
}

#[async_trait::async_trait]
impl SessionStore for Store {
    async fn load(&self, id: &str) -> Result<Option<SessionSnapshot>> {
        self.memory.load(id).await
    }
    async fn list(&self) -> Result<Vec<SessionSummary>> {
        self.memory.list().await
    }
    async fn save(&self, next: &SessionSnapshot, expected: Option<u64>) -> Result<()> {
        ensure!(next.id == self.state.id, "invalid writer");
        let mut durable = self.durable.lock().await;
        self.memory.save(next, expected).await?;
        if next.status == SessionStatus::Disposed || next.partial.is_some() {
            return Ok(());
        }
        // Progress, usage and TurnEnd notifications still advance Pi's in-memory revision.
        // The next recovery boundary includes those updates in its complete snapshot.
        let point = RecoveryPoint::from(next);
        if durable.as_ref() == Some(&point) {
            return Ok(());
        }
        let mut snapshot = next.clone();
        // Transport errors can contain arbitrary upstream response bodies.
        snapshot.error = None;
        for msg in &mut snapshot.messages {
            if let Message::Assistant(message) = msg {
                message.error_message = None;
            }
        }
        let checkpoint = Checkpoint {
            cwd: self.state.cwd.clone(),
            connection: self.connection.clone(),
            snapshot,
        };
        // Pi waits for this write before entering the tool or publishing the result.
        save(&self.state.path, &checkpoint).await?;
        *durable = Some(point);
        Ok(())
    }
}

/// Settle incomplete transcripts without ever invoking a previous tool or resending an input.
/// Retain all returned tool results. An execution whose result was not recorded must be
/// inspected with a fresh read; neither success nor failure of the effect can be inferred.
fn recover(snapshot: &mut SessionSnapshot) {
    if snapshot.status == SessionStatus::Idle && !snapshot.needs_response {
        return;
    }
    snapshot.partial = None;
    snapshot.error = None;
    snapshot.status = SessionStatus::Idle;
    snapshot.needs_response = false;
    snapshot.steering.clear();
    snapshot.follow_ups.clear();
    snapshot.messages.retain(|message| {
        !matches!(message, Message::Assistant(m) if matches!(m.stop_reason, StopReason::Aborted | StopReason::Error))
    });
    let answered: HashSet<_> = snapshot
        .messages
        .iter()
        .filter_map(|message| match message {
            Message::ToolResult(result) => Some(result.tool_call_id.clone()),
            _ => None,
        })
        .collect();
    for call in &mut snapshot.invocations {
        if !answered.contains(&call.id) {
            let text = if matches!(
                call.phase,
                InvocationPhase::Executing | InvocationPhase::Uncertain
            ) {
                "Interrupted. Outcome unknown. Inspect the effects before proposing further changes. Do not retry automatically."
            } else {
                "Interrupted. Do not retry without a new user request."
            };
            let result = call.result.as_ref();
            snapshot
                .messages
                .push(Message::ToolResult(ToolResultMessage {
                    tool_call_id: call.id.clone(),
                    tool_name: call.name.clone(),
                    content: result
                        .map_or_else(|| vec![ContentBlock::text(text)], |r| r.content.clone()),
                    is_error: result.is_none_or(pi_embedded::ToolResult::is_error),
                    timestamp: pi_ai::now_ms(),
                    ..ToolResultMessage::default()
                }));
        }
        call.phase = InvocationPhase::Completed;
        call.approved = None;
    }
}

#[cfg(test)]
mod tests;
