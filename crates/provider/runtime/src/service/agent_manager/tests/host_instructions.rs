use serde_json::json;

use super::*;
use crate::service::agent_mcp::tests::Policy;

/// Text the Host appends, unique so that any copy outside a launch is found.
const HOST: &str = "host-marker: reply in one line";
/// The Agent's own system prompt.
const OWN: &str = "agent-marker: review only";

/// A manager whose adapter delivers a system prompt, on a Host that appends `HOST`.
struct Host {
    manager: AgentManager,
    registry: MemoryRegistry,
    client: FakeClient,
    policy: Arc<Policy>,
}

impl Host {
    fn new() -> Self {
        let (manager, registry, client) = make_manager();
        client.0.lock().unwrap().system_prompt = SystemPrompt::Delivered;
        let policy = Arc::new(Policy(Mutex::new(json!({"appendSystemPrompt": HOST}))));
        Self {
            manager: manager.with_daemon_config(policy.clone()),
            registry,
            client,
            policy,
        }
    }

    /// Create `agent-1` with `own` as its system prompt.
    async fn create(&mut self, own: Option<&str>, registration: AgentRegistration) {
        self.manager
            .create("agent-1", &with_prompt(own), registration)
            .await
            .unwrap();
    }

    fn append(&self, text: &str) {
        *self.policy.0.lock().unwrap() = json!({"appendSystemPrompt": text});
    }

    async fn complete_turn(&mut self) {
        self.manager.send("agent-1", "next").await.unwrap();
        self.client
            .0
            .lock()
            .unwrap()
            .events
            .push_back(AgentTurnEvent::Completed(Some("done".into())));
        self.manager.poll().await.unwrap();
    }

    /// The system prompts of every launch: sessions created, then sessions resumed.
    fn launched(&self) -> (Vec<Option<String>>, Vec<Option<String>>) {
        let state = self.client.0.lock().unwrap();
        let prompts = |specs: &[AgentSessionSpec]| {
            specs
                .iter()
                .map(|spec| spec.config.system_prompt.clone())
                .collect::<Vec<_>>()
        };
        (prompts(&state.create_specs), prompts(&state.resume_specs))
    }

    /// The system prompt the Agent record holds.
    fn stored(&self) -> Option<String> {
        self.registry
            .get("agent-1")
            .unwrap()
            .expect("record is kept")
            .config
            .and_then(|config| config.system_prompt)
    }

    /// Whether anything the manager keeps for the Agent, durable or live, repeats the text.
    fn kept_outside_the_launch(&self) -> bool {
        [
            serde_json::to_string(&self.registry.list().unwrap()).unwrap(),
            serde_json::to_string(&self.manager.live["agent-1"].record).unwrap(),
        ]
        .iter()
        .any(|kept| kept.contains("host-marker"))
    }
}

fn with_prompt(own: Option<&str>) -> AgentSessionSpec {
    let mut spec = spec();
    spec.config.system_prompt = own.map(str::to_owned);
    spec
}

/// The system prompt of a session launched with the Agent's own prompt and the Host's text.
fn both() -> String {
    appended(HOST)
}

/// The Agent's own prompt followed by `host`.
fn appended(host: &str) -> String {
    format!("{OWN}\n\n{host}")
}

#[tokio::test]
async fn the_hosts_text_follows_the_agents_own_prompt_and_is_never_stored() {
    let mut host = Host::new();
    host.create(Some(OWN), AgentRegistration::default()).await;
    assert_eq!(host.launched().0, [Some(both())]);
    assert_eq!(host.stored().as_deref(), Some(OWN));

    for _ in 0..2 {
        host.complete_turn().await;
    }
    host.manager
        .configure(
            "agent-1",
            &serde_json::from_value(json!({"modelId": "gpt-7"})).unwrap(),
        )
        .await
        .unwrap();
    {
        let state = host.client.0.lock().unwrap();
        // Every configuration the session receives is the one it was launched with.
        let prompts: Vec<_> = state
            .start_configs
            .iter()
            .chain(&state.validate_configs)
            .map(|config| config.system_prompt.clone())
            .collect();
        assert_eq!(prompts, [Some(both()), Some(both()), Some(both())]);
    }
    assert_eq!(host.stored().as_deref(), Some(OWN));
    assert!(!host.kept_outside_the_launch());
    host.manager.close_all().await.unwrap();
}

#[tokio::test]
async fn the_hosts_text_alone_is_the_system_prompt_of_an_agent_without_one() {
    let mut host = Host::new();
    host.create(None, AgentRegistration::default()).await;
    host.complete_turn().await;
    assert_eq!(host.launched().0, [Some(HOST.to_owned())]);
    assert_eq!(
        host.client.0.lock().unwrap().start_configs[0]
            .system_prompt
            .as_deref(),
        Some(HOST)
    );
    assert_eq!(host.stored(), None);
    assert!(!host.kept_outside_the_launch());
    host.manager.close_all().await.unwrap();
}

#[tokio::test]
async fn every_relaunch_appends_the_text_once_and_follows_the_setting() {
    let mut host = Host::new();
    host.create(Some(OWN), AgentRegistration::default()).await;
    for _ in 0..2 {
        host.manager.close("agent-1").await.unwrap();
        host.manager.resume("agent-1").await.unwrap();
    }
    // A session keeps the text it was launched with; the next launch reads the setting again.
    host.append("host-marker: changed");
    host.complete_turn().await;
    assert_eq!(
        host.client.0.lock().unwrap().start_configs[0].system_prompt,
        Some(both())
    );
    host.manager
        .restore("agent-1", &crate::protocol::resume::Overrides::default())
        .await
        .unwrap();
    host.manager.close("agent-1").await.unwrap();
    host.manager.resume("agent-1").await.unwrap();
    host.append("");
    host.manager.close("agent-1").await.unwrap();
    host.manager.resume("agent-1").await.unwrap();

    let changed = Some(appended("host-marker: changed"));
    assert_eq!(
        host.launched(),
        (
            vec![Some(both())],
            vec![Some(both()), Some(both()), changed, Some(OWN.to_owned())]
        )
    );
    assert_eq!(host.stored().as_deref(), Some(OWN));
    assert!(!host.kept_outside_the_launch());
    host.manager.close_all().await.unwrap();
}

#[tokio::test]
async fn an_imported_session_takes_the_text_without_storing_it() {
    let mut host = Host::new();
    host.manager.restore_new(stored_record()).await.unwrap();
    assert_eq!(host.launched().1, [Some(HOST.to_owned())]);
    assert_eq!(host.stored(), None);
    assert!(!host.kept_outside_the_launch());
    host.manager.close_all().await.unwrap();
}

#[tokio::test]
async fn an_adapter_without_a_system_prompt_is_launched_without_the_text() {
    let mut host = Host::new();
    host.client.0.lock().unwrap().system_prompt = SystemPrompt::Refused;
    host.create(None, AgentRegistration::default()).await;
    host.complete_turn().await;
    assert_eq!(host.launched().0, [None]);
    assert_eq!(
        host.client.0.lock().unwrap().start_configs[0].system_prompt,
        None
    );
    host.manager.close_all().await.unwrap();
}

#[tokio::test]
async fn a_hidden_agent_and_a_history_read_keep_their_own_prompt() {
    let mut host = Host::new();
    let hidden = AgentRegistration {
        internal: true,
        ..AgentRegistration::default()
    };
    host.create(Some(OWN), hidden).await;
    host.complete_turn().await;
    assert_eq!(host.launched().0, [Some(OWN.to_owned())]);
    host.manager.close_all().await.unwrap();

    // An archived Agent is resumed to read its history, which runs no turn.
    let mut host = Host::new();
    host.create(Some(OWN), AgentRegistration::default()).await;
    host.manager.close("agent-1").await.unwrap();
    host.registry
        .update("agent-1", &|record| {
            let mut next = record.clone();
            next.archived_at = Some("2026-12-01T00:00:00.000Z".to_owned());
            next
        })
        .unwrap();
    host.manager.resume("agent-1").await.unwrap();
    assert_eq!(
        host.launched(),
        (vec![Some(both())], vec![Some(OWN.to_owned())])
    );
    host.manager.close_all().await.unwrap();
}
