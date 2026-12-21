//! Read-only, identity-checked restoration of native orchestration facts, including committed WAL.
//! This reader never discovers children, opens a writer, reads step payloads or returns usage.

mod models;
mod projection;
pub(super) mod wire;

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::time::Duration;

use provider_core::ports::agent_session::AgentSessionError as Error;
#[cfg(test)]
use provider_core::protocol::timeline::NativeItem;
use rusqlite::{Connection, OpenFlags, Row, params, types::ValueRef};
use serde_json::{Value, json};

#[cfg(test)]
use super::orchestration::Observation;
use super::schema;
use models::Models;

type Result<T> = std::result::Result<T, Error>;
const MAX_ROWS: usize = 4096;
const MAX_BLOB: usize = 4 * 1024 * 1024;
const MAX_BYTES: usize = 32 * 1024 * 1024;
const MAX_TARGETS: usize = 256;

/// A descendant already established by native creation and ancestry observations.
#[derive(Debug, Clone)]
pub(crate) struct VerifiedDescendant {
    /// Exact native conversation UUID, never an Ait display id or directory name.
    pub(crate) id: String,
    /// Previously verified native parent, ending at this reader's root.
    pub(crate) parent_id: String,
}

/// Historical facts with explicitly unknown live state; stable event keys survive reader restarts.
#[derive(Debug)]
pub(crate) struct Snapshot {
    /// Whitelisted indexed native facts for the bridge's single orchestration observer.
    /// A static recovery consumer must mark that observer unknown before publishing its state.
    pub(crate) update: Value,
    /// Minimal orchestration projection; never declares an execution current or a control usable.
    #[cfg(test)]
    pub(crate) orchestration: Option<Value>,
    /// Newly recovered role changes, with no token usage or replayed assistant/tool content.
    #[cfg(test)]
    pub(crate) handoffs: Vec<NativeItem>,
}

/// A bounded reader for one native root and an explicit, previously verified descendant set.
#[derive(Debug)]
pub(crate) struct Reader {
    directory: PathBuf,
    root: String,
    parents: BTreeMap<String, String>,
    models: Models,
    #[cfg(test)]
    emitted: BTreeSet<String>,
}

impl Reader {
    /// Bind to the resolved process `home`, exact native `root`, and established `descendants`.
    /// `program` is inspected on demand for its embedded `Model` enum descriptor; this never
    /// executes it. Call on a blocking worker, like [`Self::read`].
    /// # Errors
    /// Returns unavailable for a missing descriptor or native store, or rejected for a
    /// malformed, orphaned or cyclic authorized tree. No directory is scanned for conversations.
    pub(crate) fn open(
        program: &Path,
        home: &Path,
        root: &str,
        descendants: &[VerifiedDescendant],
    ) -> Result<Self> {
        let parents = targets(root, descendants)?;
        let descriptor = schema::model_descriptor(program).ok_or(Error::Unavailable)?;
        let models = Models::parse(&descriptor)?;
        let directory = home
            .join(".gemini/antigravity-cli/conversations")
            .canonicalize()
            .map_err(|_| Error::Unavailable)?;
        if !directory.is_dir() {
            return Err(Error::Unavailable);
        }
        Ok(Self {
            directory,
            root: root.to_owned(),
            parents,
            models,
            #[cfg(test)]
            emitted: BTreeSet::new(),
        })
    }

    /// Read the explicitly admitted `target` in one short, read-only SQLite transaction.
    /// Re-read the bounded projection, including the tail, so metadata updated at an existing
    /// index is visible. Feed the projection to the bridge's single observer, which owns stable
    /// handoff keys across historical and live updates. Call on a blocking worker; no connection
    /// remains open afterwards.
    /// # Errors
    /// Rejects unlisted targets or mismatching native ancestry. Missing/locked stores, unsupported
    /// schemas, malformed protobufs and exceeded bounds fail without returning a partial history.
    pub(crate) fn read(&mut self, target: &str) -> Result<Snapshot> {
        let parent = if target == self.root {
            None
        } else {
            Some(self.parents.get(target).ok_or(Error::Rejected)?.as_str())
        };
        let path = self
            .directory
            .join(format!("{target}.db"))
            .canonicalize()
            .map_err(|_| Error::Unavailable)?;
        if path.parent() != Some(self.directory.as_path()) || !path.is_file() {
            return Err(Error::Rejected);
        }
        let mut database = Connection::open_with_flags(
            &path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|_| Error::Unavailable)?;
        database
            .busy_timeout(Duration::from_millis(50))
            .map_err(|_| Error::Unavailable)?;
        database
            .pragma_update(None, "query_only", true)
            .map_err(|_| Error::Unavailable)?;
        database
            .pragma_update(None, "trusted_schema", false)
            .map_err(|_| Error::Unavailable)?;
        let transaction = database.transaction().map_err(|_| Error::Unavailable)?;
        validate_schema(&transaction)?;
        let trajectory = trajectory(&transaction, target)?;
        let mut remaining = MAX_BYTES;
        ancestry(&transaction, &self.root, parent, &mut remaining)?;
        let (indices, steps) = read_rows(
            &transaction,
            "SELECT idx,length(metadata),CASE WHEN length(metadata)<=?1 THEN metadata END FROM steps ORDER BY idx LIMIT ?2",
            &self.models,
            &mut remaining,
            projection::step,
        )?;
        let (generator_indices, generators) = read_rows(
            &transaction,
            "SELECT idx,length(data),CASE WHEN length(data)<=?1 THEN data END FROM gen_metadata ORDER BY idx LIMIT ?2",
            &self.models,
            &mut remaining,
            projection::generation,
        )?;
        let (executor_indices, executors) = read_rows(
            &transaction,
            "SELECT idx,length(data),CASE WHEN length(data)<=?1 THEN data END FROM executor_metadata ORDER BY idx LIMIT ?2",
            &self.models,
            &mut remaining,
            projection::executor,
        )?;
        transaction.commit().map_err(|_| Error::Unavailable)?;
        let update = json!({"conversationId":target,"trajectoryId":trajectory,
            "mainTrajectoryUpdate":{
                "stepsUpdate":{"indices":indices,"steps":steps},
                "generatorMetadatasUpdate":{"indices":generator_indices,"generatorMetadatas":generators},
                "executorMetadatasUpdate":{"indices":executor_indices,"executorMetadatas":executors}}});
        #[cfg(test)]
        let (orchestration, handoffs) = {
            let mut observation = Observation::default();
            let initial = observation.update(&update);
            let handoffs = observation
                .handoffs()
                .into_iter()
                .filter(|item| self.emitted.insert(item.key.clone()))
                .collect();
            (observation.unknown().or(initial), handoffs)
        };
        Ok(Snapshot {
            update,
            #[cfg(test)]
            orchestration,
            #[cfg(test)]
            handoffs,
        })
    }
}

fn targets(root: &str, descendants: &[VerifiedDescendant]) -> Result<BTreeMap<String, String>> {
    exact_id(root)?;
    if descendants.len() > MAX_TARGETS {
        return Err(Error::Rejected);
    }
    let mut parents = BTreeMap::new();
    for descendant in descendants {
        exact_id(&descendant.id)?;
        exact_id(&descendant.parent_id)?;
        if descendant.id == root
            || parents
                .insert(descendant.id.clone(), descendant.parent_id.clone())
                .is_some()
        {
            return Err(Error::Rejected);
        }
    }
    for id in parents.keys() {
        let mut current = id.as_str();
        let mut visited = BTreeSet::new();
        while current != root {
            if !visited.insert(current) {
                return Err(Error::Rejected);
            }
            current = parents.get(current).ok_or(Error::Rejected)?;
        }
    }
    Ok(parents)
}

fn exact_id(id: &str) -> Result<()> {
    let parsed = uuid::Uuid::parse_str(id).map_err(|_| Error::Rejected)?;
    if parsed.hyphenated().to_string() != id {
        return Err(Error::Rejected);
    }
    Ok(())
}

fn validate_schema(database: &Connection) -> Result<()> {
    let version: u32 = database
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .map_err(|_| Error::Unavailable)?;
    if version != 1 {
        return Err(Error::Unavailable);
    }
    for (table, columns) in [
        (
            "trajectory_meta",
            &[("trajectory_id", "TEXT", 1), ("cascade_id", "TEXT", 0)][..],
        ),
        (
            "trajectory_metadata_blob",
            &[("id", "TEXT", 1), ("data", "BLOB", 0)][..],
        ),
        (
            "steps",
            &[("idx", "INTEGER", 1), ("metadata", "BLOB", 0)][..],
        ),
        (
            "gen_metadata",
            &[("idx", "INTEGER", 1), ("data", "BLOB", 0)][..],
        ),
        (
            "executor_metadata",
            &[("idx", "INTEGER", 1), ("data", "BLOB", 0)][..],
        ),
    ] {
        let real_table: bool = database.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name=?1 AND type='table' AND sql NOT LIKE 'CREATE VIRTUAL TABLE%')",
            [table], |row| row.get(0)).map_err(|_| Error::Unavailable)?;
        if !real_table {
            return Err(Error::Unavailable);
        }
        for (name, kind, key) in columns {
            let matching: bool = database.query_row(
                "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name=?2 AND type=?3 AND pk=?4)",
                params![table, name, kind, key], |row| row.get(0)).map_err(|_| Error::Unavailable)?;
            if !matching {
                return Err(Error::Unavailable);
            }
        }
    }
    Ok(())
}

fn trajectory(database: &Connection, target: &str) -> Result<String> {
    let mut statement = database
        .prepare("SELECT trajectory_id,cascade_id FROM trajectory_meta LIMIT 2")
        .map_err(|_| Error::Unavailable)?;
    let mut rows = statement.query([]).map_err(|_| Error::Unavailable)?;
    let row = rows
        .next()
        .map_err(|_| Error::Unavailable)?
        .ok_or(Error::Failed)?;
    let trajectory: String = row.get(0).map_err(|_| Error::Failed)?;
    let cascade: String = row.get(1).map_err(|_| Error::Failed)?;
    exact_id(&trajectory)?;
    if cascade != target || rows.next().map_err(|_| Error::Unavailable)?.is_some() {
        return Err(Error::Rejected);
    }
    Ok(trajectory)
}

fn ancestry(
    database: &Connection,
    root: &str,
    parent: Option<&str>,
    remaining: &mut usize,
) -> Result<()> {
    let mut statement = database.prepare(
        "SELECT length(data),CASE WHEN length(data)<=?1 THEN data END FROM trajectory_metadata_blob LIMIT 2")
        .map_err(|_| Error::Unavailable)?;
    let mut rows = statement
        .query([MAX_BLOB])
        .map_err(|_| Error::Unavailable)?;
    let row = rows
        .next()
        .map_err(|_| Error::Unavailable)?
        .ok_or(Error::Failed)?;
    projection::identity(blob(row, 0, remaining)?, root, parent)?;
    if rows.next().map_err(|_| Error::Unavailable)?.is_some() {
        return Err(Error::Rejected);
    }
    Ok(())
}

fn read_rows(
    database: &Connection,
    sql: &str,
    models: &Models,
    remaining: &mut usize,
    decode: fn(&[u8], &Models) -> Result<Value>,
) -> Result<(Vec<u64>, Vec<Value>)> {
    let mut statement = database.prepare(sql).map_err(|_| Error::Unavailable)?;
    let mut rows = statement
        .query(params![MAX_BLOB, MAX_ROWS + 1])
        .map_err(|_| Error::Unavailable)?;
    let mut indices = Vec::new();
    let mut values = Vec::new();
    while let Some(row) = rows.next().map_err(|_| Error::Unavailable)? {
        if indices.len() == MAX_ROWS {
            return Err(Error::Failed);
        }
        let index: u64 = row.get(0).map_err(|_| Error::Failed)?;
        if index >= MAX_ROWS as u64 {
            return Err(Error::Failed);
        }
        indices.push(index);
        values.push(decode(blob(row, 1, remaining)?, models)?);
    }
    Ok((indices, values))
}

fn blob<'a>(row: &'a Row<'_>, column: usize, remaining: &mut usize) -> Result<&'a [u8]> {
    let length: usize = row
        .get::<_, Option<usize>>(column)
        .map_err(|_| Error::Failed)?
        .unwrap_or(0);
    if length > MAX_BLOB {
        return Err(Error::Failed);
    }
    *remaining = remaining.checked_sub(length).ok_or(Error::Failed)?;
    match row.get_ref(column + 1).map_err(|_| Error::Failed)? {
        ValueRef::Blob(bytes) if bytes.len() == length => Ok(bytes),
        ValueRef::Null if length == 0 => Ok(&[]),
        ValueRef::Null
        | ValueRef::Integer(_)
        | ValueRef::Real(_)
        | ValueRef::Text(_)
        | ValueRef::Blob(_) => Err(Error::Failed),
    }
}

#[cfg(test)]
mod tests;
