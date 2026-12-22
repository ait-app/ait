use domain::bot::{
    ChannelConfig, DeliveryStatus, GithubReviewContext, GithubReviewTrigger, TurnContext,
    TurnStatus,
};
use domain::{BotTurnId, ChannelId, ConversationId};
use model::ErrorCode;
use model::bot::Store;
use serde_json::json;

use crate::channels::Incoming;
use crate::test_support::{Fixture, OTHER_WORKSPACE, WORKSPACE, setup};

mod catalog_validation;
mod lifecycle;
mod load_order;
mod permissions;
mod pictures;
mod webhook;

#[test]
fn unconfigured_workspace_has_no_bot_and_no_session_actions() {
    let fixture = Fixture::new();
    let mut state = fixture.state();
    let got = state
        .execute("bot.get.request", json!({"workspaceId":WORKSPACE}))
        .unwrap();
    assert_eq!(got, json!({"bot":null}));
    assert!(state.session_actions.is_empty());
    assert!(fixture.store.catalog().unwrap().bots.is_empty());
}

#[test]
fn setup_is_idempotent_and_single_per_workspace() {
    let fixture = Fixture::new();
    let mut state = fixture.state();
    let first = state
        .execute("bot.setup.request", setup(WORKSPACE))
        .unwrap();
    assert_eq!(first["created"], true);
    assert_eq!(first["bot"]["state"], json!({"kind":"active"}));
    assert!(first["bot"].get("id").is_none());
    let again = state
        .execute("bot.setup.request", setup(WORKSPACE))
        .unwrap();
    assert_eq!(again["created"], false);
    let mut other = setup(WORKSPACE);
    other["execution"]["provider"] = json!("other");
    assert_eq!(
        state.execute("bot.setup.request", other),
        Err(ErrorCode::BotConflict)
    );
    assert_eq!(fixture.store.catalog().unwrap().bots.len(), 1);
}

#[test]
fn methods_match_whole_segments_under_bot() {
    let fixture = Fixture::new();
    let mut state = fixture.state();
    for method in [
        "bot.get.extra.request",
        "bot.channel.list.extra.request",
        "bot.webhook.message.request",
        "bot.ticket.answer.request",
        "botget.request",
        "agent.get.request",
    ] {
        assert_eq!(
            state.execute(method, json!({"workspaceId":WORKSPACE})),
            Err(ErrorCode::MethodNotFound),
            "{method}"
        );
    }
    assert_eq!(
        state.execute("bot.get", json!({"workspaceId":WORKSPACE})),
        Ok(json!({"bot":null}))
    );
}

#[test]
fn removed_v1_methods_are_unknown() {
    let fixture = Fixture::new();
    let mut state = fixture.state();
    for method in [
        "bot.create.request",
        "bot.list.request",
        "bot.archive.request",
        "bot.permission.resolve.request",
    ] {
        assert_eq!(
            state.execute(method, json!({})),
            Err(ErrorCode::MethodNotFound)
        );
    }
}

#[test]
fn setup_clears_memory_only_when_requested_for_a_new_bot() {
    let fixture = Fixture::new();
    fixture.store.save_memory(WORKSPACE, "prefs").unwrap();
    let mut state = fixture.state();
    let mut cleared = setup(WORKSPACE);
    cleared["clearMemory"] = json!(true);
    let mut invalid = cleared.clone();
    invalid["execution"]["provider"] = json!("");

    assert_eq!(
        state.execute("bot.setup.request", invalid),
        Err(ErrorCode::InvalidMessage)
    );
    assert_eq!(fixture.store.memory(WORKSPACE).unwrap(), "prefs");
    state.execute("bot.setup.request", cleared.clone()).unwrap();
    assert_eq!(fixture.store.memory(WORKSPACE).unwrap(), "");
    fixture.store.save_memory(WORKSPACE, "kept").unwrap();
    assert_eq!(
        state.execute("bot.setup.request", cleared).unwrap()["created"],
        false
    );
    assert_eq!(fixture.store.memory(WORKSPACE).unwrap(), "kept");
}

#[test]
fn channel_capabilities_status_and_conversations_are_scoped_to_the_bot() {
    let fixture = Fixture::new();
    let mut state = fixture.state();
    let created = state
        .execute("bot.setup.request", setup(WORKSPACE))
        .unwrap();
    let channel = created["bot"]["builtinChannelId"].clone();
    let opened = state
        .execute(
            "bot.conversation.open.request",
            json!({"workspaceId":WORKSPACE}),
        )
        .unwrap();

    assert_eq!(
        state
            .execute("bot.channel.types.request", json!({}))
            .unwrap(),
        json!({"supported":["builtin","telegram","feishu"],"email":{"supported":false,"planned":true}})
    );
    let status = state
        .execute(
            "bot.channel.status.request",
            json!({"workspaceId":WORKSPACE,"channelId":channel}),
        )
        .unwrap();
    assert_eq!(status["enabled"], true);
    assert_eq!(status["connection"], serde_json::Value::Null);
    let conversations = state
        .execute(
            "bot.conversation.list.request",
            json!({"workspaceId":WORKSPACE}),
        )
        .unwrap();
    assert_eq!(conversations["conversations"].as_array().unwrap().len(), 1);
    assert_eq!(
        conversations["conversations"][0]["id"],
        opened["conversation"]["id"]
    );
    assert!(!conversations.to_string().contains("sessionId"));
    assert!(!conversations.to_string().contains("botId"));
    assert!(!opened.to_string().contains("botId"));
    assert_eq!(
        state.execute(
            "bot.conversation.list.request",
            json!({"workspaceId":OTHER_WORKSPACE})
        ),
        Err(ErrorCode::BotNotFound)
    );
}

fn external(channel: ChannelId, sender: &str, message: &str) -> Incoming {
    Incoming {
        images: Vec::new(),
        channel_id: channel,
        peer: "group".into(),
        sender: sender.into(),
        thread: Some("thread".into()),
        root: None,
        message_id: message.into(),
        text: "hello".into(),
        reply_to: None,
        sender_type: None,
        passive: false,
        context: None,
    }
}

/// A GitHub review channel of the Bot in [`WORKSPACE`] for `owner/repository`.
fn github_channel(state: &mut crate::state::State) -> ChannelId {
    github_channel_with_language(state, domain::bot::StatusLanguage::En)
}

fn github_channel_with_language(
    state: &mut crate::state::State,
    language: domain::bot::StatusLanguage,
) -> ChannelId {
    let channel = ChannelId::generate();
    state
        .execute(
            "bot.channel.create.request",
            json!({
                "workspaceId":WORKSPACE,
                "channelId":channel,
                "enabled":true,
                "config":{
                    "kind":"github",
                    "appId":"123",
                    "privateKeyRef":"env:AIT_SERVER_CREDENTIAL_GITHUB_PRIVATE_KEY",
                    "webhookSecretRef":"env:AIT_SERVER_CREDENTIAL_GITHUB_WEBHOOK_SECRET",
                    "installationId":"456",
                    "mention":"ait-review",
                    "statusLanguage":language,
                    "repositories":[{
                        "fullName":"owner/repository",
                        "projectId":"project-1",
                        "allowedSenders":["maintainer"]
                    }]
                }
            }),
        )
        .unwrap();
    channel
}

/// A review request for pull request 7 at a fixed head, to run in `workspace`.
fn review_input(
    channel: ChannelId,
    text: &str,
    trigger: GithubReviewTrigger,
    workspace: &str,
) -> Incoming {
    Incoming {
        images: Vec::new(),
        channel_id: channel,
        peer: "repo:5:pr:7".to_owned(),
        sender: "github-review".to_owned(),
        thread: Some("2".repeat(40)),
        root: None,
        message_id: "github-review:stable".to_owned(),
        text: text.to_owned(),
        reply_to: None,
        context: Some(TurnContext::GithubReview(Box::new(GithubReviewContext {
            repository: "owner/repository".to_owned(),
            project_id: "project-1".to_owned(),
            pull_number: 7,
            title: "Change".to_owned(),
            url: "https://github.com/owner/repository/pull/7".to_owned(),
            base_ref: "main".to_owned(),
            head_ref: "feature".to_owned(),
            base_sha: "1".repeat(40),
            head_sha: "2".repeat(40),
            trigger,
            trigger_user: "maintainer".to_owned(),
            trigger_comment_id: None,
            workspace_id: workspace.to_owned(),
            delivery_ids: Vec::new(),
            review_language: None,
            publication_skipped: false,
        }))),
        sender_type: None,
        passive: false,
    }
}

#[test]
fn github_review_checkouts_are_bounded_across_worker_passes() {
    let fixture = Fixture::new();
    let mut state = fixture.state();
    state
        .execute("bot.setup.request", setup(WORKSPACE))
        .unwrap();
    let channel = github_channel(&mut state);
    for number in 1..=5 {
        let mut incoming = review_input(
            channel,
            "review",
            GithubReviewTrigger::Mention,
            OTHER_WORKSPACE,
        );
        incoming.peer = format!("repo:5:pr:{number}");
        incoming.message_id = format!("review-{number}");
        if let Some(TurnContext::GithubReview(context)) = incoming.context.as_mut() {
            context.pull_number = number;
        }
        state.accept(incoming).unwrap();
    }
    let started = state.review_preparations();
    assert_eq!(started.len(), 4);
    assert!(state.review_preparations().is_empty());
    state.review_prepared(started[0].turn_id, Err(())).unwrap();
    assert_eq!(state.review_preparations().len(), 1);
}

#[test]
fn github_review_triggers_for_the_same_head_reuse_the_first_turn() {
    let fixture = Fixture::new();
    let mut state = fixture.state();
    state
        .execute("bot.setup.request", setup(WORKSPACE))
        .unwrap();
    let channel = github_channel(&mut state);
    let first = state
        .accept(review_input(
            channel,
            "mention mandate",
            GithubReviewTrigger::Mention,
            "workspace-first",
        ))
        .unwrap();
    let duplicate = state
        .accept(review_input(
            channel,
            "assignment mandate",
            GithubReviewTrigger::ReviewerAssignment,
            "workspace-second",
        ))
        .unwrap();
    assert_eq!(duplicate["duplicate"], true);
    assert_eq!(duplicate["turn"]["id"], first["turn"]["id"]);
}

#[test]
fn github_reviews_run_in_their_own_session_beside_the_shared_context() {
    let fixture = Fixture::new();
    let mut state = fixture.state();
    state
        .execute("bot.setup.request", setup(WORKSPACE))
        .unwrap();
    let channel = github_channel_with_language(&mut state, domain::bot::StatusLanguage::ZhCn);
    let review = state
        .accept(review_input(
            channel,
            "review",
            GithubReviewTrigger::Mention,
            OTHER_WORKSPACE,
        ))
        .unwrap();
    let review: BotTurnId = serde_json::from_value(review["turn"]["id"].clone()).unwrap();
    let conversation: ConversationId = serde_json::from_value(
        state
            .execute(
                "bot.conversation.open.request",
                json!({"workspaceId":WORKSPACE}),
            )
            .unwrap()["conversation"]["id"]
            .clone(),
    )
    .unwrap();
    state
        .execute(
            "bot.message.send.request",
            json!({"workspaceId":WORKSPACE,"conversationId":conversation,"messageId":"one","text":"hello"}),
        )
        .unwrap();
    // The review waits for its checkout; the owner's message runs in the shared context.
    let shared = state.ready().unwrap();
    assert_eq!(shared.len(), 1);
    assert_eq!(shared[0].owner.workspace_id, WORKSPACE);
    let preparations = state.review_preparations();
    assert_eq!(preparations.len(), 1);
    assert_eq!(preparations[0].turn_id, review);
    state
        .review_prepared(review, Ok(OTHER_WORKSPACE.to_owned()))
        .unwrap();
    // The shared context is busy, yet the review starts in its own checkout and session.
    let ready = state.ready().unwrap();
    assert_eq!(ready.len(), 1);
    assert_eq!(ready[0].turn.id, review);
    assert_eq!(ready[0].owner.workspace_id, OTHER_WORKSPACE);
    assert!(ready[0].instructions.contains("git diff <base>...<head>"));
    assert!(
        ready[0]
            .instructions
            .contains("titles and bodies in Simplified Chinese")
    );
    let Some(TurnContext::GithubReview(context)) = state.turn(review).unwrap().context else {
        panic!("GitHub review context");
    };
    assert_eq!(
        context.review_language,
        Some(domain::bot::StatusLanguage::ZhCn)
    );
    assert!(!shared[0].instructions.contains("git diff <base>...<head>"));
    assert_ne!(
        ready[0].conversation.session_id,
        shared[0].conversation.session_id
    );
}

#[test]
fn an_unconfirmed_github_review_still_reaches_its_pull_request() {
    let fixture = Fixture::new();
    let mut state = fixture.state();
    state
        .execute("bot.setup.request", setup(WORKSPACE))
        .unwrap();
    let channel = github_channel(&mut state);
    let review = state
        .accept(review_input(
            channel,
            "review",
            GithubReviewTrigger::Mention,
            OTHER_WORKSPACE,
        ))
        .unwrap();
    let review: BotTurnId = serde_json::from_value(review["turn"]["id"].clone()).unwrap();
    state
        .review_prepared(review, Ok(OTHER_WORKSPACE.to_owned()))
        .unwrap();
    let run = state.ready().unwrap().remove(0);
    assert_eq!(run.turn.id, review);
    state
        .progress(review, TurnStatus::Uncertain, None, Some("lost".to_owned()))
        .unwrap();
    assert!(state.pending_delivery(channel).unwrap().is_none());
    state.finished(run.conversation.id);
    let (pending, _) = state.pending_delivery(channel).unwrap().unwrap();
    assert_eq!(
        (pending.id, pending.status),
        (review, TurnStatus::Uncertain)
    );
}

fn review_comment_input(channel: ChannelId, message: &str, comment: &str) -> Incoming {
    let mut incoming = review_input(
        channel,
        message,
        GithubReviewTrigger::Mention,
        OTHER_WORKSPACE,
    );
    if let Some(TurnContext::GithubReview(context)) = incoming.context.as_mut() {
        context.trigger_comment_id = Some(comment.to_owned());
    }
    incoming
}

#[test]
fn an_existing_github_channel_cannot_be_provisioned_again() {
    let fixture = Fixture::new();
    let mut state = fixture.state();
    state
        .execute("bot.setup.request", setup(WORKSPACE))
        .unwrap();
    let new_id = ChannelId::generate();
    assert_eq!(
        state.check_github_channel_admission(WORKSPACE, new_id),
        Ok(())
    );
    let existing = github_channel(&mut state);
    assert_eq!(
        state.check_github_channel_admission(WORKSPACE, existing),
        Err(ErrorCode::BotConflict)
    );
}

#[test]
fn review_status_boards_follow_a_review_and_survive_a_restart() {
    use domain::bot::review_status::{ReviewStatusPage, StatusEvent};

    let fixture = Fixture::new();
    let mut state = fixture.state();
    state
        .execute("bot.setup.request", setup(WORKSPACE))
        .unwrap();
    let channel = github_channel(&mut state);
    let first = review_comment_input(channel, "review", "501");
    let review = state.accept(first.clone()).unwrap();
    let review: BotTurnId = serde_json::from_value(review["turn"]["id"].clone()).unwrap();
    // A redelivery adds nothing; another trigger on the same head adds one line.
    state.accept(first).unwrap();
    state
        .accept(review_input(
            channel,
            "again",
            GithubReviewTrigger::AssigneeAssignment,
            OTHER_WORKSPACE,
        ))
        .unwrap();
    let second_comment = review_comment_input(channel, "yet again", "502");
    state.accept(second_comment.clone()).unwrap();
    state.accept(second_comment).unwrap();
    assert_eq!(state.review_preparations().len(), 1);
    state
        .review_prepared(review, Ok(OTHER_WORKSPACE.to_owned()))
        .unwrap();
    assert_eq!(state.ready().unwrap()[0].turn.id, review);
    state
        .progress(review, TurnStatus::Completed, Some("{}".to_owned()), None)
        .unwrap();
    state
        .review_status_event(
            review,
            StatusEvent::Published {
                high: 0,
                medium: 2,
                low: 0,
                url: None,
            },
        )
        .unwrap();
    let boards = state.review_status_pending(channel);
    assert_eq!(boards.len(), 1);
    let kinds: Vec<_> = boards[0].heads[0]
        .lines
        .iter()
        .map(|line| serde_json::to_value(&line.event).unwrap()["kind"].clone())
        .collect();
    assert_eq!(
        kinds,
        [
            "requested",
            "queued",
            "requested_again",
            "requested_again",
            "preparing",
            "reviewing",
            "published"
        ]
    );
    assert_eq!(boards[0].pending_reactions, [501, 502]);
    state.review_status_written(&crate::state::StatusWritten {
        key: boards[0].key.clone(),
        revision: boards[0].revision,
        pages: vec![ReviewStatusPage {
            comment_id: 9,
            body_hash: String::new(),
        }],
        reacted: vec![501, 502],
    });
    assert!(state.review_status_pending(channel).is_empty());
    // The board, its comment and what GitHub saw survive a restart.
    let restarted = fixture.state();
    assert!(restarted.review_status_pending(channel).is_empty());
    assert_eq!(restarted.review_status.len(), 1);
    assert_eq!(
        restarted.review_status.values().next().unwrap().pages[0].comment_id,
        9
    );
    // Deleting the channel drops its boards.
    let mut restarted = restarted;
    restarted
        .execute(
            "bot.channel.delete.request",
            json!({"workspaceId":WORKSPACE,"channelId":channel}),
        )
        .unwrap();
    assert!(restarted.review_status.is_empty());
    assert!(fixture.state().review_status.is_empty());
}

#[test]
fn a_push_cancels_the_old_review_and_keeps_the_outdated_status_after_restart() {
    use domain::bot::review_status::StatusEvent;

    let fixture = Fixture::new();
    let mut state = fixture.state();
    state
        .execute("bot.setup.request", setup(WORKSPACE))
        .unwrap();
    let channel = github_channel(&mut state);
    let result = state
        .accept(review_input(
            channel,
            "review",
            GithubReviewTrigger::Mention,
            OTHER_WORKSPACE,
        ))
        .unwrap();
    let turn = serde_json::from_value(result["turn"]["id"].clone()).unwrap();
    state
        .review_prepared(turn, Ok(OTHER_WORKSPACE.to_owned()))
        .unwrap();
    let run = state.ready().unwrap().remove(0);
    assert_eq!(run.turn.id, turn);
    let board = state.review_status_pending(channel).remove(0);
    let previous = &board.heads[0].head_sha;
    let new = "f".repeat(40);
    state
        .review_head_changed(&board.key, &"e".repeat(40), &new)
        .unwrap();
    assert_eq!(
        state.review_status_pending(channel)[0].revision,
        board.revision
    );
    state
        .review_head_changed(&board.key, previous, &new)
        .unwrap();
    state
        .review_head_changed(&board.key, previous, &new)
        .unwrap();
    assert_eq!(
        state.review_status_pending(channel)[0].revision,
        board.revision + 2
    );
    assert!(run.cancel.is_cancelled());
    assert_eq!(state.turn(turn).unwrap().status, TurnStatus::Cancelled);
    assert!(state.pending_delivery(channel).unwrap().is_none());
    state
        .progress(turn, TurnStatus::Completed, Some("late".to_owned()), None)
        .unwrap();
    let mut next = review_input(
        channel,
        "new review",
        GithubReviewTrigger::Mention,
        OTHER_WORKSPACE,
    );
    next.message_id = "new-review".to_owned();
    next.thread = Some(new.clone());
    let Some(TurnContext::GithubReview(context)) = &mut next.context else {
        unreachable!()
    };
    context.head_sha = new.clone();
    let accepted = state.accept(next).unwrap();
    let next_id: BotTurnId = serde_json::from_value(accepted["turn"]["id"].clone()).unwrap();
    assert!(state.review_preparations().is_empty());
    state.finished(run.conversation.id);
    assert_eq!(state.review_preparations()[0].turn_id, next_id);
    assert_eq!(
        state.pending_delivery(channel).unwrap().unwrap().0.status,
        TurnStatus::Cancelled
    );
    let restarted = fixture.state();
    let boards = restarted.review_status_pending(channel);
    let lines = &boards[0].heads[0].lines;
    assert!(matches!(
        lines[lines.len() - 2].event,
        StatusEvent::Cancelled
    ));
    assert_eq!(
        lines.last().unwrap().event,
        StatusEvent::Outdated { head_sha: new }
    );
}

#[test]
fn a_restored_head_can_be_reviewed_again_and_deduplicated_after_restart() {
    use domain::bot::review_status::StatusEvent;

    let fixture = Fixture::new();
    let mut state = fixture.state();
    state
        .execute("bot.setup.request", setup(WORKSPACE))
        .unwrap();
    let channel = github_channel(&mut state);
    let input = review_input(
        channel,
        "review",
        GithubReviewTrigger::Mention,
        OTHER_WORKSPACE,
    );
    let first = state.accept(input.clone()).unwrap();
    let first_id: BotTurnId = serde_json::from_value(first["turn"]["id"].clone()).unwrap();
    let board = state.review_status_pending(channel).remove(0);
    let original = board.current_head().unwrap();
    let replacement = "4".repeat(40);
    // GitHub reports the live replacement even if the push immediately before it was missed.
    state
        .review_head_changed(&board.key, original, &replacement)
        .unwrap();
    assert_eq!(state.turn(first_id).unwrap().status, TurnStatus::Cancelled);
    state
        .review_head_changed(&board.key, &replacement, original)
        .unwrap();
    drop(state);

    let mut restarted = fixture.state();
    assert_eq!(restarted.tracked_review_head(&board.key), Some(original));
    let restored = restarted.accept(input.clone()).unwrap();
    assert_eq!(restored["duplicate"], false);
    assert_ne!(restored["turn"]["id"], first["turn"]["id"]);
    assert_ne!(
        restored["turn"]["conversationId"],
        first["turn"]["conversationId"]
    );
    let heads = &restarted.review_status_pending(channel)[0].heads;
    assert_eq!(heads.len(), 2);
    assert!(matches!(
        heads[0].lines.last().unwrap().event,
        StatusEvent::Outdated { .. }
    ));
    assert_eq!(heads[1].lines.last().unwrap().event, StatusEvent::Queued);
    drop(restarted);

    let repeated = fixture.state().accept(input).unwrap();
    assert_eq!(repeated["duplicate"], true);
    assert_eq!(repeated["turn"]["id"], restored["turn"]["id"]);
}

#[test]
fn github_assignment_deliveries_deduplicate_across_heads_and_restarts() {
    let fixture = Fixture::new();
    let mut state = fixture.state();
    state
        .execute("bot.setup.request", setup(WORKSPACE))
        .unwrap();
    let channel = github_channel(&mut state);
    let input = review_input(
        channel,
        "review",
        GithubReviewTrigger::AssigneeAssignment,
        OTHER_WORKSPACE,
    );
    let accepted = state
        .accept_github_review(input.clone(), "assignment-1".to_owned())
        .unwrap();
    let duplicate = state
        .accept_github_review(input.clone(), "assignment-2".to_owned())
        .unwrap();
    assert_eq!(duplicate["turn"]["id"], accepted["turn"]["id"]);
    assert_eq!(duplicate["duplicate"], true);
    drop(state);

    let mut restarted = fixture.state();
    let mut next = input;
    let head = "3".repeat(40);
    next.thread = Some(head.clone());
    next.message_id = "github-review:new-head".to_owned();
    let Some(TurnContext::GithubReview(context)) = &mut next.context else {
        panic!("GitHub review context");
    };
    context.head_sha = head.clone();
    for delivery in ["assignment-1", "assignment-2"] {
        assert!(restarted.github_delivery_seen(channel, delivery));
        let replay = restarted
            .accept_github_review(next.clone(), delivery.to_owned())
            .unwrap();
        assert_eq!(replay["duplicate"], true);
        assert!(replay.get("turn").is_none());
    }
    assert_eq!(restarted.review_status_pending(channel)[0].heads.len(), 1);
    let fresh = restarted
        .accept_github_review(next, "assignment-3".to_owned())
        .unwrap();
    assert_eq!(fresh["duplicate"], false);
    assert_eq!(
        restarted.review_status_pending(channel)[0].current_head(),
        Some(head.as_str())
    );
}

#[test]
fn github_publication_records_a_known_outcome_before_cleanup() {
    use domain::bot::review_status::StatusEvent;

    use crate::state::ReviewPublication;

    for skipped in [false, true] {
        let fixture = Fixture::new();
        let mut state = fixture.state();
        state
            .execute("bot.setup.request", setup(WORKSPACE))
            .unwrap();
        let channel = github_channel(&mut state);
        let input = review_input(
            channel,
            "review",
            GithubReviewTrigger::Mention,
            OTHER_WORKSPACE,
        );
        let accepted = state
            .accept_github_review(input.clone(), "request-1".to_owned())
            .unwrap();
        let id = serde_json::from_value(accepted["turn"]["id"].clone()).unwrap();
        state
            .review_prepared(id, Ok(OTHER_WORKSPACE.to_owned()))
            .unwrap();
        let run = state.ready().unwrap().remove(0);
        state
            .progress(id, TurnStatus::Completed, Some("{}".to_owned()), None)
            .unwrap();
        state.finished(run.conversation.id);
        state.delivery(id, DeliveryStatus::Sending).unwrap();

        let newer = "3".repeat(40);
        let outcome = if skipped {
            ReviewPublication::Skipped(newer.clone())
        } else {
            ReviewPublication::Published {
                high: 0,
                medium: 1,
                low: 0,
                url: None,
            }
        };
        state.review_publication(id, outcome).unwrap();
        // A cancelled channel can finish its drain while the checkout is still archiving.
        state.delivery(id, DeliveryStatus::Uncertain).unwrap();
        drop(state);

        let mut restarted = fixture.state();
        let persisted = restarted.turn(id).unwrap();
        assert_eq!(persisted.delivery, DeliveryStatus::Delivered);
        let Some(TurnContext::GithubReview(context)) = persisted.context else {
            panic!("GitHub review context");
        };
        assert_eq!(context.publication_skipped, skipped);
        let board = restarted.review_status_pending(channel).remove(0);
        let last = &board.heads[0].lines.last().unwrap().event;
        if skipped {
            assert_eq!(
                last,
                &StatusEvent::Outdated {
                    head_sha: newer.clone()
                }
            );
        } else {
            assert!(matches!(last, StatusEvent::Published { medium: 1, .. }));
            restarted
                .review_head_changed(&board.key, &context.head_sha, &newer)
                .unwrap();
        }
        restarted
            .review_head_changed(&board.key, &newer, &context.head_sha)
            .unwrap();
        let restored = restarted
            .accept_github_review(input, "request-2".to_owned())
            .unwrap();
        assert_eq!(restored["duplicate"], !skipped);
        assert_eq!(restored["turn"]["id"] != accepted["turn"]["id"], skipped);
    }
}

#[test]
fn only_the_latest_github_review_waits_for_a_superseded_checkout_to_finish() {
    let fixture = Fixture::new();
    let mut state = fixture.state();
    state
        .execute("bot.setup.request", setup(WORKSPACE))
        .unwrap();
    let channel = github_channel(&mut state);
    let mut accepted = Vec::new();
    for revision in ["2", "3", "4"] {
        let mut incoming = review_input(
            channel,
            "review",
            GithubReviewTrigger::Mention,
            OTHER_WORKSPACE,
        );
        let head = revision.repeat(40);
        incoming.thread = Some(head.clone());
        incoming.message_id = format!("review-{revision}");
        let Some(TurnContext::GithubReview(context)) = &mut incoming.context else {
            unreachable!()
        };
        context.head_sha = head;
        let result = state.accept(incoming).unwrap();
        let id: BotTurnId = serde_json::from_value(result["turn"]["id"].clone()).unwrap();
        accepted.push(id);
        if revision == "2" {
            assert_eq!(state.review_preparations()[0].turn_id, id);
        }
    }
    assert_eq!(
        state.turn(accepted[0]).unwrap().status,
        TurnStatus::Cancelled
    );
    assert_eq!(
        state.turn(accepted[1]).unwrap().status,
        TurnStatus::Cancelled
    );
    assert!(state.review_preparations().is_empty());
    state
        .review_prepared(accepted[0], Ok(OTHER_WORKSPACE.to_owned()))
        .unwrap();
    assert!(state.ready().unwrap().is_empty());
    let preparations = state.review_preparations();
    assert_eq!(preparations.len(), 1);
    assert_eq!(preparations[0].turn_id, accepted[2]);
}

#[test]
fn a_failed_or_unconfirmed_review_is_shown_on_its_board() {
    let fixture = Fixture::new();
    let mut state = fixture.state();
    state
        .execute("bot.setup.request", setup(WORKSPACE))
        .unwrap();
    let channel = github_channel(&mut state);
    let review = state
        .accept(review_input(
            channel,
            "review",
            GithubReviewTrigger::Mention,
            OTHER_WORKSPACE,
        ))
        .unwrap();
    let review: BotTurnId = serde_json::from_value(review["turn"]["id"].clone()).unwrap();
    state.review_preparations();
    state.review_prepared(review, Err(())).unwrap();
    let board = &state.review_status_pending(channel)[0];
    let last = &board.heads[0].lines.last().unwrap().event;
    assert_eq!(
        serde_json::to_value(last).unwrap(),
        json!({"kind":"failed","reason":"The frozen pull-request checkout could not be prepared"})
    );
}

#[test]
fn catalog_crud_requires_exclusive_ownership_and_retains_deleted_history() {
    let fixture = Fixture::new();
    let mut state = fixture.state();
    let created = state
        .execute("bot.setup.request", setup(WORKSPACE))
        .unwrap();
    state
        .execute("bot.setup.request", setup(OTHER_WORKSPACE))
        .unwrap();
    let builtin = created["bot"]["builtinChannelId"].clone();
    assert_eq!(
        state.execute(
            "bot.channel.delete.request",
            json!({"workspaceId":WORKSPACE,"channelId":builtin})
        ),
        Err(ErrorCode::BotConflict)
    );
    let channel = ChannelId::generate();
    let config = json!({"kind":"telegram","tokenRef":"env:AIT_SERVER_CREDENTIAL_TELEGRAM","allowedSenders":["alice","bob"]});
    let created_channel = state
        .execute(
            "bot.channel.create.request",
            json!({"workspaceId":WORKSPACE,"channelId":channel,"config":config,"enabled":true}),
        )
        .unwrap();
    assert!(!created_channel.to_string().contains("botId"));
    assert_eq!(created_channel["channel"]["id"], json!(channel));
    let listed = state
        .execute("bot.channel.list.request", json!({"workspaceId":WORKSPACE}))
        .unwrap();
    assert!(!listed.to_string().contains("botId"));
    let updated = state
        .execute(
            "bot.channel.update.request",
            json!({"workspaceId":WORKSPACE,"channelId":channel,"enabled":true}),
        )
        .unwrap();
    assert!(!updated.to_string().contains("botId"));
    assert_eq!(
        state.execute(
            "bot.channel.create.request",
            json!({"workspaceId":OTHER_WORKSPACE,"channelId":ChannelId::generate(),"config":config})
        ),
        Err(ErrorCode::BotConflict)
    );
    assert_eq!(
        state.execute(
            "bot.channel.update.request",
            json!({"workspaceId":OTHER_WORKSPACE,"channelId":channel,"enabled":false})
        ),
        Err(ErrorCode::BotNotFound)
    );
    assert_channel_history(&fixture, &mut state, channel);
}

#[test]
fn interrupted_turns_remain_in_paginated_history_while_new_input_uses_a_new_generation() {
    let fixture = Fixture::new();
    let mut state = fixture.state();
    state
        .execute("bot.setup.request", setup(WORKSPACE))
        .unwrap();
    let conversation: ConversationId = serde_json::from_value(
        state
            .execute(
                "bot.conversation.open.request",
                json!({"workspaceId":WORKSPACE}),
            )
            .unwrap()["conversation"]["id"]
            .clone(),
    )
    .unwrap();
    let receipt = state
        .execute(
            "bot.message.send.request",
            json!({"workspaceId":WORKSPACE,"conversationId":conversation,"messageId":"one","text":"first"}),
        )
        .unwrap();
    let turn: BotTurnId = serde_json::from_value(receipt["turn"]["id"].clone()).unwrap();
    assert_eq!(state.ready().unwrap().len(), 1);
    let mut restarted = fixture.state();
    assert_eq!(restarted.turn(turn).unwrap().status, TurnStatus::Uncertain);
    assert!(restarted.ready().unwrap().is_empty());
    restarted
        .execute(
            "bot.message.send.request",
            json!({"workspaceId":WORKSPACE,"conversationId":conversation,"messageId":"two","text":"second"}),
        )
        .unwrap();
    let ready = restarted.ready().unwrap();
    assert_eq!(ready.len(), 1);
    assert_eq!(ready[0].turn.generation, 1);
    let history = restarted
        .execute(
            "bot.history.get.request",
            json!({"workspaceId":WORKSPACE,"conversationId":conversation,"limit":1}),
        )
        .unwrap();
    assert_eq!(history["turns"][0]["text"], "first");
    assert_eq!(restarted.execute("bot.history.get.request", json!({"workspaceId":WORKSPACE,"conversationId":conversation,"afterSequence":history["nextSequence"],"limit":1})).unwrap()["turns"][0]["text"], "second");
    assert_eq!(
        restarted.execute(
            "bot.history.get.request",
            json!({"workspaceId":WORKSPACE,"conversationId":conversation,"limit":51})
        ),
        Err(ErrorCode::InvalidMessage)
    );
}

#[test]
fn unvalidated_credentials_and_missing_workspaces_fail_before_persistence() {
    let fixture = Fixture::new();
    let mut state = fixture.state();
    assert_eq!(
        state.execute("bot.setup.request", setup("missing")),
        Err(ErrorCode::WorkspaceNotFound)
    );
    state
        .execute("bot.setup.request", setup(WORKSPACE))
        .unwrap();
    for reference in [
        "raw-secret",
        "env:HOME",
        "env:AIT_SERVER_CREDENTIAL_bad",
        "env:AIT_SERVER_CREDENTIAL_",
    ] {
        assert_eq!(state.execute("bot.channel.create.request", json!({"workspaceId":WORKSPACE,"channelId":ChannelId::generate(),"config":{"kind":"telegram","tokenRef":reference,"allowedSenders":["1"]}})), Err(ErrorCode::InvalidMessage));
    }
    assert_eq!(
        state.execute("unknown", json!({})),
        Err(ErrorCode::MethodNotFound)
    );
}

fn assert_channel_history(fixture: &Fixture, state: &mut super::State, channel: ChannelId) {
    let alice = state.accept(external(channel, "alice", "a1")).unwrap();
    let bob = state.accept(external(channel, "bob", "b1")).unwrap();
    assert_ne!(
        alice["turn"]["conversationId"],
        bob["turn"]["conversationId"]
    );
    assert_eq!(
        state.accept(external(channel, "alice", "a1")).unwrap()["duplicate"],
        true
    );
    assert_eq!(
        state.accept(external(channel, "bob", "a1")),
        Err(ErrorCode::IdempotencyConflict)
    );
    state.advance_cursor(channel, 100).unwrap();
    state.advance_cursor(channel, 50).unwrap();
    state
        .execute(
            "bot.channel.update.request",
            json!({"workspaceId":WORKSPACE,"channelId":channel,"enabled":false}),
        )
        .unwrap();
    state
        .execute(
            "bot.channel.delete.request",
            json!({"workspaceId":WORKSPACE,"channelId":channel}),
        )
        .unwrap();
    assert_eq!(
        fixture
            .store
            .catalog()
            .unwrap()
            .channels
            .iter()
            .find(|entry| entry.id == channel)
            .unwrap()
            .cursor,
        Some(100)
    );
    assert_eq!(
        state
            .execute("bot.channel.list.request", json!({"workspaceId":WORKSPACE}))
            .unwrap()["channels"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let mut reloaded = fixture.state();
    for workspace in [WORKSPACE, OTHER_WORKSPACE] {
        assert_eq!(
            reloaded
                .execute("bot.get.request", json!({"workspaceId":workspace}))
                .unwrap()["bot"]["workspaceId"],
            workspace
        );
    }
    assert!(matches!(
        fixture.store.catalog().unwrap().channels[0].config,
        ChannelConfig::Builtin
    ));
}
