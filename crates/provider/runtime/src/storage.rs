//! Durable Agent timelines, side questions and the harness usage ledger.

/// SQLite harness usage ledger of ADR-246.
pub mod usage_ledger;

use std::path::Path;
use std::time::Duration;

use rusqlite::config::DbConfig;
use rusqlite::{Connection, OpenFlags};

/// Safe failures of a versioned SQLite store, with no database diagnostics.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum StoreError {
    /// The path is unusable or a stored fact violates a constraint.
    #[error("invalid store path or data")]
    Invalid,
    /// A transient database lock is held elsewhere.
    #[error("store is busy")]
    Busy,
    /// The database has an unsupported schema or corrupt facts.
    #[error("unsupported store format")]
    UnsupportedFormat,
    /// Storage could not complete the operation.
    #[error("store I/O failed")]
    Io,
}

fn open(
    path: &Path,
    family: i32,
    schema: &str,
    latest_version: i32,
) -> Result<Connection, StoreError> {
    // Canonicalize the authorized directory, not the database file: macOS temporary
    // directories commonly pass through /var, while SQLite NOFOLLOW rejects aliases.
    // The final database/sidecar components must still be ordinary files.
    let path = path
        .parent()
        .ok_or(StoreError::Invalid)?
        .canonicalize()
        .map_err(|_| StoreError::Io)?
        .join(path.file_name().ok_or(StoreError::Invalid)?);
    for suffix in ["", "-journal", "-wal", "-shm"] {
        let mut file = path.as_os_str().to_owned();
        file.push(suffix);
        match std::fs::symlink_metadata(Path::new(&file)) {
            Ok(metadata) if !metadata.is_file() || metadata.file_type().is_symlink() => {
                return Err(StoreError::UnsupportedFormat);
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err(StoreError::Io),
        }
    }
    let mut connection = Connection::open_with_flags(
        &path,
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NO_MUTEX
            | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(|error| sql(&error))?;
    connection
        .busy_timeout(Duration::from_secs(1))
        .map_err(|error| sql(&error))?;
    let application: i32 = connection
        .pragma_query_value(None, "application_id", |row| row.get(0))
        .map_err(|error| sql(&error))?;
    let version: i32 = connection
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .map_err(|error| sql(&error))?;
    if application == 0 && version == 0 {
        let objects: u64 = connection
            .query_row("SELECT count(*) FROM sqlite_schema", [], |row| row.get(0))
            .map_err(|error| sql(&error))?;
        if objects != 0 {
            return Err(StoreError::UnsupportedFormat);
        }
        let transaction = connection
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|error| sql(&error))?;
        transaction
            .execute_batch(schema)
            .map_err(|error| sql(&error))?;
        transaction
            .pragma_update(None, "application_id", family)
            .map_err(|error| sql(&error))?;
        transaction
            .pragma_update(None, "user_version", latest_version)
            .map_err(|error| sql(&error))?;
        transaction.commit().map_err(|error| sql(&error))?;
    } else if application != family || !(1..=latest_version).contains(&version) {
        return Err(StoreError::UnsupportedFormat);
    }
    connection
        .execute_batch(
            "PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF;",
        )
        .map_err(|error| sql(&error))?;
    reuse_statements(&connection).map_err(|error| sql(&error))?;
    Ok(connection)
}

/// Let `prepare_cached` on `connection` keep and reuse its compiled statements.
///
/// The bundled SQLite otherwise compiles a cached statement again whenever a value that its
/// planner looked at is bound anew, which includes the Agent in every "latest row of" query.
/// The stability guarantee plans without bound values; no query here needs them for a good plan.
///
/// # Errors
/// Returns an error when SQLite rejects the setting.
fn reuse_statements(connection: &Connection) -> rusqlite::Result<()> {
    /// Covers the statements run for every streamed item and session poll.
    const CAPACITY: usize = 64;
    connection.set_prepared_statement_cache_capacity(CAPACITY);
    connection
        .set_db_config(DbConfig::SQLITE_DBCONFIG_ENABLE_QPSG, true)
        .map(drop)
}

fn sql(error: &rusqlite::Error) -> StoreError {
    match error.sqlite_error_code() {
        Some(rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked) => {
            StoreError::Busy
        }
        Some(rusqlite::ErrorCode::NotADatabase | rusqlite::ErrorCode::DatabaseCorrupt) => {
            StoreError::UnsupportedFormat
        }
        Some(rusqlite::ErrorCode::ConstraintViolation) => StoreError::Invalid,
        _ => StoreError::Io,
    }
}

#[cfg(test)]
mod tests;

/// Durable BTW side-question store construction (task09).
pub mod side;
pub mod timeline;
