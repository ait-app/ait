use serde_json::json;

use super::*;
use crate::service::agent_mcp::tests::Policy;

const CHILD: (&str, &str) = ("paseo.parent-agent-id", "parent-1");

/// One turn to run through [`finish`].
struct Turn<'a> {
    /// Labels the Agent is created with.
    labels: &'a [(&'a str, &'a str)],
    /// Labels written to the registry while the turn runs.
    relabel: &'a [(&'a str, &'a str)],
    /// Input that starts the turn.
    input: &'a str,
    /// Whether the Host notifies for background turns.
    notifying: bool,
    /// How the provider ends the turn.
    outcome: AgentTurnEvent,
}

impl Default for Turn<'_> {
    fn default() -> Self {
        Self {
            labels: &[],
            relabel: &[],
            input: "hello",
            notifying: false,
            outcome: AgentTurnEvent::Completed(None),
        }
    }
}

fn owned(labels: &[(&str, &str)]) -> BTreeMap<String, String> {
    labels
        .iter()
        .map(|(label, value)| ((*label).to_owned(), (*value).to_owned()))
        .collect()
}

/// Run `turn` and return the attention it published, if any, with the committed record.
async fn finish(turn: Turn<'_>) -> (Option<Value>, PersistedAgentRuntimeRecord) {
    let (manager, registry, client) = make_manager();
    let mut manager = manager.with_daemon_config(Arc::new(Policy(Mutex::new(
        json!({"backgroundAgentNotifications": turn.notifying}),
    ))));
    manager
        .create(
            "agent-1",
            &spec(),
            AgentRegistration {
                labels: owned(turn.labels),
                ..AgentRegistration::default()
            },
        )
        .await
        .unwrap();
    let connection = manager.events().connect();
    let events = Arc::new(Mutex::new(Vec::new()));
    let captured = events.clone();
    let subscription = connection
        .subscribe(
            domain::session::protocol::EventsRequest {
                events: vec!["agent_attention_required".to_owned()],
                notifications: false,
            },
            Arc::new(move |_, payload| {
                captured.lock().unwrap().push(payload);
                Ok(())
            }),
        )
        .unwrap();
    subscription.activate().unwrap();
    manager.send("agent-1", turn.input).await.unwrap();
    let relabel = owned(turn.relabel);
    registry
        .update("agent-1", &|record| {
            let mut next = record.clone();
            next.labels.extend(relabel.clone());
            next
        })
        .unwrap();
    client.0.lock().unwrap().events.push_back(turn.outcome);
    manager.poll().await.unwrap();
    let event = events.lock().unwrap().pop();
    let record = registry.get("agent-1").unwrap().expect("record is kept");
    manager.close_all().await.unwrap();
    (event, record)
}

#[tokio::test]
async fn a_background_turn_finishes_muted_only_while_the_host_mutes_it() {
    let (event, record) = finish(Turn {
        labels: &[CHILD],
        ..Turn::default()
    })
    .await;
    let event = event.expect("attention is published");
    assert_eq!(event["reason"], "finished");
    assert_eq!(event["muted"], true);
    assert!(record.requires_attention && record.mutes_attention());

    let (event, record) = finish(Turn {
        labels: &[CHILD],
        notifying: true,
        ..Turn::default()
    })
    .await;
    assert!(
        event
            .expect("attention is published")
            .get("muted")
            .is_none()
    );
    assert!(record.requires_attention && !record.mutes_attention());
}

#[tokio::test]
async fn a_persons_agent_a_failed_turn_and_a_cancelled_turn_are_never_muted() {
    let (event, record) = finish(Turn::default()).await;
    let event = event.expect("attention is published");
    assert_eq!(event["reason"], "finished");
    assert!(event.get("muted").is_none());
    assert!(!record.mutes_attention());

    let (event, record) = finish(Turn {
        labels: &[CHILD],
        outcome: AgentTurnEvent::Failed,
        ..Turn::default()
    })
    .await;
    let event = event.expect("attention is published");
    assert_eq!(event["reason"], "error");
    assert!(event.get("muted").is_none());
    assert!(record.muted_attention.is_none());

    let (event, record) = finish(Turn {
        labels: &[CHILD],
        outcome: AgentTurnEvent::Cancelled,
        ..Turn::default()
    })
    .await;
    assert!(event.is_none());
    assert!(!record.requires_attention && record.muted_attention.is_none());
}

#[tokio::test]
async fn a_heartbeat_turn_of_a_persons_agent_finishes_muted_only_while_the_host_mutes_it() {
    let occurrence = domain::input_envelope::schedule("schedule-1", "run-1", None, "check");
    let (event, record) = finish(Turn {
        input: &occurrence,
        ..Turn::default()
    })
    .await;
    assert_eq!(event.expect("attention is published")["muted"], true);
    assert!(record.mutes_attention());

    let (event, record) = finish(Turn {
        input: &occurrence,
        notifying: true,
        ..Turn::default()
    })
    .await;
    assert!(
        event
            .expect("attention is published")
            .get("muted")
            .is_none()
    );
    assert!(!record.mutes_attention());
}

#[tokio::test]
async fn the_decision_reads_the_labels_committed_when_the_turn_ends() {
    let (event, record) = finish(Turn {
        relabel: &[CHILD],
        ..Turn::default()
    })
    .await;
    assert_eq!(event.expect("attention is published")["muted"], true);
    assert!(record.mutes_attention());
}
