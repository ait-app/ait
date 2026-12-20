use domain::workspace::worktrees::UnsavedWork;

use super::*;

#[test]
fn archive_guard_blocks_an_unregistered_checkout_without_a_workspace_id() {
    let mut report = GuardReport::default();
    add_unsaved_warnings(
        &mut report,
        vec![DisposingCheckout {
            workspace_ids: Vec::new(),
            unsaved: UnsavedWork {
                uncommitted_changes: true,
                unreachable_commits: 2,
            },
        }],
    );
    assert!(report.blocks());
    assert_eq!(
        report.flat(),
        [
            ArchiveWarning::UncommittedChanges,
            ArchiveWarning::UnreachableCommits { count: 2 },
        ]
    );
}
