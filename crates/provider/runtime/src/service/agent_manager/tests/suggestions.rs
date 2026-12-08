use serde_json::json;

use super::*;
use crate::service::agent_mcp::tests::Policy;

const CHILD: (&str, &str) = ("ait.agent.parent-id", "parent-1");

/// A manager with one Agent, the registry it writes to and the fake provider it drives.
struct Host {
    manager: AgentManager,
    registry: MemoryRegistry,
    client: FakeClient,
}

impl Host {
    /// A Host that shows suggestions or not, with one Agent created with `labels`.
    async fn new(showing: bool, labels: &[(&str, &str)]) -> Self {
        let (manager, registry, client) = make_manager();
        let mut manager = manager.with_daemon_config(Arc::new(Policy(Mutex::new(
            json!({"promptSuggestions": showing}),
        ))));
        let labels = labels
            .iter()
            .map(|(label, value)| ((*label).to_owned(), (*value).to_owned()))
            .collect();
        let registration = AgentRegistration {
            labels,
            ..AgentRegistration::default()
        };
        manager
            .create("agent-1", &spec(), registration)
            .await
            .unwrap();
        Self {
            manager,
            registry,
            client,
        }
    }

    /// Let the provider report `event` and the manager process it.
    async fn report(&mut self, event: AgentTurnEvent) {
        self.client.0.lock().unwrap().events.push_back(event);
        self.manager.poll().await.unwrap();
    }

    /// Run one turn that `input` starts and the provider ends with `outcome`, then let the
    /// provider predict `prediction`. Returns the suggestion the Agent holds afterwards.
    async fn predict_after(
        &mut self,
        input: &str,
        outcome: AgentTurnEvent,
        prediction: &str,
    ) -> Option<Value> {
        self.manager.send("agent-1", input).await.unwrap();
        self.report(outcome).await;
        self.report(AgentTurnEvent::PromptSuggestion(prediction.to_owned()))
            .await;
        self.suggestion()
    }

    fn record(&self) -> PersistedAgentRuntimeRecord {
        self.registry
            .get("agent-1")
            .unwrap()
            .expect("record is kept")
    }

    fn suggestion(&self) -> Option<Value> {
        self.record()
            .runtime_info
            .and_then(|info| info.extra)
            .and_then(|extra| extra.get("promptSuggestion").cloned())
    }

    fn launched_to_predict(&self) -> (Vec<bool>, Vec<bool>) {
        let state = self.client.0.lock().unwrap();
        let flags = |specs: &[AgentSessionSpec]| {
            specs
                .iter()
                .map(|spec| spec.prompt_suggestions)
                .collect::<Vec<_>>()
        };
        (flags(&state.create_specs), flags(&state.resume_specs))
    }
}

const COMPLETED: AgentTurnEvent = AgentTurnEvent::Completed(None);

#[tokio::test]
async fn a_session_is_launched_to_predict_only_when_the_host_shows_its_suggestions() {
    let mut host = Host::new(true, &[]).await;
    host.manager.close("agent-1").await.unwrap();
    host.manager.resume("agent-1").await.unwrap();
    // An archived Agent is resumed to read its history, which starts no turn to follow up on.
    host.manager.close("agent-1").await.unwrap();
    host.registry
        .update("agent-1", &|record| {
            let mut next = record.clone();
            next.archived_at = Some("2026-12-01T00:00:00.000Z".to_owned());
            next
        })
        .unwrap();
    host.manager.resume("agent-1").await.unwrap();
    assert_eq!(host.launched_to_predict(), (vec![true], vec![true, false]));
    host.manager.close_all().await.unwrap();

    for (showing, labels) in [(false, &[][..]), (true, &[CHILD][..])] {
        let mut host = Host::new(showing, labels).await;
        assert_eq!(host.launched_to_predict().0, [false], "{showing}");
        host.manager.close_all().await.unwrap();
    }
}

#[tokio::test]
async fn a_prediction_is_kept_until_the_next_turn_starts_and_survives_a_provider_report() {
    let mut host = Host::new(true, &[]).await;
    let kept = host
        .predict_after("hello", COMPLETED, "  run the tests\n")
        .await;
    assert_eq!(kept, Some(json!("run the tests")));

    // The provider reports its runtime facts again, replacing its own but not the host's.
    let mut info = host.record().runtime_info.unwrap();
    info.extra = None;
    host.report(AgentTurnEvent::RuntimeInfo(info)).await;
    assert_eq!(host.suggestion(), Some(json!("run the tests")));

    host.manager.send("agent-1", "next").await.unwrap();
    assert_eq!(host.suggestion(), None);
    // The prediction of the turn before is stale once this one runs.
    host.report(AgentTurnEvent::PromptSuggestion("stale".to_owned()))
        .await;
    assert_eq!(host.suggestion(), None);
    host.manager.close_all().await.unwrap();
}

#[tokio::test]
async fn a_turn_the_provider_starts_on_its_own_clears_the_suggestion() {
    let mut host = Host::new(true, &[]).await;
    let kept = host
        .predict_after("hello", COMPLETED, "run the tests")
        .await;
    assert!(kept.is_some());
    host.report(AgentTurnEvent::Started("autonomous-1".to_owned()))
        .await;
    assert_eq!(host.suggestion(), None);
    host.manager.close_all().await.unwrap();
}

/// One turn whose prediction the Host must drop.
struct Dropped<'a> {
    showing: bool,
    labels: &'a [(&'a str, &'a str)],
    input: &'a str,
    outcome: AgentTurnEvent,
    prediction: &'a str,
    /// Status the turn leaves the Agent in; dropping the prediction must not change it.
    status: AgentRuntimeStatus,
}

impl Default for Dropped<'_> {
    fn default() -> Self {
        Self {
            showing: true,
            labels: &[],
            input: "hello",
            outcome: COMPLETED,
            prediction: "run the tests",
            status: AgentRuntimeStatus::Idle,
        }
    }
}

#[tokio::test]
async fn a_prediction_the_host_does_not_show_is_dropped_without_failing_the_session() {
    let occurrence = domain::input_envelope::schedule("schedule-1", "run-1", None, "check");
    let unusable = "a".repeat(2001);
    let cases = [
        Dropped {
            showing: false,
            ..Dropped::default()
        },
        Dropped {
            labels: &[CHILD],
            ..Dropped::default()
        },
        Dropped {
            input: &occurrence,
            ..Dropped::default()
        },
        Dropped {
            outcome: AgentTurnEvent::Cancelled,
            ..Dropped::default()
        },
        Dropped {
            outcome: AgentTurnEvent::Failed,
            status: AgentRuntimeStatus::Error,
            ..Dropped::default()
        },
        Dropped {
            prediction: "  ",
            ..Dropped::default()
        },
        Dropped {
            prediction: &unusable,
            ..Dropped::default()
        },
    ];
    for (index, case) in cases.into_iter().enumerate() {
        let mut host = Host::new(case.showing, case.labels).await;
        let kept = host
            .predict_after(case.input, case.outcome, case.prediction)
            .await;
        assert_eq!(kept, None, "case {index}");
        assert_eq!(host.record().last_status, case.status, "case {index}");
        host.manager.close_all().await.unwrap();
    }
}

#[tokio::test]
async fn per_provider_setting_turns_off_suggestions_only_for_that_provider() {
    let (manager, registry, client) = make_manager();
    let policy = Arc::new(Policy(Mutex::new(json!({
        "promptSuggestions": true,
        "providers": { "codex": { "promptSuggestions": false } }
    }))));
    let mut manager = manager.with_daemon_config(policy.clone());
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    let mut host = Host {
        manager,
        registry,
        client,
    };
    assert_eq!(host.launched_to_predict().0, [false]);
    assert_eq!(
        host.predict_after("hello", COMPLETED, "run the tests")
            .await,
        None
    );

    // Re-enabling the provider keeps suggestions for subsequent turns.
    *policy.0.lock().unwrap() = json!({
        "promptSuggestions": true,
        "providers": {
            "codex": { "promptSuggestions": true },
            "claude": { "promptSuggestions": false }
        }
    });
    assert_eq!(
        host.predict_after("hello again", COMPLETED, "run the tests")
            .await,
        Some(json!("run the tests"))
    );
    host.manager.close_all().await.unwrap();
}
