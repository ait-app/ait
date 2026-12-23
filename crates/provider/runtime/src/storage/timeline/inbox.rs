//! Durable admission receipts. A claimed native write is never automatically replayed.

use rusqlite::{Connection, OptionalExtension, params};
use sha2::{Digest, Sha256};

use super::{ErrorCode, Timeline, io};
use provider_core::protocol::prompt::{AgentPrompt, MAX_PROMPT_BYTES};

const MAX_QUEUED_INPUTS: u64 = 32;
// An empty queue must accept one input that passed the shared prompt validation.
const MAX_AGENT_INPUT_BYTES: u64 = MAX_PROMPT_BYTES as u64;
const MAX_TOTAL_INPUT_BYTES: u64 = 4 * MAX_AGENT_INPUT_BYTES;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Receipt {
    New,
    Accepted,
    Uncertain,
    Rejected,
}

#[derive(Debug)]
pub(crate) struct QueuedInput {
    pub(crate) agent: String,
    pub(crate) message: String,
    pub(crate) prompt: AgentPrompt,
    /// Initial input has not yet been classified against the live command catalog.
    pub(crate) creation: bool,
}

/// Current transient session-start retry progress for a queued input head.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct QueuedInputRetry {
    /// Failed session-start attempts recorded so far (`1..max_attempts`).
    pub(crate) attempt: u32,
    /// Total session-start attempts allowed before failing the input.
    pub(crate) max_attempts: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct QueuedInputSummary {
    pub(crate) message_id: String,
    pub(crate) text: String,
    pub(crate) image_count: usize,
    pub(crate) attachment_count: usize,
    pub(crate) created_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) author: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) start_retry: Option<QueuedInputRetry>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InputQueueSnapshot {
    pub(crate) next_turn: Vec<QueuedInputSummary>,
    pub(crate) next_step: Vec<QueuedInputSummary>,
}

pub(crate) fn summarize(
    message_id: &str,
    prompt: &AgentPrompt,
    created_at: Option<String>,
) -> Result<QueuedInputSummary, ErrorCode> {
    let author = prompt
        .author
        .as_deref()
        .map(|author| {
            let mut value = serde_json::to_value(author).map_err(io)?;
            // Keep delivery policy facts out of the public projection.
            if let Some(fields) = value.as_object_mut() {
                fields.remove("deviceKind");
            }
            Ok::<_, ErrorCode>(value)
        })
        .transpose()?;
    Ok(QueuedInputSummary {
        message_id: message_id.to_owned(),
        text: prompt.text.clone(),
        image_count: prompt.images.len(),
        attachment_count: prompt.attachments.len(),
        created_at,
        author,
        start_retry: None,
    })
}

/// Upgrade input receipts without replacing existing delivery state.
pub(super) fn migrate(database: &Connection) -> Result<(), ErrorCode> {
    for (column, statement) in [
        (
            "author",
            "ALTER TABLE input_receipts ADD COLUMN author TEXT;",
        ),
        (
            "is_creation",
            "ALTER TABLE input_receipts ADD COLUMN is_creation INTEGER NOT NULL DEFAULT 0;",
        ),
        (
            "policy",
            "ALTER TABLE input_receipts ADD COLUMN policy TEXT;",
        ),
        (
            "delivery",
            "ALTER TABLE input_receipts ADD COLUMN delivery TEXT;",
        ),
        (
            "created_at",
            "ALTER TABLE input_receipts ADD COLUMN created_at TEXT;",
        ),
    ] {
        let present: bool = database
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM pragma_table_info('input_receipts') WHERE name=?)",
                [column],
                |row| row.get(0),
            )
            .map_err(io)?;
        if !present {
            database.execute_batch(statement).map_err(io)?;
        }
    }
    let has_turn_id: bool = database
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('input_receipts') WHERE name='turn_id')",
            [],
            |row| row.get(0),
        )
        .map_err(io)?;
    if !has_turn_id {
        database
            .execute_batch("ALTER TABLE input_receipts ADD COLUMN turn_id TEXT;")
            .map_err(io)?;
    }
    Ok(())
}

/// A native transcript cannot self-assert an author. Resolve only this Agent's receipt.
pub(super) fn attribute(
    database: &Connection,
    agent: &str,
    item: &mut serde_json::Value,
) -> Result<(), ErrorCode> {
    if let Some(fields) = item.as_object_mut() {
        fields.remove("author");
    }
    let Some(id) = item["clientMessageId"].as_str() else {
        return Ok(());
    };
    let author: Option<String> = database
        .query_row(
            "SELECT author FROM input_receipts WHERE agent=? AND message=? AND state='accepted'",
            params![agent, id],
            |row| row.get(0),
        )
        .optional()
        .map_err(io)?
        .flatten();
    if let Some(author) = author {
        item["author"] = serde_json::from_str(&author).map_err(io)?;
        // Keep delivery policy facts out of the public attribution.
        if let Some(fields) = item["author"].as_object_mut() {
            fields.remove("deviceKind");
        }
    }
    Ok(())
}

/// A native or imported prompt can predate receipts. Never let a new sender claim
/// its ID, even when a later reconciliation has retired that generation.
fn check_message_id(
    database: &Connection,
    agent: &str,
    message: &str,
    prompt: &AgentPrompt,
) -> Result<(), ErrorCode> {
    if prompt.author.is_none() {
        return Ok(());
    }
    let occupied: bool = database
        .query_row(
            "SELECT EXISTS(
            SELECT 1 FROM entries WHERE agent=?1 AND json_valid(entry)
              AND json_extract(entry,'$.item.type')='user_message'
              AND json_extract(entry,'$.item.clientMessageId')=?2
            UNION ALL
            SELECT 1 FROM retired_entries WHERE agent=?1 AND json_valid(entry)
              AND json_extract(entry,'$.item.type')='user_message'
              AND json_extract(entry,'$.item.clientMessageId')=?2
        )",
            params![agent, message],
            |row| row.get(0),
        )
        .map_err(io)?;
    if occupied {
        return Err(ErrorCode::IdempotencyConflict);
    }
    Ok(())
}

impl Timeline {
    /// Read an existing receipt before current ownership checks, without admitting new work.
    pub(crate) fn input_receipt(
        &self,
        agent: &str,
        message: &str,
        prompt: &AgentPrompt,
        policy: &str,
    ) -> Result<Option<Receipt>, ErrorCode> {
        let fingerprint = fingerprint(policy, &serde_json::to_string(prompt).map_err(io)?);
        let database = self.database.lock().map_err(io)?;
        existing_receipt(&database, agent, message, &fingerprint)?
            .map(|state| receipt(&state))
            .transpose()
    }

    /// Return the exact internal state and delivery placement of a reserved input.
    pub(crate) fn input_delivery_outcome(
        &self,
        agent: &str,
        message: &str,
    ) -> Result<Option<(String, Option<String>)>, ErrorCode> {
        self.database
            .lock()
            .map_err(io)?
            .query_row(
                "SELECT state,delivery FROM input_receipts WHERE agent=? AND message=?",
                params![agent, message],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(io)
    }

    /// Return the exact internal state of a reserved input, including queued versus accepted.
    pub(crate) fn input_delivery_state(
        &self,
        agent: &str,
        message: &str,
    ) -> Result<Option<String>, ErrorCode> {
        Ok(self
            .input_delivery_outcome(agent, message)?
            .map(|(state, _)| state))
    }

    /// Withdraw one user-visible queued input if it is still unclaimed.
    pub(crate) fn remove_queued_input(
        &self,
        agent: &str,
        message: &str,
        exclude_prefix: &str,
    ) -> Result<bool, ErrorCode> {
        if message.starts_with(exclude_prefix) {
            return Ok(false);
        }
        let changed = self
            .database
            .lock()
            .map_err(io)?
            .execute(
                "UPDATE input_receipts SET state='cancelled',prompt=NULL,delivery=NULL \
             WHERE agent=? AND message=? AND state='queued' AND is_creation=0",
                params![agent, message],
            )
            .map_err(io)?;
        Ok(changed == 1)
    }

    /// Withdraw one input only while it is still safely queued.
    pub(crate) fn cancel_queued_input(&self, agent: &str, message: &str) -> Result<(), ErrorCode> {
        self.database.lock().map_err(io)?.execute(
            "UPDATE input_receipts SET state='cancelled',prompt=NULL,delivery=NULL WHERE agent=? AND message=? AND state='queued'", params![agent,message],
        ).map_err(io)?;
        Ok(())
    }

    /// Fence an immediate question answer. Definitive rejections may be retried by the caller;
    /// answers are never put in the interrupt queue or replayed on process recovery.
    pub(crate) fn claim_answer(
        &self,
        agent: &str,
        message: &str,
        prompt: &AgentPrompt,
    ) -> Result<Receipt, ErrorCode> {
        self.claim_immediate(agent, message, prompt, "answer")
    }

    /// Record an input before direct native admission. This path must never enqueue or
    /// replay an input on recovery, even if the process exits during the native call.
    pub(crate) fn claim_immediate(
        &self,
        agent: &str,
        message: &str,
        prompt: &AgentPrompt,
        policy: &str,
    ) -> Result<Receipt, ErrorCode> {
        prompt.validate().map_err(|_| ErrorCode::InvalidMessage)?;
        let encoded = serde_json::to_string(prompt).map_err(io)?;
        let fingerprint = fingerprint(policy, &encoded);
        let mut database = self.database.lock().map_err(io)?;
        let tx = database.transaction().map_err(io)?;
        if let Some(state) = existing_receipt(&tx, agent, message, &fingerprint)? {
            match state.as_str() {
                "accepted" => return Ok(Receipt::Accepted),
                "claimed" | "uncertain" => return Ok(Receipt::Uncertain),
                "rejected" => {
                    check_message_id(&tx, agent, message, prompt)?;
                    tx.execute(
                        "UPDATE input_receipts SET state='claimed' WHERE agent=? AND message=?",
                        params![agent, message],
                    )
                    .map_err(io)?;
                }
                _ => return Err(ErrorCode::InvalidMessage),
            }
        } else {
            check_message_id(&tx, agent, message, prompt)?;
            tx.execute("INSERT INTO input_receipts(agent,message,fingerprint,prompt,state,author) VALUES(?,?,?,NULL,'claimed',?)",
                params![agent,message,fingerprint,prompt.author.as_ref().map(serde_json::to_string).transpose().map_err(io)?]).map_err(io)?;
        }
        tx.commit().map_err(io)?;
        Ok(Receipt::New)
    }

    /// Reserve input before any native effect; exact duplicates reuse their committed receipt.
    pub(crate) fn reserve_input(
        &self,
        agent: &str,
        message: &str,
        prompt: &AgentPrompt,
        policy: &str,
    ) -> Result<Receipt, ErrorCode> {
        self.reserve_input_kind(agent, message, prompt, policy, false)
    }

    /// Reserve an initial creation input under its real client ID and mark it for recovery.
    pub(crate) fn reserve_creation_input(
        &self,
        agent: &str,
        message: &str,
        prompt: &AgentPrompt,
    ) -> Result<Receipt, ErrorCode> {
        self.reserve_input_kind(agent, message, prompt, "interrupt", true)
    }

    fn reserve_input_kind(
        &self,
        agent: &str,
        message: &str,
        prompt: &AgentPrompt,
        policy: &str,
        creation: bool,
    ) -> Result<Receipt, ErrorCode> {
        prompt.validate().map_err(|_| ErrorCode::InvalidMessage)?;
        let encoded = serde_json::to_string(prompt).map_err(io)?;
        let fingerprint = fingerprint(policy, &encoded);
        let mut database = self.database.lock().map_err(io)?;
        let tx = database.transaction().map_err(io)?;
        if let Some(state) = existing_receipt(&tx, agent, message, &fingerprint)? {
            return receipt(&state);
        }
        check_message_id(&tx, agent, message, prompt)?;
        let (count, bytes): (u64, u64) = tx
            .query_row(
                "SELECT count(*), coalesce(sum(length(CAST(prompt AS BLOB))), 0) \
                 FROM input_receipts WHERE state='queued' AND agent=?",
                [agent],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(io)?;
        let total: u64 = tx
            .query_row(
                "SELECT coalesce(sum(length(CAST(prompt AS BLOB))), 0) \
                 FROM input_receipts WHERE state='queued'",
                [],
                |row| row.get(0),
            )
            .map_err(io)?;
        let prompt_bytes = encoded.len() as u64;
        if count >= MAX_QUEUED_INPUTS
            || bytes.saturating_add(prompt_bytes) > MAX_AGENT_INPUT_BYTES
            || total.saturating_add(prompt_bytes) > MAX_TOTAL_INPUT_BYTES
        {
            tracing::warn!(
                queued_inputs = count,
                queued_agent_bytes = bytes,
                queued_total_bytes = total,
                prompt_bytes,
                limit_inputs = MAX_QUEUED_INPUTS,
                limit_agent_bytes = MAX_AGENT_INPUT_BYTES,
                limit_total_bytes = MAX_TOTAL_INPUT_BYTES,
                "Agent input queue capacity exhausted"
            );
            return Err(ErrorCode::ResourceExhausted);
        }
        let created_at = crate::support::time::now_timestamp();
        tx.execute("INSERT INTO input_receipts(agent,message,fingerprint,prompt,state,is_creation,author,policy,created_at) VALUES(?,?,?,?,'queued',?,?,?,?)",
            params![agent,message,fingerprint,encoded,creation,prompt.author.as_ref().map(serde_json::to_string).transpose().map_err(io)?,policy,created_at]).map_err(io)?;
        tx.commit().map_err(io)?;
        Ok(Receipt::New)
    }

    /// Project user-visible queued inputs in FIFO order without exposing image payloads.
    pub(crate) fn queued_summaries(
        &self,
        agent: &str,
        exclude_prefix: &str,
    ) -> Result<Vec<QueuedInputSummary>, ErrorCode> {
        let database = self.database.lock().map_err(io)?;
        let mut query = database
            .prepare(
                "SELECT message,prompt,created_at FROM input_receipts \
                 WHERE state='queued' AND is_creation=0 AND agent=? ORDER BY seq LIMIT 1024",
            )
            .map_err(io)?;
        let rows = query
            .query_map([agent], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ))
            })
            .map_err(io)?;
        let mut items = Vec::new();
        for row in rows {
            let (message, encoded, created_at) = row.map_err(io)?;
            if message.starts_with(exclude_prefix) {
                continue;
            }
            let prompt: AgentPrompt = serde_json::from_str(&encoded).map_err(io)?;
            items.push(summarize(&message, &prompt, created_at)?);
        }
        Ok(items)
    }

    /// Load one user-visible queued input by message ID without disturbing FIFO order.
    pub(crate) fn queued_input_by_id(
        &self,
        agent: &str,
        message: &str,
        exclude_prefix: &str,
    ) -> Result<Option<(QueuedInput, Option<String>)>, ErrorCode> {
        if message.starts_with(exclude_prefix) {
            return Ok(None);
        }
        let database = self.database.lock().map_err(io)?;
        let row = database
            .query_row(
                "SELECT prompt,created_at FROM input_receipts \
                 WHERE state='queued' AND is_creation=0 AND agent=? AND message=?",
                params![agent, message],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?)),
            )
            .optional()
            .map_err(io)?;
        row.map(|(encoded, created_at)| {
            Ok((
                QueuedInput {
                    agent: agent.to_owned(),
                    message: message.to_owned(),
                    prompt: serde_json::from_str(&encoded).map_err(io)?,
                    creation: false,
                },
                created_at,
            ))
        })
        .transpose()
    }

    /// Edit the text of one queued input in place, preserving FIFO order and attachments.
    pub(crate) fn edit_queued_input(
        &self,
        agent: &str,
        message: &str,
        new_text: String,
        exclude_prefix: &str,
    ) -> Result<bool, ErrorCode> {
        if message.starts_with(exclude_prefix) {
            return Ok(false);
        }
        let mut database = self.database.lock().map_err(io)?;
        let tx = database.transaction().map_err(io)?;
        let row = tx
            .query_row(
                "SELECT prompt,policy FROM input_receipts \
                 WHERE state='queued' AND is_creation=0 AND agent=? AND message=?",
                params![agent, message],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?)),
            )
            .optional()
            .map_err(io)?;
        let Some((old_encoded, policy)) = row else {
            return Ok(false);
        };
        if new_text.trim().is_empty() {
            return Err(ErrorCode::InvalidMessage);
        }
        let mut prompt: AgentPrompt = serde_json::from_str(&old_encoded).map_err(io)?;
        prompt.text = new_text;
        prompt.validate().map_err(|_| ErrorCode::InvalidMessage)?;
        let new_encoded = serde_json::to_string(&prompt).map_err(io)?;
        let old_bytes = old_encoded.len() as u64;
        let new_bytes = new_encoded.len() as u64;
        let bytes: u64 = tx
            .query_row(
                "SELECT coalesce(sum(length(CAST(prompt AS BLOB))), 0) \
                 FROM input_receipts WHERE state='queued' AND agent=?",
                [agent],
                |row| row.get(0),
            )
            .map_err(io)?;
        let total: u64 = tx
            .query_row(
                "SELECT coalesce(sum(length(CAST(prompt AS BLOB))), 0) \
                 FROM input_receipts WHERE state='queued'",
                [],
                |row| row.get(0),
            )
            .map_err(io)?;
        if bytes.saturating_sub(old_bytes).saturating_add(new_bytes) > MAX_AGENT_INPUT_BYTES
            || total.saturating_sub(old_bytes).saturating_add(new_bytes) > MAX_TOTAL_INPUT_BYTES
        {
            return Err(ErrorCode::ResourceExhausted);
        }
        let fingerprint = fingerprint(policy.as_deref().unwrap_or("queue"), &new_encoded);
        let changed = tx
            .execute(
                "UPDATE input_receipts SET prompt=?,fingerprint=? \
                 WHERE agent=? AND message=? AND state='queued' AND is_creation=0",
                params![new_encoded, fingerprint, agent, message],
            )
            .map_err(io)?;
        tx.commit().map_err(io)?;
        Ok(changed == 1)
    }

    /// Inspect queued work in FIFO order without changing admission state.
    pub(crate) fn queued_inputs(&self) -> Result<Vec<QueuedInput>, ErrorCode> {
        let database = self.database.lock().map_err(io)?;
        let mut query = database.prepare("SELECT agent,message,prompt,is_creation FROM input_receipts WHERE state='queued' ORDER BY seq LIMIT 1024").map_err(io)?;
        query
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, bool>(3)?,
                ))
            })
            .map_err(io)?
            .map(|row| {
                let (agent, message, prompt, creation) = row.map_err(io)?;
                Ok(QueuedInput {
                    agent,
                    message,
                    prompt: serde_json::from_str(&prompt).map_err(io)?,
                    creation,
                })
            })
            .collect()
    }

    /// Read only identities needed by the scheduler, without decoding other Agents' prompts.
    /// # Errors
    /// Returns storage errors while listing pending identities.
    pub(crate) fn queued_agents(&self) -> Result<Vec<String>, ErrorCode> {
        let database = self.database.lock().map_err(io)?;
        let mut query = database.prepare("SELECT DISTINCT agent FROM input_receipts WHERE state='queued' ORDER BY agent LIMIT 1024").map_err(io)?;
        query
            .query_map([], |row| row.get(0))
            .map_err(io)?
            .map(|row| row.map_err(io))
            .collect()
    }

    /// Load the first FIFO input for one owner without scanning unrelated prompt bodies.
    /// # Errors
    /// Returns storage or persisted prompt decoding errors.
    pub(crate) fn queued_for_agent(&self, agent: &str) -> Result<Option<QueuedInput>, ErrorCode> {
        let database = self.database.lock().map_err(io)?;
        let row = database.query_row("SELECT message,prompt,is_creation FROM input_receipts WHERE state='queued' AND agent=? ORDER BY seq LIMIT 1", [agent], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, bool>(2)?))
        }).optional().map_err(io)?;
        row.map(|(message, prompt, creation)| {
            Ok(QueuedInput {
                agent: agent.to_owned(),
                message,
                prompt: serde_json::from_str(&prompt).map_err(io)?,
                creation,
            })
        })
        .transpose()
    }

    /// Whether unsubmitted work remains for this Agent.
    pub(crate) fn has_queued_input(&self, agent: &str) -> Result<bool, ErrorCode> {
        self.database
            .lock()
            .map_err(io)?
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM input_receipts WHERE agent=? AND state='queued')",
                [agent],
                |row| row.get(0),
            )
            .map_err(io)
    }

    /// Whether queued work or a foreground write awaiting native admission still owns completion.
    /// Immediate answers have no stored prompt; uncertain writes are fenced by startup recovery.
    /// # Errors
    /// Returns storage failures when the receipt state cannot be read.
    pub(crate) fn has_pending_admission(&self, agent: &str) -> Result<bool, ErrorCode> {
        self.database
            .lock()
            .map_err(io)?
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM input_receipts WHERE agent=?
             AND prompt IS NOT NULL AND state IN ('queued','claimed'))",
                [agent],
                |row| row.get(0),
            )
            .map_err(io)
    }

    /// Commit the no-replay fence before writing to a native provider.
    pub(crate) fn claim_input(&self, agent: &str, message: &str) -> Result<(), ErrorCode> {
        let changed = self.database.lock().map_err(io)?.execute(
            "UPDATE input_receipts SET state='claimed' WHERE agent=? AND message=? AND state='queued'", params![agent,message]).map_err(io)?;
        if changed != 1 {
            return Err(ErrorCode::IdempotencyConflict);
        }
        Ok(())
    }

    /// Store an admission outcome and discard the potentially large prompt body.
    pub(crate) fn finish_input(
        &self,
        agent: &str,
        message: &str,
        result: Receipt,
    ) -> Result<(), ErrorCode> {
        self.finish_input_with_delivery(agent, message, result, None)
    }

    /// Store an admission outcome together with how an accepted input entered the Agent.
    pub(crate) fn finish_input_with_delivery(
        &self,
        agent: &str,
        message: &str,
        result: Receipt,
        delivery: Option<&str>,
    ) -> Result<(), ErrorCode> {
        let state = match result {
            Receipt::Accepted => "accepted",
            Receipt::Uncertain => "uncertain",
            Receipt::Rejected => "rejected",
            Receipt::New => return Err(ErrorCode::InvalidMessage),
        };
        let stored_delivery = (result == Receipt::Accepted).then_some(delivery).flatten();
        let changed = self.database.lock().map_err(io)?.execute(
            "UPDATE input_receipts SET state=?,prompt=NULL,delivery=? WHERE agent=? AND message=? AND state IN ('queued','claimed')",
            params![state, stored_delivery, agent, message],
        ).map_err(io)?;
        if changed != 1 {
            return Err(ErrorCode::IdempotencyConflict);
        }
        Ok(())
    }

    /// Bind a client input receipt to the native turn identity returned by the provider.
    pub(crate) fn record_input_turn(
        &self,
        agent: &str,
        message: &str,
        turn_id: &str,
    ) -> Result<(), ErrorCode> {
        self.database
            .lock()
            .map_err(io)?
            .execute(
                "UPDATE input_receipts SET turn_id=? WHERE agent=? AND message=?",
                params![turn_id, agent, message],
            )
            .map_err(io)?;
        Ok(())
    }

    /// Look up the native turn identity recorded for a client input receipt.
    pub(crate) fn input_turn_id(
        &self,
        agent: &str,
        message: &str,
    ) -> Result<Option<String>, ErrorCode> {
        self.database
            .lock()
            .map_err(io)?
            .query_row(
                "SELECT turn_id FROM input_receipts WHERE agent=? AND message=?",
                params![agent, message],
                |row| row.get::<_, Option<String>>(0),
            )
            .optional()
            .map_err(io)
            .map(Option::flatten)
    }

    /// A definitive native steering rejection permits fallback delivery of that same input.
    pub(crate) fn requeue_input(&self, agent: &str, message: &str) -> Result<(), ErrorCode> {
        let changed = self.database.lock().map_err(io)?.execute(
            "UPDATE input_receipts SET state='queued',delivery=NULL WHERE agent=? AND message=? AND state='claimed' AND prompt IS NOT NULL", params![agent,message]).map_err(io)?;
        if changed != 1 {
            return Err(ErrorCode::IdempotencyConflict);
        }
        Ok(())
    }

    /// Explicit cancellation withdraws only inputs that never reached the native boundary.
    pub(crate) fn cancel_inputs(&self, agent: &str) -> Result<usize, ErrorCode> {
        self.database.lock().map_err(io)?.execute(
            "UPDATE input_receipts SET state='cancelled',prompt=NULL,delivery=NULL WHERE agent=? AND state='queued'",
            [agent],
        ).map_err(io)
    }

    /// Process recovery retains uncertain receipts and never replays a possibly submitted input.
    pub(crate) fn recover_inputs(&self) -> Result<(), ErrorCode> {
        let mut database = self.database.lock().map_err(io)?;
        let transaction = database.transaction().map_err(io)?;
        transaction.execute(
            "UPDATE input_receipts SET state='cancelled',prompt=NULL WHERE state='queued' AND is_creation=1",
            [],
        ).map_err(io)?;
        transaction
            .execute(
                "UPDATE input_receipts SET state='uncertain',prompt=NULL WHERE state='claimed'",
                [],
            )
            .map_err(io)?;
        transaction.commit().map_err(io)?;
        Ok(())
    }
}

/// Fingerprint a submission so a reused client message ID with different content is detected.
fn fingerprint(policy: &str, encoded_prompt: &str) -> String {
    format!(
        "{:x}",
        Sha256::digest(format!("{policy}\n{encoded_prompt}"))
    )
}

/// Return the stored state of an existing receipt for `message`.
/// # Errors
/// Returns an idempotency conflict for a different fingerprint, or storage failures.
fn existing_receipt(
    database: &Connection,
    agent: &str,
    message: &str,
    fingerprint: &str,
) -> Result<Option<String>, ErrorCode> {
    let existing: Option<(String, String)> = database
        .query_row(
            "SELECT fingerprint,state FROM input_receipts WHERE agent=? AND message=?",
            params![agent, message],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(io)?;
    existing
        .map(|(previous, state)| {
            if previous == fingerprint {
                Ok(state)
            } else {
                Err(ErrorCode::IdempotencyConflict)
            }
        })
        .transpose()
}

/// Map a stored ordinary-input state to its admission outcome.
/// # Errors
/// Returns unsupported format for an unknown persisted state.
fn receipt(state: &str) -> Result<Receipt, ErrorCode> {
    match state {
        "queued" | "accepted" => Ok(Receipt::Accepted),
        "claimed" | "uncertain" => Ok(Receipt::Uncertain),
        "rejected" | "cancelled" => Ok(Receipt::Rejected),
        _ => Err(ErrorCode::UnsupportedFormat),
    }
}

#[cfg(test)]
mod tests;
