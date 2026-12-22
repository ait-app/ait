use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex};
use std::time::Duration;

use model::methods::Method;
use persistence::storage::registry::{FileBackedProjectRegistry, FileBackedWorkspaceRegistry};
use terminal::ports::{Launch, Observation, Process, Runtime};
use terminal::protocol::{Input, Restore};
use terminal::service::Terminals;

use super::*;

#[derive(Debug, Default)]
struct Gate {
    started: tokio::sync::Notify,
    released: Mutex<bool>,
    wake: Condvar,
    killed: Arc<AtomicBool>,
}

impl Gate {
    fn release(&self) {
        *self.released.lock().unwrap() = true;
        self.wake.notify_all();
    }
}

struct Release(Arc<Gate>);

impl Drop for Release {
    fn drop(&mut self) {
        self.0.release();
    }
}

#[derive(Debug)]
struct MockRuntime(Arc<Gate>);

impl Runtime for MockRuntime {
    fn directory(&self, path: &str) -> Result<String, terminal::Error> {
        std::fs::canonicalize(path)
            .map(|path| path.to_string_lossy().into_owned())
            .map_err(|_| terminal::Error::Invalid)
    }

    fn spawn(&self, _: &Launch) -> Result<Box<dyn Process>, terminal::Error> {
        self.0.started.notify_one();
        let mut released = self.0.released.lock().unwrap();
        while !*released {
            released = self.0.wake.wait(released).unwrap();
        }
        Ok(Box::new(MockProcess(self.0.killed.clone())))
    }
}

#[derive(Debug)]
struct MockProcess(Arc<AtomicBool>);

impl Process for MockProcess {
    fn title(&self) -> Option<String> {
        None
    }
    fn exited(&mut self) -> Result<bool, terminal::Error> {
        Ok(self.0.load(Ordering::SeqCst))
    }
    fn send(&mut self, _: &Input) -> Result<(), terminal::Error> {
        Ok(())
    }
    fn observe(
        &mut self,
        _: Option<u64>,
        _: Option<&Restore>,
    ) -> Result<Observation, terminal::Error> {
        Err(terminal::Error::NotFound)
    }
    fn capture(&self) -> Result<Vec<String>, terminal::Error> {
        Ok(Vec::new())
    }
    fn kill(&mut self) -> Result<(), terminal::Error> {
        self.0.store(true, Ordering::SeqCst);
        Ok(())
    }
}

async fn terminal_guest(gate: Arc<Gate>) -> Guest {
    let mut fixture = Workspaces::new(address());
    let registry = fixture.root.path().join("registry");
    let terminals = Terminals::new(
        Box::new(FileBackedWorkspaceRegistry::new(
            registry.join("workspaces.json"),
        )),
        Box::new(FileBackedProjectRegistry::new(
            registry.join("projects.json"),
        )),
        Box::new(MockRuntime(gate)),
    );
    let state = Arc::get_mut(&mut fixture.api.shared).unwrap();
    state.terminal = Arc::new(terminal::dispatch::State {
        runtime: state.runtime.clone(),
        terminals: crate::shared_service(terminals),
    });
    state.shares = Arc::new(crate::shares::Shares::new(&state.terminal, &state.provider));
    let visitor = fixture.accept_share().await;
    let session = admit_visitor(&fixture.api.shared, &visitor).await.unwrap();
    Guest {
        fixture,
        session,
        visitor,
    }
}

/// Wait until `done` holds, failing after five seconds.
async fn eventually(done: impl Fn() -> bool) {
    tokio::time::timeout(Duration::from_secs(5), async {
        while !done() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn terminal_creation_keeps_tracking_after_the_request_is_dropped() {
    for revoke_during_spawn in [false, true] {
        let gate = Arc::new(Gate::default());
        let release = Release(gate.clone());
        let guest = terminal_guest(gate.clone()).await;
        let state = &guest.fixture.api.shared;
        {
            let creation = private::execute(
                &guest.session,
                state,
                Method::from("terminal.create.request"),
                json!({"cwd": guest.root(), "workspaceId": guest.fixture.shared,
                    "size": {"rows": 24, "cols": 80}}),
                Private::TerminalCreate,
            );
            tokio::pin!(creation);
            tokio::select! {
                result = &mut creation => panic!("spawn should be blocked: {result:?}"),
                () = gate.started.notified() => {}
            }
            // Dropping this response future emulates the single-connection worker exiting.
        }
        if revoke_during_spawn {
            state
                .shares
                .remove(
                    ResourceKind::Workspace,
                    &guest.fixture.shared,
                    Some(guest.fixture.group),
                )
                .await
                .unwrap();
        }
        drop(release);
        // The services' own background tasks share the tracker, so wait for the outcome.
        eventually(|| {
            if revoke_during_spawn {
                gate.killed.load(Ordering::SeqCst)
            } else {
                state.shares.terminal_ids().len() == 1
            }
        })
        .await;
        if !revoke_during_spawn {
            let ids = state.shares.terminal_ids();
            assert_eq!(ids.len(), 1);
            assert!(guest.session.owns_terminal(&ids[0]));
            state
                .shares
                .remove(
                    ResourceKind::Workspace,
                    &guest.fixture.shared,
                    Some(guest.fixture.group),
                )
                .await
                .unwrap();
        }
        assert!(gate.killed.load(Ordering::SeqCst));
        assert!(state.shares.terminal_ids().is_empty());
    }
}

#[tokio::test]
async fn already_revoked_creation_never_starts_a_process() {
    let gate = Arc::new(Gate::default());
    let _release = Release(gate.clone());
    let guest = terminal_guest(gate.clone()).await;
    let state = &guest.fixture.api.shared;
    state
        .shares
        .remove(
            ResourceKind::Workspace,
            &guest.fixture.shared,
            Some(guest.fixture.group),
        )
        .await
        .unwrap();
    assert_eq!(
        private::execute(
            &guest.session,
            state,
            Method::from("terminal.create.request"),
            json!({}),
            Private::TerminalCreate
        )
        .await,
        Err(ErrorCode::Forbidden)
    );
    assert!(!gate.killed.load(Ordering::SeqCst));
}

#[tokio::test]
async fn guest_terminal_reports_the_authenticated_creator_and_rejects_a_second_writer() {
    let gate = Arc::new(Gate::default());
    gate.release();
    let alice = terminal_guest(gate).await;
    let state = &alice.fixture.api.shared;
    let bob = model::share::Visitor {
        user_id: uuid::Uuid::new_v4(),
        ..alice.visitor.clone()
    };
    let created = alice
        .private(
            "terminal.create.request",
            json!({
                "createdBy": {"userId": bob.user_id, "shareId": bob.share_id}
            }),
        )
        .await;
    let id = &created["terminal"]["id"];
    assert!(id.is_string(), "{created}");
    let creator = json!({"userId": alice.visitor.user_id, "shareId": alice.visitor.share_id});
    assert_eq!(created["terminal"]["createdBy"], creator);
    let listed = crate::connection::rpc::execute(
        state,
        Method::from("terminal.list.request"),
        json!({"workspaceId": alice.fixture.shared}),
    )
    .await
    .unwrap();
    assert_eq!(listed["terminals"][0]["createdBy"], creator);
    for (visitor, allowed) in [(&bob, false), (&alice.visitor, true)] {
        let session = admit_visitor(state, visitor).await.unwrap();
        assert_eq!(
            event(&session, "terminal.input", &json!({"terminalId": id})),
            if allowed {
                EventDecision::Forward
            } else {
                EventDecision::Refuse(ErrorCode::Forbidden)
            }
        );
    }
}

#[tokio::test]
async fn restored_guest_terminal_keeps_its_creator_and_is_closed_on_revocation() {
    use model::share::{Accepted, Outcome, ShareBook};
    let gate = Arc::new(Gate::default());
    gate.release();
    let alice = terminal_guest(gate.clone()).await;
    let created = alice.private("terminal.create.request", json!({})).await;
    let id = created["terminal"]["id"].as_str().unwrap();
    let state = &alice.fixture.api.shared;
    let shares = Arc::new(crate::shares::Shares::new(&state.terminal, &state.provider));
    let setting = shares.set(serde_json::from_value(json!({
        "resourceKind":"workspace", "resourceKey": alice.fixture.shared, "permission":"operate",
        "audience":"group","groupId":alice.fixture.group
    })).unwrap()).await.unwrap();
    shares.apply(Outcome {
        revision: 1,
        accepted: vec![Accepted {
            share_id: alice.visitor.share_id,
            resource_kind: ResourceKind::Workspace,
            resource_key: alice.fixture.shared.clone(),
            group_id: alice.visitor.group_id,
            setting_id: serde_json::from_value(setting["share"]["settingId"].clone()).unwrap(),
            missing_recipients: vec![],
        }],
        ..Outcome::default()
    });
    shares.restore_guests().await;
    let registration = shares.admit(&alice.visitor).unwrap();
    assert!(registration.owns_terminal(id));
    shares
        .remove(
            ResourceKind::Workspace,
            &alice.fixture.shared,
            alice.visitor.group_id,
        )
        .await
        .unwrap();
    assert!(gate.killed.load(Ordering::SeqCst));
}
