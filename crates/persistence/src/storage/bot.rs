//! Atomic Bot catalog, receipts, notification logs, tickets and workspace-keyed memory.

use std::fs;
use std::path::{Path, PathBuf};

use domain::bot::notification::NotificationLog;
use domain::bot::review_status::ReviewStatus;
use domain::bot::ticket::Ticket;
use domain::bot::{Catalog, Conversation, Turn};
use domain::{BotId, BotTurnId, ChannelId, ConversationId, TicketId};
use model::bot::{StorageError, Store};
use serde::{Serialize, de::DeserializeOwned};
use sha2::{Digest, Sha256};

use crate::{File, single::Error};

const RECORD_LIMIT: u64 = 2 * 1024 * 1024;
const MEMORY_LIMIT: u64 = 32 * 1024;
const SECRET_LIMIT: u64 = 4096;

/// Concrete local storage installed only by the daemon composition root.
#[derive(Debug, Clone)]
pub struct FileStore {
    root: PathBuf,
}

impl FileStore {
    /// Select a daemon-owned directory; no I/O is performed until the store is used.
    #[must_use]
    pub fn new(root: PathBuf) -> Self {
        Self { root }
    }
}

/// Owner-only secret files, one per channel, installed by the daemon composition root.
#[derive(Debug, Clone)]
pub struct SecretFiles {
    root: PathBuf,
    limit: u64,
}

impl SecretFiles {
    /// Select a daemon-owned directory; no I/O is performed until a secret is used.
    #[must_use]
    pub fn new(root: PathBuf) -> Self {
        Self::with_limit(root, SECRET_LIMIT)
    }

    /// Select a secret directory whose values may use a different byte limit.
    #[must_use]
    pub fn with_limit(root: PathBuf, limit: u64) -> Self {
        Self { root, limit }
    }

    fn path(&self, channel: ChannelId) -> PathBuf {
        self.root.join(channel.to_string())
    }

    /// Atomically replace `channel`'s secret; the file and directory are owner-only on Unix.
    /// # Errors
    /// Returns a safe storage error without echoing the secret.
    pub fn save(&self, channel: ChannelId, secret: &str) -> Result<(), StorageError> {
        if u64::try_from(secret.len()).map_or(true, |length| length > self.limit) {
            return Err(StorageError);
        }
        fs::create_dir_all(&self.root).map_err(|_| StorageError)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&self.root, fs::Permissions::from_mode(0o700))
                .map_err(|_| StorageError)?;
        }
        File::new(self.path(channel))
            .write(secret.as_bytes())
            .map_err(|_| StorageError)
    }

    /// Read `channel`'s secret.
    /// # Errors
    /// Returns a safe storage error when the secret is absent, oversized or unreadable.
    pub fn load(&self, channel: ChannelId) -> Result<String, StorageError> {
        let bytes = File::new(self.path(channel))
            .read_limited(self.limit)
            .map_err(|_| StorageError)?;
        String::from_utf8(bytes).map_err(|_| StorageError)
    }

    /// Remove `channel`'s secret; an absent secret is not an error.
    /// # Errors
    /// Returns a safe storage error when an existing secret cannot be removed.
    pub fn delete(&self, channel: ChannelId) -> Result<(), StorageError> {
        match fs::remove_file(self.path(channel)) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err(StorageError),
        }
    }
}

impl Store for FileStore {
    fn catalog(&self) -> Result<Catalog, StorageError> {
        read(&self.root.join("catalog.json")).map(Option::unwrap_or_default)
    }
    fn save_catalog(&self, catalog: &Catalog) -> Result<(), StorageError> {
        write(&self.root.join("catalog.json"), catalog)
    }
    fn conversations(&self) -> Result<Vec<Conversation>, StorageError> {
        records(&self.root.join("conversations"))
    }
    fn save_conversation(&self, conversation: &Conversation) -> Result<(), StorageError> {
        write(
            &self
                .root
                .join("conversations")
                .join(format!("{}.json", conversation.id)),
            conversation,
        )
    }
    fn delete_conversation(&self, id: ConversationId) -> Result<(), StorageError> {
        let absent = |result: std::io::Result<()>| match result {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(StorageError),
            _ => Ok(()),
        };
        // The turns go first: a failure there leaves the conversation record in place, so the
        // caller can retry instead of holding an index entry for a deleted conversation.
        absent(fs::remove_dir_all(
            self.root.join("turns").join(id.to_string()),
        ))?;
        absent(fs::remove_file(
            self.root.join("conversations").join(format!("{id}.json")),
        ))
    }
    fn turns(&self, id: ConversationId) -> Result<Vec<Turn>, StorageError> {
        let mut turns = Vec::new();
        self.scan_turns(id, &mut |turn| {
            turns.push(turn);
            Ok(())
        })?;
        Ok(turns)
    }
    fn scan_turns(
        &self,
        id: ConversationId,
        visitor: &mut dyn FnMut(Turn) -> Result<(), StorageError>,
    ) -> Result<(), StorageError> {
        visit_records(&self.root.join("turns").join(id.to_string()), visitor)
    }
    fn turn(&self, conversation: ConversationId, id: BotTurnId) -> Result<Turn, StorageError> {
        read(
            &self
                .root
                .join("turns")
                .join(conversation.to_string())
                .join(format!("{id}.json")),
        )?
        .ok_or(StorageError)
    }
    fn save_turn(&self, turn: &Turn) -> Result<(), StorageError> {
        write(
            &self
                .root
                .join("turns")
                .join(turn.conversation_id.to_string())
                .join(format!("{}.json", turn.id)),
            turn,
        )
    }
    fn memory(&self, workspace: &str) -> Result<String, StorageError> {
        match File::new(self.memory_path(workspace)).read_limited(MEMORY_LIMIT) {
            Ok(bytes) => String::from_utf8(bytes).map_err(|_| StorageError),
            Err(Error::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => {
                Ok(String::new())
            }
            Err(Error::Io(_) | Error::TooLarge) => Err(StorageError),
        }
    }
    fn save_memory(&self, workspace: &str, text: &str) -> Result<(), StorageError> {
        if text.len() > usize::try_from(MEMORY_LIMIT).map_err(|_| StorageError)?
            || text.contains('\0')
        {
            return Err(StorageError);
        }
        File::new(self.memory_path(workspace))
            .write(text.as_bytes())
            .map_err(|_| StorageError)
    }
    fn delete_memory(&self, workspace: &str) -> Result<(), StorageError> {
        remove(&self.memory_path(workspace))
    }
    fn notification_logs(&self) -> Result<Vec<NotificationLog>, StorageError> {
        records(&self.root.join("notifications"))
    }
    fn save_notification_log(&self, log: &NotificationLog) -> Result<(), StorageError> {
        write(&self.notification_path(log.bot_id), log)
    }
    fn delete_notification_log(&self, bot: BotId) -> Result<(), StorageError> {
        remove(&self.notification_path(bot))
    }
    fn scan_tickets(
        &self,
        visitor: &mut dyn FnMut(Ticket) -> Result<(), StorageError>,
    ) -> Result<(), StorageError> {
        let mut bots = match fs::read_dir(self.root.join("tickets")) {
            Ok(bots) => bots,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(_) => return Err(StorageError),
        };
        bots.try_for_each(|bot| {
            let bot = bot.map_err(|_| StorageError)?;
            if bot.file_type().map_err(|_| StorageError)?.is_dir() {
                visit_records(&bot.path(), visitor)
            } else {
                Ok(())
            }
        })
    }
    fn ticket(&self, bot: BotId, id: TicketId) -> Result<Ticket, StorageError> {
        read(&self.ticket_path(bot, id))?.ok_or(StorageError)
    }
    fn save_ticket(&self, ticket: &Ticket) -> Result<(), StorageError> {
        write(&self.ticket_path(ticket.bot_id, ticket.id), ticket)
    }
    fn delete_ticket(&self, bot: BotId, id: TicketId) -> Result<(), StorageError> {
        remove(&self.ticket_path(bot, id))
    }
    fn delete_tickets(&self, bot: BotId) -> Result<(), StorageError> {
        match fs::remove_dir_all(self.tickets_path(bot)) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err(StorageError),
        }
    }
    fn review_statuses(&self) -> Result<Vec<ReviewStatus>, StorageError> {
        let mut statuses = Vec::new();
        let channels = match fs::read_dir(self.root.join("review-status")) {
            Ok(channels) => channels,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(statuses),
            Err(_) => return Err(StorageError),
        };
        for channel in channels {
            let channel = channel.map_err(|_| StorageError)?;
            if channel.file_type().map_err(|_| StorageError)?.is_dir() {
                visit_records(&channel.path(), &mut |status| {
                    statuses.push(status);
                    Ok(())
                })?;
            }
        }
        Ok(statuses)
    }
    fn save_review_status(&self, status: &ReviewStatus) -> Result<(), StorageError> {
        let name = format!(
            "{:x}.json",
            Sha256::digest(format!(
                "{}#{}",
                status.key.repository, status.key.pull_number
            ))
        );
        write(
            &self.review_status_path(status.key.channel_id).join(name),
            status,
        )
    }
    fn delete_review_statuses(&self, channel: ChannelId) -> Result<(), StorageError> {
        match fs::remove_dir_all(self.review_status_path(channel)) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err(StorageError),
        }
    }
}

impl FileStore {
    fn review_status_path(&self, channel: ChannelId) -> PathBuf {
        self.root.join("review-status").join(channel.to_string())
    }
    fn tickets_path(&self, bot: BotId) -> PathBuf {
        self.root.join("tickets").join(bot.to_string())
    }
    fn ticket_path(&self, bot: BotId, id: TicketId) -> PathBuf {
        self.tickets_path(bot).join(format!("{id}.json"))
    }
    fn notification_path(&self, bot: BotId) -> PathBuf {
        self.root.join("notifications").join(format!("{bot}.json"))
    }
    fn memory_path(&self, workspace: &str) -> PathBuf {
        self.root
            .join("memory")
            .join(format!("{:x}.md", Sha256::digest(workspace.as_bytes())))
    }
}

/// Remove `path`; an absent file is not an error.
fn remove(path: &Path) -> Result<(), StorageError> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err(StorageError),
    }
}

fn read<T: DeserializeOwned>(path: &Path) -> Result<Option<T>, StorageError> {
    match File::new(path).read_limited(RECORD_LIMIT) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|_| StorageError),
        Err(Error::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(Error::Io(_) | Error::TooLarge) => Err(StorageError),
    }
}

fn write<T: Serialize>(path: &Path, value: &T) -> Result<(), StorageError> {
    let bytes = serde_json::to_vec(value).map_err(|_| StorageError)?;
    if bytes.len() > usize::try_from(RECORD_LIMIT).map_err(|_| StorageError)? {
        return Err(StorageError);
    }
    File::new(path).write(&bytes).map_err(|_| StorageError)
}

fn records<T: DeserializeOwned>(directory: &Path) -> Result<Vec<T>, StorageError> {
    let mut records = Vec::new();
    visit_records(directory, &mut |record| {
        records.push(record);
        Ok(())
    })?;
    Ok(records)
}

fn visit_records<T: DeserializeOwned>(
    directory: &Path,
    visitor: &mut dyn FnMut(T) -> Result<(), StorageError>,
) -> Result<(), StorageError> {
    let entries = match fs::read_dir(directory) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(_) => return Err(StorageError),
    };
    entries
        .filter_map(|entry| match entry {
            Ok(entry)
                if entry
                    .path()
                    .extension()
                    .is_some_and(|extension| extension == "json") =>
            {
                Some(Ok(entry))
            }
            Ok(_) => None,
            Err(error) => Some(Err(error)),
        })
        .try_for_each(|entry| {
            let path = entry.map_err(|_| StorageError)?.path();
            visitor(read(&path)?.ok_or(StorageError)?)
        })
}

#[cfg(test)]
mod tests;
