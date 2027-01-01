//! Worktree setup and teardown of a super workspace, which run in each member checkout.

use super::*;

/// A super workspace directory holding one member checkout per `(name, ait.json)` pair.
fn super_workspace(root: &Path, id: &str, members: &[(&str, &str)]) -> WorkspacePlacement {
    let members = members
        .iter()
        .map(|(name, config)| {
            let checkout = root.join(name);
            fs::create_dir(&checkout).expect("member checkout");
            if !config.is_empty() {
                fs::write(checkout.join("ait.json"), config).expect("member config");
            }
            WorkspacePlacement {
                branch_name: format!("branch-{name}"),
                ..placement(&checkout, id)
            }
        })
        .collect();
    WorkspacePlacement {
        branch_name: String::new(),
        members,
        ..placement(root, id)
    }
}

#[test]
fn setup_runs_every_member_in_its_own_checkout_and_ignores_the_directory_itself() {
    let root = tempfile::tempdir().expect("tempdir");
    // The directory's own configuration is never the lifecycle of a super workspace.
    fs::write(
        root.path().join("ait.json"),
        r#"{"worktree":{"setup":["touch directory.txt"]}}"#,
    )
    .expect("directory config");
    let workspace = super_workspace(
        root.path(),
        "wks_members",
        &[
            (
                "api",
                r#"{"worktree":{"setup":["printf '%s' \"$AIT_BRANCH_NAME\" > branch.txt","printf '%s' \"$AIT_WORKTREE_PATH\" > path.txt"]}}"#,
            ),
            ("docs", ""),
            (
                "web",
                r#"{"worktree":{"setup":"printf '%s' \"$AIT_WORKTREE_PORT\" > port.txt"}}"#,
            ),
        ],
    );
    let automation = automation();
    assert!(automation.start_setup(&workspace).expect("start"));
    let snapshot = wait_for(&automation, "wks_members", SetupLifecycle::Completed);

    assert_eq!(
        snapshot
            .commands
            .iter()
            .map(|command| (command.index, command.cwd.as_str(), command.exit_code))
            .collect::<Vec<_>>(),
        [
            (1, workspace.members[0].cwd.as_str(), Some(0)),
            (2, workspace.members[0].cwd.as_str(), Some(0)),
            (3, workspace.members[2].cwd.as_str(), Some(0)),
        ]
    );
    assert!(snapshot.log.contains("==> [3/3] "));
    let read = |path: &str| fs::read_to_string(root.path().join(path)).expect(path);
    assert_eq!(read("api/branch.txt"), "branch-api");
    assert_eq!(read("api/path.txt"), workspace.members[0].worktree_path);
    assert!(read("web/port.txt").parse::<u16>().is_ok());
    assert!(!root.path().join("directory.txt").exists());
}

#[test]
fn a_failed_member_stops_alone_and_the_setup_reports_the_first_failure() {
    let root = tempfile::tempdir().expect("tempdir");
    let workspace = super_workspace(
        root.path(),
        "wks_partial",
        &[
            (
                "api",
                r#"{"worktree":{"setup":["exit 3","touch skipped.txt"]}}"#,
            ),
            (
                "web",
                r#"{"worktree":{"setup":["touch ready.txt","exit 9"]}}"#,
            ),
        ],
    );
    let automation = automation();
    assert!(automation.start_setup(&workspace).expect("start"));
    let snapshot = wait_for(&automation, "wks_partial", SetupLifecycle::Failed);

    assert_eq!(
        snapshot
            .commands
            .iter()
            .map(|command| (command.index, command.exit_code))
            .collect::<Vec<_>>(),
        [(1, Some(3)), (2, Some(0)), (3, Some(9))]
    );
    assert_eq!(
        snapshot.error.as_deref(),
        Some("Setup command 1 failed with exit code 3")
    );
    assert!(!root.path().join("api/skipped.txt").exists());
    assert!(root.path().join("web/ready.txt").exists());
}

#[test]
fn an_unreadable_member_configuration_costs_only_that_member_its_setup() {
    let root = tempfile::tempdir().expect("tempdir");
    let workspace = super_workspace(
        root.path(),
        "wks_half",
        &[
            ("api", "not json"),
            ("web", r#"{"worktree":{"setup":["touch ran.txt"]}}"#),
        ],
    );
    let automation = automation();
    // Nothing runs setup again for this Workspace, so the readable member is not held back.
    assert!(automation.start_setup(&workspace).expect("start"));
    let snapshot = wait_for(&automation, "wks_half", SetupLifecycle::Failed);
    assert_eq!(
        snapshot
            .commands
            .iter()
            .map(|command| (command.cwd.as_str(), command.exit_code))
            .collect::<Vec<_>>(),
        [(workspace.members[1].cwd.as_str(), Some(0))]
    );
    let error = snapshot.error.expect("the unreadable configuration");
    assert!(error.contains("ait.json"), "{error}");
    assert!(root.path().join("web/ran.txt").exists());

    // With nothing left to run, the unreadable configuration is the whole answer.
    let other = tempfile::tempdir().expect("tempdir");
    let broken = super_workspace(
        other.path(),
        "wks_broken",
        &[("api", "not json"), ("web", "")],
    );
    let error = automation.start_setup(&broken).unwrap_err();
    assert!(matches!(error, WorkspaceAutomationError::InvalidConfig(_)));
    let snapshot = automation.setup_snapshot("wks_broken").expect("snapshot");
    assert_eq!(snapshot.lifecycle, SetupLifecycle::Failed);
    assert!(snapshot.commands.is_empty());
}

#[test]
fn teardown_lets_every_member_clean_up_and_returns_the_first_failure() {
    let root = tempfile::tempdir().expect("tempdir");
    let quiet = super_workspace(root.path(), "wks_quiet", &[("idle", ""), ("still", "{}")]);
    let automation = automation();
    assert!(automation.prepare_teardown(&quiet).unwrap().is_none());

    let workspace = super_workspace(
        root.path(),
        "wks_teardown",
        &[
            (
                "api",
                r#"{"worktree":{"teardown":["printf '%s' \"$AIT_ROOT_PATH\" > root.txt","exit 4","touch never.txt"]}}"#,
            ),
            ("docs", ""),
            ("web", r#"{"worktree":{"teardown":["touch cleaned.txt"]}}"#),
        ],
    );
    let error = automation
        .prepare_teardown(&workspace)
        .expect("prepare")
        .expect("teardown configured")
        .run()
        .unwrap_err();
    assert_eq!(
        error.to_string(),
        "Teardown command 2 failed with exit code 4"
    );
    assert_eq!(
        fs::read_to_string(root.path().join("api/root.txt")).expect("root"),
        workspace.members[0].repo_root
    );
    assert!(!root.path().join("api/never.txt").exists());
    assert!(root.path().join("web/cleaned.txt").exists());
}

#[test]
fn an_unreadable_member_configuration_costs_only_that_member_its_teardown() {
    let root = tempfile::tempdir().expect("tempdir");
    let workspace = super_workspace(
        root.path(),
        "wks_half",
        &[
            ("api", "not json"),
            ("web", r#"{"worktree":{"teardown":["touch cleaned.txt"]}}"#),
        ],
    );
    let automation = automation();
    let error = automation
        .prepare_teardown(&workspace)
        .expect("prepare")
        .expect("the readable member still cleans up")
        .run()
        .unwrap_err();
    assert!(matches!(error, WorkspaceAutomationError::InvalidConfig(_)));
    assert!(root.path().join("web/cleaned.txt").exists());

    // With nothing left to run, the unreadable configuration is the whole answer.
    let other = tempfile::tempdir().expect("tempdir");
    let broken = super_workspace(
        other.path(),
        "wks_broken",
        &[("api", "not json"), ("web", "")],
    );
    assert!(matches!(
        automation.prepare_teardown(&broken),
        Err(WorkspaceAutomationError::InvalidConfig(_))
    ));
}

#[test]
fn closing_the_workspace_stops_setup_for_every_member() {
    let root = tempfile::tempdir().expect("tempdir");
    let workspace = super_workspace(
        root.path(),
        "wks_closing",
        &[
            (
                "api",
                r#"{"worktree":{"setup":["sleep 30","touch later.txt"]}}"#,
            ),
            ("web", r#"{"worktree":{"setup":["touch ran.txt"]}}"#),
        ],
    );
    let automation = automation();
    assert!(automation.start_setup(&workspace).expect("start"));
    automation
        .close_workspaces(std::slice::from_ref(&workspace.workspace_id))
        .expect("close");

    // Closing returns once setup has stopped: no later command ran, in any member.
    assert!(!root.path().join("api/later.txt").exists());
    assert!(!root.path().join("web/ran.txt").exists());
    assert!(automation.setup_snapshot("wks_closing").is_none());
}

#[test]
fn whoever_sees_a_setup_finish_can_start_the_next_one() {
    let root = tempfile::tempdir().expect("tempdir");
    let workspace = super_workspace(
        root.path(),
        "wks_next",
        &[("api", r#"{"worktree":{"setup":["touch ran.txt"]}}"#)],
    );
    let mut automation = automation();
    let runner = Arc::new(Mutex::new(None::<LocalWorkspaceAutomation>));
    let (sender, finished) = std::sync::mpsc::channel();
    let (next, taken) = (workspace.clone(), runner.clone());
    // The sink runs inside the publication of the final snapshot, before the run returns.
    automation.set_event_sink(Arc::new(move |event| {
        if let AutomationEvent::Setup { snapshot, .. } = event
            && snapshot.lifecycle == SetupLifecycle::Completed
            && let Some(automation) = lock(&taken).take()
        {
            sender
                .send((automation.start_setup(&next), automation))
                .expect("the test waits");
        }
    }));
    let mut held = lock(&runner);
    let started = automation.start_setup(&workspace).expect("start");
    *held = Some(automation);
    drop(held);
    assert!(started);
    // The runtime comes back with the answer, so that it outlives the second run's start.
    let (again, _automation) = finished.recv().expect("completion");
    assert_eq!(again, Ok(true));
}
