//! Durable display projection that appends rows and replaces whole generations; native Provider
//! history remains authoritative.

pub(crate) mod activity;
mod export;
pub(crate) mod inbox;
pub(crate) mod pagination;
mod progress;
mod projection;
mod side_context;
pub(crate) mod subagents;

use std::borrow::Cow;
use std::path::Path;
use std::sync::{Arc, Mutex};

use model::ErrorCode;
use model::events::EventHub;
use rusqlite::{CachedStatement, Connection, OptionalExtension, params};
use serde_json::json;
use uuid::Uuid;

use provider_core::protocol::timeline::NativeItem;

/// Maximum serialized native display entry, shared by completed and incremental storage.
pub(crate) const MAX_ENTRY_BYTES: usize = 768 * 1024;

/// Immutable timeline row with a stable sequence in a durable generation.
#[derive(Debug, Clone, PartialEq)]
pub struct Row {
    /// Sequence assigned at the first committed observation.
    pub seq: u64,
    /// Provider that produced this display history.
    pub provider: String,
    /// Original normalized native or plugin display entry.
    pub entry: NativeItem,
}

/// Shared SQLite projection and its post-commit observers.
#[derive(Debug, Clone)]
pub struct Timeline {
    database: Arc<Mutex<Connection>>,
    events: EventHub,
    /// Serializes native identity registration across independent readers and session lanes.
    pub(crate) registration: Arc<Mutex<()>>,
}

impl Timeline {
    /// Open a dedicated projection database at `path`, creating its parent directories.
    /// # Errors
    /// Returns Agent I/O errors for unreadable, incompatible or unwritable storage.
    pub fn open(path: &Path) -> Result<Self, ErrorCode> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(io)?;
        }
        for candidate in [
            path.to_path_buf(),
            std::path::PathBuf::from(format!("{}-wal", path.display())),
            std::path::PathBuf::from(format!("{}-shm", path.display())),
        ] {
            match std::fs::symlink_metadata(candidate) {
                Ok(metadata) if !metadata.is_file() || metadata.file_type().is_symlink() => {
                    return Err(ErrorCode::AgentIo);
                }
                Ok(_) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(_) => return Err(ErrorCode::AgentIo),
            }
        }
        Self::initialize(Connection::open(path).map_err(io)?)
    }

    /// Construct isolated in-memory storage for embedded hosts and tests.
    /// # Errors
    /// Returns Agent I/O errors if SQLite cannot allocate its database.
    pub(crate) fn memory() -> Result<Self, ErrorCode> {
        Self::initialize(Connection::open_in_memory().map_err(io)?)
    }

    fn initialize(database: Connection) -> Result<Self, ErrorCode> {
        let version: i64 = database
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .map_err(io)?;
        let application: i64 = database
            .query_row("PRAGMA application_id", [], |row| row.get(0))
            .map_err(io)?;
        let tables: i64 = database.query_row("SELECT count(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'", [], |row|row.get(0)).map_err(io)?;
        if !matches!(
            (version, application, tables),
            (0, 0, 0)
                | (1, 0x4154_544C, 2)
                | (2, 0x4154_544C, 3)
                | (3, 0x4154_544C, 4)
                | (4, 0x4154_544C, 5)
                | (5, 0x4154_544C, 6)
                | (6..=10, 0x4154_544C, 10)
        ) {
            return Err(ErrorCode::UnsupportedFormat);
        }
        database
            .execute_batch(
                "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; BEGIN IMMEDIATE;
            CREATE TABLE IF NOT EXISTS timelines(agent TEXT PRIMARY KEY, epoch TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS entries(agent TEXT NOT NULL, seq INTEGER NOT NULL,
                identity TEXT NOT NULL, provider TEXT NOT NULL, entry TEXT NOT NULL,
                PRIMARY KEY(agent,seq), UNIQUE(agent,identity));
            CREATE TABLE IF NOT EXISTS retired_entries(agent TEXT NOT NULL, epoch TEXT NOT NULL,
                seq INTEGER NOT NULL, identity TEXT NOT NULL, provider TEXT NOT NULL, entry TEXT NOT NULL,
                PRIMARY KEY(agent,epoch,seq));
            CREATE INDEX IF NOT EXISTS entries_client_id ON entries(agent,json_extract(entry,'$.item.clientMessageId'))
                WHERE json_valid(entry) AND json_extract(entry,'$.item.type')='user_message';
            CREATE INDEX IF NOT EXISTS retired_client_id ON retired_entries(agent,json_extract(entry,'$.item.clientMessageId'))
                WHERE json_valid(entry) AND json_extract(entry,'$.item.type')='user_message';
            CREATE TABLE IF NOT EXISTS progress(agent TEXT NOT NULL, seq INTEGER NOT NULL,
                identity TEXT NOT NULL, native_key TEXT NOT NULL, provider TEXT NOT NULL,
                entry TEXT NOT NULL, PRIMARY KEY(agent,seq), UNIQUE(agent,identity));
            CREATE INDEX IF NOT EXISTS progress_native ON progress(agent,native_key,seq);
            CREATE TABLE IF NOT EXISTS input_receipts(seq INTEGER PRIMARY KEY AUTOINCREMENT,
                agent TEXT NOT NULL, message TEXT NOT NULL, fingerprint TEXT NOT NULL,
                prompt TEXT, state TEXT NOT NULL, is_creation INTEGER NOT NULL DEFAULT 0, UNIQUE(agent,message));
            CREATE INDEX IF NOT EXISTS queued_inputs ON input_receipts(state,agent,seq);
            CREATE TABLE IF NOT EXISTS provider_subagents(agent TEXT NOT NULL, child TEXT NOT NULL,
                descriptor TEXT NOT NULL, host_agent TEXT, host_observed INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(agent,child));
            CREATE TABLE IF NOT EXISTS projection_heads(agent TEXT PRIMARY KEY, epoch TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS display_entries(agent TEXT NOT NULL, seq_start INTEGER NOT NULL,
                seq_end INTEGER NOT NULL, identity TEXT, entry TEXT NOT NULL, bytes INTEGER NOT NULL,
                PRIMARY KEY(agent,seq_start));
            CREATE INDEX IF NOT EXISTS display_identity ON display_entries(agent,identity,seq_start);
            CREATE INDEX IF NOT EXISTS display_end ON display_entries(agent,seq_end,seq_start);
            CREATE TABLE IF NOT EXISTS display_ranges(agent TEXT NOT NULL, start_seq INTEGER NOT NULL,
                end_seq INTEGER NOT NULL, entry_seq INTEGER NOT NULL, PRIMARY KEY(agent,start_seq));
            CREATE TABLE IF NOT EXISTS display_sources(agent TEXT NOT NULL, seq INTEGER NOT NULL,
                provider TEXT NOT NULL, entry TEXT NOT NULL, bytes INTEGER NOT NULL,
                PRIMARY KEY(agent,seq));
            CREATE INDEX IF NOT EXISTS display_todos ON display_sources(agent,seq)
                WHERE CASE WHEN json_valid(entry)
                    THEN json_extract(entry,'$.item.type')='todo' ELSE 0 END;
            PRAGMA application_id=1096045644;",
            )
            .map_err(io)?;
        for (column, migration) in [
            (
                "host_agent",
                "ALTER TABLE provider_subagents ADD COLUMN host_agent TEXT;",
            ),
            (
                "host_observed",
                "ALTER TABLE provider_subagents ADD COLUMN host_observed INTEGER NOT NULL DEFAULT 1;",
            ),
        ] {
            let present: bool = database.query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info('provider_subagents') WHERE name=?)", [column], |row| row.get(0)).map_err(io)?;
            if !present {
                database.execute_batch(migration).map_err(io)?;
            }
        }
        pagination::migrate(&database)?;
        inbox::migrate(&database)?;
        database.execute_batch("CREATE INDEX IF NOT EXISTS provider_subagents_host ON provider_subagents(host_agent); PRAGMA user_version=10; COMMIT;").map_err(io)?;
        super::reuse_statements(&database).map_err(io)?;
        Ok(Self {
            database: Arc::new(Mutex::new(database)),
            events: EventHub::default(),
            registration: Arc::default(),
        })
    }

    /// Return the event producer shared by this projection's subscribers.
    #[must_use]
    pub fn events(&self) -> EventHub {
        self.events.clone()
    }

    /// The same projection whose events, through every clone of the result, can be held back
    /// until the state they describe is committed; see [`EventHub::scoped`].
    #[must_use]
    pub(crate) fn scoped(&self) -> Self {
        Self {
            events: self.events.scoped(),
            ..self.clone()
        }
    }

    /// Read the immutable generation and ordered rows, creating an empty generation if necessary.
    /// # Errors
    /// Returns storage or invalid persisted-data errors.
    pub fn read(&self, agent: &str) -> Result<(String, Vec<Row>), ErrorCode> {
        let database = self.database.lock().map_err(io)?;
        let epoch = epoch(&database, agent)?;
        Ok((epoch, progress::read(&database, agent)?))
    }

    /// Read the immutable generation and ordered rows belonging to `turn_id`.
    /// # Errors
    /// Returns storage or invalid persisted-data errors.
    pub(crate) fn turn_rows(
        &self,
        agent: &str,
        turn_id: &str,
    ) -> Result<(String, Vec<Row>), ErrorCode> {
        let database = self.database.lock().map_err(io)?;
        let epoch = epoch(&database, agent)?;
        Ok((epoch, progress::read_turn(&database, agent, turn_id)?))
    }

    /// Read the generation without loading or projecting its history rows.
    /// # Errors
    /// Returns storage errors when the generation cannot be read or initialized.
    pub(crate) fn generation(&self, agent: &str) -> Result<String, ErrorCode> {
        let database = self.database.lock().map_err(io)?;
        epoch(&database, agent)
    }

    /// Check for committed or incremental rows without loading the history or creating a generation.
    /// # Errors
    /// Returns storage errors when the source tables cannot be queried.
    pub(crate) fn has_entries(&self, agent: &str) -> Result<bool, ErrorCode> {
        self.database
            .lock()
            .map_err(io)?
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM entries WHERE agent=?1)
             OR EXISTS(SELECT 1 FROM progress WHERE agent=?1)",
                [agent],
                |row| row.get(0),
            )
            .map_err(io)
    }

    /// Read the first nonempty user text for `agent` from the current durable generation.
    /// Returns `None` for absent text and an I/O error for unreadable storage.
    pub(crate) fn first_user_text(&self, agent: &str) -> Result<Option<String>, ErrorCode> {
        let database = self.database.lock().map_err(io)?;
        let mut statement = database
            .prepare(
                "SELECT json_extract(entry, '$.item.text') FROM entries
                 WHERE agent = ?1 AND json_extract(entry, '$.item.type') = 'user_message'
                 AND json_type(entry, '$.item.text') = 'text' ORDER BY seq",
            )
            .map_err(io)?;
        let mut rows = statement.query([agent]).map_err(io)?;
        while let Some(row) = rows.next().map_err(io)? {
            let text: String = row.get(0).map_err(io)?;
            if text
                .chars()
                .any(|character| !character.is_whitespace() && !character.is_control())
            {
                return Ok(Some(text));
            }
        }
        Ok(None)
    }

    /// Reconcile native history, retaining host diagnostics, plugin rows and retired generations.
    /// An unchanged native prefix keeps its cursor; rewrites retire the old generation and publish
    /// a replacement event only after the transaction commits. No domain Message is changed.
    /// # Errors
    /// Returns conflicts, oversize data or storage errors without replacing the visible generation.
    pub(crate) fn reconcile(
        &self,
        agent: &str,
        provider: &str,
        entries: &[NativeItem],
    ) -> Result<String, ErrorCode> {
        self.reconcile_checked(agent, provider, entries, None)
    }

    fn reconcile_checked(
        &self,
        agent: &str,
        provider: &str,
        entries: &[NativeItem],
        expected: Option<&pagination::Checkpoint>,
    ) -> Result<String, ErrorCode> {
        let mut database = self.database.lock().map_err(io)?;
        let transaction = database.transaction().map_err(io)?;
        if let Some(expected) = expected {
            expected.verify(&transaction, agent)?;
        }
        let old_epoch = epoch(&transaction, agent)?;
        transaction
            .execute("UPDATE timelines SET older=NULL WHERE agent=?", [agent])
            .map_err(io)?;
        let previous = read_rows(&transaction, agent)?;
        let native: Vec<_> = previous
            .iter()
            .filter(|row| row.entry.item["type"] != "plugin" && !host_diagnostic(&row.entry))
            .collect();
        let mut prefix =
            progress::covered(&transaction, agent, entries)? && native.len() <= entries.len();
        if prefix {
            for (old, new) in native.iter().zip(entries) {
                if old.entry.key != new.key
                    || old.entry.turn_id != new.turn_id
                    || old.entry.item != attributed_entry(&transaction, agent, new)?.item
                {
                    prefix = false;
                    break;
                }
            }
        }
        if prefix {
            // The prefix was already matched against stored rows, including their receipts.
            let appended = append_rows(&transaction, agent, provider, &entries[native.len()..])?;
            transaction.commit().map_err(io)?;
            self.publish(&database, agent, &old_epoch, &appended.rows)?;
            return Ok(old_epoch);
        }
        let entries = progress::retain_timestamps(&transaction, agent, &previous, entries)?;
        let entries = retain_host_entries(entries, &previous);
        retire(&transaction, agent, &old_epoch)?;
        transaction
            .execute("DELETE FROM progress WHERE agent=?", [agent])
            .map_err(io)?;
        transaction
            .execute("DELETE FROM entries WHERE agent=?", [agent])
            .map_err(io)?;
        let replacement = renew(&transaction, agent)?;
        append_rows(&transaction, agent, provider, &entries)?;
        let plugins: Vec<_> = previous
            .into_iter()
            .filter(|row| row.entry.item["type"] == "plugin" && !turn_changes(&row.entry))
            .map(|row| row.entry)
            .collect();
        append_rows(&transaction, agent, provider, &plugins)?;
        transaction.commit().map_err(io)?;
        self.publish_replacement(&database, agent, &replacement)?;
        Ok(replacement)
    }

    /// Withdraw the completed and incremental rows of the native `keys` the provider retracted.
    /// Other rows keep their sequence. A removal retires the generation and publishes a
    /// replacement, so clients drop what they already showed; unknown keys change nothing.
    /// # Errors
    /// Returns storage errors without changing the visible generation.
    pub(crate) fn retract(&self, agent: &str, keys: &[String]) -> Result<(), ErrorCode> {
        if keys.is_empty() {
            return Ok(());
        }
        let keys = serde_json::to_string(keys).map_err(io)?;
        let mut database = self.database.lock().map_err(io)?;
        let transaction = database.transaction().map_err(io)?;
        let present: bool = transaction
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM entries WHERE agent=?1
                    AND identity IN (SELECT value FROM json_each(?2)))
                OR EXISTS(SELECT 1 FROM progress WHERE agent=?1
                    AND native_key IN (SELECT value FROM json_each(?2)))",
                params![agent, keys],
                |row| row.get(0),
            )
            .map_err(io)?;
        if !present {
            return Ok(());
        }
        retire(&transaction, agent, &epoch(&transaction, agent)?)?;
        transaction
            .execute(
                "DELETE FROM entries WHERE agent=?1 AND identity IN (SELECT value FROM json_each(?2))",
                params![agent, keys],
            )
            .map_err(io)?;
        transaction
            .execute(
                "DELETE FROM progress WHERE agent=?1 AND native_key IN (SELECT value FROM json_each(?2))",
                params![agent, keys],
            )
            .map_err(io)?;
        let replacement = renew(&transaction, agent)?;
        transaction.commit().map_err(io)?;
        self.publish_replacement(&database, agent, &replacement)
    }

    /// Tell observers of `agent`, and of the child bound to it, that `epoch` replaced the
    /// visible generation. The caller holds the database lock so events cannot reorder.
    fn publish_replacement(
        &self,
        database: &Connection,
        agent: &str,
        epoch: &str,
    ) -> Result<(), ErrorCode> {
        self.events.publish(
            agent,
            "agent.timeline.replacement",
            &json!({"agentId":agent,"epoch":epoch}),
        );
        if let Some(id) = subagents::binding(database, agent)? {
            self.events.publish(
                &id,
                "agent.timeline.replacement",
                &json!({"agentId":id,"epoch":epoch}),
            );
        }
        Ok(())
    }

    /// Delete every display generation, incremental item, input receipt and native child
    /// descriptor owned by a deleted Agent in one transaction, so a later Agent reusing its ID
    /// starts empty. Child timelines stay under their own scopes for observed children.
    /// # Errors
    /// Returns storage errors; nothing is deleted when any statement fails.
    pub(crate) fn forget(&self, agent: &str) -> Result<(), ErrorCode> {
        let mut database = self.database.lock().map_err(io)?;
        let transaction = database.transaction().map_err(io)?;
        for table in [
            "timelines",
            "entries",
            "retired_entries",
            "progress",
            "input_receipts",
            "provider_subagents",
        ] {
            transaction
                .execute(&format!("DELETE FROM {table} WHERE agent=?"), [agent])
                .map_err(io)?;
        }
        projection::clear(&transaction, agent)?;
        transaction.commit().map_err(io)
    }

    /// Append one idempotent host notice without starting a provider turn.
    /// # Errors
    /// Returns storage errors or a conflict for a changed notice with the same key.
    pub fn notify_pull_request(
        &self,
        agent: &str,
        provider: &str,
        key: &str,
        timestamp: &str,
        message: &str,
    ) -> Result<(), ErrorCode> {
        self.append(
            agent,
            provider,
            &[NativeItem {
                key: format!("host:pr:{key}"),
                turn_id: None,
                timestamp: timestamp.to_owned(),
                item: json!({"type":"notification","level":"info","message":message,"metadata":{"pullRequestFollow":true}}),
            }],
        )
        .map(|_| ())
    }

    /// Atomically append new source identities, deduplicating replay without rewriting old rows.
    /// Existing identities must retain their payload. Timestamp differences on replay are ignored.
    /// # Errors
    /// Returns conflicts for changed payloads and storage errors before publishing any event.
    pub(crate) fn append(
        &self,
        agent: &str,
        provider: &str,
        entries: &[NativeItem],
    ) -> Result<(String, Vec<u64>), ErrorCode> {
        let mut database = self.database.lock().map_err(io)?;
        let transaction = database.transaction().map_err(io)?;
        let epoch = epoch(&transaction, agent)?;
        let appended = append_rows(&transaction, agent, provider, entries)?;
        transaction.commit().map_err(io)?;
        self.publish(&database, agent, &epoch, &appended.rows)?;
        Ok((epoch, appended.positions))
    }

    fn publish(
        &self,
        database: &Connection,
        agent: &str,
        epoch: &str,
        rows: &[Row],
    ) -> Result<(), ErrorCode> {
        // The caller retains the database lock so concurrent commits cannot reorder events.
        let binding = subagents::binding(database, agent)?;
        for Row {
            seq,
            provider,
            entry,
        } in rows
        {
            let projected = crate::timeline_projection::ait_input(&entry.item);
            let item = projected.as_ref().unwrap_or(&entry.item);
            if let Some((parent, child)) = agent
                .strip_prefix("subagent:")
                .and_then(|scope| scope.split_once(':'))
            {
                self.events.publish(
                    parent,
                    "agent.provider_subagents.update",
                    &json!({
                    "kind":"timeline","parentAgentId":parent,"subagentId":child,"provider":provider,
                    "item":item,"timestamp":entry.timestamp,"seq":seq,"epoch":epoch}),
                );
                if binding.is_none() {
                    continue;
                }
            }
            let mut event = json!({"type":"timeline","provider":provider,"item":item});
            if let Some(turn) = &entry.turn_id {
                event["turnId"] = json!(turn);
            }
            self.events.publish(
                binding.as_deref().unwrap_or(agent),
                "agent_stream",
                &json!({"agentId":binding.as_deref().unwrap_or(agent),"event":event,
                "timestamp":entry.timestamp,"seq":seq,"epoch":epoch}),
            );
        }
        Ok(())
    }
}

fn host_diagnostic(entry: &NativeItem) -> bool {
    (entry.key.starts_with("host:pr:") && entry.item["type"] == "notification")
        || entry.key.starts_with("host:provider-failure:") && entry.item["type"] == "error"
}

fn turn_changes(entry: &NativeItem) -> bool {
    entry.key.starts_with("host:turn-changes:") && entry.item["type"] == "plugin"
}

fn retain_host_entries(entries: Vec<NativeItem>, previous: &[Row]) -> Vec<NativeItem> {
    use std::collections::BTreeMap;
    if !previous
        .iter()
        .any(|row| host_diagnostic(&row.entry) || turn_changes(&row.entry))
    {
        return entries;
    }
    let mut keys = BTreeMap::new();
    let mut turns = BTreeMap::new();
    for (index, entry) in entries.iter().enumerate() {
        keys.insert(entry.key.as_str(), index + 1);
        if let Some(turn) = entry.turn_id.as_deref() {
            turns.insert(turn, index + 1);
        }
    }
    let mut retained: BTreeMap<usize, Vec<NativeItem>> = BTreeMap::new();
    let mut predecessor = None;
    for row in previous {
        if host_diagnostic(&row.entry) || turn_changes(&row.entry) {
            let position = row
                .entry
                .turn_id
                .as_deref()
                .and_then(|turn| turns.get(turn).copied())
                .or_else(|| predecessor.and_then(|key| keys.get(key).copied()));
            // A rollback can remove the whole turn. Never move its file card to a later reply.
            if position.is_none() && turn_changes(&row.entry) {
                continue;
            }
            let position = position.unwrap_or(entries.len());
            retained
                .entry(position)
                .or_default()
                .push(row.entry.clone());
        } else if row.entry.item["type"] != "plugin" {
            predecessor = Some(row.entry.key.as_str());
        }
    }
    if retained.is_empty() {
        return entries;
    }
    let count = retained.values().map(Vec::len).sum::<usize>();
    let mut merged = Vec::with_capacity(entries.len() + count);
    for (index, entry) in entries.into_iter().enumerate() {
        if let Some(diagnostics) = retained.remove(&index) {
            merged.extend(diagnostics);
        }
        merged.push(entry);
    }
    merged.extend(retained.into_values().flatten());
    merged
}

fn read_rows(database: &Connection, agent: &str) -> Result<Vec<Row>, ErrorCode> {
    select_rows(
        database,
        [agent],
        "SELECT seq, provider, entry FROM entries WHERE agent=? ORDER BY seq",
    )
}

fn select_rows(
    database: &Connection,
    bindings: impl rusqlite::Params,
    sql: &str,
) -> Result<Vec<Row>, ErrorCode> {
    let mut query = cached(database, sql)?;
    let rows = query
        .query_map(bindings, |row| {
            Ok((
                row.get::<_, u64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(io)?;
    let entries = rows
        .map(|row| {
            let (seq, provider, entry) = row.map_err(io)?;
            Ok(Row {
                seq,
                provider,
                entry: serde_json::from_str(&entry).map_err(io)?,
            })
        })
        .collect::<Result<Vec<_>, ErrorCode>>()?;
    Ok(entries)
}

struct Appended {
    positions: Vec<u64>,
    /// Newly stored rows as displayed; replayed identities are absent.
    rows: Vec<Row>,
}

fn append_rows(
    transaction: &Connection,
    agent: &str,
    provider: &str,
    entries: &[NativeItem],
) -> Result<Appended, ErrorCode> {
    let next = progress::next(transaction, agent)?;
    insert_rows(transaction, agent, provider, entries, next)
}

/// Native history omits the Host's sender. Compare and persist the same projection so
/// replay of an unchanged message does not invalidate every connected client's cursor.
fn attributed_entry<'a>(
    database: &Connection,
    agent: &str,
    entry: &'a NativeItem,
) -> Result<Cow<'a, NativeItem>, ErrorCode> {
    let mut projected = Cow::Borrowed(entry);
    if entry.item["type"] == "user_message" {
        inbox::attribute(database, agent, &mut projected.to_mut().item)?;
    }
    Ok(projected)
}

fn insert_rows(
    transaction: &Connection,
    agent: &str,
    provider: &str,
    entries: &[NativeItem],
    mut next: u64,
) -> Result<Appended, ErrorCode> {
    projection::ensure(transaction, agent)?;
    let mut positions = Vec::with_capacity(entries.len());
    let mut rows = Vec::new();
    for entry in entries {
        let projected = attributed_entry(transaction, agent, entry)?;
        let entry = projected.as_ref();
        let existing: Option<(u64, String)> = cached(
            transaction,
            "SELECT seq,entry FROM entries WHERE agent=? AND identity=?",
        )?
        .query_row(params![agent, entry.key], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })
        .optional()
        .map_err(io)?;
        if let Some((seq, previous)) = existing {
            let previous: NativeItem = serde_json::from_str(&previous).map_err(io)?;
            if previous.item != entry.item || previous.turn_id != entry.turn_id {
                return Err(ErrorCode::IdempotencyConflict);
            }
            positions.push(seq);
            continue;
        }
        let bytes = serde_json::to_string(entry).map_err(io)?;
        if bytes.len() > MAX_ENTRY_BYTES {
            tracing::warn!(
                agent_id = agent,
                provider,
                item_type = entry.item["type"].as_str().unwrap_or("unknown"),
                size_bytes = bytes.len(),
                limit_bytes = MAX_ENTRY_BYTES,
                "Timeline item exceeds size limit"
            );
            return Err(ErrorCode::ResourceExhausted);
        }
        let projected = progress::completion(transaction, agent, entry)?;
        cached(
            transaction,
            "INSERT INTO entries(agent,seq,identity,provider,entry) VALUES(?,?,?,?,?)",
        )?
        .execute(params![agent, next, entry.key, provider, bytes])
        .map_err(io)?;
        rows.push(Row {
            seq: next,
            provider: provider.to_owned(),
            entry: projected,
        });
        positions.push(next);
        next = next.checked_add(1).ok_or(ErrorCode::ResourceExhausted)?;
    }
    projection::append(transaction, agent, &rows)?;
    Ok(Appended { positions, rows })
}

/// Keep a copy of `agent`'s current completed and incremental rows under `epoch`.
fn retire(database: &Connection, agent: &str, epoch: &str) -> Result<(), ErrorCode> {
    for table in ["entries", "progress"] {
        database
            .execute(
                &format!(
                    "INSERT INTO retired_entries SELECT agent,?,seq,identity,provider,entry \
                     FROM {table} WHERE agent=?"
                ),
                params![epoch, agent],
            )
            .map_err(io)?;
    }
    Ok(())
}

/// Start a new generation for `agent`, dropping derived display state, and return its epoch.
fn renew(database: &Connection, agent: &str) -> Result<String, ErrorCode> {
    projection::clear(database, agent)?;
    let epoch = Uuid::new_v4().to_string();
    database
        .execute(
            "UPDATE timelines SET epoch=? WHERE agent=?",
            params![epoch, agent],
        )
        .map_err(io)?;
    Ok(epoch)
}

fn epoch(database: &Connection, agent: &str) -> Result<String, ErrorCode> {
    if let Some(epoch) = cached(database, "SELECT epoch FROM timelines WHERE agent=?")?
        .query_row([agent], |row| row.get(0))
        .optional()
        .map_err(io)?
    {
        return Ok(epoch);
    }
    let epoch = Uuid::new_v4().to_string();
    database
        .execute(
            "INSERT INTO timelines(agent,epoch) VALUES(?,?)",
            params![agent, epoch],
        )
        .map_err(io)?;
    Ok(epoch)
}

/// Prepare `sql`, reusing the statement the connection compiled for an earlier call.
/// # Errors
/// Returns storage errors when the statement cannot be compiled.
fn cached<'a>(database: &'a Connection, sql: &str) -> Result<CachedStatement<'a>, ErrorCode> {
    database.prepare_cached(sql).map_err(io)
}

fn io<T>(_: T) -> ErrorCode {
    ErrorCode::AgentIo
}

#[cfg(test)]
mod tests;
