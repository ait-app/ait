//! Durable native frontiers. A backfill only writes rows before the committed window.
//! Readers retain their epoch and live writers keep assigning increasing sequences.

use provider_core::ports::native_history::HistoryPage;
use rusqlite::{Connection, OptionalExtension, params};

use super::{
    ErrorCode, NativeItem, Row, Timeline, append_rows, epoch, insert_rows, io, progress, renew,
    retire,
};

// Positive and exactly representable by JavaScript. Leave room on both sides of a partial tail.
pub(super) const ORIGIN: u64 = 1 << 40;

/// Add the private cursor and a partial index for the automatically requested web outline.
pub(super) fn migrate(database: &Connection) -> Result<(), ErrorCode> {
    let has_cursor: bool = database
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('timelines') WHERE name='older')",
            [],
            |row| row.get(0),
        )
        .map_err(io)?;
    if !has_cursor {
        database
            .execute_batch("ALTER TABLE timelines ADD COLUMN older TEXT;")
            .map_err(io)?;
    }
    database
        .execute_batch(
            "CREATE INDEX IF NOT EXISTS entries_prompts ON entries(agent,seq)
                WHERE CASE WHEN json_valid(entry)
                    THEN json_extract(entry,'$.item.type')='user_message' ELSE 0 END;",
        )
        .map_err(io)
}

/// Snapshot taken before a read-only native call. A concurrent change invalidates the result.
#[derive(PartialEq, Eq)]
pub(crate) struct Checkpoint {
    pub(crate) epoch: String,
    pub(crate) first: u64,
    last: u64,
    pub(crate) older: Option<String>,
}

impl Checkpoint {
    fn read(db: &Connection, agent: &str) -> Result<Self, ErrorCode> {
        let epoch = epoch(db, agent)?;
        db.query_row(
            "SELECT MIN(COALESCE((SELECT MIN(seq) FROM entries WHERE agent=?1),?2),
                        COALESCE((SELECT MIN(seq) FROM progress WHERE agent=?1),?2)),
                    MAX(COALESCE((SELECT MAX(seq) FROM entries WHERE agent=?1),0),
                        COALESCE((SELECT MAX(seq) FROM progress WHERE agent=?1),0)),older
             FROM timelines WHERE agent=?1",
            params![agent, i64::MAX],
            |row| {
                let last = row.get(1)?;
                Ok(Self {
                    epoch,
                    first: if last == 0 { 0 } else { row.get(0)? },
                    last,
                    older: row.get(2)?,
                })
            },
        )
        .map_err(io)
    }

    pub(super) fn verify(&self, db: &Connection, agent: &str) -> Result<(), ErrorCode> {
        if &Self::read(db, agent)? != self {
            return Err(ErrorCode::CatalogBusy);
        }
        Ok(())
    }
}

impl Timeline {
    /// Read the latest cursor of `agent` without materializing its rows.
    pub(crate) fn tip(&self, agent: &str) -> Result<(String, u64), ErrorCode> {
        let checkpoint = self.checkpoint(agent)?;
        let tip = if checkpoint.last == 0 && checkpoint.older.as_deref() == Some("") {
            ORIGIN - 1
        } else {
            checkpoint.last
        };
        Ok((checkpoint.epoch, tip))
    }

    /// Count stored rows for the resume response without decoding the history.
    pub(crate) fn size(&self, agent: &str) -> Result<usize, ErrorCode> {
        self.database
            .lock()
            .map_err(io)?
            .query_row(
                "SELECT (SELECT count(*) FROM entries WHERE agent=?1)
                  + (SELECT count(*) FROM progress WHERE agent=?1)",
                [agent],
                |row| row.get(0),
            )
            .map_err(io)
    }

    /// Fetch only the user rows needed for the outline, within one cached generation.
    pub(crate) fn prompt_rows(&self, agent: &str) -> Result<(String, Vec<Row>), ErrorCode> {
        let db = self.database.lock().map_err(io)?;
        let epoch = epoch(&db, agent)?;
        let rows = super::select_rows(
            &db,
            [agent],
            "SELECT seq,provider,entry FROM entries INDEXED BY entries_prompts
             WHERE agent=? AND CASE WHEN json_valid(entry)
                 THEN json_extract(entry,'$.item.type')='user_message' ELSE 0 END ORDER BY seq",
        )?;
        Ok((epoch, rows))
    }

    /// Read Bot output since `seq` without loading earlier pages.
    pub(crate) fn since(&self, agent: &str, seq: u64) -> Result<(String, Vec<Row>), ErrorCode> {
        let database = self.database.lock().map_err(io)?;
        Ok((
            epoch(&database, agent)?,
            progress::read_after(&database, agent, seq)?,
        ))
    }

    /// Reserve space for a future backfill when input arrives before the very first page.
    /// An empty continuation marks a live-only cache awaiting its first native tail.
    pub(crate) fn reserve_history(&self, agent: &str) -> Result<(), ErrorCode> {
        let db = self.database.lock().map_err(io)?;
        if Checkpoint::read(&db, agent)?.first == 0 {
            db.execute(
                "UPDATE timelines SET older='' WHERE agent=? AND older IS NULL",
                [agent],
            )
            .map_err(io)?;
        }
        Ok(())
    }

    /// Return the committed interval and private continuation for `agent`.
    pub(crate) fn checkpoint(&self, agent: &str) -> Result<Checkpoint, ErrorCode> {
        let db = self.database.lock().map_err(io)?;
        Checkpoint::read(&db, agent)
    }

    /// Commit a fresh native tail without interpreting an incomplete page as the whole session.
    /// Matching tails reuse the previous backfill frontier across restarts.
    pub(crate) fn cache_tail(
        &self,
        agent: &str,
        provider: &str,
        expected: &Checkpoint,
        page: &HistoryPage,
    ) -> Result<(), ErrorCode> {
        if page.older.is_none() && expected.older.as_deref() != Some("") {
            return self
                .reconcile_checked(agent, provider, &page.entries, Some(expected))
                .map(drop);
        }
        let mut db = self.database.lock().map_err(io)?;
        let tx = db.transaction().map_err(io)?;
        expected.verify(&tx, agent)?;
        let mut replacement = None;
        let mut entries = page.entries.as_slice();
        let mut older = page.older.as_deref();
        if expected.last != 0 && expected.older.as_deref() == Some("") {
            // A writer ran first. Native rows before its first known identity belong on the left.
            let split = first_known(&tx, agent, entries)?;
            prepend(&tx, agent, provider, expected.first, &entries[..split])?;
            entries = &entries[split..];
        } else if expected.last != 0 && first_known(&tx, agent, entries)? == 0 {
            older = expected.older.as_deref();
        } else {
            let restored;
            if expected.last != 0 {
                // Only restore snapshots whose turn is present in the replacement window.
                // Moving them all to the end can crowd the actual reply out of the latest page.
                let turns: Vec<_> = entries
                    .iter()
                    .filter_map(|item| item.turn_id.as_deref())
                    .collect();
                let snapshots = super::select_rows(
                    &tx,
                    params![agent, serde_json::to_string(&turns).map_err(io)?],
                    "SELECT seq,provider,entry FROM entries WHERE agent=?
                     AND identity GLOB 'host:turn-changes:*'
                     AND json_extract(entry,'$.turnId') IN (SELECT value FROM json_each(?))
                     ORDER BY seq",
                )?;
                if !snapshots.is_empty() {
                    restored = super::retain_host_entries(entries.to_vec(), &snapshots);
                    entries = &restored;
                }
                retire(&tx, agent, &expected.epoch)?;
                tx.execute("DELETE FROM entries WHERE agent=? AND identity NOT LIKE 'host:provider-failure:%'
                    AND (identity GLOB 'host:turn-changes:*'
                         OR json_extract(entry,'$.item.type')!='plugin')", [agent]).map_err(io)?;
                tx.execute("DELETE FROM progress WHERE agent=?", [agent])
                    .map_err(io)?;
                tx.execute(
                    "UPDATE entries SET seq=seq+? WHERE agent=?",
                    params![ORIGIN, agent],
                )
                .map_err(io)?;
                replacement = Some(renew(&tx, agent)?);
            }
            prepend(&tx, agent, provider, ORIGIN, entries)?;
            entries = &[];
        }
        let appended = append_rows(&tx, agent, provider, entries)?;
        set_older(&tx, agent, older)?;
        tx.commit().map_err(io)?;
        if let Some(epoch) = replacement {
            self.publish_replacement(&db, agent, &epoch)
        } else {
            self.publish(&db, agent, provider, &expected.epoch, &appended.entries)
        }
    }

    /// Atomically prepend an older window and advance its cursor. Never publish old rows as live.
    pub(crate) fn cache_older(
        &self,
        agent: &str,
        provider: &str,
        expected: &Checkpoint,
        page: &HistoryPage,
    ) -> Result<(), ErrorCode> {
        let mut db = self.database.lock().map_err(io)?;
        let tx = db.transaction().map_err(io)?;
        // Live appends change only the upper edge and do not invalidate a backfill.
        let current = Checkpoint::read(&tx, agent)?;
        if expected.epoch != current.epoch
            || expected.first != current.first
            || expected.older.is_none()
            || expected.older != current.older
        {
            return Err(ErrorCode::CatalogBusy);
        }
        prepend(&tx, agent, provider, expected.first, &page.entries)?;
        set_older(&tx, agent, page.older.as_deref())?;
        tx.commit().map_err(io)
    }
}

fn first_known(db: &Connection, agent: &str, entries: &[NativeItem]) -> Result<usize, ErrorCode> {
    let mut find = db
        .prepare("SELECT seq FROM entries WHERE agent=? AND identity=?")
        .map_err(io)?;
    for (index, entry) in entries.iter().enumerate() {
        if find
            .query_row(params![agent, entry.key], |row| row.get::<_, u64>(0))
            .optional()
            .map_err(io)?
            .is_some()
        {
            return Ok(index);
        }
    }
    Ok(entries.len())
}

fn set_older(db: &Connection, agent: &str, cursor: Option<&str>) -> Result<(), ErrorCode> {
    db.execute(
        "UPDATE timelines SET older=? WHERE agent=?",
        params![cursor, agent],
    )
    .map_err(io)?;
    Ok(())
}

fn prepend(
    db: &Connection,
    agent: &str,
    provider: &str,
    first: u64,
    entries: &[NativeItem],
) -> Result<(), ErrorCode> {
    // Control notes can accompany both halves of a split turn. Reserve slots only for
    // new identities. insert_rows still checks the payload of every repeated identity.
    let keys: Vec<_> = entries.iter().map(|entry| entry.key.as_str()).collect();
    let known: usize = db.query_row(
        "SELECT count(*) FROM entries WHERE agent=? AND identity IN (SELECT value FROM json_each(?))",
        params![agent, serde_json::to_string(&keys).map_err(io)?], |row| row.get(0)
    ).map_err(io)?;
    let count = entries.len() - known;
    let start = first
        .checked_sub(count as u64)
        .filter(|seq| *seq > 0)
        .ok_or(ErrorCode::ResourceExhausted)?;
    let inserted = insert_rows(db, agent, provider, entries, start)?;
    if inserted.entries.len() != count || (count == 0 && !entries.is_empty()) {
        return Err(ErrorCode::IdempotencyConflict);
    }
    Ok(())
}

#[cfg(test)]
mod tests;
