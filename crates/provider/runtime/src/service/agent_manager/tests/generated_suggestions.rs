use domain::summary::{SummaryError, SummaryKind, SummaryRequest, SummarySelection};
use model::summary::SummaryGenerator;
use serde_json::json;
use tokio::sync::{Notify, oneshot};

use super::*;
use crate::service::agent_mcp::tests::Policy;

const CHILD: (&str, &str) = ("ait.agent.parent-id", "parent-1");
const REPLY: &str = "Fixed the build. Want me to commit?";

/// A metadata generator that predicts `answer`, or never answers when there is none.
#[derive(Debug)]
struct Predictor {
    answer: Option<Value>,
    requests: Mutex<Vec<SummaryRequest>>,
    started: Notify,
    /// Dropped with a generation that never answers, which only cancelling it ends.
    held: Mutex<Option<oneshot::Sender<()>>>,
}

impl Predictor {
    fn answering(answer: Value) -> Self {
        Self {
            answer: Some(answer),
            requests: Mutex::default(),
            started: Notify::new(),
            held: Mutex::default(),
        }
    }

    /// A predictor that never answers, and the receiver that ends when its generation does.
    fn holding() -> (Self, oneshot::Receiver<()>) {
        let (sender, receiver) = oneshot::channel();
        let predictor = Self {
            answer: None,
            requests: Mutex::default(),
            started: Notify::new(),
            held: Mutex::new(Some(sender)),
        };
        (predictor, receiver)
    }

    fn requests(&self) -> usize {
        self.requests.lock().unwrap().len()
    }
}

#[async_trait::async_trait]
impl SummaryGenerator for Predictor {
    async fn generate(&self, request: SummaryRequest) -> Result<Value, SummaryError> {
        self.requests.lock().unwrap().push(request);
        self.started.notify_one();
        let Some(answer) = &self.answer else {
            let _held = self.held.lock().unwrap().take();
            return std::future::pending().await;
        };
        Ok(answer.clone())
    }

    fn shutdown(&self) {}
}

/// A manager with one Agent, the registry it writes to, the fake provider, the Host setting
/// and the generator Ait predicts with.
struct Host {
    manager: AgentManager,
    registry: MemoryRegistry,
    client: FakeClient,
    setting: Arc<Policy>,
    predictor: Arc<Predictor>,
}

impl Host {
    async fn new(predictor: Predictor, labels: &[(&str, &str)]) -> Self {
        let (manager, registry, client) = make_manager();
        let setting = Arc::new(Policy(Mutex::new(json!({"promptSuggestions": true}))));
        let predictor = Arc::new(predictor);
        let mut manager = manager
            .with_daemon_config(setting.clone())
            .with_timeline(crate::storage::timeline::Timeline::memory().unwrap())
            .with_summary_generation(predictor.clone());
        let registration = AgentRegistration {
            labels: labels
                .iter()
                .map(|(label, value)| ((*label).to_owned(), (*value).to_owned()))
                .collect(),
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
            setting,
            predictor,
        }
    }

    /// Run one turn that `input` starts, whose user message the provider reports, and that the
    /// provider ends with `outcome`.
    async fn turn(&mut self, input: &str, outcome: AgentTurnEvent) {
        self.manager.send("agent-1", input).await.unwrap();
        let user = AgentTurnEvent::Timeline(provider_core::protocol::timeline::NativeItem {
            key: format!("user:{input}"),
            turn_id: None,
            timestamp: "2026-12-08T00:00:00.000Z".to_owned(),
            item: json!({"type":"user_message","text":input}),
        });
        self.client.0.lock().unwrap().events.extend([user, outcome]);
        self.manager.poll().await.unwrap();
    }

    fn generating(&self) -> Option<&crate::service::agent_manager::generated_suggestions::Pending> {
        self.manager
            .live
            .get("agent-1")
            .and_then(|agent| agent.suggestion.as_ref())
    }

    /// Let the running generation finish, then let the manager collect it.
    async fn generated(&mut self) {
        while self
            .generating()
            .is_some_and(|pending| !pending.is_finished())
        {
            tokio::task::yield_now().await;
        }
        self.manager.poll().await.unwrap();
    }

    fn suggestion(&self) -> Option<Value> {
        self.registry
            .get("agent-1")
            .unwrap()
            .and_then(|record| record.runtime_info)
            .and_then(|info| info.extra)
            .and_then(|extra| extra.get("promptSuggestion").cloned())
    }
}

#[tokio::test]
async fn a_completed_turn_gets_the_prompt_ait_predicts_when_the_adapter_predicts_none() {
    let mut host = Host::new(
        Predictor::answering(json!({"suggestion":"commit this"})),
        &[],
    )
    .await;
    host.turn(
        "fix the build",
        AgentTurnEvent::Completed(Some(REPLY.to_owned())),
    )
    .await;
    host.generated().await;
    assert_eq!(host.suggestion(), Some(json!("commit this")));

    let request = host.predictor.requests.lock().unwrap()[0].clone();
    assert_eq!(request.kind, SummaryKind::PromptSuggestion);
    assert_eq!(request.cwd, "/tmp/project");
    assert_eq!(
        request.context,
        format!("User's last message:\nfix the build\n\nAgent's final reply:\n{REPLY}")
    );
    assert_eq!(
        request.selection,
        Some(SummarySelection {
            provider: "codex".to_owned(),
            model: Some("gpt-6".to_owned()),
            thinking_option_id: None,
        })
    );

    // The next turn clears it like a prediction the provider made.
    host.manager.send("agent-1", "commit this").await.unwrap();
    assert_eq!(host.suggestion(), None);
    host.manager.close_all().await.unwrap();
}

#[tokio::test]
async fn silence_a_reply_less_turn_and_a_host_that_stopped_showing_suggestions_keep_nothing() {
    let mut host = Host::new(Predictor::answering(json!({"suggestion":null})), &[]).await;
    host.turn(
        "fix the build",
        AgentTurnEvent::Completed(Some(REPLY.to_owned())),
    )
    .await;
    host.generated().await;
    assert_eq!(host.predictor.requests(), 1);
    assert_eq!(host.suggestion(), None);

    // Without a final reply there is nothing to follow up on.
    host.turn("again", AgentTurnEvent::Completed(None)).await;
    assert!(host.generating().is_none());
    host.manager.close_all().await.unwrap();

    let mut host = Host::new(
        Predictor::answering(json!({"suggestion":"commit this"})),
        &[],
    )
    .await;
    host.turn(
        "fix the build",
        AgentTurnEvent::Completed(Some(REPLY.to_owned())),
    )
    .await;
    *host.setting.0.lock().unwrap() = json!({"promptSuggestions": false});
    host.generated().await;
    assert_eq!(host.predictor.requests(), 1);
    assert_eq!(host.suggestion(), None);
    host.manager.close_all().await.unwrap();
}

#[tokio::test]
async fn an_adapter_that_predicts_itself_gets_no_generated_prediction() {
    let mut host = Host::new(
        Predictor::answering(json!({"suggestion":"commit this"})),
        &[],
    )
    .await;
    host.client.0.lock().unwrap().predictor = PromptPredictor::Adapter;
    host.turn(
        "fix the build",
        AgentTurnEvent::Completed(Some(REPLY.to_owned())),
    )
    .await;
    assert!(host.generating().is_none());
    host.manager.close_all().await.unwrap();
    assert_eq!(host.predictor.requests(), 0);
}

#[tokio::test]
async fn the_next_turn_cancels_a_prediction_still_being_generated() {
    let (predictor, cancelled) = Predictor::holding();
    let mut host = Host::new(predictor, &[]).await;
    host.turn(
        "fix the build",
        AgentTurnEvent::Completed(Some(REPLY.to_owned())),
    )
    .await;
    host.predictor.started.notified().await;

    host.manager.send("agent-1", "next").await.unwrap();
    assert!(host.generating().is_none());
    // The held generation ends only when it is cancelled.
    assert!(cancelled.await.is_err());
    host.manager.poll().await.unwrap();
    assert_eq!(host.suggestion(), None);
    host.manager.close_all().await.unwrap();
}

#[tokio::test]
async fn closing_the_session_cancels_a_prediction_still_being_generated() {
    let (predictor, cancelled) = Predictor::holding();
    let mut host = Host::new(predictor, &[]).await;
    host.turn(
        "fix the build",
        AgentTurnEvent::Completed(Some(REPLY.to_owned())),
    )
    .await;
    host.predictor.started.notified().await;
    host.manager.close("agent-1").await.unwrap();
    assert!(cancelled.await.is_err());
    assert_eq!(host.suggestion(), None);
}

/// One turn whose prediction the Host drops.
struct Dropped<'a> {
    labels: &'a [(&'a str, &'a str)],
    showing: bool,
    input: &'a str,
    outcome: AgentTurnEvent,
}

impl Dropped<'_> {
    /// A turn of an Agent a person started, on a Host that shows suggestions, ending in `outcome`.
    fn new(outcome: AgentTurnEvent) -> Self {
        Self {
            labels: &[],
            showing: true,
            input: "hello",
            outcome,
        }
    }
}

#[tokio::test]
async fn a_turn_whose_prediction_the_host_drops_gets_no_generated_one() {
    let occurrence = domain::input_envelope::schedule("schedule-1", "run-1", None, "check");
    let reply = || AgentTurnEvent::Completed(Some(REPLY.to_owned()));
    let cases = [
        Dropped {
            showing: false,
            ..Dropped::new(reply())
        },
        Dropped {
            labels: &[CHILD],
            ..Dropped::new(reply())
        },
        Dropped {
            input: &occurrence,
            ..Dropped::new(reply())
        },
        Dropped::new(AgentTurnEvent::Cancelled),
        Dropped::new(AgentTurnEvent::Failed),
    ];
    for (index, case) in cases.into_iter().enumerate() {
        let mut host = Host::new(
            Predictor::answering(json!({"suggestion":"commit this"})),
            case.labels,
        )
        .await;
        *host.setting.0.lock().unwrap() = json!({"promptSuggestions": case.showing});
        host.turn(case.input, case.outcome).await;
        assert!(host.generating().is_none(), "case {index}");
        host.manager.close_all().await.unwrap();
        assert_eq!(host.predictor.requests(), 0, "case {index}");
        assert_eq!(host.suggestion(), None, "case {index}");
    }
}
