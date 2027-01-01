use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::Duration;

use model::hub::Scope;
use model::share::{Audience, Publication, ResourceKind, VisitorGrant};
use serde_json::Value;
use tokio::sync::watch;

use super::*;

#[derive(Debug)]
struct FakeCenter {
    state: watch::Sender<LinkState>,
    status: watch::Sender<Option<Outcome>>,
    calls: Mutex<Vec<Value>>,
    results: Mutex<VecDeque<Result<Value, CallError>>>,
}

impl FakeCenter {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            state: watch::channel(LinkState::default()).0,
            status: watch::channel(None).0,
            calls: Mutex::default(),
            results: Mutex::default(),
        })
    }

    fn online(&self, link: Uuid, methods: &[&str]) {
        self.state.send_replace(LinkState {
            scope: Some(Scope {
                center: "https://center.test".to_owned(),
                node_session_id: Uuid::nil(),
            }),
            online: true,
            link: Some(link),
            methods: methods.iter().map(|m| (*m).to_owned()).collect(),
        });
    }

    fn calls(&self) -> Vec<Value> {
        self.calls.lock().expect("calls").clone()
    }
}

#[async_trait::async_trait]
impl Center for FakeCenter {
    fn state(&self) -> watch::Receiver<LinkState> {
        self.state.subscribe()
    }

    async fn call(
        &self,
        _scope: Scope,
        method: &'static str,
        params: Value,
    ) -> Result<Value, CallError> {
        assert_eq!(method, PUBLISH_METHOD);
        self.calls.lock().expect("calls").push(params);
        self.results
            .lock()
            .expect("results")
            .pop_front()
            .unwrap_or_else(|| Ok(json!({"revision":1,"accepted":[],"rejected":[],"groups":[]})))
    }

    fn share_status(&self) -> watch::Receiver<Option<Outcome>> {
        self.status.subscribe()
    }
}

#[derive(Debug)]
struct FakeBook {
    entries: Mutex<Vec<Published>>,
    changes: watch::Sender<u64>,
    applied: Mutex<Vec<Outcome>>,
}

impl FakeBook {
    fn new(entries: Vec<Published>) -> Arc<Self> {
        Arc::new(Self {
            entries: Mutex::new(entries),
            changes: watch::channel(0).0,
            applied: Mutex::default(),
        })
    }

    fn set(&self, entries: Vec<Published>) {
        *self.entries.lock().expect("entries") = entries;
        self.changes.send_modify(|revision| *revision += 1);
    }

    fn applied(&self) -> Vec<Outcome> {
        self.applied.lock().expect("applied").clone()
    }
}

impl ShareBook for FakeBook {
    fn publication(&self) -> Publication {
        Publication {
            revision: *self.changes.borrow(),
            shares: self.entries.lock().expect("entries").clone(),
            visitors: vec![VisitorGrant {
                share_id: Uuid::nil(),
                user_id: Uuid::max(),
            }],
        }
    }

    fn changes(&self) -> watch::Receiver<u64> {
        self.changes.subscribe()
    }

    fn apply(&self, outcome: Outcome) {
        self.applied.lock().expect("applied").push(outcome);
    }
}

fn entry(key: &str) -> Published {
    Published {
        resource_kind: ResourceKind::Workspace,
        resource_key: key.to_owned(),
        group_id: Some(Uuid::nil()),
        permission: model::share::ShareRole::Operate,
        audience: Audience::Group,
        recipients: Vec::new(),
        display_name: None,
        project_name: None,
        setting_id: Uuid::nil(),
    }
}

async fn attempt(center: &FakeCenter, book: &FakeBook, publisher: &mut Publisher) -> Attempt {
    let state = center.state.borrow().clone();
    publish(center, book, &state, publisher).await
}

#[tokio::test]
async fn publishes_only_to_online_centers_that_support_shares() {
    let center = FakeCenter::new();
    let book = FakeBook::new(vec![entry("ws_1")]);
    let mut publisher = Publisher::default();

    assert_eq!(
        attempt(&center, &book, &mut publisher).await,
        Attempt::Settled
    );
    center.online(Uuid::new_v4(), &["hub.directory.publish"]);
    assert_eq!(
        attempt(&center, &book, &mut publisher).await,
        Attempt::Settled
    );
    assert!(center.calls().is_empty());

    center.online(Uuid::new_v4(), &[PUBLISH_METHOD]);
    assert_eq!(
        attempt(&center, &book, &mut publisher).await,
        Attempt::Settled
    );
    let calls = center.calls();
    assert_eq!(calls.len(), 1);
    assert!(
        calls[0]["revision"]
            .as_u64()
            .is_some_and(|revision| revision > 0)
    );
    assert_eq!(calls[0]["shares"][0]["resourceKind"], "workspace");
    assert_eq!(calls[0]["shares"][0]["resourceKey"], "ws_1");
    assert_eq!(calls[0]["shares"][0]["groupId"], json!(Uuid::nil()));
    assert_eq!(calls[0]["shares"][0]["audience"], "group");
    assert_eq!(calls[0]["shares"][0]["settingId"], json!(Uuid::nil()));
    assert_eq!(
        calls[0]["visitors"],
        json!([{"shareId": Uuid::nil(), "userId": Uuid::max()}])
    );
    assert_eq!(book.applied().len(), 1);
}

#[tokio::test]
async fn fresh_links_republish_the_same_revision_and_changes_get_a_larger_one() {
    let center = FakeCenter::new();
    let book = FakeBook::new(Vec::new());
    let mut publisher = Publisher::default();
    center.online(Uuid::new_v4(), &[PUBLISH_METHOD]);
    attempt(&center, &book, &mut publisher).await;
    // Nothing changed on the same link: no call.
    attempt(&center, &book, &mut publisher).await;
    center.online(Uuid::new_v4(), &[PUBLISH_METHOD]);
    attempt(&center, &book, &mut publisher).await;
    book.set(vec![entry("ws_1")]);
    attempt(&center, &book, &mut publisher).await;

    let revisions: Vec<u64> = center
        .calls()
        .iter()
        .map(|call| call["revision"].as_u64().expect("revision"))
        .collect();
    assert_eq!(revisions.len(), 3);
    assert_eq!(revisions[0], revisions[1]);
    assert!(revisions[2] > revisions[1]);
}

#[tokio::test]
async fn a_legacy_center_gets_group_shares_and_a_fresh_link_retries_direct_shares() {
    let center = FakeCenter::new();
    let grouped = entry("ws_1");
    let direct = Published {
        group_id: None,
        audience: Audience::People,
        setting_id: Uuid::new_v4(),
        ..entry("ws_1")
    };
    let book = FakeBook::new(vec![grouped.clone(), direct.clone()]);
    let mut publisher = Publisher::default();
    center.online(Uuid::new_v4(), &[PUBLISH_METHOD]);
    center
        .results
        .lock()
        .expect("results")
        .push_back(Err(CallError::Rejected("invalid_request".to_owned())));

    assert_eq!(
        attempt(&center, &book, &mut publisher).await,
        Attempt::Retry
    );
    assert_eq!(
        attempt(&center, &book, &mut publisher).await,
        Attempt::Settled
    );
    assert_eq!(
        attempt(&center, &book, &mut publisher).await,
        Attempt::Settled
    );
    let calls = center.calls();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0]["shares"], json!([grouped, direct]));
    assert_eq!(calls[1]["shares"], json!([grouped]));
    let outcomes = book.applied();
    assert_eq!(outcomes[0].rejected[0].setting_id, direct.setting_id);
    assert_eq!(outcomes[0].rejected[0].code, "direct_shares_unsupported");

    center.online(Uuid::new_v4(), &[PUBLISH_METHOD]);
    assert_eq!(
        attempt(&center, &book, &mut publisher).await,
        Attempt::Settled
    );
    assert_eq!(center.calls()[2]["shares"], json!([grouped, direct]));
    assert!(book.applied()[1].rejected.is_empty());
}

#[tokio::test]
async fn conflicts_publish_anew_and_failures_retry() {
    let center = FakeCenter::new();
    let book = FakeBook::new(vec![entry("ws_1")]);
    let mut publisher = Publisher::default();
    center.online(Uuid::new_v4(), &[PUBLISH_METHOD]);
    center.results.lock().expect("results").extend([
        Err(CallError::Rejected("conflict".to_owned())),
        Err(CallError::Capacity),
        Ok(json!({"unexpected":true})),
        Err(CallError::Unavailable),
    ]);

    assert_eq!(
        attempt(&center, &book, &mut publisher).await,
        Attempt::Retry
    );
    assert_eq!(
        attempt(&center, &book, &mut publisher).await,
        Attempt::Retry
    );
    assert_eq!(
        attempt(&center, &book, &mut publisher).await,
        Attempt::Retry
    );
    assert_eq!(
        attempt(&center, &book, &mut publisher).await,
        Attempt::Settled
    );
    assert_eq!(
        attempt(&center, &book, &mut publisher).await,
        Attempt::Settled
    );

    let revisions: Vec<u64> = center
        .calls()
        .iter()
        .map(|call| call["revision"].as_u64().expect("revision"))
        .collect();
    assert!(
        revisions[1] > revisions[0],
        "a conflict must not reuse the revision"
    );
    assert_eq!(book.applied().len(), 1);
}

#[tokio::test]
async fn the_loop_publishes_and_applies_center_initiated_outcomes() {
    let center = FakeCenter::new();
    let book = FakeBook::new(vec![entry("ws_1")]);
    let cancel = CancellationToken::new();
    let task = tokio::spawn(run(center.clone(), book.clone(), cancel.clone()));
    center.online(Uuid::new_v4(), &[PUBLISH_METHOD]);
    wait(|| book.applied().len() == 1).await;

    center.status.send_replace(Some(Outcome {
        revision: 1,
        ..Outcome::default()
    }));
    wait(|| book.applied().len() == 2).await;
    assert_eq!(book.applied()[1].revision, 1);

    book.set(vec![entry("ws_1"), entry("ws_2")]);
    wait(|| center.calls().len() == 2).await;
    assert_eq!(
        center.calls()[1]["shares"].as_array().map(Vec::len),
        Some(2)
    );

    cancel.cancel();
    task.await.expect("loop ends");
}

async fn wait(done: impl Fn() -> bool) {
    tokio::time::timeout(Duration::from_secs(5), async {
        while !done() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("condition in time");
}

#[tokio::test]
async fn only_agent_shares_need_a_new_center() {
    let center = FakeCenter::new();
    let book = FakeBook::new(vec![
        entry("workspace"),
        Published {
            resource_kind: ResourceKind::Project,
            ..entry("project")
        },
        Published {
            resource_kind: ResourceKind::Node,
            ..entry("")
        },
        Published {
            resource_kind: ResourceKind::Agent,
            ..entry("session")
        },
    ]);
    let mut publisher = Publisher::default();
    center.online(Uuid::new_v4(), &[PUBLISH_METHOD]);
    assert_eq!(
        attempt(&center, &book, &mut publisher).await,
        Attempt::Settled
    );
    let calls = center.calls();
    let entries = calls[0]["shares"].as_array().unwrap();
    assert_eq!(entries.len(), 3);
    assert!(
        entries
            .iter()
            .all(|item| item["permission"] == "operate" && item["resourceKind"] != "agent")
    );
    assert_eq!(
        book.applied()[0].rejected[0].code,
        "agent_shares_unsupported"
    );
    center.online(Uuid::new_v4(), &[PUBLISH_METHOD, "agent-shares-v1"]);
    assert_eq!(
        attempt(&center, &book, &mut publisher).await,
        Attempt::Settled
    );
    assert_eq!(center.calls()[1]["shares"][3]["resourceKind"], "agent");
    assert_eq!(center.calls()[1]["shares"][3]["permission"], "operate");
}
