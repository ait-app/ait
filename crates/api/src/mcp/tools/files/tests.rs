use serde_json::json;

use super::{project_edit, project_write, split_create_path};

#[test]
fn split_create_path_normalizes_relative_paths_and_rejects_escapes() {
    assert_eq!(split_create_path("a.txt").unwrap(), (".", "a.txt"));
    assert_eq!(
        split_create_path("./dir/sub/a.txt").unwrap(),
        ("dir/sub", "a.txt")
    );
    assert_eq!(split_create_path("././a.txt").unwrap(), (".", "a.txt"));

    for invalid in [
        "",
        ".",
        "..",
        "./",
        "dir/",
        "/abs/a.txt",
        "dir/../a.txt",
        "dir/./a.txt",
        "dir//a.txt",
        "dir\\a.txt",
        "a\0b.txt",
    ] {
        assert!(split_create_path(invalid).is_err(), "{invalid:?}");
    }
}

#[test]
fn outcomes_flatten_success_conflict_and_error_for_mcp_is_error() {
    let path = json!("src/lib.rs");

    let edited = project_edit(
        &path,
        &json!({"status":"edited","path":"src/lib.rs","replacements":2,"size":10,"modifiedAt":"t","revision":"r2"}),
    );
    assert_eq!(edited["accepted"], true);
    assert_eq!(edited["replacements"], 2);
    assert_eq!(edited["revision"], "r2");

    let edit_conflict = project_edit(
        &path,
        &json!({"status":"conflict","version":{"status":"ready","cwd":"/r","path":"src/lib.rs","size":10,"modifiedAt":"t","revision":"r3"}}),
    );
    assert_eq!(edit_conflict["accepted"], false);
    assert_eq!(edit_conflict["conflict"], true);
    assert_eq!(edit_conflict["current"]["revision"], "r3");

    let edit_error = project_edit(
        &path,
        &json!({"status":"error","error":"oldText not found"}),
    );
    assert_eq!(edit_error["accepted"], false);
    assert_eq!(edit_error["error"], "oldText not found");

    let written = project_write(
        &path,
        &json!({"status":"written","size":5,"modifiedAt":"t","revision":"r4"}),
    );
    assert_eq!(written["accepted"], true);
    assert_eq!(written["path"], "src/lib.rs");

    let write_conflict = project_write(
        &path,
        &json!({"status":"conflict","version":{"status":"missing","cwd":"/r","path":"src/lib.rs"}}),
    );
    assert_eq!(write_conflict["accepted"], false);
    assert_eq!(write_conflict["conflict"], true);

    let write_error = project_write(&path, &json!({"status":"error","error":"denied"}));
    assert_eq!(write_error["accepted"], false);
    assert_eq!(write_error["error"], "denied");
}
