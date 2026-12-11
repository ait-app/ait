//! Who submitted each input, kept beside the timeline rows it never changes.
//!
//! The API layer names the sender of an input a person submits. Native history stays
//! authoritative for `user_message` rows and is compared with them field by field, so a sender
//! lives here and is merged only into the display copy of its row.

use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;

use super::{ErrorCode, Timeline, io};
use provider_core::protocol::timeline::NativeItem;

/// Largest serialized sender; the API layer writes a handful of short fields.
const MAX_SENDER_BYTES: usize = 4096;

impl Timeline {
    /// Record who submitted input `message` to `agent`, before the input reaches the provider.
    ///
    /// The first sender recorded for an input stands, so a retry cannot rename it.
    /// # Errors
    /// Returns `InvalidMessage` for a sender that is not a bounded object, or storage errors.
    pub(crate) fn attribute_input(
        &self,
        agent: &str,
        message: &str,
        sender: &Value,
    ) -> Result<(), ErrorCode> {
        if !sender.is_object() {
            return Err(ErrorCode::InvalidMessage);
        }
        let encoded = serde_json::to_string(sender).map_err(io)?;
        if encoded.len() > MAX_SENDER_BYTES {
            return Err(ErrorCode::InvalidMessage);
        }
        self.database
            .lock()
            .map_err(io)?
            .execute(
                "INSERT OR IGNORE INTO input_senders(agent,message,sender) VALUES(?,?,?)",
                params![agent, message, encoded],
            )
            .map_err(io)?;
        Ok(())
    }

    /// Bind an admitted input to its native turn. Each input occupies one position, including
    /// unsigned input and input without a receipt key. Retrying a receipt keeps its position.
    /// # Errors
    /// Returns storage errors or an invalid stored sender.
    pub(crate) fn admit_input(
        &self,
        agent: &str,
        message: Option<&str>,
        turn: &str,
    ) -> Result<(), ErrorCode> {
        let generated_key;
        let message = if let Some(key) = message {
            key
        } else {
            generated_key = uuid::Uuid::new_v4().to_string();
            &generated_key
        };
        // SQLite assigns a fresh rowid to the proposed insert. A sender registered before
        // admission takes that position exactly once, even if other inputs registered later
        // were admitted first. JSON null records an unsigned input in the same queue.
        let database = self.database.lock().map_err(io)?;
        let encoded = database.query_row(
            "INSERT INTO input_senders(agent,message,turn,sender) VALUES(?1,?2,?3,'null')
             ON CONFLICT(agent,message) DO UPDATE SET
                 rowid=CASE WHEN turn IS NULL THEN excluded.rowid ELSE input_senders.rowid END,
                 turn=coalesce(turn,excluded.turn)
             RETURNING sender",
            params![agent, message, turn],
            |row| row.get::<_, String>(0),
        );
        let mut senders = self.turn_senders.lock().map_err(io)?;
        senders.remove(agent);
        if let Some(sender) = serde_json::from_str(&encoded.map_err(io)?).map_err(io)? {
            senders.insert(agent.to_owned(), sender);
        }
        Ok(())
    }
}

/// An event of a turn, such as its end or a permission request, is owed to whoever sent the
/// input the Agent last admitted. Kept in memory: after a restart nothing is owed until the next
/// input.
impl model::hub::TurnSenders for Timeline {
    fn turn_sender(&self, agent: &str) -> Option<Value> {
        self.turn_senders.lock().ok()?.get(agent).cloned()
    }
}

/// Add the recorded sender to the display copy `entry` of a `user_message` of `agent`.
///
/// A row names its input by the client message ID when the provider echoes one. Otherwise it is
/// the next unseen input of its turn, in the order the turn admitted them. Either way the row is
/// then remembered by the provider's message ID, or its key, so rebuilt native history that
/// keeps neither the client ID nor the turn still finds its sender. Other items, and inputs
/// nobody was recorded for, stay unchanged.
/// # Errors
/// Returns storage errors, or an invalid stored sender.
pub(super) fn attribute(
    database: &Connection,
    agent: &str,
    entry: &mut NativeItem,
) -> Result<(), ErrorCode> {
    if entry.item["type"] != "user_message" {
        return Ok(());
    }
    let client = entry.item["clientMessageId"].as_str();
    let native = entry.item["messageId"].as_str().unwrap_or(&entry.key);
    let read = |row: &rusqlite::Row<'_>| Ok((row.get(0)?, row.get(1)?, row.get(2)?));
    let mut recorded: Option<(String, String, bool)> = database
        .query_row(
            "SELECT message,sender,native IS NULL FROM input_senders
             WHERE agent=?1 AND (message=?2 OR native=?3) ORDER BY message IS ?2 DESC LIMIT 1",
            params![agent, client, native],
            read,
        )
        .optional()
        .map_err(io)?;
    if recorded.is_none()
        && client.is_none()
        && let Some(turn) = entry.turn_id.as_deref()
    {
        recorded = database
            .query_row(
                "SELECT message,sender,1 FROM input_senders
                 WHERE agent=?1 AND turn=?2 AND native IS NULL ORDER BY rowid LIMIT 1",
                params![agent, turn],
                read,
            )
            .optional()
            .map_err(io)?;
    }
    let Some((message, sender, unseen)) = recorded else {
        return Ok(());
    };
    if unseen {
        database
            .execute(
                "UPDATE input_senders SET native=?3 WHERE agent=?1 AND message=?2",
                params![agent, message, native],
            )
            .map_err(io)?;
    }
    if let Some(sender) = serde_json::from_str(&sender).map_err(io)? {
        entry.item["sender"] = sender;
    }
    Ok(())
}

#[cfg(test)]
mod tests;
