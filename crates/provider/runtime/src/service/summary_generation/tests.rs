use std::collections::VecDeque;
use std::sync::Mutex;

use domain::agent_runtime::AgentPersistenceHandle;
use domain::summary::{SummaryKind, SummarySelection};
use serde_json::json;

use super::*;
use crate::service::summary_generation::test_config::Configuration;
use provider_core::ports::agent_session::{AgentResumePurpose, AgentSession, AgentSessionError};

#[derive(Debug)]
struct Client {
    provider: String,
    outputs: Mutex<VecDeque<Result<String, AgentSessionError>>>,
    calls: Arc<Mutex<Vec<(String, String)>>>,
    wait: bool,
}
#[async_trait::async_trait]
impl AgentClient for Client {
    async fn discover(
        &self,
        _: &str,
    ) -> Result<provider_core::protocol::provider::Details, AgentSessionError> {
        Ok(provider_core::protocol::provider::Details::default())
    }

    fn summary_model(&self, _: &[Value]) -> Option<SummarySelection> {
        Some(SummarySelection {
            provider: self.provider.clone(),
            model: Some("small".into()),
            thinking_option_id: None,
        })
    }

    fn provider(&self) -> &str {
        &self.provider
    }
    async fn is_available(&self) -> Result<bool, AgentSessionError> {
        Ok(true)
    }
    async fn create_session(
        &self,
        _: &AgentSessionSpec,
    ) -> Result<Box<dyn AgentSession>, AgentSessionError> {
        panic!("metadata must not create a foreground session")
    }
    async fn resume_session(
        &self,
        _: &AgentPersistenceHandle,
        _: &AgentSessionSpec,
        _: AgentResumePurpose,
    ) -> Result<Box<dyn AgentSession>, AgentSessionError> {
        panic!("metadata must not resume a foreground session")
    }
    async fn generate_summary(
        &self,
        spec: &AgentSessionSpec,
        prompt: &str,
        schema: &Value,
    ) -> Result<String, AgentSessionError> {
        assert_eq!(schema["additionalProperties"], false);
        self.calls.lock().unwrap().push((
            spec.config.model.clone().unwrap_or_default(),
            prompt.to_owned(),
        ));
        if self.wait {
            return std::future::pending().await;
        }
        self.outputs
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or(Err(AgentSessionError::Unavailable))
    }
}
fn request(root: &std::path::Path) -> SummaryRequest {
    SummaryRequest {
        kind: SummaryKind::Title,
        cwd: root.to_string_lossy().into_owned(),
        context: "Fix titles".into(),
        selection: Some(SummarySelection {
            provider: "codex".into(),
            model: Some("current".into()),
            thinking_option_id: None,
        }),
    }
}

#[tokio::test]
async fn repairs_invalid_json_then_falls_back_and_reads_live_configuration() {
    let root = tempfile::tempdir().unwrap();
    let config = Arc::new(Configuration::default());
    config
        .patch(
            &json!({"metadataGeneration":{"providers":[{"provider":"codex","model":"preferred"}]}}),
        )
        .unwrap();
    let calls = Arc::new(Mutex::new(Vec::new()));
    let client = Arc::new(Client {
        provider: "codex".into(),
        outputs: Mutex::new(VecDeque::from([
            Ok("invalid".into()),
            Ok("{}".into()),
            Ok("{\"title\":\"\"}".into()),
            Ok("{\"title\":\"Fixed title\"}".into()),
            Ok("{\"title\":\"Next title\"}".into()),
        ])),
        calls: calls.clone(),
        wait: false,
    });
    let service = Generation::new(config.clone(), vec![client]);
    assert_eq!(
        service.generate(request(root.path())).await.unwrap()["title"],
        "Fixed title"
    );
    let recorded = calls.lock().unwrap().clone();
    assert_eq!(
        recorded.iter().map(|c| c.0.as_str()).collect::<Vec<_>>(),
        ["preferred", "preferred", "preferred", "small"]
    );
    assert!(recorded[1].1.contains("previous response was invalid"));
    config
        .patch(
            &json!({"metadataGeneration":{"providers":[{"provider":"codex","model":"patched"}]}}),
        )
        .unwrap();
    service.generate(request(root.path())).await.unwrap();
    assert_eq!(calls.lock().unwrap().last().unwrap().0, "patched");
}

#[tokio::test]
async fn a_prediction_asks_each_candidate_once_and_silence_is_an_answer() {
    let root = tempfile::tempdir().unwrap();
    let config = Arc::new(Configuration::default());
    config
        .patch(
            &json!({"metadataGeneration":{"providers":[{"provider":"codex","model":"preferred"}]}}),
        )
        .unwrap();
    let calls = Arc::new(Mutex::new(Vec::new()));
    let client = Arc::new(Client {
        provider: "codex".into(),
        outputs: Mutex::new(VecDeque::from([
            Ok("invalid".into()),
            Ok("{\"suggestion\":null}".into()),
        ])),
        calls: calls.clone(),
        wait: false,
    });
    let service = Generation::new(config, vec![client]);
    let generated = service
        .generate(SummaryRequest {
            kind: SummaryKind::PromptSuggestion,
            ..request(root.path())
        })
        .await;
    assert_eq!(generated, Ok(json!({"suggestion":null})));
    let recorded = calls.lock().unwrap().clone();
    assert_eq!(
        recorded.iter().map(|c| c.0.as_str()).collect::<Vec<_>>(),
        ["preferred", "small"]
    );
    assert!(!recorded[1].1.contains("previous response was invalid"));
}

#[tokio::test]
async fn deadlines_shutdown_and_admission_are_bounded() {
    let root = tempfile::tempdir().unwrap();
    let config = Arc::new(Configuration::default());
    let client = Arc::new(Client {
        provider: "codex".into(),
        outputs: Mutex::new(VecDeque::new()),
        calls: Arc::new(Mutex::new(Vec::new())),
        wait: true,
    });
    let mut service = Generation::new(config, vec![client]);
    service.deadline = Duration::from_millis(40);
    assert_eq!(
        service.generate(request(root.path())).await,
        Err(SummaryError::Unavailable)
    );
    let permit = service.queue.acquire_many(32).await.unwrap();
    assert_eq!(
        service.generate(request(root.path())).await,
        Err(SummaryError::Cancelled)
    );
    drop(permit);
    service.shutdown();
    assert_eq!(
        service.generate(request(root.path())).await,
        Err(SummaryError::Cancelled)
    );
}

#[tokio::test]
async fn every_provider_attempt_is_a_summary_call_with_its_outcome() {
    use crate::ports::usage_ledger::{CallOutcome, CallSource};
    use crate::test_support::usage_ledger::RecordingLedger;

    let root = tempfile::tempdir().unwrap();
    let ledger = Arc::new(RecordingLedger::default());
    let client = Arc::new(Client {
        provider: "codex".into(),
        outputs: Mutex::new(VecDeque::from([
            Ok("invalid".into()),
            Err(AgentSessionError::Failed),
            Ok("{\"title\":\"Fixed title\"}".into()),
        ])),
        calls: Arc::new(Mutex::new(Vec::new())),
        wait: false,
    });
    let config = Arc::new(Configuration::default());
    config
        .patch(
            &json!({"metadataGeneration":{"providers":[{"provider":"codex","model":"preferred"}]}}),
        )
        .unwrap();
    let service = Generation::new(config, vec![client]).with_usage_ledger(ledger.clone());

    service.generate(request(root.path())).await.unwrap();

    let begins = ledger.begins();
    assert_eq!(
        begins
            .iter()
            .map(|call| call.model.as_deref())
            .collect::<Vec<_>>(),
        [Some("preferred"), Some("preferred"), Some("small")]
    );
    for call in &begins {
        assert!(call.call_id.starts_with("summary:"));
        assert_eq!(call.agent_id, "");
        assert_eq!(call.provider, "codex");
        assert_eq!(call.source, CallSource::Summary);
        assert_eq!(call.workspace_id, None);
    }
    assert_ne!(begins[0].call_id, begins[2].call_id);
    let finishes = ledger.finishes();
    assert_eq!(
        finishes
            .iter()
            .map(|finish| (finish.call_id.as_str(), finish.outcome))
            .collect::<Vec<_>>(),
        begins
            .iter()
            .map(|call| call.call_id.as_str())
            .zip([
                CallOutcome::Completed,
                CallOutcome::Failed,
                CallOutcome::Completed
            ])
            .collect::<Vec<_>>()
    );
    assert!(finishes.iter().all(|finish| !finish.token_usage_available));
    assert!(ledger.requests().is_empty());
}

#[tokio::test]
async fn a_summary_call_cut_off_by_the_deadline_is_interrupted() {
    use crate::ports::usage_ledger::CallOutcome;
    use crate::test_support::usage_ledger::RecordingLedger;

    let root = tempfile::tempdir().unwrap();
    let ledger = Arc::new(RecordingLedger::default());
    let client = Arc::new(Client {
        provider: "codex".into(),
        outputs: Mutex::new(VecDeque::new()),
        calls: Arc::new(Mutex::new(Vec::new())),
        wait: true,
    });
    let mut service = Generation::new(Arc::new(Configuration::default()), vec![client])
        .with_usage_ledger(ledger.clone());
    service.deadline = Duration::from_millis(40);

    assert_eq!(
        service.generate(request(root.path())).await,
        Err(SummaryError::Unavailable)
    );

    let begins = ledger.begins();
    let finishes = ledger.finishes();
    assert_eq!(begins.len(), 1);
    assert_eq!(finishes.len(), 1);
    assert_eq!(finishes[0].call_id, begins[0].call_id);
    assert_eq!(finishes[0].outcome, CallOutcome::Interrupted);
}
