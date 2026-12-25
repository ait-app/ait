//! Transactional, rebuildable display groups and source windows for bounded page reads.

use rusqlite::{Connection, OptionalExtension, params};

use crate::protocol::timeline::FetchRequest;
use crate::timeline_projection::page::{Header, Page};
use crate::timeline_projection::{
    Entry, MAX_INTERRUPTIONS, continues_reply, identity, interrupts_reply, merge_adjacent,
    merge_continued, merge_identity,
};

use super::{ErrorCode, Row, Timeline, cached, epoch, io};

mod query;

// Oversized text groups always use the bounded source fallback. Avoid rewriting their entire
// accumulated text for every run; the complete source text stays in display_sources.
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

/// Bring `agent`'s derived state up to its canonical rows: rebuild it when its persisted epoch
/// differs, otherwise project only the incremental rows committed since the last call.
/// Incremental rows are the only ones stored ahead of their projection, so the last projected
/// source row marks where to continue.
/// Uses the caller's transaction and returns storage or source decoding errors.
pub(super) fn ensure(database: &Connection, agent: &str) -> Result<(), ErrorCode> {
    let epoch = epoch(database, agent)?;
    let indexed: Option<String> =
        cached(database, "SELECT epoch FROM projection_heads WHERE agent=?")?
            .query_row([agent], |row| row.get(0))
            .optional()
            .map_err(io)?;
    if indexed.as_deref() == Some(epoch.as_str()) {
        let pending = super::select_rows(
            database,
            [agent],
            "SELECT seq,provider,entry FROM progress WHERE agent=?1
             AND seq>(SELECT COALESCE(MAX(seq),0) FROM display_sources WHERE agent=?1)
             ORDER BY seq",
        )?;
        return append(database, agent, &pending);
    }
    clear(database, agent)?;
    append(database, agent, &super::progress::read(database, agent)?)?;
    database
        .execute(
            "INSERT INTO projection_heads VALUES(?,?)",
            params![agent, epoch],
        )
        .map_err(io)?;
    Ok(())
}

/// Project the normalized source `rows` of `agent`, in sequence order, in the caller's
/// transaction. A run of adjacent text fragments is merged in memory and stored once.
/// Returns storage or derived-entry decoding errors; transaction rollback undoes all changes.
pub(super) fn append(database: &Connection, agent: &str, rows: &[Row]) -> Result<(), ErrorCode> {
    let mut open: Option<Group> = None;
    for row in rows {
        let incoming = Entry::from(row);
        append_source(database, agent, row, &incoming)?;
        if open.as_mut().is_some_and(|group| group.extend(&incoming)) {
            continue;
        }
        if let Some(group) = open.take() {
            group.store(database, agent)?;
        }
        open = Some(Group::open(database, agent, incoming)?);
    }
    open.map_or(Ok(()), |group| group.store(database, agent))
}

/// A display group being extended by a run of source rows that is not stored yet.
#[derive(Debug)]
struct Group {
    entry: Entry,
    /// Lifecycle identity; `None` for text and independent rows.
    key: Option<String>,
    /// The text outgrew [`MAX_GROUP_BYTES`] and is no longer kept in the group.
    oversized: bool,
    /// First source position of the run.
    first: u64,
}

impl Group {
    /// Merge the first row of a run, `incoming`, into the stored group it continues, or start a
    /// new group.
    /// # Errors
    /// Returns storage or derived-entry decoding errors.
    fn open(database: &Connection, agent: &str, incoming: Entry) -> Result<Self, ErrorCode> {
        let key = identity(&incoming.item);
        let previous = if let Some(key) = &key {
            cached(
                database,
                "SELECT entry,bytes FROM display_entries WHERE agent=? AND identity=? AND seq_start<?
                 ORDER BY seq_start DESC LIMIT 1",
            )?
            .query_row(params![agent, key, incoming.seq_start], stored)
            .optional()
            .map_err(io)?
            .map(decoded)
            .transpose()?
        } else {
            text_predecessor(database, agent, &incoming)?
        };
        let first = incoming.seq_start;
        if let Some(Stored {
            mut entry,
            bytes,
            interruptions,
        }) = previous
        {
            let oversized = key.is_none() && bytes > MAX_GROUP_BYTES;
            let merged = if key.is_some() {
                merge_identity(&mut entry, &incoming)
            } else {
                merge_fragment(&mut entry, &incoming, oversized, interruptions)
            };
            if merged {
                return Ok(Self {
                    entry,
                    key,
                    oversized,
                    first,
                });
            }
        }
        Ok(Self {
            entry: incoming,
            key,
            oversized: false,
            first,
        })
    }

    /// Merge the text fragment directly after this group. Returns whether it was merged.
    fn extend(&mut self, incoming: &Entry) -> bool {
        merge_fragment(&mut self.entry, incoming, self.oversized, 0)
    }

    /// Store the group and the source positions of its run.
    /// # Errors
    /// Returns encoding or storage errors.
    fn store(mut self, database: &Connection, agent: &str) -> Result<(), ErrorCode> {
        let mut encoded = serde_json::to_string(&self.entry).map_err(io)?;
        let mut bytes = encoded.len();
        if (self.oversized || bytes > MAX_GROUP_BYTES)
            && matches!(
                self.entry.item["type"].as_str(),
                Some("assistant_message" | "reasoning")
            )
        {
            self.entry.item["text"] = serde_json::json!("");
            encoded = serde_json::to_string(&self.entry).map_err(io)?;
            bytes = MAX_GROUP_BYTES + 1;
        }
        cached(
            database,
            "INSERT INTO display_entries VALUES(?,?,?,?,?,?)
             ON CONFLICT(agent,seq_start) DO UPDATE SET seq_end=excluded.seq_end,
                 entry=excluded.entry,bytes=excluded.bytes",
        )?
        .execute(params![
            agent,
            self.entry.seq_start,
            self.entry.seq_end,
            self.key,
            encoded,
            bytes
        ])
        .map_err(io)?;
        append_range(
            database,
            agent,
            (self.first, self.entry.seq_end),
            self.entry.seq_start,
        )
    }
}

/// Merge the text row `incoming` into the text group `previous`, with `interruptions` source
/// rows of interrupting groups between them. An `oversized` group only extends its coverage.
/// Returns whether the row was merged.
fn merge_fragment(
    previous: &mut Entry,
    incoming: &Entry,
    oversized: bool,
    interruptions: u64,
) -> bool {
    let emptied = oversized.then(|| {
        let mut fragment = incoming.clone();
        fragment.item["text"] = serde_json::json!("");
        fragment
    });
    let fragment = emptied.as_ref().unwrap_or(incoming);
    merge_adjacent(previous, fragment) || merge_continued(previous, fragment, interruptions)
}

/// Store the normalized source `row` whose display form is `incoming`.
/// # Errors
/// Returns encoding or storage errors.
fn append_source(
    database: &Connection,
    agent: &str,
    row: &Row,
    incoming: &Entry,
) -> Result<(), ErrorCode> {
    let bytes = serde_json::to_string(incoming).map_err(io)?.len();
    cached(database, "INSERT INTO display_sources VALUES(?,?,?,?,?)")?
        .execute(params![
            agent,
            row.seq,
            row.provider,
            serde_json::to_string(&row.entry).map_err(io)?,
            bytes
        ])
        .map_err(io)?;
    Ok(())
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
    let mut query = cached(
        database,
        "SELECT entry,bytes FROM display_entries WHERE agent=? AND seq_start<?
         ORDER BY seq_start DESC LIMIT ?",
    )?;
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

/// Record that the source positions `first..=last` belong to the group starting at `entry_seq`,
/// extending the range before them when it is the same group's.
fn append_range(
    database: &Connection,
    agent: &str,
    (first, last): (u64, u64),
    entry_seq: u64,
) -> Result<(), ErrorCode> {
    let extended = cached(
        database,
        "UPDATE display_ranges SET end_seq=? WHERE agent=?
         AND start_seq=(SELECT MAX(start_seq) FROM display_ranges WHERE agent=? AND start_seq<? )
         AND end_seq=? AND entry_seq=?",
    )?
    .execute(params![
        last,
        agent,
        agent,
        first,
        first.saturating_sub(1),
        entry_seq
    ])
    .map_err(io)?;
    if extended == 0 {
        cached(database, "INSERT INTO display_ranges VALUES(?,?,?,?)")?
            .execute(params![agent, first, last, entry_seq])
            .map_err(io)?;
    }
    Ok(())
}

fn stored(row: &rusqlite::Row<'_>) -> rusqlite::Result<(String, usize)> {
    Ok((row.get(0)?, row.get(1)?))
}

#[cfg(test)]
mod tests;
