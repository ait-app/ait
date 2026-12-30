//! The super workspace Project and its Workspaces in the directory service and its RPC.

use domain::workspace::identity::SUPER_WORKSPACE_PROJECT_KEY;
use domain::workspace::records::{SuperWorkspace, SuperWorkspaceMember};
use domain::workspace::worktrees::{
    CreatedIsolatedDirectory, CreatedWorktreeWorkspace, DirectoryGit, SuperWorkspaceCreation,
    WorktreeCreation, WorktreeCreationError,
};
use serde_json::json;

use super::*;
use crate::directory::rpc::directory::{execute, workspace_creation};
use crate::directory::service::directory::{
    SUPER_PROJECT_HOLDS_SUPER_WORKSPACES, SUPER_PROJECT_IN_USE,
};

const SUPER_ROOT: &str = "/tmp/alpha/.super-workspaces";
const DIRECTORY: &str = "/tmp/alpha/brave-otter";

fn super_project() -> PersistedProjectRecord {
    PersistedProjectRecord {
        project_id: "prj_super".to_owned(),
        root_path: SUPER_ROOT.to_owned(),
        kind: PersistedProjectKind::NonGit,
        display_name: "Super Workspaces".to_owned(),
        project_key: Some(SUPER_WORKSPACE_PROJECT_KEY.to_owned()),
        ..project()
    }
}

fn super_workspace() -> PersistedWorkspaceRecord {
    PersistedWorkspaceRecord {
        workspace_id: "wks_super".to_owned(),
        project_id: "prj_super".to_owned(),
        cwd: DIRECTORY.to_owned(),
        kind: PersistedWorkspaceKind::Directory,
        display_name: "brave-otter".to_owned(),
        branch: None,
        worktree_root: None,
        main_repo_root: None,
        super_workspace: Some(SuperWorkspace {
            members: vec![SuperWorkspaceMember {
                project_id: "prj_a".to_owned(),
                name: "alpha".to_owned(),
                worktree_root: format!("{DIRECTORY}/alpha"),
                cwd: format!("{DIRECTORY}/alpha"),
                main_repo_root: "/tmp/alpha".to_owned(),
                branch: "brave-otter".to_owned(),
                base_branch: Some("refs/heads/main".to_owned()),
            }],
        }),
        ..workspace()
    }
}

/// A directory whose data directory lies inside a Git repository: the test source reports
/// every path as a checkout, which is what the guards must withstand.
fn directory_with_super_workspace() -> Directory {
    Directory::new(DirectoryDependencies {
        projects: Box::new(Projects {
            records: Mutex::new(vec![project(), super_project()]),
            unavailable: false,
        }),
        workspaces: Box::new(Workspaces(Mutex::new(vec![workspace(), super_workspace()]))),
        source: Box::<Source>::default(),
        config_store: Box::<ConfigStore>::default(),
        icon_store: Box::<IconStore>::default(),
        server_id: "server-test".to_owned(),
    })
}

#[test]
fn opening_its_directories_changes_neither_the_super_project_nor_the_workspace() {
    let directory = directory_with_super_workspace();
    let stored_project = || directory.get_project("prj_super").unwrap().unwrap();

    let opened = directory.open_workspace(DIRECTORY, "later").unwrap();
    assert_eq!(opened, super_workspace());
    assert_eq!(stored_project(), super_project());

    // Its root registers as the same project instead of an ordinary one of that directory.
    assert_eq!(
        directory.add_project(SUPER_ROOT, "later").unwrap(),
        super_project()
    );
    assert_eq!(stored_project(), super_project());

    // An archived super workspace whose directory survived reopens as what it was.
    directory
        .archive_workspace("wks_super", "archived")
        .unwrap();
    let restored = directory.open_workspace(DIRECTORY, "restored").unwrap();
    assert_eq!(restored, super_workspace());
    assert_eq!(stored_project(), super_project());
}

#[test]
fn the_super_project_takes_no_directory_workspace() {
    let directory = directory_with_super_workspace();
    let workspaces_before = directory.list_workspaces().unwrap();

    // Selected by identity, or reached through its root with no project named.
    for project_id in [Some("prj_super"), None] {
        let refused = directory.create_workspace(domain::workspace::lifecycle::WorkspaceCreation {
            path: SUPER_ROOT,
            title: None,
            project_id,
            workspace_id: Some("wks_attached".to_owned()),
            expects_initial_agent: false,
            timestamp: "later",
            sandbox: None,
        });
        assert_eq!(
            refused,
            Err(holds_super_workspaces_only()),
            "{project_id:?}"
        );
    }
    assert_eq!(
        directory.open_workspace(SUPER_ROOT, "later"),
        Err(holds_super_workspaces_only())
    );

    assert_eq!(directory.list_workspaces().unwrap(), workspaces_before);
    assert_eq!(
        directory.get_project("prj_super").unwrap().unwrap(),
        super_project()
    );
}

fn holds_super_workspaces_only() -> DirectoryError {
    DirectoryError::SuperProject(SUPER_PROJECT_HOLDS_SUPER_WORKSPACES)
}

#[test]
fn the_super_project_is_removed_only_once_its_workspaces_are_archived() {
    let mut directory = directory_with_super_workspace();
    let method = "project.remove.request".into();
    let request = json!({"projectId": "prj_super"});

    let refused = execute(&mut directory, &method, request.clone()).unwrap();
    assert_eq!(refused["accepted"], false, "{refused}");
    assert_eq!(refused["error"], SUPER_PROJECT_IN_USE);
    assert_eq!(refused["removedWorkspaceIds"], json!([]));
    assert_eq!(
        directory.get_project("prj_super").unwrap().unwrap(),
        super_project()
    );
    assert!(
        !directory
            .list_workspaces()
            .unwrap()
            .iter()
            .any(PersistedWorkspaceRecord::is_archived)
    );

    directory
        .archive_workspace("wks_super", "archived")
        .unwrap();
    let removed = execute(&mut directory, &method, request).unwrap();
    assert_eq!(removed["accepted"], true, "{removed}");
    assert_eq!(directory.get_project("prj_super").unwrap(), None);
}

/// Provisioning that returns the recorded super workspace for any non-empty selection.
#[derive(Debug, Default)]
struct SuperProvisioning {
    created: Mutex<Vec<SuperWorkspaceCreation>>,
    /// Workspaces asked of `reopen_super`, in order.
    reopened: Mutex<Vec<String>>,
}

impl model::workspace::worktrees::WorktreeProvisioning for SuperProvisioning {
    fn prepare_directory(
        &self,
        _cwd: &str,
        _intent: &DirectoryGit,
    ) -> Result<(), WorktreeCreationError> {
        Ok(())
    }

    fn archive(&self, _workspace_id: &str, _timestamp: &str) -> Result<(), WorktreeCreationError> {
        Ok(())
    }

    fn create(
        &self,
        _input: &WorktreeCreation,
        _timestamp: &str,
    ) -> Result<CreatedWorktreeWorkspace, WorktreeCreationError> {
        Err(WorktreeCreationError {
            code: "unknown",
            message: "not a single worktree".to_owned(),
        })
    }

    fn isolated_directory(&self, cwd: &str) -> Option<CreatedIsolatedDirectory> {
        cwd.starts_with("/copy").then(|| CreatedIsolatedDirectory {
            source: "/notes".to_owned(),
            root: "/copy/plain".to_owned(),
            workspace_cwd: cwd.to_owned(),
        })
    }

    fn create_super(
        &self,
        input: &SuperWorkspaceCreation,
        _timestamp: &str,
    ) -> Result<CreatedWorktreeWorkspace, WorktreeCreationError> {
        self.created.lock().unwrap().push(input.clone());
        if input.project_ids.is_empty() {
            return Err(WorktreeCreationError {
                code: "invalid_request",
                message: "A super workspace needs at least one project".to_owned(),
            });
        }
        Ok(CreatedWorktreeWorkspace {
            workspace: PersistedWorkspaceRecord {
                workspace_id: input.workspace_id.clone().expect("reserved identity"),
                ..super_workspace()
            },
            project: super_project(),
        })
    }

    fn reopen_super(
        &self,
        workspace_id: &str,
        _timestamp: &str,
    ) -> Result<CreatedWorktreeWorkspace, WorktreeCreationError> {
        self.reopened.lock().unwrap().push(workspace_id.to_owned());
        Ok(CreatedWorktreeWorkspace {
            workspace: super_workspace(),
            project: super_project(),
        })
    }
}

#[test]
fn an_archived_super_workspace_reopens_through_the_service_that_owns_its_project() {
    let provisioning = Arc::new(SuperProvisioning::default());
    let directory = directory_with_super_workspace().with_worktrees(provisioning.clone());
    // An open one needs nothing.
    assert_eq!(
        directory.open_workspace(DIRECTORY, "later").unwrap(),
        super_workspace()
    );
    assert!(provisioning.reopened.lock().unwrap().is_empty());

    directory
        .archive_workspace("wks_super", "archived")
        .unwrap();
    assert_eq!(
        directory.open_workspace(DIRECTORY, "restored").unwrap(),
        super_workspace()
    );
    assert_eq!(*provisioning.reopened.lock().unwrap(), ["wks_super"]);
}

#[test]
fn a_super_workspace_source_is_provisioned_and_described_with_its_members() {
    let provisioning = Arc::new(SuperProvisioning::default());
    let directory = directory().with_worktrees(provisioning.clone());
    let created = workspace_creation(
        &directory,
        json!({
            "title": "Release train",
            "firstAgentContext": {"prompt": "Ship it", "attachments": []},
            "source": {
                "kind": "super_workspace",
                "projectIds": ["prj_a", "prj_b"],
                "worktreeSlug": "brave-otter",
            },
        }),
    )
    .unwrap();

    let workspace = &created.value["workspace"];
    assert!(created.value["error"].is_null(), "{}", created.value);
    // A fresh checkout: its setup starts once the creation is acknowledged.
    assert_eq!(
        created.created_worktree_id.as_deref(),
        workspace["id"].as_str()
    );
    assert_eq!(workspace["workspaceKind"], "directory");
    assert_eq!(workspace["workspaceDirectory"], DIRECTORY);
    assert_eq!(workspace["projectId"], "prj_super");
    assert_eq!(
        workspace["superWorkspace"],
        json!({"members": [{
            "projectId": "prj_a",
            "name": "alpha",
            "worktreeRoot": format!("{DIRECTORY}/alpha"),
            "branch": "brave-otter",
        }]})
    );
    let inputs = provisioning.created.lock().unwrap();
    assert_eq!(
        inputs.as_slice(),
        [SuperWorkspaceCreation {
            project_ids: vec!["prj_a".to_owned(), "prj_b".to_owned()],
            workspace_id: workspace["id"].as_str().map(str::to_owned),
            title: Some("Release train".to_owned()),
            worktree_slug: Some("brave-otter".to_owned()),
            first_agent_prompt: Some("Ship it".to_owned()),
            expects_initial_agent: true,
        }]
    );
}

#[test]
fn a_refused_super_workspace_reports_the_provisioning_error_code() {
    let mut directory = directory().with_worktrees(Arc::new(SuperProvisioning::default()));
    let refused = execute(
        &mut directory,
        &"workspace.create.request".into(),
        json!({"source": {"kind": "super_workspace", "projectIds": []}}),
    )
    .unwrap();
    assert!(refused["workspace"].is_null());
    assert_eq!(refused["errorCode"], "invalid_request");
    assert_eq!(
        refused["error"],
        "A super workspace needs at least one project"
    );
    assert_eq!(refused["creation"]["phase"], "failed");
    // A source without its required list is not a creation at all.
    assert_eq!(
        execute(
            &mut directory,
            &"workspace.create.request".into(),
            json!({"source": {"kind": "super_workspace"}}),
        ),
        Err(crate::support::error::ErrorCode::InvalidMessage)
    );
}

#[test]
fn opening_an_isolated_directory_keeps_its_placement() {
    let isolated = PersistedWorkspaceRecord {
        worktree_root: Some(DIRECTORY.to_owned()),
        main_repo_root: Some("/tmp/alpha".to_owned()),
        is_managed_worktree: true,
        super_workspace: None,
        ..super_workspace()
    };
    // Outside Git, and after `git init` in the copy.
    for is_git in [false, true] {
        let checkout = Checkout {
            cwd: DIRECTORY.to_owned(),
            is_git,
            current_branch: is_git.then(|| "main".to_owned()),
            remote_url: None,
            worktree_root: is_git.then(|| DIRECTORY.to_owned()),
            is_managed_worktree: false,
            main_repo_root: None,
        };
        assert_eq!(
            super::super::placement(isolated.clone(), &checkout, "later"),
            isolated
        );
    }
}

#[test]
fn a_workspace_opened_in_a_copy_is_an_isolated_directory_too() {
    let directory = directory().with_worktrees(Arc::new(SuperProvisioning::default()));
    let opened = directory
        .open_workspace("/copy/plain/docs", "opened")
        .unwrap();
    assert!(opened.is_isolated_directory());
    assert_eq!(opened.cwd, "/copy/plain/docs");
    assert_eq!(opened.worktree_root.as_deref(), Some("/copy/plain"));
    assert_eq!(opened.main_repo_root.as_deref(), Some("/notes"));

    // A plain directory elsewhere, and a repository inside the copy.
    for path in ["/plain/docs", "/copy/repository"] {
        let opened = directory.open_workspace(path, "opened").unwrap();
        assert!(!opened.is_isolated_directory(), "{path}");
    }
}
