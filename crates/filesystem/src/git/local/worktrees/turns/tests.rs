use domain::workspace::worktrees::WorktreeError;

use super::{WORKSPACE_BUSY, no_checkpoints, sanitize_turn_error};

#[test]
fn no_checkpoints_error_hides_backend_name() {
    let error = no_checkpoints();
    assert_eq!(
        error,
        WorktreeError::Invalid("This workspace does not support turn file checkpoints".to_owned())
    );
    assert!(!error.to_string().to_ascii_lowercase().contains("layerfs"));
}

#[test]
fn sanitize_turn_error_rewrites_busy_without_backend_detail() {
    for raw in [
        "layerfs refused (Busy): mount point is busy",
        "could not unmount: layerfs refused (Busy): device or resource busy",
    ] {
        let error = sanitize_turn_error(WorktreeError::Io(raw.to_owned()));
        assert_eq!(error, WorktreeError::Io(WORKSPACE_BUSY.to_owned()));
        assert!(!error.to_string().to_ascii_lowercase().contains("layerfs"));
    }
}

#[test]
fn sanitize_turn_error_strips_refusal_prefix_from_other_io_errors() {
    assert_eq!(
        sanitize_turn_error(WorktreeError::Io(
            "layerfs refused (NotFound): commit deadbeef not found".to_owned()
        )),
        WorktreeError::Io("commit deadbeef not found".to_owned())
    );
    assert_eq!(
        sanitize_turn_error(WorktreeError::Io(
            "fork failed: layerfs refused (InvalidInput): unknown revision".to_owned()
        )),
        WorktreeError::Io("fork failed: unknown revision".to_owned())
    );
    assert_eq!(
        sanitize_turn_error(WorktreeError::Io("layerfs refused (): ".to_owned())),
        WorktreeError::Io("Turn checkpoint operation was refused".to_owned())
    );
    assert_eq!(
        sanitize_turn_error(WorktreeError::Io("permission denied".to_owned())),
        WorktreeError::Io("permission denied".to_owned())
    );
    assert_eq!(
        sanitize_turn_error(WorktreeError::Invalid("Invalid checkpoint".to_owned())),
        WorktreeError::Invalid("Invalid checkpoint".to_owned())
    );
}
