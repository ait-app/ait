use serde_json::json;

use super::*;

/// Route a full method name, as the files dispatcher matches from the root segment.
fn dispatch(files: &mut Files, method: &str, params: Value) -> Result<Value, ErrorCode> {
    super::dispatch(files, &Method::from(method), params)
}

#[test]
fn oversized_directory_returns_an_inline_error_and_small_reads_still_succeed() {
    use crate::files::local::LocalFiles;
    let root = tempfile::tempdir().unwrap();
    let large = root.path().join("large");
    std::fs::create_dir(&large).unwrap();
    for index in 0..10_000 {
        std::fs::write(large.join(format!("{index:05}{}", "x".repeat(195))), []).unwrap();
    }
    std::fs::write(root.path().join("healthy.txt"), "still connected").unwrap();
    let mut files = Files::new(Box::new(LocalFiles::new(
        root.path().to_path_buf(),
        &root.path().join("data"),
    )));
    let result = dispatch(
        &mut files,
        "fs.explorer.request",
        json!({"cwd":root.path(),"path":"large","mode":"list"}),
    )
    .unwrap();
    assert_eq!(result["error"], "Directory is too large to display");
    assert!(result["directory"].is_null());
    assert!(crate::support::budget::fits(&result));
    let result = dispatch(
        &mut files,
        "fs.explorer.request",
        json!({"cwd":root.path(),"path":"healthy.txt","mode":"file"}),
    )
    .unwrap();
    assert!(result["error"].is_null());
    assert_eq!(result["file"]["content"], "still connected");
}

#[test]
fn projects_missing_and_failed_versions_without_inventing_content() {
    let missing = encode(
        project_version("/repo", "a", port::FileVersion::Missing),
        ErrorCode::ProjectIo,
    )
    .unwrap();
    assert_eq!(
        missing,
        json!({"status":"missing","cwd":"/repo","path":"a"})
    );
    let error = encode(
        project_version("/repo", "a", port::FileVersion::Error("denied".to_owned())),
        ErrorCode::ProjectIo,
    )
    .unwrap();
    assert_eq!(error["error"], "denied");
}

#[test]
fn invalid_payloads_and_operation_failures_are_distinct() {
    assert!(matches!(
        decode::<wire::WriteRequest>(json!({"cwd":"x"})),
        Err(model::ErrorCode::InvalidMessage)
    ));
    let (path, error) = split::<String>(Err(port::FileError("missing".to_owned())));
    assert!(path.is_none());
    assert_eq!(error.as_deref(), Some("missing"));
}

#[test]
fn file_observation_detects_transitions_and_suppresses_repeated_errors() {
    let mut observation = FileObservation::new(
        "/repo".to_owned(),
        "a".to_owned(),
        port::FileVersion::Missing,
    );
    assert!(observation.update(port::FileVersion::Missing).is_none());
    let next = observation
        .update(port::FileVersion::Error("denied".to_owned()))
        .unwrap();
    assert_eq!(serde_json::to_value(next).unwrap()["error"], "denied");
    assert!(
        observation
            .update(port::FileVersion::Error("denied".to_owned()))
            .is_none()
    );
    assert!(observation.update(port::FileVersion::Missing).is_some());
}

#[test]
fn binary_preview_enforces_limit_and_reports_wire_metadata() {
    use crate::files::local::LocalFiles;
    let temp = tempfile::tempdir().unwrap();
    std::fs::write(temp.path().join("a.txt"), "abc").unwrap();
    let files = Files::new(Box::new(LocalFiles::new(
        temp.path().to_path_buf(),
        &temp.path().join("data"),
    )));
    let cwd = temp.path().to_str().unwrap();
    assert!(binary_preview(&files, cwd, "a.txt", Some(2)).is_err());
    let (metadata, cursor) = binary_preview(&files, cwd, "a.txt", Some(3)).unwrap();
    assert_eq!(metadata.size, 3);
    assert_eq!(metadata.encoding, "utf-8");
    assert_eq!(cursor.read_chunk().unwrap().1.unwrap(), b"abc");
}

#[test]
fn a_timeline_picture_in_the_data_directory_is_read_by_its_absolute_path() {
    use crate::files::local::LocalFiles;
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path().join("data");
    let picture = data.join("agents/provider-images/picture.png");
    std::fs::create_dir_all(picture.parent().unwrap()).unwrap();
    std::fs::write(&picture, "image").unwrap();
    std::fs::write(data.join("agents/agents.json"), "{}").unwrap();
    let mut files = Files::new(Box::new(LocalFiles::new(temp.path().to_path_buf(), &data)));
    // What a client sends for `![Image](<absolute path>)` in a timeline entry.
    let result = dispatch(
        &mut files,
        "fs.explorer.request",
        json!({"cwd":"/","path":picture,"mode":"file"}),
    )
    .unwrap();
    assert!(result["error"].is_null(), "{result}");
    assert_eq!(result["file"]["kind"], "image");
    let refused = dispatch(
        &mut files,
        "fs.explorer.request",
        json!({"cwd":"/","path":data.join("agents/agents.json"),"mode":"file"}),
    )
    .unwrap();
    assert_eq!(refused["error"], "Access to daemon state is not allowed");
    assert!(refused["file"].is_null());
}

#[test]
fn paged_read_supports_line_slices_byte_bounds_utf8_and_guards_boundaries() {
    use crate::files::local::LocalFiles;
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path().join("data");
    std::fs::create_dir_all(&data).unwrap();
    std::fs::write(data.join("local-api.token"), "secret").unwrap();
    std::fs::write(temp.path().join("notes.txt"), "one\ntwo\n你好\nfour\n").unwrap();
    std::fs::write(temp.path().join("wide.txt"), "a".repeat(32) + "\nnext\n").unwrap();
    std::fs::write(temp.path().join("bin.dat"), [0_u8, 1, 2, 3]).unwrap();
    let mut files = Files::new(Box::new(LocalFiles::new(temp.path().to_path_buf(), &data)));

    let page1 = dispatch(
        &mut files,
        "fs.file.read.request",
        json!({"cwd":temp.path(),"path":"notes.txt","offset":1,"limit":2}),
    )
    .unwrap();
    assert!(page1["error"].is_null(), "{page1}");
    assert_eq!(page1["content"], "one\ntwo\n");
    assert_eq!(page1["returnedLines"], 2);
    assert_eq!(page1["totalLines"], 4);
    assert_eq!(page1["truncated"], true);
    assert_eq!(page1["nextOffset"], 3);
    assert!(page1["revision"].is_string());

    let page2 = dispatch(
        &mut files,
        "fs.file.read.request",
        json!({"cwd":temp.path(),"path":"notes.txt","offset":3,"limit":10}),
    )
    .unwrap();
    assert_eq!(page2["content"], "你好\nfour\n");
    assert_eq!(page2["truncated"], false);
    assert!(page2["nextOffset"].is_null());

    // A single line wider than maxBytes truncates cleanly on a UTF-8 boundary and advances.
    let wide = dispatch(
        &mut files,
        "fs.file.read.request",
        json!({"cwd":temp.path(),"path":"wide.txt","offset":1,"maxBytes":10}),
    )
    .unwrap();
    assert_eq!(wide["content"], "aaaaaaaaaa");
    assert_eq!(wide["truncated"], true);
    assert_eq!(wide["nextOffset"], 2);

    // Multibyte boundary check: "你好\n" is 7 bytes; maxBytes=4 cuts cleanly to "你" (3 bytes).
    let utf8 = dispatch(
        &mut files,
        "fs.file.read.request",
        json!({"cwd":temp.path(),"path":"notes.txt","offset":3,"limit":1,"maxBytes":4}),
    )
    .unwrap();
    assert_eq!(utf8["content"], "你");
    assert_eq!(utf8["truncated"], true);

    // Invalid parameters return InvalidMessage.
    assert_eq!(
        dispatch(
            &mut files,
            "fs.file.read.request",
            json!({"cwd":temp.path(),"path":"notes.txt","offset":0}),
        ),
        Err(ErrorCode::InvalidMessage)
    );

    // Binary, outside-workspace, and daemon-state files are refused inline.
    for path in ["bin.dat", "../outside.txt", "data/local-api.token"] {
        let refused = dispatch(
            &mut files,
            "fs.file.read.request",
            json!({"cwd":temp.path(),"path":path}),
        )
        .unwrap();
        assert!(refused["error"].is_string(), "{path}: {refused}");
        assert!(refused["content"].is_null());
    }
}

#[test]
fn edit_write_and_create_rpcs_round_trip_revision_guards_and_parents() {
    use crate::files::local::LocalFiles;
    let temp = tempfile::tempdir().unwrap();
    let mut files = Files::new(Box::new(LocalFiles::new(
        temp.path().to_path_buf(),
        &temp.path().join("data"),
    )));

    let created = dispatch(
        &mut files,
        "fs.entry.create.request",
        json!({"cwd":temp.path(),"parentPath":"nested/dir","name":"app.txt","kind":"file","content":"alpha beta alpha\n","createParents":true}),
    )
    .unwrap();
    assert_eq!(created["success"], true, "{created}");
    assert_eq!(created["path"], "nested/dir/app.txt");

    let edited = dispatch(
        &mut files,
        "fs.file.edit.request",
        json!({"cwd":temp.path(),"path":"nested/dir/app.txt","oldText":"alpha","newText":"gamma","replaceAll":true}),
    )
    .unwrap();
    assert_eq!(edited["result"]["status"], "edited", "{edited}");
    assert_eq!(edited["result"]["replacements"], 2);
    let rev = edited["result"]["revision"].as_str().unwrap().to_owned();

    // Omitting both version guards with createIfMissing=false is rejected as invalid_message.
    assert_eq!(
        dispatch(
            &mut files,
            "fs.file.write.request",
            json!({"cwd":temp.path(),"path":"nested/dir/app.txt","content":"nope"}),
        ),
        Err(ErrorCode::InvalidMessage)
    );

    // Unconditional overwrite of existing file conflicts.
    let unguarded = dispatch(
        &mut files,
        "fs.file.write.request",
        json!({"cwd":temp.path(),"path":"nested/dir/app.txt","content":"nope","createIfMissing":true}),
    )
    .unwrap();
    assert_eq!(unguarded["result"]["status"], "conflict", "{unguarded}");

    // Guarded write succeeds.
    let guarded = dispatch(
        &mut files,
        "fs.file.write.request",
        json!({"cwd":temp.path(),"path":"nested/dir/app.txt","content":"done\n","expectedRevision":rev}),
    )
    .unwrap();
    assert_eq!(guarded["result"]["status"], "written", "{guarded}");
}
