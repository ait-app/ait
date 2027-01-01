use super::*;

#[derive(Debug)]
struct UnavailableClient(String);

#[async_trait::async_trait]
impl AgentClient for UnavailableClient {
    fn provider(&self) -> &'static str {
        "opencode"
    }

    async fn is_available(&self) -> Result<bool, AgentSessionError> {
        Ok(false)
    }

    async fn create_session(
        &self,
        _spec: &AgentSessionSpec,
    ) -> Result<Box<dyn AgentSession>, AgentSessionError> {
        Err(AgentSessionError::Unavailable)
    }

    async fn resume_session(
        &self,
        _handle: &AgentPersistenceHandle,
        _spec: &AgentSessionSpec,
        _purpose: AgentResumePurpose,
    ) -> Result<Box<dyn AgentSession>, AgentSessionError> {
        Err(AgentSessionError::Unavailable)
    }

    async fn diagnostic(&self) -> Result<String, AgentSessionError> {
        Ok(self.0.clone())
    }
}

#[tokio::test]
async fn unavailable_snapshot_exposes_bounded_native_guidance_and_falls_back_for_invalid_text() {
    let guidance = "OpenCode 2.0.20: upgrade to 2.0.25 or newer.";
    for (message, expected) in [
        (guidance.to_owned(), guidance),
        (String::new(), "Provider executable is unavailable"),
        (" \n ".into(), "Provider executable is unavailable"),
        ("invalid\0text".into(), "Provider executable is unavailable"),
        ("x".repeat(4097), "Provider executable is unavailable"),
    ] {
        let entry = discover(&UnavailableClient(message), "/tmp").await;

        assert_eq!(entry.value["status"], "unavailable");
        assert_eq!(entry.value["error"], expected);
        assert_eq!(entry.value["models"], json!([]));
    }
}

/// Available, but its catalog cannot be read; the field is the adapter's explanation.
#[derive(Debug)]
struct UndiscoverableClient(Option<String>);

#[async_trait::async_trait]
impl AgentClient for UndiscoverableClient {
    fn provider(&self) -> &'static str {
        "deepseek-harness"
    }

    async fn is_available(&self) -> Result<bool, AgentSessionError> {
        Ok(true)
    }

    async fn discovery_failure(&self) -> Option<String> {
        self.0.clone()
    }

    async fn create_session(
        &self,
        _spec: &AgentSessionSpec,
    ) -> Result<Box<dyn AgentSession>, AgentSessionError> {
        Err(AgentSessionError::Unavailable)
    }

    async fn resume_session(
        &self,
        _handle: &AgentPersistenceHandle,
        _spec: &AgentSessionSpec,
        _purpose: AgentResumePurpose,
    ) -> Result<Box<dyn AgentSession>, AgentSessionError> {
        Err(AgentSessionError::Unavailable)
    }
}

#[tokio::test]
async fn failed_discovery_exposes_the_adapters_explanation_or_a_generic_message() {
    let guidance = "DeepSeek Harness 0.4.0 is newer than this Ait supports.";
    for (message, expected) in [
        (Some(guidance.to_owned()), guidance),
        (None, "Provider discovery failed"),
        (Some("x".repeat(4097)), "Provider discovery failed"),
    ] {
        let entry = discover(&UndiscoverableClient(message), "/tmp").await;

        assert_eq!(entry.value["status"], "error");
        assert_eq!(entry.value["error"], expected);
    }
}

#[tokio::test]
async fn available_list_exposes_native_unavailability_guidance() {
    let guidance = "OpenCode 2.0.20: upgrade to 2.0.25 or newer.";
    let clients: BTreeMap<String, Arc<dyn AgentClient>> = BTreeMap::from([(
        "opencode".to_owned(),
        Arc::new(UnavailableClient(guidance.to_owned())) as Arc<dyn AgentClient>,
    )]);

    let value = Catalog::default()
        .execute(
            &clients,
            &SessionEvents::default(),
            "provider.available.list.request",
            json!({}),
        )
        .await
        .unwrap();

    assert_eq!(value["providers"][0]["available"], false);
    assert_eq!(value["providers"][0]["error"], guidance);
}

/// Installed, but its own login is missing.
#[derive(Debug)]
struct SignedOutClient;

#[async_trait::async_trait]
impl AgentClient for SignedOutClient {
    fn provider(&self) -> &'static str {
        "antigravity"
    }

    async fn is_available(&self) -> Result<bool, AgentSessionError> {
        Ok(true)
    }

    async fn discover(&self, _cwd: &str) -> Result<Details, AgentSessionError> {
        Err(AgentSessionError::SignInRequired)
    }

    async fn create_session(
        &self,
        _spec: &AgentSessionSpec,
    ) -> Result<Box<dyn AgentSession>, AgentSessionError> {
        Err(AgentSessionError::SignInRequired)
    }

    async fn resume_session(
        &self,
        _handle: &AgentPersistenceHandle,
        _spec: &AgentSessionSpec,
        _purpose: AgentResumePurpose,
    ) -> Result<Box<dyn AgentSession>, AgentSessionError> {
        Err(AgentSessionError::SignInRequired)
    }
}

#[tokio::test]
async fn a_signed_out_provider_asks_for_sign_in_instead_of_a_generic_failure() {
    let entry = discover(&SignedOutClient, "/tmp").await;

    assert_eq!(entry.value["status"], "error");
    assert_eq!(entry.value["error"], SIGN_IN_REQUIRED);
}
