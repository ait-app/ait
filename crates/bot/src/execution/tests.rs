use domain::bot::{
    AgentOwner, DeliveryStatus, GithubReviewContext, GithubReviewTrigger, Turn, TurnContext,
    TurnStatus,
};
use domain::{BotTurnId, ConversationId};

use super::{close_review, review_schema};
use crate::ports::Executor;
use crate::test_support::{Fixture, WORKSPACE};

fn turn(context: Option<TurnContext>) -> Turn {
    Turn {
        id: BotTurnId::generate(),
        conversation_id: ConversationId::generate(),
        message_id: "message".to_owned(),
        sequence: 1,
        generation: 0,
        text: "review".to_owned(),
        reply_to: None,
        bot_sequence: None,
        sender_type: None,
        passive: false,
        context,
        reply: None,
        messages: Vec::new(),
        pending_permissions: Vec::new(),
        status: TurnStatus::Queued,
        delivery: DeliveryStatus::Pending,
        error: None,
        created_at: "2026-11-11T00:00:00Z".to_owned(),
        wake: None,
        silent: false,
        notification_cursor: None,
    }
}

#[test]
fn github_review_turns_require_structured_findings() {
    assert!(review_schema(&turn(None), "codex").is_none());
    let context = TurnContext::GithubReview(Box::new(GithubReviewContext {
        repository: "owner/repository".to_owned(),
        project_id: "project-1".to_owned(),
        pull_number: 7,
        title: "Change".to_owned(),
        url: "https://github.com/owner/repository/pull/7".to_owned(),
        base_ref: "main".to_owned(),
        head_ref: "feature".to_owned(),
        base_sha: "1".repeat(40),
        head_sha: "2".repeat(40),
        trigger: GithubReviewTrigger::ReviewerAssignment,
        trigger_user: "maintainer".to_owned(),
        trigger_comment_id: None,
        workspace_id: "workspace-review".to_owned(),
        delivery_ids: Vec::new(),
        review_language: None,
        publication_skipped: false,
    }));
    let review = turn(Some(context));
    assert!(review_schema(&review, "opencode").is_none());
    let schema = review_schema(&review, "codex").unwrap();
    assert_eq!(
        schema["required"],
        serde_json::json!(["summary", "incomplete", "findings"])
    );
    assert_eq!(
        schema["properties"]["findings"]["items"]["properties"]["severity"]["enum"],
        serde_json::json!(["high", "medium", "low"])
    );
}

#[derive(Debug, Default)]
struct PendingClose(tokio::sync::Notify);

#[async_trait::async_trait]
impl Executor for PendingClose {
    async fn execute(
        &self,
        _: AgentOwner,
        action: provider::service::bot_execution::Action,
    ) -> Result<serde_json::Value, model::ErrorCode> {
        assert!(matches!(
            action,
            provider::service::bot_execution::Action::Close { .. }
        ));
        self.0.notified().await;
        Ok(serde_json::Value::Null)
    }
}

#[tokio::test]
async fn a_cancelled_github_review_awaits_native_session_close() {
    let fixture = Fixture::new();
    let bots = fixture.bots();
    let executor = PendingClose::default();
    let owner = AgentOwner {
        workspace_id: WORKSPACE.to_owned(),
        bot_id: domain::BotId::generate(),
        conversation_id: ConversationId::generate(),
    };
    let closing = close_review(&bots, &executor, &owner, "review-session");
    tokio::pin!(closing);
    assert!(futures_util::poll!(closing.as_mut()).is_pending());
    executor.0.notify_one();
    closing.await;
    bots.shutdown().await.unwrap();
}

async fn wait_turn(
    bots: &crate::service::Bots,
    turn_id: &str,
    mut predicate: impl FnMut(&serde_json::Value) -> bool,
) -> serde_json::Value {
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        loop {
            let turn = bots
                .execute(
                    "bot.turn.get.request",
                    serde_json::json!({"workspaceId": WORKSPACE, "turnId": turn_id}),
                )
                .await
                .unwrap()["turn"]
                .clone();
            if predicate(&turn) {
                return turn;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn empty_replacement_snapshot_clears_retracted_streaming_messages_before_and_after_cancel() {
    use serde_json::json;

    let fixture = Fixture::new();
    let bots = fixture.bots();
    bots.execute(
        "bot.setup.request",
        json!({"workspaceId": WORKSPACE, "execution": {"provider": "opencode"}}),
    )
    .await
    .unwrap();
    let conversation = bots
        .execute(
            "bot.conversation.open.request",
            json!({"workspaceId": WORKSPACE}),
        )
        .await
        .unwrap()["conversation"]["id"]
        .as_str()
        .unwrap()
        .to_owned();

    *fixture.native.status.lock().unwrap() = Some(json!({
        "status": "running",
        "messages": [["msg-1", "retracted draft"]],
    }));
    let turn_id = bots
        .execute(
            "bot.message.send.request",
            json!({"workspaceId": WORKSPACE, "conversationId": conversation, "messageId": "m1", "text": "hi"}),
        )
        .await
        .unwrap()["turn"]["id"]
        .as_str()
        .unwrap()
        .to_owned();

    let streamed = wait_turn(&bots, &turn_id, |t| t["reply"] == "retracted draft").await;
    assert_eq!(streamed["messages"].as_array().unwrap().len(), 1);

    // Provider retracts the streamed draft and rotates the epoch; poll returns an empty replaced snapshot.
    *fixture.native.status.lock().unwrap() = Some(json!({
        "status": "running",
        "messages": [],
        "messagesReplaced": true,
    }));
    let cleared = wait_turn(&bots, &turn_id, |t| {
        t["reply"].is_null() && t["messages"].as_array().unwrap().is_empty()
    })
    .await;
    assert!(cleared["reply"].is_null());
    assert!(cleared["messages"].as_array().unwrap().is_empty());

    // Cancelling afterward must not resurrect the retracted draft.
    bots.execute(
        "bot.turn.cancel.request",
        json!({"workspaceId": WORKSPACE, "turnId": turn_id}),
    )
    .await
    .unwrap();
    let cancelled = wait_turn(&bots, &turn_id, |t| t["status"] == "cancelled").await;
    assert!(cancelled["reply"].is_null());
    assert!(cancelled["messages"].as_array().unwrap().is_empty());
    bots.shutdown().await.unwrap();
}

#[tokio::test]
async fn error_after_epoch_replacement_updates_or_clears_retracted_messages() {
    use serde_json::json;

    for (replacement, expected_texts) in [
        (json!([["msg-2", "replacement B"]]), vec!["replacement B"]),
        (json!([]), Vec::<&str>::new()),
    ] {
        let fixture = Fixture::new();
        let bots = fixture.bots();
        bots.execute(
            "bot.setup.request",
            json!({"workspaceId": WORKSPACE, "execution": {"provider": "opencode"}}),
        )
        .await
        .unwrap();
        let conversation = bots
            .execute(
                "bot.conversation.open.request",
                json!({"workspaceId": WORKSPACE}),
            )
            .await
            .unwrap()["conversation"]["id"]
            .as_str()
            .unwrap()
            .to_owned();

        *fixture.native.status.lock().unwrap() = Some(json!({
            "status": "running",
            "messages": [["msg-1", "retracted draft"]],
        }));
        let turn_id = bots
            .execute(
                "bot.message.send.request",
                json!({"workspaceId": WORKSPACE, "conversationId": conversation, "messageId": "m1", "text": "hi"}),
            )
            .await
            .unwrap()["turn"]["id"]
            .as_str()
            .unwrap()
            .to_owned();

        let streamed = wait_turn(&bots, &turn_id, |t| t["reply"] == "retracted draft").await;
        assert_eq!(streamed["messages"].as_array().unwrap().len(), 1);

        *fixture.native.status.lock().unwrap() = Some(json!({
            "status": "error",
            "messages": replacement,
            "messagesReplaced": true,
        }));
        let failed = wait_turn(&bots, &turn_id, |t| t["status"] == "failed").await;
        assert!(failed["reply"].is_null());
        assert_eq!(failed["error"], "Provider execution failed");
        let texts: Vec<&str> = failed["messages"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| m["text"].as_str().unwrap())
            .collect();
        assert_eq!(texts, expected_texts);
        bots.shutdown().await.unwrap();
    }
}

#[tokio::test]
async fn idle_after_empty_replacement_clears_retracted_messages_and_marks_uncertain() {
    use serde_json::json;

    let fixture = Fixture::new();
    let bots = fixture.bots();
    bots.execute(
        "bot.setup.request",
        json!({"workspaceId": WORKSPACE, "execution": {"provider": "opencode"}}),
    )
    .await
    .unwrap();
    let conversation = bots
        .execute(
            "bot.conversation.open.request",
            json!({"workspaceId": WORKSPACE}),
        )
        .await
        .unwrap()["conversation"]["id"]
        .as_str()
        .unwrap()
        .to_owned();

    *fixture.native.status.lock().unwrap() = Some(json!({
        "status": "running",
        "messages": [["msg-1", "retracted draft"]],
    }));
    let turn_id = bots
        .execute(
            "bot.message.send.request",
            json!({"workspaceId": WORKSPACE, "conversationId": conversation, "messageId": "m1", "text": "hi"}),
        )
        .await
        .unwrap()["turn"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    wait_turn(&bots, &turn_id, |t| t["reply"] == "retracted draft").await;

    *fixture.native.status.lock().unwrap() = Some(json!({
        "status": "idle",
        "messages": [],
        "messagesReplaced": true,
        "lastMessage": null,
    }));
    let uncertain = wait_turn(&bots, &turn_id, |t| t["status"] == "uncertain").await;
    assert!(uncertain["reply"].is_null());
    assert!(uncertain["messages"].as_array().unwrap().is_empty());
    bots.shutdown().await.unwrap();
}

#[tokio::test]
async fn error_after_prior_empty_replacement_persists_late_messages() {
    use serde_json::json;

    let fixture = Fixture::new();
    let bots = fixture.bots();
    bots.execute(
        "bot.setup.request",
        json!({"workspaceId": WORKSPACE, "execution": {"provider": "opencode"}}),
    )
    .await
    .unwrap();
    let conversation = bots
        .execute(
            "bot.conversation.open.request",
            json!({"workspaceId": WORKSPACE}),
        )
        .await
        .unwrap()["conversation"]["id"]
        .as_str()
        .unwrap()
        .to_owned();

    *fixture.native.status.lock().unwrap() = Some(json!({
        "status": "running",
        "messages": [["msg-1", "retracted draft"]],
    }));
    let turn_id = bots
        .execute(
            "bot.message.send.request",
            json!({"workspaceId": WORKSPACE, "conversationId": conversation, "messageId": "m1", "text": "hi"}),
        )
        .await
        .unwrap()["turn"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    wait_turn(&bots, &turn_id, |t| t["reply"] == "retracted draft").await;

    // First replacement poll clears the retracted draft and refreshes the cursor.
    *fixture.native.status.lock().unwrap() = Some(json!({
        "status": "running",
        "messages": [],
        "messagesReplaced": true,
    }));
    wait_turn(&bots, &turn_id, |t| {
        t["reply"].is_null() && t["messages"].as_array().unwrap().is_empty()
    })
    .await;

    // Subsequent same-epoch poll delivers replacement B together with terminal error (no messagesReplaced).
    *fixture.native.status.lock().unwrap() = Some(json!({
        "status": "error",
        "messages": [["msg-2", "replacement B"]],
    }));
    let failed = wait_turn(&bots, &turn_id, |t| t["status"] == "failed").await;
    assert!(failed["reply"].is_null());
    let texts: Vec<&str> = failed["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["text"].as_str().unwrap())
        .collect();
    assert_eq!(texts, vec!["replacement B"]);
    bots.shutdown().await.unwrap();
}

#[tokio::test]
async fn error_with_oversized_message_settles_failed_clears_draft_and_unblocks_next_turn() {
    use serde_json::json;

    const MAX_BYTES: usize = 256 * 1024;
    for (replaced, size, expect_kept) in [
        (true, MAX_BYTES, true),
        (true, MAX_BYTES + 1, false),
        (false, MAX_BYTES, true),
        (false, MAX_BYTES + 1, false),
    ] {
        let fixture = Fixture::new();
        let bots = fixture.bots();
        bots.execute(
            "bot.setup.request",
            json!({"workspaceId": WORKSPACE, "execution": {"provider": "opencode"}}),
        )
        .await
        .unwrap();
        let conversation = bots
            .execute(
                "bot.conversation.open.request",
                json!({"workspaceId": WORKSPACE}),
            )
            .await
            .unwrap()["conversation"]["id"]
            .as_str()
            .unwrap()
            .to_owned();

        *fixture.native.status.lock().unwrap() = Some(json!({
            "status": "running",
            "messages": [["msg-1", "retracted draft"]],
        }));
        let turn_id = bots
            .execute(
                "bot.message.send.request",
                json!({"workspaceId": WORKSPACE, "conversationId": conversation, "messageId": "m1", "text": "hi"}),
            )
            .await
            .unwrap()["turn"]["id"]
            .as_str()
            .unwrap()
            .to_owned();
        wait_turn(&bots, &turn_id, |t| t["reply"] == "retracted draft").await;

        let body = "x".repeat(size);
        let mut error_status = json!({
            "status": "error",
            "messages": [["msg-2", body]],
        });
        if replaced {
            error_status["messagesReplaced"] = json!(true);
        }
        *fixture.native.status.lock().unwrap() = Some(error_status);
        let failed = wait_turn(&bots, &turn_id, |t| t["status"] == "failed").await;
        assert!(failed["reply"].is_null());
        assert_eq!(failed["error"], "Provider execution failed");
        let messages = failed["messages"].as_array().unwrap();
        if expect_kept {
            assert_eq!(messages.len(), 1);
            assert_eq!(messages[0]["text"].as_str().unwrap().len(), size);
        } else {
            assert!(messages.is_empty());
        }

        // Next turn in the same generation must still be scheduled and complete.
        *fixture.native.status.lock().unwrap() = None;
        let next_turn = bots
            .execute(
                "bot.message.send.request",
                json!({"workspaceId": WORKSPACE, "conversationId": conversation, "messageId": "m2", "text": "next"}),
            )
            .await
            .unwrap()["turn"]["id"]
            .as_str()
            .unwrap()
            .to_owned();
        let completed = wait_turn(&bots, &next_turn, |t| t["status"] == "completed").await;
        assert_eq!(completed["reply"], "reply:next");
        bots.shutdown().await.unwrap();
    }
}
