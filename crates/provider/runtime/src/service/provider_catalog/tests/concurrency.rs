use std::sync::atomic::{AtomicUsize, Ordering};

use super::*;

#[derive(Debug)]
struct Gate {
    calls: AtomicUsize,
    entered: Semaphore,
    release: Semaphore,
}

impl Gate {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            calls: AtomicUsize::new(0),
            entered: Semaphore::new(0),
            release: Semaphore::new(0),
        })
    }

    async fn entered(&self, count: u32) {
        tokio::time::timeout(Duration::from_secs(5), self.entered.acquire_many(count))
            .await
            .unwrap()
            .unwrap()
            .forget();
    }
}

#[derive(Debug)]
struct ParallelClient {
    provider: &'static str,
    gate: Arc<Gate>,
}

#[async_trait::async_trait]
impl AgentClient for ParallelClient {
    fn discovery_timeout(&self) -> Duration {
        if self.provider == "opencode" {
            Duration::from_secs(300)
        } else {
            Duration::from_secs(30)
        }
    }

    fn provider(&self) -> &'static str {
        self.provider
    }
    async fn is_available(&self) -> Result<bool, AgentSessionError> {
        Ok(true)
    }
    async fn discover(&self, _cwd: &str) -> Result<Details, AgentSessionError> {
        self.gate.calls.fetch_add(1, Ordering::SeqCst);
        self.gate.entered.add_permits(1);
        self.gate.release.acquire().await.unwrap().forget();
        Ok(Details {
            models: vec![json!({"id":"test","provider":self.provider})],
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

#[tokio::test]
async fn provider_specific_budget_keeps_a_cold_catalog_loading() {
    let root = tempfile::tempdir().unwrap();
    let gate = Gate::new();
    let clients = clients(&[("opencode", gate.clone())]);
    let catalog = Catalog::default();
    let events = SessionEvents::default();
    catalog
        .read(
            &clients,
            &events,
            "provider.snapshot.get.request",
            json!({"cwd":root.path()}),
        )
        .await
        .unwrap();
    gate.entered(1).await;

    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(31)).await;
    let snapshot = catalog
        .read(
            &clients,
            &events,
            "provider.snapshot.get.request",
            json!({"cwd":root.path()}),
        )
        .await
        .unwrap();
    assert_eq!(snapshot["entries"][0]["status"], "loading");
    tokio::time::resume();

    gate.release.add_permits(1);
    let ready = catalog
        .execute(
            &clients,
            &events,
            "provider.models.list.request",
            json!({"provider":"opencode","cwd":root.path()}),
        )
        .await
        .unwrap();
    assert_eq!(ready["models"][0]["provider"], "opencode");
    catalog.close().await;
}

fn clients(probes: &[(&'static str, Arc<Gate>)]) -> BTreeMap<String, Arc<dyn AgentClient>> {
    probes
        .iter()
        .map(|(provider, gate)| {
            (
                provider.to_string(),
                Arc::new(ParallelClient {
                    provider,
                    gate: gate.clone(),
                }) as Arc<dyn AgentClient>,
            )
        })
        .collect()
}

#[tokio::test]
async fn background_snapshot_returns_loading_and_other_provider_commits_while_one_is_blocked() {
    let root = tempfile::tempdir().unwrap();
    let slow = Gate::new();
    let fast = Gate::new();
    fast.release.add_permits(1);
    let clients = clients(&[("codex", slow.clone()), ("claude", fast.clone())]);
    let catalog = Catalog::default();
    let events = SessionEvents::default();
    let first = catalog
        .read(
            &clients,
            &events,
            "provider.snapshot.get.request",
            json!({"cwd":root.path()}),
        )
        .await
        .unwrap();
    assert!(
        first["entries"]
            .as_array()
            .unwrap()
            .iter()
            .all(|entry| entry["status"] == "loading")
    );
    slow.entered(1).await;
    let ready = tokio::time::timeout(
        Duration::from_secs(5),
        catalog.read(
            &clients,
            &events,
            "provider.models.list.request",
            json!({"provider":"claude","cwd":root.path()}),
        ),
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(ready["models"][0]["provider"], "claude");
    let partial = catalog
        .read(
            &clients,
            &events,
            "provider.snapshot.get.request",
            json!({"cwd":root.path()}),
        )
        .await
        .unwrap();
    assert_eq!(partial["refreshing"], json!(["codex"]));
    assert!(partial["revision"].as_u64().unwrap() > first["revision"].as_u64().unwrap());
    assert_eq!(slow.calls.load(Ordering::SeqCst), 1);
    catalog.close().await;
}

#[tokio::test]
async fn repeated_reads_share_a_probe_and_refreshes_coalesce_to_one_followup() {
    let root = tempfile::tempdir().unwrap();
    let gate = Gate::new();
    let clients = clients(&[("codex", gate.clone())]);
    let catalog = Catalog::default();
    let events = SessionEvents::default();
    catalog
        .read(
            &clients,
            &events,
            "provider.snapshot.get.request",
            json!({"cwd":root.path()}),
        )
        .await
        .unwrap();
    gate.entered(1).await;
    for _ in 0..20 {
        catalog
            .read(
                &clients,
                &events,
                "provider.snapshot.get.request",
                json!({"cwd":root.path()}),
            )
            .await
            .unwrap();
        catalog
            .read(
                &clients,
                &events,
                "provider.snapshot.refresh.request",
                json!({"cwd":root.path(),"providers":["codex"]}),
            )
            .await
            .unwrap();
    }
    assert_eq!(gate.calls.load(Ordering::SeqCst), 1);
    gate.release.add_permits(1);
    gate.entered(1).await;
    assert_eq!(gate.calls.load(Ordering::SeqCst), 2);
    gate.release.add_permits(1);
    let ready = catalog
        .execute(
            &clients,
            &events,
            "provider.snapshot.get.request",
            json!({"cwd":root.path()}),
        )
        .await
        .unwrap();
    assert_eq!(ready["refreshing"], json!([]));
    assert_eq!(gate.calls.load(Ordering::SeqCst), 2);
    catalog.close().await;
}

#[tokio::test]
async fn one_provider_has_at_most_four_concurrent_scopes() {
    let roots = (0..5)
        .map(|_| tempfile::tempdir().unwrap())
        .collect::<Vec<_>>();
    let gate = Gate::new();
    let clients = clients(&[("codex", gate.clone())]);
    let catalog = Catalog::default();
    let events = SessionEvents::default();
    for root in &roots {
        catalog
            .read(
                &clients,
                &events,
                "provider.snapshot.get.request",
                json!({"cwd":root.path()}),
            )
            .await
            .unwrap();
    }
    gate.entered(4).await;
    assert_eq!(gate.calls.load(Ordering::SeqCst), 4);
    gate.release.add_permits(5);
    for root in &roots {
        let ready = catalog
            .execute(
                &clients,
                &events,
                "provider.snapshot.get.request",
                json!({"cwd":root.path()}),
            )
            .await
            .unwrap();
        assert_eq!(ready["entries"][0]["status"], "ready");
    }
    assert_eq!(gate.calls.load(Ordering::SeqCst), 5);
    catalog.close().await;
}

#[tokio::test]
async fn new_scope_answers_with_home_entries_while_it_discovers_its_own() {
    let gate = Gate::new();
    gate.release.add_permits(1);
    let clients = clients(&[("codex", gate.clone())]);
    let catalog = Catalog::default();
    let events = SessionEvents::default();
    catalog
        .execute(
            &clients,
            &events,
            "provider.snapshot.get.request",
            json!({}),
        )
        .await
        .unwrap();
    let root = tempfile::tempdir().unwrap();

    let seeded = catalog
        .read(
            &clients,
            &events,
            "provider.snapshot.get.request",
            json!({"cwd":root.path()}),
        )
        .await
        .unwrap();

    assert_eq!(seeded["entries"][0]["status"], "ready");
    assert_eq!(seeded["entries"][0]["models"][0]["provider"], "codex");
    assert_eq!(seeded["refreshing"], json!(["codex"]));
    gate.entered(2).await;
    assert_eq!(gate.calls.load(Ordering::SeqCst), 2);
    gate.release.add_permits(1);
    catalog.close().await;
}

#[tokio::test]
async fn restarted_catalog_answers_with_saved_entries_while_it_rediscovers() {
    let data = tempfile::tempdir().unwrap();
    let path = data.path().join("agents/provider-catalog.json");
    let events = SessionEvents::default();
    let first_gate = Gate::new();
    first_gate.release.add_permits(1);
    let before = Catalog::persistent(path.clone());
    let discovered = before
        .execute(
            &clients(&[("codex", first_gate)]),
            &events,
            "provider.snapshot.get.request",
            json!({}),
        )
        .await
        .unwrap();
    before.close().await;
    let gate = Gate::new();
    let clients = clients(&[("codex", gate.clone())]);
    let restarted = Catalog::persistent(path);

    let unchanged = restarted
        .read(
            &clients,
            &events,
            "provider.snapshot.get.request",
            json!({"ifNoneMatch":discovered["snapshotHash"]}),
        )
        .await
        .unwrap();
    let saved = restarted
        .read(
            &clients,
            &events,
            "provider.snapshot.get.request",
            json!({}),
        )
        .await
        .unwrap();

    assert_eq!(unchanged["notModified"], true);
    assert_eq!(unchanged["refreshing"], json!(["codex"]));
    assert_eq!(saved["entries"][0]["status"], "ready");
    assert_eq!(saved["entries"][0]["models"][0]["provider"], "codex");
    gate.entered(1).await;
    gate.release.add_permits(1);
    restarted.close().await;
}

#[tokio::test]
async fn failed_discovery_keeps_the_saved_entry() {
    let data = tempfile::tempdir().unwrap();
    let path = data.path().join("provider-catalog.json");
    let events = SessionEvents::default();
    for available in [true, false] {
        let catalog = Catalog::persistent(path.clone());
        let clients: BTreeMap<String, Arc<dyn AgentClient>> = BTreeMap::from([(
            "codex".to_owned(),
            Arc::new(Client(available)) as Arc<dyn AgentClient>,
        )]);
        catalog
            .execute(
                &clients,
                &events,
                "provider.snapshot.get.request",
                json!({}),
            )
            .await
            .unwrap();
        catalog.close().await;
    }
    let gate = Gate::new();
    let clients = clients(&[("codex", gate.clone())]);
    let restarted = Catalog::persistent(path);

    let saved = restarted
        .read(
            &clients,
            &events,
            "provider.snapshot.get.request",
            json!({}),
        )
        .await
        .unwrap();

    assert_eq!(saved["entries"][0]["status"], "ready");
    assert_eq!(saved["entries"][0]["models"][0]["id"], "test");
    gate.entered(1).await;
    gate.release.add_permits(1);
    restarted.close().await;
}

#[tokio::test]
async fn a_full_pending_bound_still_answers_snapshots_and_starts_the_rest_later() {
    let root = tempfile::tempdir().unwrap();
    let first = Gate::new();
    let second = Gate::new();
    let clients = clients(&[("claude", first.clone()), ("codex", second.clone())]);
    let catalog = Catalog {
        pending: Arc::new(Semaphore::new(1)),
        ..Catalog::default()
    };
    let events = SessionEvents::default();
    let cwd = json!({"cwd":root.path()});

    let snapshot = catalog
        .read(
            &clients,
            &events,
            "provider.snapshot.get.request",
            cwd.clone(),
        )
        .await
        .unwrap();
    let refreshed = catalog
        .read(
            &clients,
            &events,
            "provider.snapshot.refresh.request",
            json!({"cwd":root.path(),"providers":["codex"]}),
        )
        .await
        .unwrap();
    let single = catalog
        .read(
            &clients,
            &events,
            "provider.models.list.request",
            json!({"provider":"codex","cwd":root.path()}),
        )
        .await;

    assert_eq!(snapshot["refreshing"], json!(["claude"]));
    assert_eq!(refreshed["acknowledged"], true);
    assert!(matches!(single, Err(ErrorCode::CatalogBusy)));
    first.entered(1).await;
    first.release.add_permits(1);
    second.release.add_permits(1);
    // Joining the running discovery needs no new slot; its completion frees the only one.
    catalog
        .execute(
            &clients,
            &events,
            "provider.models.list.request",
            json!({"provider":"claude","cwd":root.path()}),
        )
        .await
        .unwrap();
    let codex = catalog
        .execute(
            &clients,
            &events,
            "provider.models.list.request",
            json!({"provider":"codex","cwd":root.path()}),
        )
        .await
        .unwrap();
    assert_eq!(codex["models"][0]["provider"], "codex");
    catalog.close().await;
}

#[tokio::test]
async fn waiting_behind_other_discoveries_does_not_count_toward_the_timeout() {
    let root = tempfile::tempdir().unwrap();
    let blocking = Gate::new();
    let queued = Gate::new();
    queued.release.add_permits(1);
    let clients = clients(&[("alpha", blocking.clone()), ("beta", queued.clone())]);
    let catalog = Catalog {
        budget: Arc::new(Semaphore::new(1)),
        ..Catalog::default()
    };
    let events = SessionEvents::default();
    catalog
        .read(
            &clients,
            &events,
            "provider.snapshot.get.request",
            json!({"cwd":root.path()}),
        )
        .await
        .unwrap();
    blocking.entered(1).await;

    // The blocked probe outlives its own deadline; the queued one only starts afterwards.
    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(31)).await; // virtual time
    tokio::time::resume();
    let beta = catalog
        .execute(
            &clients,
            &events,
            "provider.models.list.request",
            json!({"provider":"beta","cwd":root.path()}),
        )
        .await
        .unwrap();
    let alpha = catalog
        .read(
            &clients,
            &events,
            "provider.models.list.request",
            json!({"provider":"alpha","cwd":root.path()}),
        )
        .await
        .unwrap();

    assert_eq!(beta["models"][0]["provider"], "beta");
    assert_eq!(beta["error"], Value::Null);
    assert_eq!(alpha["error"], "Provider discovery timed out");
    blocking.release.add_permits(1);
    catalog.close().await;
}

#[tokio::test]
async fn known_availability_waits_for_a_first_discovery_but_not_for_a_refresh() {
    let gate = Gate::new();
    gate.release.add_permits(1);
    let clients = clients(&[("codex", gate.clone())]);
    let catalog = Catalog::default();
    let events = SessionEvents::default();

    let first = catalog
        .read(
            &clients,
            &events,
            "internal.provider.availability",
            json!({}),
        )
        .await
        .unwrap();
    assert_eq!(
        first["providers"],
        json!([{"provider":"codex","available":true,"error":null}])
    );
    gate.entered(1).await;

    catalog
        .cache
        .lock()
        .unwrap()
        .snapshots
        .get_mut(&None)
        .unwrap()
        .entries
        .get_mut("codex")
        .unwrap()
        .fetched = Some(Instant::now().checked_sub(Duration::from_secs(61)).unwrap());
    // The stale entry answers at once; its rediscovery is still held at the gate.
    let known = tokio::time::timeout(
        Duration::from_secs(5),
        catalog.read(
            &clients,
            &events,
            "internal.provider.availability",
            json!({}),
        ),
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(known["providers"], first["providers"]);
    gate.entered(1).await;
    assert_eq!(gate.calls.load(Ordering::SeqCst), 2);

    gate.release.add_permits(1);
    let listed = catalog
        .read(
            &clients,
            &events,
            "provider.available.list.request",
            json!({}),
        )
        .await
        .unwrap();
    assert_eq!(listed["providers"], first["providers"]);
    assert_eq!(gate.calls.load(Ordering::SeqCst), 2);
    catalog.close().await;
}
