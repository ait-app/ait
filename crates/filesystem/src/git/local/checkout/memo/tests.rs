use super::*;
use crate::git::ports::checkout::{DiffHunk, DiffLine, DiffLineKind};

fn file(path: &str, content_bytes: usize) -> ParsedDiffFile {
    ParsedDiffFile {
        path: path.to_owned(),
        old_path: None,
        is_new: false,
        is_deleted: false,
        additions: 1,
        deletions: 0,
        hunks: vec![DiffHunk {
            old_start: 1,
            old_count: 0,
            new_start: 1,
            new_count: 1,
            lines: vec![DiffLine {
                kind: DiffLineKind::Add,
                content: "x".repeat(content_bytes),
                tokens: None,
            }],
        }],
        status: None,
    }
}

#[test]
fn keys_separate_checkouts_revisions_sides_and_patches() {
    let base = key("/repo", "abc", None, "patch");
    assert_eq!(base, key("/repo", "abc", None, "patch"));
    for other in [
        key("/other", "abc", None, "patch"),
        key("/repo", "abd", None, "patch"),
        key("/repo", "abc", Some(""), "patch"),
        key("/repo", "abc", Some("def"), "patch"),
        key("/repo", "abc", None, "patch2"),
        key("/repo", "abcp", None, "atch"),
    ] {
        assert_ne!(base, other);
    }
}

#[test]
fn remembers_files_and_their_highlight_state() {
    let memo = DiffMemo::default();
    let key = key("/repo", "abc", None, "patch");
    assert!(memo.get(&key).is_none());
    memo.insert(
        key,
        Remembered {
            file: file("a.rs", 4),
            highlighted: true,
        },
    );
    let remembered = memo.get(&key).unwrap();
    assert_eq!(remembered.file, file("a.rs", 4));
    assert!(remembered.highlighted);
    memo.insert(
        key,
        Remembered {
            file: file("a.rs", 8),
            highlighted: false,
        },
    );
    assert!(!memo.get(&key).unwrap().highlighted);
    let entries = memo.entries.lock().unwrap();
    assert_eq!(entries.files.len(), 1);
    assert_eq!(entries.bytes, file_bytes(&file("a.rs", 8)));
}

#[test]
fn evicts_least_recently_used_files_over_budget() {
    let memo = DiffMemo::default();
    let size = MAX_MEMO_BYTES / 10;
    let keys = (0..9_u8).map(|index| [index; 32]).collect::<Vec<_>>();
    for key in &keys {
        memo.insert(
            *key,
            Remembered {
                file: file("a.rs", size),
                highlighted: false,
            },
        );
    }
    assert!(
        memo.get(&keys[0]).is_some(),
        "the oldest entry is used again"
    );
    memo.insert(
        [9; 32],
        Remembered {
            file: file("b.rs", size),
            highlighted: false,
        },
    );
    assert!(memo.get(&keys[0]).is_some());
    assert!(memo.get(&keys[1]).is_none());
    assert!(memo.get(&[9; 32]).is_some());
    assert!(memo.entries.lock().unwrap().bytes <= MAX_MEMO_BYTES / 4 * 3);

    memo.insert(
        [10; 32],
        Remembered {
            file: file("huge.rs", MAX_MEMO_BYTES),
            highlighted: false,
        },
    );
    assert!(
        memo.get(&[10; 32]).is_none(),
        "oversized files are not kept"
    );
}
