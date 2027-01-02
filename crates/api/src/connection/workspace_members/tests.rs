use std::path::Path;
use std::process::Command;

use domain::workspace::worktrees::SuperWorkspaceCreation;
use metadata::automation::ports::{AutomationEvent, SetupLifecycle};
use metadata::worktrees::service::worktrees::provisioning::WorkspaceWorktrees;
use model::Payload;
use model::outbound::{Frame, Outbound, Queued};
use model::workspace::worktrees::WorktreeProvisioning;
use tokio::sync::mpsc;

use super::*;
use crate::Api;
use crate::testing::{self, Registries};

/// An API with the projects `alpha` and `beta`, whose super workspace holds `alpha` alone.
struct Fixture {
    root: tempfile::TempDir,
    api: Api,
    workspace: String,
    alpha: String,
    beta: String,
    finished_setups: mpsc::UnboundedReceiver<()>,
}

impl Fixture {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let data = root.path().join("registry");
        std::fs::create_dir(&data).unwrap();
        let registries = Registries::new(&data);
        let directory = testing::directory(&data, &registries);
        let project = |name: &str| {
            let repository = root.path().join(name);
            git_checkout(&repository);
            directory
                .open_workspace(repository.to_str().unwrap(), "2026-12-20T00:00:00Z")
                .unwrap()
                .project_id
        };
        let (alpha, beta) = (project("alpha"), project("beta"));
        let api = Api::new(
            "127.0.0.1:7316".parse().unwrap(),
            "test-server".into(),
            "instance".into(),
            "in-process-test-token-at-least-32-characters".into(),
            testing::services_with(&root.path().join("services"), &registries, directory),
        )
        .unwrap();
        let (finished, finished_setups) = mpsc::unbounded_channel();
        api.shared
            .metadata
            .workspace_automation
            .lock()
            .unwrap()
            .set_event_sink(Arc::new(move |event| {
                if let AutomationEvent::Setup { snapshot, .. } = event
                    && snapshot.lifecycle != SetupLifecycle::Running
                {
                    // A test that does not wait for the setup may be over by now.
                    let _ = finished.send(());
                }
            }));
        let workspace = WorkspaceWorktrees::new(api.shared.metadata.worktrees.clone())
            .create_super(
                &SuperWorkspaceCreation {
                    project_ids: vec![alpha.clone()],
                    workspace_id: None,
                    title: None,
                    worktree_slug: Some("brave-otter".to_owned()),
                    first_agent_prompt: None,
                    expects_initial_agent: false,
                },
                "2026-12-20T00:00:00Z",
            )
            .unwrap()
            .workspace
            .workspace_id;
        Self {
            root,
            api,
            workspace,
            alpha,
            beta,
            finished_setups,
        }
    }

    fn submit(&self, method: &str, workspace_id: &str, project_id: &str, outbound: Outbound) {
        let context = Context {
            request: Payload {
                id: "member".into(),
                params: json!({"workspaceId": workspace_id, "projectId": project_id}),
            },
            runtime: self.api.shared.runtime.clone(),
            outbound,
            actor: model::share::Actor::Owner,
            available_subscriptions: 16,
        };
        request(&Method::from(method), context, &self.api.shared).unwrap();
    }

    /// Every message one request sends; the last sender goes away with its task.
    async fn messages(&self, method: &str, workspace_id: &str, project_id: &str) -> Vec<Value> {
        let (outbound, mut receiver) = Outbound::new();
        self.submit(method, workspace_id, project_id, outbound);
        let mut messages = Vec::new();
        while let Some(queued) = receiver.recv().await {
            messages.push(decode(&queued));
        }
        messages
    }

    /// The refusal of one request, which publishes nothing.
    async fn refused(&self, method: &str, workspace_id: &str, project_id: &str) -> Value {
        let messages = self.messages(method, workspace_id, project_id).await;
        let [reply] = messages.as_slice() else {
            panic!("only a reply expected: {messages:?}");
        };
        assert_eq!(reply["request_id"], "member", "{reply}");
        assert!(reply["result"]["workspace"].is_null(), "{reply}");
        assert!(reply["result"]["error"].is_string(), "{reply}");
        reply["result"].clone()
    }

    /// The descriptor in the reply of an accepted change, published to every client as well.
    async fn changed(&self, method: &str, project_id: &str) -> Value {
        let messages = self.messages(method, &self.workspace, project_id).await;
        let [reply, event] = messages.as_slice() else {
            panic!("a reply and an update expected: {messages:?}");
        };
        assert!(reply["result"]["error"].is_null(), "{reply}");
        assert_eq!(event["method"], "workspace.update", "{event}");
        let workspace = &reply["result"]["workspace"];
        assert_eq!(
            event["params"],
            json!({"kind": "upsert", "workspace": workspace})
        );
        workspace.clone()
    }

    /// Wait for the setup of an added member to end. It runs, and refuses further changes, for a
    /// moment after the reply even when the project configures no command.
    async fn setup_finished(&mut self) {
        self.finished_setups.recv().await.unwrap();
    }
}

fn decode(queued: &Queued) -> Value {
    let Frame::Text(text) = &queued.message else {
        panic!("text expected");
    };
    serde_json::from_str(text).unwrap()
}

/// Create `directory` as a Git repository with one commit.
fn git_checkout(directory: &Path) {
    std::fs::create_dir(directory).unwrap();
    for arguments in [
        &["init", "--quiet", "--initial-branch=main"][..],
        &[
            "-c",
            "user.name=Ait",
            "-c",
            "user.email=ait@example.invalid",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "--quiet",
            "--allow-empty",
            "--message=initial",
        ],
    ] {
        let status = Command::new("git")
            .args(arguments)
            .current_dir(directory)
            .status()
            .unwrap();
        assert!(status.success(), "git {arguments:?}");
    }
}

fn member_names(workspace: &Value) -> Vec<&str> {
    workspace["superWorkspace"]["members"]
        .as_array()
        .unwrap()
        .iter()
        .map(|member| member["name"].as_str().unwrap())
        .collect()
}

#[tokio::test]
async fn a_change_replies_with_the_workspace_and_publishes_it() {
    let mut fixture = Fixture::new();
    // A teardown that fails does not keep the member.
    std::fs::write(
        fixture.root.path().join("beta/ait.json"),
        r#"{"worktree":{"teardown":["exit 3"]}}"#,
    )
    .unwrap();
    let added = fixture
        .changed("workspace.member.add.request", &fixture.beta)
        .await;
    assert_eq!(added["id"], fixture.workspace);
    assert_eq!(member_names(&added), ["alpha", "beta"]);
    let checkout = added["superWorkspace"]["members"][1]["worktreeRoot"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(Path::new(&checkout).join("ait.json").exists());
    fixture.setup_finished().await;

    let removed = fixture
        .changed("workspace.member.remove.request", &fixture.beta)
        .await;
    assert_eq!(member_names(&removed), ["alpha"]);
    assert!(!Path::new(&checkout).exists());
}

#[tokio::test]
async fn a_refused_change_replies_with_its_code_and_publishes_nothing() {
    let fixture = Fixture::new();
    for (method, workspace_id, project_id, code) in [
        (
            "workspace.member.add.request",
            "wks_missing",
            fixture.beta.as_str(),
            "unknown_workspace",
        ),
        (
            "workspace.member.add.request",
            &fixture.workspace,
            "prj_missing",
            "unknown_project",
        ),
        (
            "workspace.member.add.request",
            &fixture.workspace,
            &fixture.alpha,
            "invalid_request",
        ),
        (
            "workspace.member.remove.request",
            &fixture.workspace,
            &fixture.alpha,
            "invalid_request",
        ),
    ] {
        let refused = fixture.refused(method, workspace_id, project_id).await;
        assert_eq!(refused["errorCode"], code, "{refused}");
    }
}

#[tokio::test]
async fn a_change_during_another_one_is_refused() {
    let fixture = Fixture::new();
    let edit = fixture
        .api
        .shared
        .metadata
        .worktrees
        .lock()
        .unwrap()
        .begin_member_edit(&fixture.workspace)
        .unwrap();
    let refused = fixture
        .refused(
            "workspace.member.add.request",
            &fixture.workspace,
            &fixture.beta,
        )
        .await;
    assert_eq!(refused["errorCode"], "invalid_request", "{refused}");
    drop(edit);
    fixture
        .changed("workspace.member.add.request", &fixture.beta)
        .await;
}

#[cfg(unix)]
#[tokio::test]
async fn members_stay_as_they_are_while_setup_runs() {
    let fixture = Fixture::new();
    let gate = fixture.root.path().join("gate");
    assert!(
        Command::new("mkfifo")
            .arg(&gate)
            .status()
            .unwrap()
            .success()
    );
    let config = json!({"worktree":{"setup":[format!("cat '{}'", gate.display())]}});
    std::fs::write(
        fixture.root.path().join("beta/ait.json"),
        config.to_string(),
    )
    .unwrap();
    // Its setup waits at the gate once the project is added.
    fixture
        .changed("workspace.member.add.request", &fixture.beta)
        .await;
    for method in [
        "workspace.member.add.request",
        "workspace.member.remove.request",
    ] {
        let refused = fixture
            .refused(method, &fixture.workspace, &fixture.beta)
            .await;
        assert_eq!(refused["errorCode"], "invalid_request", "{refused}");
        assert_eq!(
            refused["error"],
            "The setup of this workspace is still running; wait for setup to finish"
        );
    }
    std::fs::write(&gate, "open").unwrap();
}

#[tokio::test]
async fn a_change_finishes_after_its_connection_closed() {
    let mut fixture = Fixture::new();
    let (outbound, receiver) = Outbound::new();
    drop(receiver);
    let closed = outbound.failure();
    fixture.submit(
        "workspace.member.add.request",
        &fixture.workspace,
        &fixture.beta,
        outbound,
    );
    // Delivering the reply fails, which happens once the change is complete.
    closed.cancelled().await;
    fixture.setup_finished().await;
    let refused = fixture
        .refused(
            "workspace.member.add.request",
            &fixture.workspace,
            &fixture.beta,
        )
        .await;
    assert!(
        refused["error"]
            .as_str()
            .unwrap()
            .contains("already in this workspace"),
        "{refused}"
    );
}
