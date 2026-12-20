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
