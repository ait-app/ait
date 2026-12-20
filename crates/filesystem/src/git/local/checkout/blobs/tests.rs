use std::path::Path;
use std::process::Command;

use super::*;

fn git(cwd: &Path, arguments: &[&str]) -> String {
    let output = Command::new("git")
        .args([
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
        ])
        .args(arguments)
        .current_dir(cwd)
        .output()
        .unwrap();
    assert!(output.status.success(), "git {arguments:?}");
    String::from_utf8(output.stdout).unwrap().trim().to_owned()
}

fn repository() -> tempfile::TempDir {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    git(root, &["init", "--quiet"]);
    std::fs::write(root.join("a.rs"), "fn a() {}\n").unwrap();
    std::fs::write(root.join("b.rs"), b"bytes \xff\n").unwrap();
    std::fs::write(root.join("empty.rs"), "").unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "--quiet", "-m", "base"]);
    temp
}

#[test]
fn resolves_and_reads_many_blobs_in_request_order() {
    let temp = repository();
    let cwd = temp.path();
    let requests = [
        "HEAD:b.rs",
        "HEAD:missing.rs",
        "HEAD:a.rs",
        "HEAD",
        "HEAD:line\nbreak.rs",
        "HEAD:empty.rs",
        "HEAD:a.rs",
    ]
    .map(str::to_owned);
    let ids = resolve(cwd, &requests);
    assert_eq!(
        ids[0].as_ref().unwrap().oid,
        git(cwd, &["rev-parse", "HEAD:b.rs"])
    );
    assert_eq!(ids[2].as_ref().unwrap().size, 10);
    assert!(ids[1].is_none(), "missing object");
    assert!(ids[3].is_none(), "commits are not blobs");
    assert!(ids[4].is_none(), "multi-line requests are not sent");
    assert_eq!(ids[5].as_ref().unwrap().size, 0);
    assert_eq!(ids[2], ids[6]);

    let wanted = [&ids[0], &ids[2], &ids[5]].map(|id| id.as_ref().unwrap());
    let contents = read(cwd, &wanted);
    assert_eq!(contents[wanted[0].oid.as_str()], "bytes \u{fffd}\n");
    assert_eq!(contents[wanted[1].oid.as_str()], "fn a() {}\n");
    assert_eq!(contents[wanted[2].oid.as_str()], "");
}

#[test]
fn failed_git_runs_read_nothing() {
    let unavailable = Path::new("/unavailable");
    assert_eq!(resolve(unavailable, &["HEAD:a.rs".to_owned()]), [None]);
    let id = BlobId {
        oid: "0".repeat(40),
        size: 1,
    };
    assert!(read(unavailable, &[&id]).is_empty());
    let temp = repository();
    assert!(
        read(temp.path(), &[&id]).is_empty(),
        "unknown objects stop reading"
    );
}
