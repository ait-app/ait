use std::sync::{Arc, Mutex};

use model::Payload;
use model::methods::{self, Method};
use model::outbound::Frame;
use serde_json::{Value, json};

use super::*;
use crate::Api;

mod side_questions;
mod subscription_admission;

#[tokio::test]
async fn binary_terminal_rejection_keeps_its_uncorrelated_error_envelope() {
    let (_offline, api) = api();
    for capabilities in [vec![], vec!["terminal.input".to_owned()]] {
        let unsupported = capabilities.is_empty();
        let (outbound, mut receiver) = Outbound::new();
        super::super::process_terminal_frame(
            &[0x01],
            &api.shared,
            &outbound,
            &super::super::Peer {
                capabilities,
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
            if unsupported {
                "unsupported_capability"
            } else {
                "invalid_message"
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
async fn provider_handles_host_skills_through_its_own_service() {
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
    let (_offline, api) = api();
    let state = provider::dispatch::State {
        runtime: api.shared.runtime.clone(),
        skills: Arc::new(Mutex::new(provider::skills::service::Skills::new(
            Box::new(store),
        ))),
        agent_execution: api.shared.provider.agent_execution.clone(),
        summary_source: api.shared.provider.summary_source.clone(),
        directory_changes: None,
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
        let mut context = context(&api.shared, &outbound);
        context.request.params = params;
        assert!(
            provider::dispatch::dispatch(
                Method::from(method),
                context,
                &state,
                &mut subscriptions.provider,
            )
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

/// An in-process API over the offline services, and the directory that holds their files.
fn api() -> (tempfile::TempDir, Api) {
    let offline = tempfile::tempdir().unwrap();
    let api = Api::new(
        "127.0.0.1:7316".parse().unwrap(),
        "test-server".to_owned(),
        "test-instance".to_owned(),
        "in-process-test-token-at-least-32-characters".into(),
        crate::testing::services(offline.path()),
    )
    .unwrap();
    (offline, api)
}

fn context(state: &Shared, outbound: &Outbound) -> Context {
    Context {
        request: Payload {
            id: "request-1".to_owned(),
            params: json!({"nonce":"alive"}),
        },
        runtime: state.runtime.clone(),
        outbound: outbound.clone(),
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
    let (_offline, api) = api();
    // Admitted side questions are answered from a tracked task, after the request returns.
    for &method in OWNED_METHODS
        .iter()
        .filter(|method| !method.starts_with("agent.side_question."))
    {
        let (outbound, receiver) = Outbound::new();
        drop(receiver);
        let mut subscriptions = ConnectionSubscriptions::default();

        let result = request(
            Method::from(method),
            context(&api.shared, &outbound),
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
    let (_offline, api) = api();
    for method in OWNED_METHODS.iter().copied().chain(["unknown.request"]) {
        let (outbound, mut receiver) = Outbound::new();
        let mut subscriptions = ConnectionSubscriptions::default();

        request(
            Method::from(method),
            context(&api.shared, &outbound),
            &api.shared,
            &mut subscriptions,
        )
        .await
        .unwrap();

        // Admitted Agent requests answer from a tracked task once the request returns.
        let frame = tokio::time::timeout(std::time::Duration::from_secs(3), receiver.recv())
            .await
            .unwrap()
            .unwrap();
        let response = decode(frame.message);
        assert_eq!(response["request_id"], "request-1", "{method}");
        if method == "unknown.request" {
            assert_eq!(response["code"], "not_implemented");
        } else if [
            "connection.ping",
            "relay.status.request",
            "agent.list.request",
            "terminal.list.request",
        ]
        .contains(&method)
        {
            assert_eq!(response["type"], "response", "{method}: {response}");
        } else {
            // The owner parsed the method and refused the probe's parameters.
            assert_eq!(response["type"], "error", "{method}");
            assert_ne!(response["code"], "not_implemented", "{method}");
        }
        assert!(receiver.try_recv().is_err(), "{method}");
    }
}

#[tokio::test]
async fn status_unsubscribe_and_release_finish_removing_the_consumed_subscription() {
    let (_offline, api) = api();
    for method in ["server.status.unsubscribe", "subscription.release.request"] {
        let (outbound, mut receiver) = Outbound::new();
        let mut subscriptions = ConnectionSubscriptions::default();
        request(
            Method::from("server.status.subscribe"),
            context(&api.shared, &outbound),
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
        let mut context = context(&api.shared, &outbound);
        context.request.params = if method == "server.status.unsubscribe" {
            json!({"subscription_id":id})
        } else {
            json!({"subscriptionId":id})
        };

        request(
            Method::from(method),
            context,
            &api.shared,
            &mut subscriptions,
        )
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
    let (_offline, api) = api();
    for (method, params) in [
        ("workspace.create.request", json!({"agent":{}})),
        ("workspace.archive.request", json!({})),
        ("project.remove.request", json!({})),
        ("workspace.worktree.archive.request", json!({})),
        ("workspace.member.add.request", json!({})),
        ("workspace.member.remove.request", json!({})),
    ] {
        let (outbound, mut receiver) = Outbound::new();
        let mut subscriptions = ConnectionSubscriptions::default();
        let mut context = context(&api.shared, &outbound);
        context.request.params = params;
        assert_ne!(
            owner(&Method::from(method), &context.request.params, false),
            Some(Owner::Metadata),
            "{method}"
        );

        request(
            Method::from(method),
            context,
            &api.shared,
            &mut subscriptions,
        )
        .await
        .unwrap();

        let response = decode(receiver.try_recv().unwrap().message);
        assert_eq!(response["request_id"], "request-1");
        // Each composition refuses the empty target before metadata is reached.
        if method == "workspace.worktree.archive.request" {
            assert_eq!(response["result"]["success"], false, "{response}");
        } else {
            assert_eq!(response["code"], "invalid_message", "{method}");
        }
        assert!(receiver.try_recv().is_err());
    }
}

#[tokio::test]
async fn metadata_followup_finishes_before_the_consumed_request_returns() {
    let (_offline, api) = api();
    for (method, params, expected) in [
        (
            "subscription.release.request",
            json!({"subscriptionId":"subscription-1"}),
            "response",
        ),
        ("daemon.get_status.request", json!({}), "status"),
    ] {
        let (outbound, mut receiver) = Outbound::new();
        let mut subscriptions = ConnectionSubscriptions::default();
        let mut context = context(&api.shared, &outbound);
        context.request.params = params;

        request(
            Method::from(method),
            context,
            &api.shared,
            &mut subscriptions,
        )
        .await
        .unwrap();

        let response = decode(receiver.try_recv().unwrap().message);
        assert_eq!(response["type"], "response");
        assert_eq!(response["request_id"], "request-1");
        if expected == "response" {
            assert_eq!(response["result"]["subscriptionId"], "subscription-1");
        } else {
            assert_eq!(response["result"]["serverId"], "test-server", "{response}");
        }
        assert!(receiver.try_recv().is_err());
    }
}

#[test]
fn unknown_namespaces_have_no_owner_and_relay_stop_follows_publication_control() {
    for method in ["unknown.request", "dictation.stream.chunk", "future"] {
        assert_eq!(owner_of(method, false), None, "{method}");
    }
    let stop = "relay.stop.request";
    assert_eq!(owner_of(stop, false), Some(Owner::Relay));
    assert_eq!(owner_of(stop, true), Some(Owner::Publication));
    assert_eq!(owner_of("relay.status.request", true), Some(Owner::Relay));
}

/// Resolve the owner of a method whose parameters carry no routing facts.
fn owner_of(method: &str, publication: bool) -> Option<Owner> {
    owner(&Method::from(method), &json!({}), publication)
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
                        | "workspace.member.add.request"
                        | "workspace.member.remove.request"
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
            assert_eq!(owner_of(method, false), Some(expected), "{method}");
            let (_offline, api) = api();
            let (outbound, mut receiver) = Outbound::new();
            let mut subscriptions = ConnectionSubscriptions::default();
            request(
                Method::from(method),
                context(&api.shared, &outbound),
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
    let (_offline, api) = api();
    for agent in [None, Some(Value::Null)] {
        let (outbound, mut receiver) = Outbound::new();
        let method = "workspace.create.request";
        let mut context = context(&api.shared, &outbound);
        if let Some(agent) = agent {
            context.request.params["agent"] = agent;
        }
        assert_eq!(
            owner(&Method::from(method), &context.request.params, false),
            Some(Owner::Metadata)
        );
        let mut subscriptions = ConnectionSubscriptions::default();
        request(
            Method::from(method),
            context,
            &api.shared,
            &mut subscriptions,
        )
        .await
        .unwrap();
        // Metadata refuses creation without a target directory.
        assert_eq!(
            decode(receiver.try_recv().unwrap().message)["code"],
            "invalid_message"
        );
        assert!(receiver.try_recv().is_err());
    }
}
