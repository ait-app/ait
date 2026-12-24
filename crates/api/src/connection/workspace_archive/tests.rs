use domain::agent_runtime::registry::AgentRuntimeRegistry;
use domain::workspace::records::{PersistedWorkspaceKind, WorkspaceGithub};
use model::{Payload, outbound::Outbound, workspace::registry::WorkspaceRegistry};

use super::*;
use crate::Api;
use crate::testing::{self, Registries};

struct Fixture {
    root: std::path::PathBuf,
    registries: Registries,
    api: Api,
    workspace: String,
}

impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("ait-archive-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let registries = Registries::new(&root);
        let directory = testing::directory(&root, &registries);
        let workspace = directory
            .open_workspace(root.to_str().unwrap(), "2026-10-07T00:00:00Z")
            .unwrap()
            .workspace_id;
        let api = Api::new(
            "127.0.0.1:7316".parse().unwrap(),
            "test-server".into(),
            "instance".into(),
            "in-process-test-token-at-least-32-characters".into(),
            testing::services_with(&root.join("services"), &registries, directory),
        )
        .unwrap();
        Self {
            root,
            registries,
            api,
            workspace,
        }
    }

    fn context(&self, outbound: &Outbound) -> Context {
        Context {
            request: Payload {
                id: "archive".into(),
                params: json!({"workspaceId":self.workspace}),
            },
            runtime: self.api.shared.runtime.clone(),
            outbound: outbound.clone(),
            actor: model::share::Actor::Owner,
            available_subscriptions: 16,
        }
    }

    fn archived(&self) -> bool {
        self.api
            .shared
            .metadata
            .directory
            .lock()
            .unwrap()
            .list_workspaces()
            .unwrap()
            .iter()
            .find(|workspace| workspace.workspace_id == self.workspace)
            .unwrap()
            .archived_at
            .is_some()
    }
}

#[tokio::test]
async fn merged_archive_rechecks_the_target_and_retires_the_agent_before_checkout_removal() {
    let fixture = Fixture::new();
    let checkout = fixture.root.join("services/data/worktrees/repo/pr");
    std::fs::create_dir_all(&checkout).unwrap();
    let url = "https://github.com/example/repo/pull/3";
    let record = fixture
        .registries
        .workspaces
        .update(&fixture.workspace, &|old| {
            let mut next = old.clone();
            next.kind = PersistedWorkspaceKind::Worktree;
            next.cwd = checkout.to_string_lossy().into_owned();
            next.worktree_root = Some(next.cwd.clone());
            next.is_paseo_owned_worktree = true;
            next.github = Some(WorkspaceGithub {
                archive_url: Some(url.to_owned()),
                archive_at: Some(1),
                ..Default::default()
            });
            next
        })
        .unwrap()
        .unwrap();
    let agents = &fixture.registries.agents;
    agents
        .upsert(
            &serde_json::from_value(json!({
                "id": "agent-for-pr",
                "workspaceId": fixture.workspace,
                "provider": "codex",
                "cwd": record.cwd,
                "lastStatus": "idle",
                "createdAt": record.created_at,
                "updatedAt": record.updated_at
            }))
            .unwrap(),
        )
        .unwrap();
    #[cfg(unix)]
    std::fs::write(
        checkout.join("ait.json"),
        r#"{"worktree":{"teardown":"printf done > ../teardown.txt"}}"#,
    )
    .unwrap();

    let archive = |target: &str| {
        fixture
            .api
            .archive_merged_workspace(fixture.workspace.clone(), target.to_owned())
    };
    assert!(
        archive("https://github.com/example/repo/pull/4")
            .await
            .is_err()
    );
    assert!(
        agents
            .get("agent-for-pr")
            .unwrap()
            .unwrap()
            .archived_at
            .is_none()
    );
    assert!(!fixture.archived());
    assert!(checkout.is_dir());

    archive(url).await.unwrap();
    assert!(
        agents
            .get("agent-for-pr")
            .unwrap()
            .unwrap()
            .archived_at
            .is_some()
    );
    assert!(fixture.archived());
    #[cfg(unix)]
    assert_eq!(
        std::fs::read_to_string(checkout.with_file_name("teardown.txt")).unwrap(),
        "done"
    );
    assert!(!checkout.exists());
}

impl Drop for Fixture {
    fn drop(&mut self) {
        std::fs::remove_dir_all(&self.root).unwrap();
    }
}

#[tokio::test]
async fn archive_waits_for_shared_capacity_before_mutating_metadata() {
    let fixture = Fixture::new();
    let (outbound, _receiver) = Outbound::new();
    let mut context = fixture.context(&outbound);
    let permit = fixture
        .api
        .shared
        .runtime
        .jobs
        .clone()
        .acquire_many_owned(3)
        .await
        .unwrap();
    let archive = metadata(
        &fixture.api.shared,
        Method::from("workspace.archive.request"),
        &mut context,
    );
    tokio::pin!(archive);
    assert!(futures_util::poll!(&mut archive).is_pending());
    assert!(!fixture.archived());
    drop(permit);
    let value = archive.await.unwrap();
    assert_eq!(value["workspaceId"], fixture.workspace);
    assert!(value["archivedAt"].is_string());
    assert!(fixture.archived());
}

#[tokio::test]
async fn shutdown_cancels_archive_wait_without_mutating_metadata() {
    let fixture = Fixture::new();
    let (outbound, _receiver) = Outbound::new();
    let mut context = fixture.context(&outbound);
    let _permit = fixture
        .api
        .shared
        .runtime
        .jobs
        .clone()
        .acquire_many_owned(3)
        .await
        .unwrap();
    let archive = metadata(
        &fixture.api.shared,
        Method::from("workspace.archive.request"),
        &mut context,
    );
    tokio::pin!(archive);
    assert!(futures_util::poll!(&mut archive).is_pending());
    fixture.api.shared.runtime.cancellation.cancel();
    assert_eq!(archive.await, Err(ErrorCode::ServerDraining));
    assert!(!fixture.archived());
}
