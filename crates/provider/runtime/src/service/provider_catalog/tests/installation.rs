use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use super::*;

/// An adapter whose executable can be installed while the daemon runs; `broken` is a
/// directory where it is available but its discovery fails.
#[derive(Debug, Default)]
struct Installable {
    installed: AtomicBool,
    probes: AtomicUsize,
    broken: Option<String>,
}

#[async_trait::async_trait]
impl AgentClient for Installable {
    fn provider(&self) -> &'static str {
        "codex"
    }
    async fn is_available(&self) -> Result<bool, AgentSessionError> {
        self.probes.fetch_add(1, Ordering::SeqCst);
        Ok(self.installed.load(Ordering::SeqCst))
    }
    async fn discover(&self, cwd: &str) -> Result<Details, AgentSessionError> {
        if self.broken.as_deref() == Some(cwd) {
            return Err(AgentSessionError::Unavailable);
        }
        Ok(Details {
            models: vec![json!({"id":"test","provider":"codex"})],
            modes: vec![],
            features: vec![],
        })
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

struct Host {
    client: Arc<Installable>,
    clients: BTreeMap<String, Arc<dyn AgentClient>>,
    catalog: Catalog,
    events: SessionEvents,
}

impl Host {
    fn new(client: Installable) -> Self {
        let client = Arc::new(client);
        Self {
            clients: BTreeMap::from([("codex".to_owned(), client.clone() as Arc<dyn AgentClient>)]),
            client,
            catalog: Catalog::default(),
            events: SessionEvents::default(),
        }
    }

    /// The Provider's status in `cwd` once every discovery already running there has settled.
    async fn status(&self, cwd: Option<&Path>) -> Value {
        self.catalog
            .execute(
                &self.clients,
                &self.events,
                "provider.snapshot.get.request",
                json!({"cwd":cwd}),
            )
            .await
            .unwrap()["entries"][0]["status"]
            .clone()
    }

    async fn refresh(&self, cwd: Option<&Path>) {
        self.catalog
            .execute(
                &self.clients,
                &self.events,
                "provider.snapshot.refresh.request",
                json!({"cwd":cwd,"providers":["codex"]}),
            )
            .await
            .unwrap();
    }
}

#[tokio::test]
async fn a_provider_installed_later_reaches_every_scope_once_one_scope_finds_it() {
    let roots = [tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap()];
    let host = Host::new(Installable::default());
    assert_eq!(host.status(None).await, "unavailable");
    for root in &roots {
        assert_eq!(host.status(Some(root.path())).await, "unavailable");
    }
    host.client.installed.store(true, Ordering::SeqCst);

    host.refresh(None).await;

    for root in &roots {
        assert_eq!(host.status(Some(root.path())).await, "ready");
    }
    // Three first looks, the refresh, and one rediscovery for each other scope.
    assert_eq!(host.client.probes.load(Ordering::SeqCst), 6);
    host.catalog.close().await;
}

#[tokio::test]
async fn a_scope_that_could_not_start_its_rediscovery_starts_it_on_the_next_read() {
    let root = tempfile::tempdir().unwrap();
    let mut host = Host::new(Installable::default());
    // One slot: the refresh still holds it when it finds the Provider.
    host.catalog.pending = Arc::new(Semaphore::new(1));
    assert_eq!(host.status(None).await, "unavailable");
    assert_eq!(host.status(Some(root.path())).await, "unavailable");
    host.client.installed.store(true, Ordering::SeqCst);

    host.refresh(None).await;
    host.catalog.pending.add_permits(1);

    assert_eq!(host.status(Some(root.path())).await, "ready");
    host.catalog.close().await;
}

#[tokio::test]
async fn a_ready_scope_leaves_another_scopes_own_failure_alone() {
    let root = tempfile::tempdir().unwrap();
    let broken = scope::directory(root.path().to_str().unwrap()).unwrap();
    let host = Host::new(Installable {
        installed: AtomicBool::new(true),
        broken: Some(broken),
        ..Installable::default()
    });
    assert_eq!(host.status(None).await, "ready");
    assert_eq!(host.status(Some(root.path())).await, "error");

    host.refresh(None).await;

    assert_eq!(host.status(Some(root.path())).await, "error");
    assert_eq!(host.client.probes.load(Ordering::SeqCst), 3);
    host.catalog.close().await;
}
