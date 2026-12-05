//! Archiving keeps a managed checkout that holds unsaved work until a person confirms the loss.

use serde_json::Value;

use super::*;

const METHODS: &[&str] = &[
    "workspace.worktree.create.request",
    "workspace.worktree.archive.request",
    "workspace.archive.request",
];

async fn call(client: &mut Socket, method: &str, params: Value) -> Value {
    let mut reply = request(client, method, params).await;
    while reply["type"] == "event" {
        reply = receive(client).await;
    }
    reply
}

#[tokio::test]
async fn archive_keeps_a_checkout_with_uncommitted_work_until_the_discard_is_confirmed() {
    let root = tempfile::tempdir().unwrap();
    let repository = root.path().join("repository");
    create_repository(&repository);
    let state = root.path().join("server");
    let log = root.path().join("server.log");
    let mut process = start(&state, &log);
    let address = ready(&mut process, &log).await;
    let mut client = connect(&address, METHODS).await;
    let created = call(
        &mut client,
        "workspace.worktree.create.request",
        json!({"cwd":repository,"worktreeSlug":"unsaved","action":"branch-off","refName":"main"}),
    )
    .await;
    let workspace_id = created["result"]["workspace"]["id"].as_str().unwrap();
    let checkout = PathBuf::from(
        created["result"]["workspace"]["workspaceDirectory"]
            .as_str()
            .unwrap(),
    );
    std::fs::write(checkout.join("draft.txt"), "draft\n").unwrap();

    let kept = call(
        &mut client,
        "workspace.archive.request",
        json!({"workspaceId":workspace_id}),
    )
    .await;

    assert!(kept["result"]["archivedAt"].is_string(), "{kept}");
    assert_eq!(
        kept["result"]["retainedCheckout"],
        json!({"uncommittedFiles":1,"unpushedCommits":0,"inspectionError":null})
    );
    assert!(checkout.join("draft.txt").is_file());

    let removed = call(
        &mut client,
        "workspace.worktree.archive.request",
        json!({"worktreePath":checkout,"scope":"worktree","discardUnsaved":true}),
    )
    .await;

    assert_eq!(removed["result"]["success"], true, "{removed}");
    assert!(removed["result"].get("retainedCheckout").is_none());
    assert!(!checkout.exists());
    terminate(&mut process).await;
}
