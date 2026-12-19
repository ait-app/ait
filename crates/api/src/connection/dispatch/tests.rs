use std::sync::{Arc, Mutex};

use model::Request;
use model::outbound::Frame;
use serde_json::{Value, json};

use super::*;
use crate::{Api, Services};

mod side_questions;
mod subscription_admission;

#[tokio::test]
async fn binary_terminal_rejection_keeps_its_uncorrelated_error_envelope() {
    let api = api();
    for capabilities in [vec![], vec!["terminal.input".to_owned()]] {
        let (outbound, mut receiver) = Outbound::new();
        super::super::process_terminal_frame(
            &[0x01],
            &api.shared,
            &outbound,
            super::super::Peer {
                capabilities: &capabilities,
                guest: None,
                automation: false,
            },
            &mut terminal::connection::TerminalConnection::default(),
        )
        .await
        .unwrap();
        let response = decode(receiver.try_recv().unwrap().message);
        assert!(response["request_id"].is_null());
        assert_eq!(
            response["code"],
            if capabilities.is_empty() {
                "unsupported_capability"
            } else {
                "not_implemented"
            }
        );
    }
}

const OWNED_METHODS: &[&str] = &[
    "relay.status.request",
    "schedule.list.request",
    "browser.host.register.request",
    "voice.abort.request",
    "connection.ping",
    "agent.skills.get_status.request",
    "agent.list.request",
    "agent.side_question.ask.request",
    "agent.side_question.cancel.request",
    "agent.side_question.history.request",
    "agent.side_question.transfer.request",
    "terminal.list.request",
];

#[tokio::test]
async fn provider_handles_host_skills_without_filesystem_or_native_execution() {
    let root = tempfile::tempdir().unwrap();
    let store = provider::skills::local::LocalSkills::new(
        &root.path().join("bundle"),
        &[
            root.path().join("agents"),
            root.path().join("claude"),
            root.path().join("codex"),
        ],
        &root.path().join("state"),
    )
    .unwrap();
    let api = api();
    let state = provider::dispatch::State {
        runtime: api.shared.runtime.clone(),
        skills: Some(Arc::new(Mutex::new(
            provider::skills::service::Skills::new(Box::new(store)),
        ))),
        agent_runtime: None,
        agent_execution: None,
        summary_source: None,
        directory_changes: None,
        has_terminals: false,
    };
    for (method, params) in [
        (
            "agent.skills.import_legacy_selection.request",
            json!({"selection":{"mode":"all"}}),
        ),
        ("agent.skills.get_status.request", json!({})),
        ("agent.skills.reconcile.request", json!({})),
        (
            "agent.skills.save_selection.request",
            json!({"selection":{"mode":"all"}}),
        ),
        ("agent.skills.uninstall.request", json!({})),
    ] {
        let (outbound, mut receiver) = Outbound::new();
        let mut subscriptions = ConnectionSubscriptions::default();
        let mut context = context(method, &api.shared, &outbound);
        context.request.params = params;
        assert!(
            provider::dispatch::dispatch(context, &state, &mut subscriptions.provider)
                .await
                .unwrap()
                .is_none()
        );

        let response = decode(receiver.try_recv().unwrap().message);
        assert_eq!(response["type"], "response", "{method}: {response}");
        assert_eq!(response["request_id"], "request-1");
        assert_eq!(response["result"]["selection"], json!({"mode":"all"}));
        assert!(receiver.try_recv().is_err(), "{method}");
    }
}

fn api() -> Api {
    Api::new(
        "127.0.0.1:7316".parse().unwrap(),
        "test-server".to_owned(),
        "test-instance".to_owned(),
        "in-process-test-token-at-least-32-characters".into(),
        Services::default(),
    )
    .unwrap()
}

fn context<'a>(method: &str, state: &'a Shared, outbound: &'a Outbound) -> Context<'a> {
    Context {
        request: Request {
            id: "request-1".to_owned(),
            method: method.to_owned(),
            params: json!({"nonce":"alive"}),
        },
        runtime: state,
        outbound,
        actor: model::share::Actor::Owner,
        available_subscriptions: 16,
    }
}

fn decode(frame: Frame) -> Value {
    let Frame::Text(text) = frame else {
        panic!("expected a JSON response");
    };
    serde_json::from_str(&text).unwrap()
}

#[tokio::test]
async fn request_stops_on_delivery_failure_from_each_owner() {
    let api = api();
    for &method in OWNED_METHODS {
        let (outbound, receiver) = Outbound::new();
        drop(receiver);
        let mut subscriptions = ConnectionSubscriptions::default();

        let result = request(
            context(method, &api.shared, &outbound),
            &api.shared,
            &mut subscriptions,
        )
        .await;

        assert!(matches!(result, Err(QueueError::Full)), "{method}");
        assert!(outbound.failure().is_cancelled(), "{method}");
    }
}

#[tokio::test]
async fn request_reaches_each_owner_and_replies_once_for_unknown_namespaces() {
    let api = api();
    for method in OWNED_METHODS.iter().copied().chain(["unknown.request"]) {
        let (outbound, mut receiver) = Outbound::new();
        let mut subscriptions = ConnectionSubscriptions::default();

        request(
            context(method, &api.shared, &outbound),
            &api.shared,
            &mut subscriptions,
        )
        .await
        .unwrap();

        let response = decode(receiver.try_recv().unwrap().message);
        assert_eq!(response["request_id"], "request-1", "{method}");
        if ["unknown.request", "terminal.list.request"].contains(&method) {
            assert_eq!(response["code"], "not_implemented");
        } else if ["connection.ping", "relay.status.request"].contains(&method) {
            assert_eq!(response["type"], "response", "{method}");
        } else {
            assert_eq!(response["code"], "unsupported_capability", "{method}");
        }
        assert!(receiver.try_recv().is_err(), "{method}");
    }
}

#[tokio::test]
async fn status_unsubscribe_and_release_finish_removing_the_consumed_subscription() {
    let api = api();
    for method in ["server.status.unsubscribe", "subscription.release.request"] {
        let (outbound, mut receiver) = Outbound::new();
        let mut subscriptions = ConnectionSubscriptions::default();
        request(
            context("server.status.subscribe", &api.shared, &outbound),
            &api.shared,
            &mut subscriptions,
        )
        .await
        .unwrap();
        let response = decode(receiver.try_recv().unwrap().message);
        let id = response["result"]["subscription_id"].clone();
        assert_eq!(
            decode(receiver.try_recv().unwrap().message)["type"],
            "status"
        );
        assert_eq!(subscriptions.len(), 1);
        let mut context = context(method, &api.shared, &outbound);
        context.request.params = if method == "server.status.unsubscribe" {
            json!({"subscription_id":id})
        } else {
            json!({"subscriptionId":id})
        };

        request(context, &api.shared, &mut subscriptions)
            .await
            .unwrap();

        assert_eq!(subscriptions.len(), 0);
        assert_eq!(
            decode(receiver.try_recv().unwrap().message)["type"],
            "response"
        );
        assert!(receiver.try_recv().is_err());
    }
}

#[tokio::test]
async fn workspace_composition_owns_its_requests_before_metadata() {
    let api = api();
    for (method, params) in [
        ("workspace.create.request", json!({"agent":{}})),
        ("workspace.archive.request", json!({})),
        ("project.remove.request", json!({})),
        ("workspace.worktree.archive.request", json!({})),
    ] {
        let (outbound, mut receiver) = Outbound::new();
        let mut subscriptions = ConnectionSubscriptions::default();
        let mut context = context(method, &api.shared, &outbound);
        context.request.params = params;
        assert_ne!(
            owner(&context.request, false),
            Some(Owner::Metadata),
            "{method}"
        );

        request(context, &api.shared, &mut subscriptions)
            .await
            .unwrap();

        let response = decode(receiver.try_recv().unwrap().message);
        assert_eq!(response["request_id"], "request-1");
        assert_eq!(response["type"], "error");
        assert!(receiver.try_recv().is_err());
    }
}

#[tokio::test]
async fn metadata_followup_finishes_before_the_consumed_request_returns() {
    let api = api();
    for (method, params, expected) in [
        (
            "subscription.release.request",
            json!({"subscriptionId":"subscription-1"}),
            "response",
        ),
        ("daemon.get_status.request", json!({}), "error"),
    ] {
        let (outbound, mut receiver) = Outbound::new();
        let mut subscriptions = ConnectionSubscriptions::default();
        let mut context = context(method, &api.shared, &outbound);
        context.request.params = params;

        request(context, &api.shared, &mut subscriptions)
            .await
            .unwrap();

        let response = decode(receiver.try_recv().unwrap().message);
        assert_eq!(response["type"], expected);
        assert_eq!(response["request_id"], "request-1");
        if expected == "response" {
            assert_eq!(response["result"]["subscriptionId"], "subscription-1");
        } else {
            assert_eq!(response["code"], "unsupported_capability");
        }
        assert!(receiver.try_recv().is_err());
    }
}

#[test]
fn unknown_namespaces_have_no_owner_and_relay_stop_follows_publication_control() {
    for method in ["unknown.request", "dictation.stream.chunk", "future"] {
        assert_eq!(owner(&request_named(method), false), None, "{method}");
    }
    let stop = request_named("relay.stop.request");
    assert_eq!(owner(&stop, false), Some(Owner::Relay));
    assert_eq!(owner(&stop, true), Some(Owner::Publication));
    assert_eq!(
        owner(&request_named("relay.status.request"), true),
        Some(Owner::Relay)
    );
}

fn request_named(method: &str) -> Request {
    Request {
        id: "request-1".to_owned(),
        method: method.to_owned(),
        params: json!({}),
    }
}

#[tokio::test]
async fn every_declared_request_routes_to_the_component_that_declares_it() {
    fn names(methods: impl Iterator<Item = methods::MethodSpec>) -> Vec<&'static str> {
        methods.map(|spec| spec.name).collect()
    }
    let owners = [
        (
            names(schedule::capabilities::implemented_methods()),
            Owner::Schedule,
        ),
        (names(bot::capabilities::implemented_methods()), Owner::Bot),
        (
            names(browser::capabilities::implemented_methods()),
            Owner::Browser,
        ),
        (
            names(voice::capabilities::implemented_methods()),
            Owner::Voice,
        ),
        (
            names(
                metadata::capabilities::implemented_methods()
                    .chain(metadata::capabilities::connection_methods()),
            )
            .into_iter()
            .chain(["server.status.unsubscribe"])
            .filter(|method| {
                !matches!(
                    *method,
                    "workspace.archive.request"
                        | "project.remove.request"
                        | "workspace.worktree.archive.request"
                )
            })
            .collect(),
            Owner::Metadata,
        ),
        (
            names(filesystem::capabilities::implemented_methods()),
            Owner::Filesystem,
        ),
        (
            names(provider::capabilities::implemented_methods()),
            Owner::Provider,
        ),
        (
            names(terminal::capabilities::implemented_methods()),
            Owner::Terminal,
        ),
        (names(relay::rpc::METHODS.iter().copied()), Owner::Relay),
        (
            names(crate::shares::rpc::METHODS.iter().copied()),
            Owner::Shares,
        ),
        (
            names(crate::publication::METHODS.iter().copied()),
            Owner::Publication,
        ),
    ];
    for (methods, expected) in owners {
        for method in methods {
            let entry = super::super::validation::lookup(method).unwrap();
            if entry.spec.kind != methods::InboundKind::Request {
                continue;
            }
            assert_eq!(
                owner(&request_named(method), false),
                Some(expected),
                "{method}"
            );
            let api = api();
            let (outbound, mut receiver) = Outbound::new();
            let mut subscriptions = ConnectionSubscriptions::default();
            request(
                context(method, &api.shared, &outbound),
                &api.shared,
                &mut subscriptions,
            )
            .await
            .unwrap();
            // Shared tasks are guest-only: an owner connection reaches the share handler, which
            // has no owner operation for them.
            if let Ok(frame) = receiver.try_recv()
                && !method.starts_with("share.task.")
            {
                let response = decode(frame.message);
                assert_ne!(response["code"], "method_not_found", "{method}: {response}");
            }
        }
    }
}

#[tokio::test]
async fn workspace_creation_without_an_agent_continues_to_metadata() {
    let api = api();
    for agent in [None, Some(Value::Null)] {
        let (outbound, mut receiver) = Outbound::new();
        let mut context = context("workspace.create.request", &api.shared, &outbound);
        if let Some(agent) = agent {
            context.request.params["agent"] = agent;
        }
        assert_eq!(owner(&context.request, false), Some(Owner::Metadata));
        let mut subscriptions = ConnectionSubscriptions::default();
        request(context, &api.shared, &mut subscriptions)
            .await
            .unwrap();
        assert_eq!(
            decode(receiver.try_recv().unwrap().message)["code"],
            "unsupported_capability"
        );
        assert!(receiver.try_recv().is_err());
    }
}
