use std::fs;
use std::io::ErrorKind;

use super::*;

#[test]
fn only_local_and_origin_refs_name_a_base_branch() {
    assert_eq!(branch_of_ref("refs/heads/release/2.0"), Some("release/2.0"));
    assert_eq!(
        branch_of_ref("refs/remotes/origin/develop"),
        Some("develop")
    );
    for reference in [
        "develop",
        "origin/develop",
        "refs/tags/v1",
        "refs/remotes/upstream/develop",
        "refs/heads/",
        "refs/heads/HEAD",
        "refs/heads/a..b",
        "0123456789abcdef0123456789abcdef01234567",
    ] {
        assert_eq!(branch_of_ref(reference), None, "{reference}");
    }
}

#[test]
fn a_saved_base_names_a_branch_by_reference_or_by_name() {
    for (saved, branch) in [
        ("refs/heads/develop", Some("develop")),
        ("refs/remotes/origin/release/2.0", Some("release/2.0")),
        ("develop", Some("develop")),
        ("origin/develop", Some("develop")),
        ("refs/tags/v1", None),
        ("refs/remotes/upstream/develop", None),
        ("0123456789abcdef0123456789abcdef01234567", None),
        ("has space", None),
        ("", None),
    ] {
        assert_eq!(saved_branch(saved), branch, "{saved}");
    }
    // A name that is merely hexadecimal is still a branch.
    assert_eq!(saved_branch("deadbeef"), Some("deadbeef"));
}

#[test]
fn a_written_base_is_read_back_and_replaced() {
    let git_dir = tempfile::tempdir().unwrap();
    assert_eq!(read(git_dir.path()).unwrap(), None);

    write(git_dir.path(), "develop").unwrap();
    assert_eq!(read(git_dir.path()).unwrap().as_deref(), Some("develop"));

    write(git_dir.path(), "release/2.0").unwrap();
    assert_eq!(
        read(git_dir.path()).unwrap().as_deref(),
        Some("release/2.0")
    );
    let entries: Vec<_> = fs::read_dir(git_dir.path())
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .collect();
    assert_eq!(entries, [FILE_NAME], "no temporary file is left behind");
}

#[test]
fn malformed_names_are_rejected_on_write() {
    let git_dir = tempfile::tempdir().unwrap();
    let too_long = "x".repeat(MAX_NAME_LENGTH + 1);
    for name in [
        "",
        "HEAD",
        "-force",
        "/lead",
        "a..b",
        "a@{1}",
        "has space",
        &too_long,
    ] {
        let error = write(git_dir.path(), name).unwrap_err();
        assert_eq!(error.kind(), ErrorKind::InvalidInput, "{name}");
    }
    assert_eq!(read(git_dir.path()).unwrap(), None);
}

#[test]
fn malformed_records_read_as_absent() {
    let git_dir = tempfile::tempdir().unwrap();
    let record = git_dir.path().join(FILE_NAME);
    let oversized = "x".repeat(MAX_NAME_LENGTH + 1);
    let contents: [&[u8]; 5] = [
        b"",
        b"two words\n",
        b"--upload-pack=evil\n",
        b"\xff\xfe\n",
        oversized.as_bytes(),
    ];
    for content in contents {
        fs::write(&record, content).unwrap();
        assert_eq!(read(git_dir.path()).unwrap(), None);
    }

    fs::write(&record, format!("{}\n", "x".repeat(MAX_NAME_LENGTH))).unwrap();
    assert_eq!(
        read(git_dir.path()).unwrap(),
        Some("x".repeat(MAX_NAME_LENGTH))
    );
}

#[test]
fn a_record_that_is_not_a_regular_file_reads_as_absent() {
    let git_dir = tempfile::tempdir().unwrap();
    fs::create_dir(git_dir.path().join(FILE_NAME)).unwrap();
    assert_eq!(read(git_dir.path()).unwrap(), None);
}

#[cfg(unix)]
#[test]
fn a_fifo_in_place_of_the_record_is_not_opened() {
    let git_dir = tempfile::tempdir().unwrap();
    let fifo = git_dir.path().join(FILE_NAME);
    let made = std::process::Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap();
    assert!(made.success());

    // Opening a FIFO for reading blocks until a writer appears; the read must not try.
    assert_eq!(read(git_dir.path()).unwrap(), None);
    assert_eq!(regular_file_text(&fifo, 16).unwrap(), None);
}
