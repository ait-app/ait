use domain::workspace::worktrees::WorktreeError;

use super::sanitize_backend_error;

#[test]
fn strips_layerfs_refusal_prefix_from_io_errors() {
    assert_eq!(
        sanitize_backend_error(WorktreeError::Io(
            "layerfs refused (Failed): simulated mount failure".to_owned()
        )),
        WorktreeError::Io("simulated mount failure".to_owned())
    );
    assert_eq!(
        sanitize_backend_error(WorktreeError::Io(
            "layerfs refused (): plain reason".to_owned()
        )),
        WorktreeError::Io("plain reason".to_owned())
    );
}

#[test]
fn preserves_plain_io_empty_reason_and_non_io_errors() {
    assert_eq!(
        sanitize_backend_error(WorktreeError::Io("permission denied".to_owned())),
        WorktreeError::Io("permission denied".to_owned())
    );
    assert_eq!(
        sanitize_backend_error(WorktreeError::Io("layerfs refused (Failed):   ".to_owned())),
        WorktreeError::Io("layerfs refused (Failed):   ".to_owned())
    );
    assert_eq!(
        sanitize_backend_error(WorktreeError::DirectoryIsolationUnavailable),
        WorktreeError::DirectoryIsolationUnavailable
    );
}
