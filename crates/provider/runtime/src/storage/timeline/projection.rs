//! Transactional, rebuildable display groups and source windows for bounded page reads.

use rusqlite::{Connection, OptionalExtension, params};

use crate::protocol::timeline::FetchRequest;
use crate::timeline_projection::page::{Header, Page};
use crate::timeline_projection::{
    Entry, MAX_INTERRUPTIONS, continues_reply, identity, interrupts_reply, merge_adjacent,
    merge_continued, merge_identity,
};

use super::{ErrorCode, Row, Timeline, epoch, io};

mod query;

// Oversized text groups always use the bounded source fallback. Avoid rewriting their entire
// accumulated text for every delta; the complete source text stays in display_sources.
const MAX_GROUP_BYTES: usize = 900 * 1024;

impl Timeline {
    /// Read one display page in a consistent generation, with an envelope-derived byte budget.
    /// Legacy databases build their derived index once; subsequent reads and reopenings reuse it.
    /// `scope` selects an Agent or child timeline; `request` sets display limits and cursors.
    /// `budget` receives the consistent header and latest task snapshot, returning the remaining
    /// response bytes. A null snapshot means this generation has no canonical task list.
    /// # Errors
    /// Returns storage, malformed derived-data or response-budget errors.
    pub(crate) fn page(
        &self,
        request: &FetchRequest,
        scope: &str,
        budget: impl FnOnce(&Header, serde_json::Value) -> Result<usize, ErrorCode>,
    ) -> Result<Page, ErrorCode> {
        let mut database = self.database.lock().map_err(io)?;
        let transaction = database.transaction().map_err(io)?;
        ensure(&transaction, scope)?;
        let header = Header::new(
            request,
            epoch(&transaction, scope)?,
            query::bounds(&transaction, scope)?,
        );
        let tasks = query::tasks(&transaction, scope, &header.epoch)?;
        let bytes = budget(&header, tasks)?;
        let mut page = query::read(&transaction, scope, request, &header, bytes)?;
        if !page.has_older && page.start_seq.is_some() {
            page.has_older = transaction
                .query_row(
                    "SELECT older IS NOT NULL FROM timelines WHERE agent=?",
                    [scope],
                    |row| row.get(0),
                )
                .map_err(io)?;
        }
        transaction.commit().map_err(io)?;
        Ok(page)
    }
}

/// Remove derived state for `agent` on the caller's transaction; canonical rows stay intact.
/// Returns storage errors when a derived table cannot be cleared.
pub(super) fn clear(database: &Connection, agent: &str) -> Result<(), ErrorCode> {
    for table in [
        "projection_heads",
        "display_entries",
        "display_ranges",
        "display_sources",
    ] {
        database
            .execute(&format!("DELETE FROM {table} WHERE agent=?"), [agent])
            .map_err(io)?;
    }
    Ok(())
}

/// Rebuild `agent`'s derived state only if its persisted epoch differs from canonical storage.
/// Uses the caller's transaction and returns storage or source decoding errors.
pub(super) fn ensure(database: &Connection, agent: &str) -> Result<(), ErrorCode> {
    let epoch = epoch(database, agent)?;
    let indexed: Option<String> = database
        .query_row(
            "SELECT epoch FROM projection_heads WHERE agent=?",
            [agent],
            |row| row.get(0),
        )
        .optional()
        .map_err(io)?;
    if indexed.as_deref() == Some(epoch.as_str()) {
        return Ok(());
    }
    clear(database, agent)?;
    for row in super::progress::read(database, agent)? {
        append(database, agent, &row)?;
    }
    database
        .execute(
            "INSERT INTO projection_heads VALUES(?,?)",
            params![agent, epoch],
        )
        .map_err(io)?;
    Ok(())
}

/// Incrementally project a normalized source `row` for `agent` in the caller's transaction.
/// Returns storage or derived-entry decoding errors; transaction rollback undoes all changes.
pub(super) fn append(database: &Connection, agent: &str, row: &Row) -> Result<(), ErrorCode> {
    let incoming = Entry::from(row);
    let key = identity(&incoming.item);
    let previous = if let Some(key) = &key {
        database
            .query_row(
                "SELECT entry,bytes FROM display_entries WHERE agent=? AND identity=? AND seq_start<?
             ORDER BY seq_start DESC LIMIT 1",
                params![agent, key, row.seq],
                stored,
            )
            .optional()
            .map_err(io)?
            .map(decoded)
            .transpose()?
    } else {
        text_predecessor(database, agent, &incoming)?
    };
    let mut entry = incoming.clone();
    let mut oversized = false;
    if let Some(Stored {
        entry: mut previous,
        bytes,
        interruptions,
    }) = previous
    {
        let merged = if key.is_some() {
            merge_identity(&mut previous, &incoming)
        } else {
            oversized = bytes > MAX_GROUP_BYTES;
            let mut fragment = incoming.clone();
            if oversized {
                fragment.item["text"] = serde_json::json!("");
            }
            merge_adjacent(&mut previous, &fragment)
                || merge_continued(&mut previous, &fragment, interruptions)
        };
        if merged {
            entry = previous;
        } else {
            oversized = false;
        }
    }
    let encoded = serde_json::to_string(&entry).map_err(io)?;
    let bytes = encoded.len();
    let encoded = if (oversized || bytes > MAX_GROUP_BYTES)
        && matches!(
            entry.item["type"].as_str(),
            Some("assistant_message" | "reasoning")
        ) {
        oversized = true;
        entry.item["text"] = serde_json::json!("");
        serde_json::to_string(&entry).map_err(io)?
    } else {
        encoded
    };
    database
        .execute(
            "INSERT INTO display_entries VALUES(?,?,?,?,?,?)
         ON CONFLICT(agent,seq_start) DO UPDATE SET seq_end=excluded.seq_end,
             entry=excluded.entry,bytes=excluded.bytes",
            params![
                agent,
                entry.seq_start,
                entry.seq_end,
                key,
                encoded,
                if oversized {
                    MAX_GROUP_BYTES + 1
                } else {
                    bytes
                }
            ],
        )
        .map_err(io)?;
    let source_bytes = serde_json::to_string(&incoming).map_err(io)?.len();
    database
        .execute(
            "INSERT INTO display_sources VALUES(?,?,?,?,?)",
            params![
                agent,
                row.seq,
                row.provider,
                serde_json::to_string(&row.entry).map_err(io)?,
                source_bytes
            ],
        )
        .map_err(io)?;
    append_range(database, agent, row.seq, entry.seq_start)
}

/// The stored display group that the text row `incoming` of `agent` may extend: the group
/// before it, and for an assistant fragment, the one before at most [`MAX_INTERRUPTIONS`]
/// groups that interrupted the stream. A reply joined across interruptions is placed before
/// them, so both a fragment that continues it and one adjacent to its end find it there.
///
/// # Returns
///
/// The group, with how many source rows of interrupting groups lie between it and the row;
/// `None` when no group precedes the row or only interruptions do within that bound.
///
/// # Errors
///
/// Returns storage or derived-entry decoding errors.
fn text_predecessor(
    database: &Connection,
    agent: &str,
    incoming: &Entry,
) -> Result<Option<Stored>, ErrorCode> {
    let reply = incoming.item["type"] == "assistant_message";
    let limit = if reply { MAX_INTERRUPTIONS + 1 } else { 1 };
    let mut query = database
        .prepare_cached(
            "SELECT entry,bytes FROM display_entries WHERE agent=? AND seq_start<?
             ORDER BY seq_start DESC LIMIT ?",
        )
        .map_err(io)?;
    let mut groups = query
        .query(params![agent, incoming.seq_start, limit])
        .map_err(io)?;
    while let Some(group) = groups.next().map_err(io)? {
        let mut group = decoded(stored(group).map_err(io)?)?;
        if reply && interrupts_reply(&group.entry.item) {
            continue;
        }
        group.interruptions = interrupting_rows(database, agent, &group.entry, incoming)?;
        return Ok(Some(group));
    }
    Ok(None)
}

/// How many source rows of `agent` between the end of `previous` and the start of `incoming`
/// belong to groups that interrupt a reply, wherever those groups are placed: a record made
/// before the reply and updated in place while it streams interrupts it too. Zero without
/// reading when the two are adjacent or cannot be one reply.
///
/// # Errors
///
/// Returns storage errors.
fn interrupting_rows(
    database: &Connection,
    agent: &str,
    previous: &Entry,
    incoming: &Entry,
) -> Result<u64, ErrorCode> {
    if previous.seq_end.saturating_add(1) >= incoming.seq_start
        || !continues_reply(previous, incoming)
    {
        return Ok(0);
    }
    database
        .prepare_cached(
            // A range holds rows of one group, so none reaches across the end of `previous`:
            // the ranges between the two all start after it, which the primary key bounds.
            "SELECT COALESCE(SUM(MIN(r.end_seq, ?3 - 1) - r.start_seq + 1), 0)
             FROM display_ranges r
             JOIN display_entries e ON e.agent = r.agent AND e.seq_start = r.entry_seq
             WHERE r.agent = ?1 AND r.start_seq > ?2 AND r.start_seq < ?3
               AND json_extract(e.entry, '$.item.type') IN ('notification', 'plugin')",
        )
        .map_err(io)?
        .query_row(
            params![agent, previous.seq_end, incoming.seq_start],
            |row| row.get(0),
        )
        .map_err(io)
}

/// A stored display group that an incoming source row may extend.
#[derive(Debug)]
struct Stored {
    entry: Entry,
    /// Stored size of the group.
    bytes: usize,
    /// Source rows of interrupting groups between the group and the incoming row.
    interruptions: u64,
}

/// Decode a stored display group, keeping its byte count.
fn decoded((encoded, bytes): (String, usize)) -> Result<Stored, ErrorCode> {
    Ok(Stored {
        entry: serde_json::from_str(&encoded).map_err(io)?,
        bytes,
        interruptions: 0,
    })
}

fn append_range(
    database: &Connection,
    agent: &str,
    seq: u64,
    entry_seq: u64,
) -> Result<(), ErrorCode> {
    let extended = database
        .execute(
            "UPDATE display_ranges SET end_seq=? WHERE agent=?
         AND start_seq=(SELECT MAX(start_seq) FROM display_ranges WHERE agent=? AND start_seq<? )
         AND end_seq=? AND entry_seq=?",
            params![seq, agent, agent, seq, seq.saturating_sub(1), entry_seq],
        )
        .map_err(io)?;
    if extended == 0 {
        database
            .execute(
                "INSERT INTO display_ranges VALUES(?,?,?,?)",
                params![agent, seq, seq, entry_seq],
            )
            .map_err(io)?;
    }
    Ok(())
}

fn stored(row: &rusqlite::Row<'_>) -> rusqlite::Result<(String, usize)> {
    Ok((row.get(0)?, row.get(1)?))
}

#[cfg(test)]
mod tests;
