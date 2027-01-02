use serde_json::json;

use super::*;

#[test]
fn application_failure_classes_map_to_paseo_codes() {
    assert_eq!(
        checkout_error_code(WorktreeFailureKind::NotGitRepository),
        CheckoutErrorCode::NotGitRepo
    );
    assert_eq!(
        checkout_error_code(WorktreeFailureKind::NotAllowed),
        CheckoutErrorCode::NotAllowed
    );
    assert_eq!(
        checkout_error_code(WorktreeFailureKind::Other),
        CheckoutErrorCode::Unknown
    );
    assert_eq!(
        create_error_code_for_kind(WorktreeFailureKind::BranchAlreadyCheckedOut),
        "branch_already_checked_out"
    );
    assert_eq!(
        create_error_code_for_kind(WorktreeFailureKind::MissingCheckoutTarget),
        "missing_checkout_target"
    );
    assert_eq!(
        create_error_code_for_kind(WorktreeFailureKind::UnknownBranch),
        "unknown_branch"
    );
    assert_eq!(
        create_error_code_for_kind(WorktreeFailureKind::Other),
        "unknown"
    );
}

#[test]
fn a_member_request_names_a_workspace_and_a_project() {
    let request = member_request(json!({
        "workspaceId": "wks_super",
        "projectId": "prj_app",
        "later": true
    }))
    .unwrap();
    assert_eq!(
        (request.workspace_id.as_str(), request.project_id.as_str()),
        ("wks_super", "prj_app")
    );
    for params in [
        json!({"workspaceId": "wks_super"}),
        json!({"projectId": "prj_app"}),
        json!({"workspaceId": "wks_super", "projectId": 7}),
        json!(null),
    ] {
        assert!(
            matches!(
                member_request(params.clone()),
                Err(ErrorCode::InvalidMessage)
            ),
            "{params}"
        );
    }
}

#[test]
fn a_member_reply_holds_the_workspace_or_the_reason_nothing_changed() {
    assert_eq!(
        workspace_reply(Ok(json!({"id": "wks_super"}))).unwrap(),
        json!({"workspace": {"id": "wks_super"}, "error": null})
    );
    for (error, code, message) in [
        (
            WorktreesError::UnknownWorkspace("wks_gone".to_owned()),
            "unknown_workspace",
            "Unknown workspace: wks_gone",
        ),
        (
            crate::worktrees::service::worktrees::members::setup_in_progress(),
            "invalid_request",
            "The setup of this workspace is still running; wait for setup to finish",
        ),
    ] {
        assert_eq!(
            workspace_reply(Err(error)).unwrap(),
            json!({"workspace": null, "error": message, "errorCode": code})
        );
    }
}

#[test]
fn an_apply_reply_always_names_the_workspace_and_the_counts() {
    let request: WorkspaceDirectoryApplyRequest =
        decode(json!({"workspaceId": "wks_copy"})).unwrap();
    assert!(!request.force);

    let reply = |applied, error| apply_reply("wks_copy".to_owned(), applied, error);
    assert_eq!(
        encode(
            reply(
                AppliedDirectory {
                    written: 2,
                    deleted: 1,
                    conflicts: Vec::new(),
                },
                None
            ),
            ErrorCode::RegistryIo
        )
        .unwrap(),
        json!({"workspaceId": "wks_copy", "written": 2, "deleted": 1, "conflicts": [],
            "error": null})
    );
    let refused = WorktreesError::UnknownWorkspace("wks_copy".to_owned());
    assert_eq!(
        encode(
            reply(AppliedDirectory::default(), Some(refused)),
            ErrorCode::RegistryIo
        )
        .unwrap(),
        json!({"workspaceId": "wks_copy", "written": 0, "deleted": 0, "conflicts": [],
            "error": "Unknown workspace: wks_copy", "errorCode": "unknown_workspace"})
    );
}
