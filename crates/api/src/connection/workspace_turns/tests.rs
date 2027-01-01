use std::path::Path;
use std::process::Command;

use domain::agent_runtime::registry::AgentRuntimeRegistry;
use metadata::worktrees::service::worktrees::{CreateAction, CreateWorktree};
use model::Payload;
use model::outbound::{Frame, Outbound};

use super::*;
use crate::Api;
use crate::testing::{self, Registries};

const COMMIT: &str = "0123456789abcdef";

/// An API with one Workspace in a Git worktree, which has no checkpoints.
struct Fixture {
    _root: tempfile::TempDir,
    registries: Registries,
    api: Api,
    workspace: String,
}

impl Fixture {
    fn new() -> Self {
        let root = tempfile::tempdir().expect("tempdir");
        let data = root.path().join("registry");
        std::fs::create_dir(&data).expect("registry directory");
        let registries = Registries::new(&data);
        let repository = root.path().join("repository");
        git_checkout(&repository);
        let api = Api::new(
            "127.0.0.1:7316".parse().expect("address"),
            "test-server".into(),
            "instance".into(),
            "in-process-test-token-at-least-32-characters".into(),
            testing::services_with(
                &root.path().join("services"),
                &registries,
                testing::directory(&data, &registries),
            ),
        )
        .expect("API");
        let input = CreateWorktree {
            workspace_id: None,
            title: None,
            branch_name: None,
            base_branch: None,
            cwd: repository.to_str().expect("UTF-8 path").to_owned(),
            project_id: None,
            worktree_slug: Some("topic".to_owned()),
            ref_name: Some("main".to_owned()),
            action: CreateAction::BranchOff,
            checkout_source: None,
            linked_work: None,
            first_agent_prompt: None,
            expects_initial_agent: false,
            sandbox: None,
        };
        let workspace = api
            .shared
            .metadata
            .worktrees
            .lock()
            .expect("worktrees")
            .create(&input, "2026-12-20T00:00:00Z")
            .expect("worktree")
            .workspace
            .workspace_id;
        Self {
            _root: root,
            registries,
            api,
            workspace,
        }
    }

    /// The only message one request sends; the last sender goes away with its task.
    async fn reply(&self, method: &str, params: Value) -> Value {
        let (outbound, mut receiver) = Outbound::new();
        let context = Context {
            request: Payload {
                id: "turn".into(),
                params,
            },
            runtime: self.api.shared.runtime.clone(),
            outbound,
            actor: model::share::Actor::Owner,
            available_subscriptions: 16,
        };
        request(&Method::from(method), context, &self.api.shared).expect("queued");
        let queued = receiver.recv().await.expect("reply");
        let Frame::Text(text) = &queued.message else {
            panic!("text expected");
        };
        let reply = serde_json::from_str::<Value>(text).expect("JSON");
        assert!(receiver.recv().await.is_none(), "only a reply expected");
        assert_eq!(reply["request_id"], "turn", "{reply}");
        reply
    }
}

/// Create `directory` as a Git repository with one commit.
fn git_checkout(directory: &Path) {
    std::fs::create_dir(directory).expect("repository");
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
            .expect("run git");
        assert!(status.success(), "git {arguments:?}");
    }
}

#[tokio::test]
async fn refusals_reply_with_their_code_and_publish_nothing() {
    let fixture = Fixture::new();
    for (id, commit, code) in [
        ("wks_missing", COMMIT, "unknown_workspace"),
        (&fixture.workspace, "HEAD", "invalid_request"),
        // The worktree is a plain Git one.
        (&fixture.workspace, COMMIT, "invalid_request"),
    ] {
        let rewound = fixture
            .reply(
                "workspace.turn.rewind.request",
                json!({"workspaceId":id,"commit":commit}),
            )
            .await;
        assert_eq!(rewound["result"]["errorCode"], code, "{rewound}");
        assert!(rewound["result"]["error"].is_string(), "{rewound}");
        assert!(rewound["result"]["commit"].is_null(), "{rewound}");
        let forked = fixture
            .reply(
                "workspace.turn.fork.request",
                json!({"sourceWorkspaceId":id,"commit":commit}),
            )
            .await;
        assert_eq!(forked["result"]["errorCode"], code, "{forked}");
        assert!(forked["result"]["workspace"].is_null(), "{forked}");
    }
    let malformed = fixture
        .reply("workspace.turn.rewind.request", json!({"commit":COMMIT}))
        .await;
    assert_eq!(malformed["type"], "error", "{malformed}");
}

#[tokio::test]
async fn files_are_not_replaced_below_a_running_agent() {
    let fixture = Fixture::new();
    let record = serde_json::from_value(json!({
        "id": "00000000-0000-4000-8000-000000000001",
        "provider": "codex",
        "cwd": "/repository",
        "workspaceId": fixture.workspace,
        "createdAt": "2026-12-20T00:00:00Z",
        "updatedAt": "2026-12-20T00:00:00Z",
        "lastStatus": "running",
    }))
    .expect("Agent record");
    fixture.registries.agents.upsert(&record).expect("Agent");
    let params = json!({"workspaceId":fixture.workspace,"commit":COMMIT});

    let refused = fixture.reply("workspace.turn.rewind.request", params).await;

    assert_eq!(
        refused["result"]["errorCode"], "workspace_busy",
        "{refused}"
    );
}
