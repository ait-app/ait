use super::*;

#[test]
fn maps_lock_and_constraint_failures_without_database_details() {
    let connection = Connection::open_in_memory().unwrap();
    connection
        .execute_batch(
            "CREATE TABLE fixture(id INTEGER PRIMARY KEY); INSERT INTO fixture VALUES(1);",
        )
        .unwrap();
    let constraint = connection
        .execute("INSERT INTO fixture VALUES(1)", [])
        .unwrap_err();
    assert_eq!(sql(&constraint), StoreError::Invalid);
    for code in [rusqlite::ffi::SQLITE_BUSY, rusqlite::ffi::SQLITE_LOCKED] {
        let error = rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(code),
            Some("private SQL".into()),
        );
        assert_eq!(sql(&error), StoreError::Busy);
        assert!(!sql(&error).to_string().contains("private SQL"));
    }
}

#[cfg(unix)]
#[test]
fn refuses_symlink_databases_and_sidecars() {
    let directory = tempfile::tempdir().unwrap();
    let target = directory.path().join("target");
    std::fs::write(&target, "preserve").unwrap();
    let database = directory.path().join("store.sqlite3");
    for name in ["store.sqlite3", "store.sqlite3-wal"] {
        let link = directory.path().join(name);
        std::os::unix::fs::symlink(&target, &link).unwrap();
        assert!(matches!(
            open(&database, 1, "CREATE TABLE fixture(id INTEGER);", 1),
            Err(StoreError::UnsupportedFormat)
        ));
        std::fs::remove_file(link).unwrap();
    }
    assert_eq!(std::fs::read_to_string(target).unwrap(), "preserve");
}

#[test]
fn cached_statements_are_not_compiled_again_for_new_values() {
    let directory = tempfile::tempdir().unwrap();
    let connection = open(
        &directory.path().join("store.sqlite3"),
        1,
        "CREATE TABLE fixture(agent TEXT, seq INTEGER, PRIMARY KEY(agent,seq));
         INSERT INTO fixture VALUES('first',1),('second',2);",
        1,
    )
    .unwrap();
    let latest = "SELECT seq FROM fixture WHERE agent=? AND seq<? ORDER BY seq DESC LIMIT 1";
    for (agent, seq) in [("first", 1), ("second", 2), ("first", 1)] {
        let mut statement = connection.prepare_cached(latest).unwrap();
        let found: i64 = statement
            .query_row(rusqlite::params![agent, 9], |row| row.get(0))
            .unwrap();
        assert_eq!(found, seq);
        assert_eq!(
            statement.get_status(rusqlite::StatementStatus::RePrepare),
            0
        );
    }
}
