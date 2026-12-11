use super::{SwitchObstacle, obstacle};

// Entries as Git 2.54 prints them; object ids are shortened, which the parser never reads.
const DIRTY_TRACKED_INSIDE: &str = "1 .M S.M. 160000 160000 160000 4a81 4a81 sub";
const UNTRACKED_INSIDE: &str = "1 .M S..U 160000 160000 160000 4a81 4a81 sub";
const UNSTAGED_MOVE: &str = "1 .M SC.. 160000 160000 160000 4a81 4a81 sub";
const MOVE_WITH_DIRTY_CONTENT: &str = "1 .M SCM. 160000 160000 160000 4a81 4a81 sub";
const STAGED_MOVE: &str = "1 M. S... 160000 160000 160000 4a81 b77c sub";
const ADDED: &str = "1 A. S... 000000 160000 160000 0000 4a81 sub2";
const REMOVED: &str = "1 D. S... 160000 000000 000000 4a81 0000 sub";
const DELETED_FROM_DISK: &str = "1 .D S... 160000 160000 000000 4a81 4a81 sub";
const REPLACED_BY_FILE: &str = "1 T. S... 160000 100644 100644 4a81 6a69 sub";
const TRACKED_FILE: &str = "1 .M N... 100644 100644 100644 1c27 1c27 tracked file.txt";
const RENAMED_FILE: &str = "2 R. N... 100644 100644 100644 1c27 1c27 R100 new.txt\told.txt";
const UNTRACKED: &str = "? nested/";
const UNMERGED: &str = "u UU N... 100644 100644 100644 100644 1c27 5954 6a69 tracked.txt";

#[test]
fn a_clean_status_or_dirty_submodule_content_has_no_obstacle() {
    assert_eq!(obstacle(""), None);
    assert_eq!(
        obstacle(&[DIRTY_TRACKED_INSIDE, UNTRACKED_INSIDE].join("\n")),
        None
    );
    assert_eq!(obstacle("! ignored.log"), None);
}

#[test]
fn every_other_submodule_entry_is_a_submodule_obstacle() {
    for entry in [
        UNSTAGED_MOVE,
        MOVE_WITH_DIRTY_CONTENT,
        STAGED_MOVE,
        ADDED,
        REMOVED,
        DELETED_FROM_DISK,
        REPLACED_BY_FILE,
    ] {
        assert_eq!(obstacle(entry), Some(SwitchObstacle::Submodule), "{entry}");
    }
}

#[test]
fn plain_and_untracked_changes_are_changes() {
    for entry in [TRACKED_FILE, RENAMED_FILE, UNTRACKED, "1 .M"] {
        assert_eq!(obstacle(entry), Some(SwitchObstacle::Changes), "{entry}");
    }
}

#[test]
fn unmerged_paths_outrank_submodules_which_outrank_changes() {
    assert_eq!(
        obstacle(&[TRACKED_FILE, UNSTAGED_MOVE].join("\n")),
        Some(SwitchObstacle::Submodule)
    );
    assert_eq!(
        obstacle(&[UNSTAGED_MOVE, UNMERGED, UNTRACKED].join("\n")),
        Some(SwitchObstacle::Unmerged)
    );
}
