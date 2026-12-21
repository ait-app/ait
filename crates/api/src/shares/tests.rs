use std::sync::atomic::{AtomicBool, Ordering};

use model::share::{Accepted, Audience, Rejected, ResourceKind, VisitorGrant};
use serde_json::json;

use super::*;
use crate::Api;
use crate::test_support::{TOKEN, address};

#[derive(Debug, Default)]
struct MemoryStore {
    document: Mutex<Value>,
    fail: AtomicBool,
}

impl OutboxStore for MemoryStore {
    fn load(&self) -> Result<Value, StoreError> {
        Ok(lock(&self.document).clone())
    }

    fn save(&self, document: &[u8]) -> Result<(), StoreError> {
        if self.fail.load(Ordering::SeqCst) {
            return Err(StoreError);
        }
        *lock(&self.document) = serde_json::from_slice(document).map_err(|_| StoreError)?;
        Ok(())
    }
}

fn shares(store: Option<Arc<MemoryStore>>) -> Arc<Shares> {
    let offline = tempfile::tempdir().unwrap();
    let api = Api::new(
        address(),
        "server".into(),
        "instance".into(),
        TOKEN.into(),
        crate::testing::services(offline.path()),
    )
    .unwrap();
    let shares = Shares::new(&api.shared.terminal, &api.shared.provider);
    if let Some(store) = store {
        shares.open(store).unwrap();
    }
    Arc::new(shares)
}

fn set(workspace: &str, group: Uuid, recipients: &[Uuid]) -> SetRequest {
    let audience = if recipients.is_empty() {
        "group"
    } else {
        "members"
    };
    serde_json::from_value(json!({
        "resourceKind": "workspace",
        "resourceKey": workspace,
        "groupId": group,
        "permission": "operate",
        "audience": audience,
        "recipients": recipients,
    }))
    .unwrap()
}

/// The setting ID of the workspace share `workspace` in `group`.
fn setting(shares: &Shares, workspace: &str, group: Uuid) -> Uuid {
    let book = lock(&shares.book);
    let index = book
        .position(ResourceKind::Workspace, workspace, Some(group))
        .unwrap();
    book.settings[index].id
}

fn accepted(shares: &Shares, workspace: &str, group: Uuid, share_id: Uuid) -> Outcome {
    Outcome {
        revision: 1,
        accepted: vec![Accepted {
            share_id,
            resource_kind: ResourceKind::Workspace,
            resource_key: workspace.into(),
            group_id: Some(group),
            setting_id: setting(shares, workspace, group),
            missing_recipients: Vec::new(),
        }],
        rejected: Vec::new(),
        denied: Vec::new(),
        groups: vec![Group {
            group_id: group,
            name: "Team".into(),
            status: "active".into(),
            my_role: "admin".into(),
        }],
    }
}

fn rejected(shares: &Shares, workspace: &str, group: Uuid, code: &str) -> Outcome {
    Outcome {
        revision: 1,
        rejected: vec![Rejected {
            resource_kind: ResourceKind::Workspace,
            resource_key: workspace.into(),
            group_id: Some(group),
            setting_id: setting(shares, workspace, group),
            code: code.into(),
        }],
        ..Outcome::default()
    }
}

fn visitor(share_id: Uuid, group: Uuid, user_id: Uuid) -> Visitor {
    Visitor {
        user_id,
        display_name: None,
        owner_id: None,
        client: None,
        username: None,
        group_id: Some(group),
        share_id,
        resource_kind: ResourceKind::Workspace,
        resource_key: "w".into(),
        permission: model::share::ShareRole::Operate,
    }
}

#[tokio::test]
async fn set_bumps_revision_only_for_published_changes() {
    let shares = shares(None);
    let mut changes = shares.changes();
    let group = Uuid::new_v4();
    let stored = shares.set(set("w", group, &[])).await.unwrap();
    assert_eq!(stored["share"]["state"], "pending");
    let setting_id = stored["share"]["settingId"].clone();
    assert!(setting_id.is_string());
    assert!(stored["share"]["shareId"].is_null());
    assert!(changes.has_changed().unwrap());
    assert_eq!(*changes.borrow_and_update(), 1);
    // Editing keeps the setting ID.
    let edited = shares.set(set("w", group, &[])).await.unwrap();
    assert_eq!(edited["share"]["settingId"], setting_id);
    assert!(!changes.has_changed().unwrap());
    let publication = shares.publication();
    assert_eq!(publication.revision, 1);
    assert_eq!(publication.shares.len(), 1);
    assert_eq!(publication.shares[0].audience, Audience::Group);
    assert_eq!(json!(publication.shares[0].setting_id), setting_id);
}

#[tokio::test]
async fn capacity_is_bounded() {
    let shares = shares(None);
    let group = Uuid::new_v4();
    for index in 0..MAX_SHARES {
        shares
            .set(set(&format!("w{index}"), group, &[]))
            .await
            .unwrap();
    }
    assert_eq!(
        shares.set(set("extra", group, &[])).await,
        Err(ErrorCode::ResourceExhausted)
    );
    shares
        .set(set("w0", group, &[Uuid::new_v4()]))
        .await
        .unwrap();
}

#[tokio::test]
async fn acceptance_is_persisted_and_republished_with_its_setting() {
    let store = Arc::new(MemoryStore::default());
    let shares = shares(Some(store.clone()));
    let group = Uuid::new_v4();
    let share_id = Uuid::new_v4();
    let ((), commit) = shares.mutate(|book| {
        let stored = upsert(book, set("w", group, &[]));
        ((), stored.is_ok())
    });
    shares.finish_detached(commit);
    shares.apply(accepted(&shares, "w", group, share_id));
    let publication = shares.publication();
    assert_eq!(publication.revision, 1);
    let listed = shares.list();
    assert_eq!(listed["shares"][0]["state"], "accepted");
    assert_eq!(listed["shares"][0]["shareId"], json!(share_id));
    assert_eq!(listed["groups"][0]["name"], "Team");
    assert_eq!(shares.groups()["groups"][0]["myRole"], "admin");

    let reopened = self::shares(Some(store.clone()));
    assert_eq!(reopened.publication(), publication);
    assert_eq!(reopened.list(), listed);
    assert_eq!(*reopened.changes().borrow(), 1);
}

#[tokio::test]
async fn malformed_store_is_refused() {
    let offline = tempfile::tempdir().unwrap();
    let store = Arc::new(MemoryStore::default());
    *lock(&store.document) = json!({"shares": "invalid"});
    let api = Api::new(
        address(),
        "server".into(),
        "instance".into(),
        TOKEN.into(),
        crate::testing::services(offline.path()),
    )
    .unwrap();
    let shares = Shares::new(&api.shared.terminal, &api.shared.provider);
    assert_eq!(shares.open(store), Err(StoreError));
}

/// The daemon attaches the store after runtime services already hold the book.
#[tokio::test]
async fn the_daemon_builder_attaches_a_store_once() {
    let offline = tempfile::tempdir().unwrap();
    let store = Arc::new(MemoryStore::default());
    *lock(&store.document) = json!({"revision": 7, "shares": [], "groups": []});
    let api = Api::new(
        address(),
        "server".into(),
        "instance".into(),
        TOKEN.into(),
        crate::testing::services(offline.path()),
    )
    .unwrap()
    .with_browser_origins(Vec::new())
    .unwrap()
    .with_share_store(store.clone())
    .unwrap();
    assert_eq!(api.share_book().publication().revision, 7);
    assert!(matches!(
        api.with_share_store(store),
        Err(crate::ConfigError::ShareStore)
    ));
}

#[tokio::test]
async fn failed_writes_are_reported_and_retried_by_later_changes() {
    let store = Arc::new(MemoryStore::default());
    let shares = shares(Some(store.clone()));
    let group = Uuid::new_v4();
    store.fail.store(true, Ordering::SeqCst);
    assert_eq!(
        shares.set(set("w", group, &[])).await,
        Err(ErrorCode::RegistryIo)
    );
    store.fail.store(false, Ordering::SeqCst);
    shares.set(set("x", group, &[])).await.unwrap();
    assert_eq!(lock(&store.document)["shares"].as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn revoked_shares_stay_as_unpublished_tombstones() {
    let shares = shares(None);
    let group = Uuid::new_v4();
    let share_id = Uuid::new_v4();
    shares.set(set("w", group, &[])).await.unwrap();
    shares.set(set("x", group, &[])).await.unwrap();
    shares.apply(accepted(&shares, "w", group, share_id));
    let revoked_setting = setting(&shares, "w", group);
    let mut changes = shares.changes();
    changes.borrow_and_update();
    shares.apply(rejected(&shares, "w", group, REVOKED));
    assert!(changes.has_changed().unwrap());
    let publication = shares.publication();
    assert_eq!(publication.revision, 3);
    assert_eq!(publication.shares.len(), 1);
    assert_eq!(publication.shares[0].resource_key, "x");
    // The owner still sees why the share stopped, and nobody is admitted through it.
    let listed = shares.list();
    let tombstone = &listed["shares"][0];
    assert_eq!(tombstone["resourceKey"], "w");
    assert_eq!(tombstone["state"], "revoked");
    assert_eq!(tombstone["code"], "revoked");
    assert!(
        shares
            .admit(&visitor(share_id, group, Uuid::new_v4()))
            .is_none()
    );
    // A repeated revocation changes nothing.
    changes.borrow_and_update();
    shares.apply(rejected(&shares, "w", group, REVOKED));
    assert!(!changes.has_changed().unwrap());

    // Sharing again is a new setting the revocation does not cover.
    let again = shares.set(set("w", group, &[])).await.unwrap();
    assert_eq!(again["share"]["state"], "pending");
    assert_ne!(setting(&shares, "w", group), revoked_setting);
    assert_eq!(shares.publication().shares.len(), 2);

    // Removing a tombstone leaves the published list alone.
    shares.apply(rejected(&shares, "w", group, REVOKED));
    let revision = shares.publication().revision;
    let removed = shares
        .remove(ResourceKind::Workspace, "w", Some(group))
        .await
        .unwrap();
    assert_eq!(removed["removed"], true);
    assert_eq!(shares.publication().revision, revision);
    assert_eq!(shares.list()["shares"].as_array().map(Vec::len), Some(1));
}

#[tokio::test]
async fn tombstones_do_not_hold_share_capacity_and_are_bounded() {
    let shares = shares(None);
    let group = Uuid::new_v4();
    for index in 0..MAX_SHARES + 2 {
        let key = format!("w{index}");
        shares.set(set(&key, group, &[])).await.unwrap();
        let mut outcome = rejected(&shares, &key, group, REVOKED);
        outcome.revision = u64::try_from(index).unwrap() + 1;
        shares.apply(outcome);
    }
    assert!(shares.publication().shares.is_empty());
    let listed = shares.list();
    let kept = listed["shares"].as_array().unwrap();
    assert_eq!(kept.len(), MAX_REVOKED);
    // The oldest tombstones went first.
    assert_eq!(kept[0]["resourceKey"], "w2");
}

#[tokio::test]
async fn unlisted_entries_keep_their_state() {
    let shares = shares(None);
    let group = Uuid::new_v4();
    shares.set(set("w", group, &[])).await.unwrap();
    shares.apply(accepted(&shares, "w", group, Uuid::new_v4()));
    shares.apply(Outcome {
        revision: 1,
        ..Outcome::default()
    });
    assert_eq!(shares.list()["shares"][0]["state"], "accepted");
    assert_eq!(shares.list()["groups"], json!([]));
}

#[tokio::test]
async fn guests_end_when_their_share_is_no_longer_accepted() {
    let shares = shares(None);
    let group = Uuid::new_v4();
    let share_id = Uuid::new_v4();
    shares.set(set("w", group, &[])).await.unwrap();
    let guest = visitor(share_id, group, Uuid::new_v4());
    assert!(shares.admit(&guest).is_none());
    shares.apply(accepted(&shares, "w", group, share_id));
    let registration = shares.admit(&guest).unwrap();
    assert!(!registration.cancellation().is_cancelled());
    shares.apply(rejected(&shares, "w", group, "group_inactive"));
    assert!(registration.cancellation().is_cancelled());
    assert!(shares.admit(&guest).is_none());
    assert_eq!(shares.list()["shares"][0]["code"], "group_inactive");
    drop(registration);
    assert_eq!(lock(&shares.book).guests.live(), 0);
}

#[tokio::test]
async fn removing_a_recipient_ends_only_that_visitor() {
    let shares = shares(None);
    let group = Uuid::new_v4();
    let share_id = Uuid::new_v4();
    let (kept, removed) = (Uuid::new_v4(), Uuid::new_v4());
    shares.set(set("w", group, &[kept, removed])).await.unwrap();
    shares.apply(accepted(&shares, "w", group, share_id));
    let keep = shares.admit(&visitor(share_id, group, kept)).unwrap();
    let lose = shares.admit(&visitor(share_id, group, removed)).unwrap();
    assert!(
        shares
            .admit(&visitor(share_id, group, Uuid::new_v4()))
            .is_none()
    );
    shares.set(set("w", group, &[kept])).await.unwrap();
    assert!(lose.cancellation().is_cancelled());
    assert!(!keep.cancellation().is_cancelled());
}

#[tokio::test]
async fn removal_ends_guests_immediately() {
    let shares = shares(None);
    let group = Uuid::new_v4();
    let share_id = Uuid::new_v4();
    shares.set(set("w", group, &[])).await.unwrap();
    shares.apply(accepted(&shares, "w", group, share_id));
    let registration = shares
        .admit(&visitor(share_id, group, Uuid::new_v4()))
        .unwrap();
    assert!(registration.record_terminal("terminal".into()));
    let removed = shares
        .remove(ResourceKind::Workspace, "w", Some(group))
        .await
        .unwrap();
    assert_eq!(removed["removed"], true);
    assert!(registration.cancellation().is_cancelled());
    let publication = shares.publication();
    assert_eq!((publication.revision, publication.shares), (2, Vec::new()));
    assert!(!registration.record_terminal("late".into()));
    let missing = shares
        .remove(ResourceKind::Workspace, "w", Some(group))
        .await
        .unwrap();
    assert_eq!(missing["removed"], false);
    assert_eq!(shares.publication().revision, 2);
}

#[tokio::test]
async fn revocation_cleanup_survives_a_dropped_request() {
    use futures_util::FutureExt;
    let offline = tempfile::tempdir().unwrap();

    let api = Api::new(
        address(),
        "server".into(),
        "instance".into(),
        TOKEN.into(),
        crate::testing::services(offline.path()),
    )
    .unwrap();
    let shares = Arc::new(Shares::new(&api.shared.terminal, &api.shared.provider));
    let group = Uuid::new_v4();
    let share_id = Uuid::new_v4();
    shares.set(set("w", group, &[])).await.unwrap();
    shares.apply(accepted(&shares, "w", group, share_id));
    let registration = shares
        .admit(&visitor(share_id, group, Uuid::new_v4()))
        .unwrap();
    assert!(registration.record_terminal("terminal".into()));
    let tasks = &api.shared.provider.tasks;
    let before = tasks.len();
    // A disconnect drops the request after its first poll, once the grant is already gone.
    assert!(
        shares
            .remove(ResourceKind::Workspace, "w", Some(group))
            .now_or_never()
            .is_none()
    );
    assert!(!shares.grants(registration.grant()));
    assert_eq!(tasks.len(), before + 1);
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        while tasks.len() > before {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    api.begin_shutdown();
    api.wait_closed().await;
}

#[tokio::test]
async fn retired_workspaces_are_forgotten() {
    let shares = shares(None);
    let group = Uuid::new_v4();
    let share_id = Uuid::new_v4();
    shares.set(set("w", group, &[])).await.unwrap();
    shares.set(set("x", group, &[])).await.unwrap();
    shares.apply(accepted(&shares, "w", group, share_id));
    let registration = shares
        .admit(&visitor(share_id, group, Uuid::new_v4()))
        .unwrap();
    shares.forget(ResourceKind::Workspace, &["w".to_owned()]);
    assert!(registration.cancellation().is_cancelled());
    let publication = shares.publication();
    assert_eq!(publication.revision, 3);
    assert_eq!(publication.shares.len(), 1);
    shares.forget(ResourceKind::Project, &["x".to_owned()]);
    shares.forget(ResourceKind::Workspace, &["missing".to_owned()]);
    assert_eq!(shares.publication().revision, 3);
}

#[tokio::test]
async fn shares_are_keyed_by_kind_and_projects_are_forgotten_separately() {
    let shares = shares(None);
    let group = Uuid::new_v4();
    let project: SetRequest = serde_json::from_value(json!({
        "resourceKind": "project",
        "resourceKey": "w",
        "groupId": group,
        "permission": "operate",
        "audience": "group",
    }))
    .unwrap();
    shares.set(set("w", group, &[])).await.unwrap();
    shares.set(project).await.unwrap();
    assert_eq!(shares.publication().shares.len(), 2);
    shares.forget(ResourceKind::Project, &["w".to_owned()]);
    let published = shares.publication().shares;
    assert_eq!(published.len(), 1);
    assert_eq!(published[0].resource_kind, ResourceKind::Workspace);
    let removed = shares
        .remove(ResourceKind::Project, "w", Some(group))
        .await
        .unwrap();
    assert_eq!(
        removed,
        json!({"resourceKind":"project","resourceKey":"w","groupId":group,"removed":false})
    );
}

/// Documents written before shares named groups and resource kinds lose only those entries.
#[tokio::test]
async fn unreadable_stored_entries_are_dropped() {
    let store = Arc::new(MemoryStore::default());
    let group = Uuid::new_v4();
    *lock(&store.document) = json!({
        "revision": 3,
        "shares": [
            {"workspaceKey": "w", "organizationId": group, "permission": "operate",
                "audience": "organization"},
            {"resourceKind": "node", "resourceKey": "", "groupId": group,
                "permission": "operate", "audience": "group", "settingId": Uuid::new_v4()},
            // A setting without an ID could have been revoked; it is not trusted.
            {"resourceKind": "workspace", "resourceKey": "w", "groupId": group,
                "permission": "operate", "audience": "group"},
        ],
        "orgs": [{"organizationId": group, "name": "Old", "status": "active", "myRole": "admin"}],
        "groups": [{"groupId": group, "name": "Team", "status": "active", "myRole": "admin"},
            {"name": "broken"}],
    });
    let shares = shares(Some(store));
    let publication = shares.publication();
    assert_eq!(publication.revision, 3);
    assert_eq!(publication.shares.len(), 1);
    assert_eq!(publication.shares[0].resource_kind, ResourceKind::Node);
    assert_eq!(shares.groups()["groups"][0]["name"], "Team");
    assert_eq!(shares.groups()["groups"].as_array().map(Vec::len), Some(1));
}

#[tokio::test]
async fn late_outcomes_never_touch_a_newer_setting() {
    let shares = shares(None);
    let group = Uuid::new_v4();
    shares.set(set("w", group, &[])).await.unwrap();
    let revoked = rejected(&shares, "w", group, REVOKED);
    let accepted_first = accepted(&shares, "w", group, Uuid::new_v4());
    shares
        .remove(ResourceKind::Workspace, "w", Some(group))
        .await
        .unwrap();
    // The user shares again: a new setting the old outcomes do not name.
    shares.set(set("w", group, &[])).await.unwrap();
    shares.apply(revoked);
    shares.apply(accepted_first);
    let listed = shares.list();
    assert_eq!(listed["shares"].as_array().map(Vec::len), Some(1));
    assert_eq!(listed["shares"][0]["state"], "pending");

    // An outcome for an older publication is ignored.
    let share_id = Uuid::new_v4();
    let mut newer = accepted(&shares, "w", group, share_id);
    newer.revision = 5;
    shares.apply(newer);
    shares.apply(rejected(&shares, "w", group, "not_member"));
    assert_eq!(shares.list()["shares"][0]["state"], "accepted");
}

#[tokio::test]
async fn denied_visitors_lose_access_while_the_share_stays_accepted() {
    let shares = shares(None);
    let group = Uuid::new_v4();
    let share_id = Uuid::new_v4();
    let (kept, removed) = (Uuid::new_v4(), Uuid::new_v4());
    shares.set(set("w", group, &[])).await.unwrap();
    shares.apply(accepted(&shares, "w", group, share_id));
    let keep = shares.admit(&visitor(share_id, group, kept)).unwrap();
    let lose = shares.admit(&visitor(share_id, group, removed)).unwrap();
    assert!(lose.record_terminal("terminal".into()));
    // Both grants are published so the center can report either.
    let mut visitors = shares.publication().visitors;
    visitors.sort();
    let mut expected = vec![
        VisitorGrant {
            share_id,
            user_id: kept,
        },
        VisitorGrant {
            share_id,
            user_id: removed,
        },
    ];
    expected.sort();
    assert_eq!(visitors, expected);
    drop(lose);

    // The visitor is offline; the grant still ends, with what it started.
    let mut outcome = accepted(&shares, "w", group, share_id);
    outcome.denied = vec![VisitorGrant {
        share_id,
        user_id: removed,
    }];
    shares.apply(outcome);
    assert!(!keep.cancellation().is_cancelled());
    assert!(shares.admit(&visitor(share_id, group, removed)).is_none());
    assert_eq!(
        shares.publication().visitors,
        vec![VisitorGrant {
            share_id,
            user_id: kept,
        }]
    );
    assert_eq!(shares.list()["shares"][0]["state"], "accepted");
}

#[tokio::test]
async fn direct_guests_are_scoped_and_removed_without_affecting_group_shares() {
    let shares = shares(None);
    let group = Uuid::new_v4();
    let grouped_share = Uuid::new_v4();
    let direct_share = Uuid::new_v4();
    let user_id = Uuid::new_v4();
    shares.set(set("w", group, &[])).await.unwrap();
    let direct: SetRequest = serde_json::from_value(json!({
        "resourceKind": "workspace", "resourceKey": "w", "permission": "operate",
        "audience": "people"
    }))
    .unwrap();
    shares.set(direct).await.unwrap();
    let publication = shares.publication();
    let entry = publication
        .shares
        .iter()
        .find(|entry| entry.group_id.is_none())
        .expect("direct publication");
    let mut outcome = accepted(&shares, "w", group, grouped_share);
    outcome.accepted.push(Accepted {
        share_id: direct_share,
        resource_kind: ResourceKind::Workspace,
        resource_key: "w".into(),
        group_id: None,
        setting_id: entry.setting_id,
        missing_recipients: Vec::new(),
    });
    let direct_visitor = Visitor {
        group_id: None,
        ..visitor(direct_share, group, user_id)
    };
    assert!(shares.admit(&direct_visitor).is_none());
    shares.apply(outcome.clone());

    let admitted = shares
        .admit(&direct_visitor)
        .expect("direct guest admitted");
    assert!(
        shares
            .admit(&visitor(direct_share, group, user_id))
            .is_none()
    );
    assert!(
        shares
            .admit(&Visitor {
                resource_key: "other".into(),
                ..direct_visitor.clone()
            })
            .is_none()
    );
    let grouped = shares
        .admit(&visitor(grouped_share, group, user_id))
        .expect("group guest admitted");

    outcome.denied.push(VisitorGrant {
        share_id: direct_share,
        user_id,
    });
    shares.apply(outcome);
    assert!(admitted.cancellation().is_cancelled());
    assert!(shares.admit(&direct_visitor).is_none());
    assert!(!grouped.cancellation().is_cancelled());
    shares
        .remove(ResourceKind::Workspace, "w", None)
        .await
        .unwrap();
    assert_eq!(shares.publication().shares.len(), 1);
    assert!(!grouped.cancellation().is_cancelled());
}

#[tokio::test]
async fn recipients_that_are_not_members_are_not_admitted() {
    let shares = shares(None);
    let group = Uuid::new_v4();
    let share_id = Uuid::new_v4();
    let (member, former) = (Uuid::new_v4(), Uuid::new_v4());
    shares
        .set(set("w", group, &[member, former]))
        .await
        .unwrap();
    let registration = shares.admit(&visitor(share_id, group, former));
    assert!(registration.is_none());
    let mut outcome = accepted(&shares, "w", group, share_id);
    outcome.accepted[0].missing_recipients = vec![former];
    shares.apply(outcome);
    assert!(shares.admit(&visitor(share_id, group, member)).is_some());
    assert!(shares.admit(&visitor(share_id, group, former)).is_none());
}

#[test]
fn restored_grants_come_from_guest_labels() {
    let (share, user) = (Uuid::new_v4(), Uuid::new_v4());
    let listed = json!({"entries": [
        {"agent": {"id": "guest", "labels": {
            "ait.guest.share-id": share.to_string(), "ait.guest.user-id": user.to_string()}}},
        {"agent": {"id": "owner", "labels": {}}},
        {"agent": {"id": "partial", "labels": {"ait.guest.share-id": share.to_string()}}},
        {"agent": {"id": "malformed", "labels": {
            "ait.guest.share-id": "not-a-uuid", "ait.guest.user-id": user.to_string()}}},
    ]});
    assert_eq!(
        cleanup::labelled_grants(&listed),
        vec![Grant {
            share_id: share,
            user_id: user
        }]
    );
    assert!(cleanup::labelled_grants(&json!({})).is_empty());
}

/// Grants restored after a restart are published, and a denial ends them like live ones.
#[tokio::test]
async fn restored_grants_are_published_and_denied_like_live_ones() {
    let shares = shares(None);
    let group = Uuid::new_v4();
    let share_id = Uuid::new_v4();
    shares.set(set("w", group, &[])).await.unwrap();
    shares.apply(accepted(&shares, "w", group, share_id));
    let user = Uuid::new_v4();
    let grant = Grant {
        share_id,
        user_id: user,
    };
    {
        let mut book = lock(&shares.book);
        assert!(book.guests.restore(grant, 1));
        // The registry is bounded; known grants are not counted twice.
        assert!(book.guests.restore(grant, 1));
        assert!(!book.guests.restore(
            Grant {
                share_id,
                user_id: Uuid::new_v4()
            },
            1
        ));
    }
    assert_eq!(
        shares.publication().visitors,
        vec![VisitorGrant {
            share_id,
            user_id: user,
        }]
    );
    let mut outcome = accepted(&shares, "w", group, share_id);
    outcome.denied = vec![VisitorGrant {
        share_id,
        user_id: user,
    }];
    shares.apply(outcome);
    assert!(shares.publication().visitors.is_empty());
}

#[test]
fn listed_agent_ids_are_extracted() {
    let listed = json!({"entries":[{"agent":{"id":"a"}},{"agent":{}},{"agent":{"id":"b"}}]});
    assert_eq!(cleanup::agent_ids(&listed), vec!["a", "b"]);
    assert!(cleanup::agent_ids(&json!({})).is_empty());
}

#[tokio::test]
async fn terminal_tracking_keeps_live_owners_and_prunes_only_confirmed_exits() {
    let shares = shares(None);
    let group = Uuid::new_v4();
    let share = Uuid::new_v4();
    shares.set(set("w", group, &[])).await.unwrap();
    shares.apply(accepted(&shares, "w", group, share));
    let registration = shares
        .admit(&visitor(share, group, Uuid::new_v4()))
        .unwrap();
    assert!(registration.record_terminal("long-running".into()));
    for index in 0..256 {
        let id = format!("short-{index}");
        assert!(registration.record_terminal(id.clone()));
        let before = shares.terminal_ids();
        assert!(registration.owns_terminal("long-running"));
        assert!(registration.record_terminal("newer".into()));
        let stale = before
            .into_iter()
            .filter(|candidate| candidate == &id)
            .collect::<Vec<_>>();
        shares.forget_terminals(&stale);
        assert!(registration.owns_terminal("newer"));
        assert!(!registration.owns_terminal(&id));
    }
    assert_eq!(shares.terminal_ids().len(), 2);
    // Recording is idempotent; repeated responses cannot inflate the registry.
    assert!(registration.record_terminal("long-running".into()));
    assert_eq!(shares.terminal_ids().len(), 2);
    assert!(shares.grants(registration.grant()));
    shares
        .remove(ResourceKind::Workspace, "w", Some(group))
        .await
        .unwrap();
    assert!(!shares.grants(registration.grant()));
    assert!(shares.terminal_ids().is_empty());
}

#[tokio::test]
async fn read_marks_survive_reopen_without_changing_the_publication() {
    let store = Arc::new(MemoryStore::default());
    let book = shares(Some(store.clone()));
    let group = Uuid::new_v4();
    let grant = Grant {
        share_id: Uuid::new_v4(),
        user_id: Uuid::new_v4(),
    };
    book.set(set("w", group, &[])).await.unwrap();
    book.apply(accepted(&book, "w", group, grant.share_id));
    let publication = book.publication();
    let marks = vec![(
        "agent".into(),
        reads::Mark {
            generation: "first".into(),
            unread: false,
            at: "now".into(),
        },
    )];
    book.save_marks(grant, marks.clone()).await.unwrap();
    let reopened = shares(Some(store));
    assert_eq!(reopened.publication(), publication);
    assert!(reopened.list().get("reads").is_none());
    assert!(
        !reopened
            .mark(grant.user_id, "agent", "first")
            .unwrap()
            .unread
    );
    assert!(reopened.mark(grant.user_id, "agent", "second").is_none());
    assert!(reopened.mark(Uuid::new_v4(), "agent", "first").is_none());
    reopened
        .remove(ResourceKind::Workspace, "w", Some(group))
        .await
        .unwrap();
    assert_eq!(
        reopened.save_marks(grant, marks).await,
        Err(ErrorCode::Forbidden)
    );
}

#[tokio::test]
async fn local_role_changes_disconnect_without_changing_the_wire_grant() {
    let host = shares(None);
    let group = Uuid::new_v4();
    let guest = visitor(Uuid::new_v4(), group, Uuid::new_v4());
    let mut request = set("w", group, &[]);
    host.set(set("w", group, &[])).await.unwrap();
    host.apply(accepted(&host, "w", group, guest.share_id));
    let old = host.admit(&guest).unwrap();
    request.permission = model::share::ShareRole::Viewer;
    host.set(request).await.unwrap();
    assert!(old.cancellation().is_cancelled());
    assert_eq!(
        host.publication().shares[0].permission,
        model::share::ShareRole::Operate
    );
    assert_eq!(
        host.admit(&guest).unwrap().permission,
        model::share::ShareRole::Viewer
    );
    let stale = Visitor {
        permission: model::share::ShareRole::Collaborator,
        ..guest
    };
    assert_eq!(
        host.admit(&stale).unwrap().permission,
        model::share::ShareRole::Viewer
    );
}

#[tokio::test]
async fn validated_rules_survive_restart_and_cancel_existing_subscriptions() {
    let store = Arc::new(MemoryStore::default());
    let host = shares(Some(store.clone()));
    let group = Uuid::new_v4();
    let guest = visitor(Uuid::new_v4(), group, Uuid::new_v4());
    host.set(set("w", group, &[])).await.unwrap();
    host.apply(accepted(&host, "w", group, guest.share_id));
    let old = host.admit(&guest).unwrap();
    let rule = authz::Rule {
        subject: authz::Subject::Everyone,
        operation: authz::Operation::Terminal,
        when: authz::When::Night,
        allow: false,
        share_id: None,
    };
    host.set_rules(vec![rule.clone()]).await.unwrap();
    assert!(old.cancellation().is_cancelled());
    assert_eq!(
        host.set_rules(vec![rule.clone(); 65]).await,
        Err(ErrorCode::InvalidMessage)
    );
    let restored = shares(Some(store));
    assert_eq!(restored.rules(), json!({"rules":[rule]}));
}

#[tokio::test]
async fn device_lock_survives_legacy_edits_and_requires_an_exact_verified_installation() {
    let store = Arc::new(MemoryStore::default());
    let host = shares(Some(store.clone()));
    let group = Uuid::new_v4();
    let device = Uuid::new_v4();
    let mut guest = visitor(Uuid::new_v4(), group, Uuid::new_v4());
    host.set(set("w", group, &[])).await.unwrap();
    host.apply(accepted(&host, "w", group, guest.share_id));
    let old = host.admit(&guest).unwrap();
    let publication = host.publication();
    let lock = |id: Option<Uuid>| {
        serde_json::from_value(json!({
            "resourceKind":"workspace","resourceKey":"w","groupId":group,
            "permission":"operate","audience":"group","requiredDeviceId":id,
        }))
        .unwrap()
    };
    host.set(lock(Some(device))).await.unwrap();
    assert!(old.cancellation().is_cancelled());
    host.set(set("w", group, &[])).await.unwrap();
    assert_eq!(host.publication(), publication);
    let restored = shares(Some(store));
    assert!(restored.admit(&guest).is_none());
    let client = |node_id| {
        Some(Box::new(model::share::VerifiedClient {
            node_id,
            kind: model::share::ClientKind::Mobile,
            name: "phone".into(),
        }))
    };
    guest.client = client(Uuid::new_v4());
    assert!(restored.admit(&guest).is_none());
    guest.client = client(device);
    let current = restored.admit(&guest).unwrap();
    restored.set(lock(None)).await.unwrap();
    assert!(current.cancellation().is_cancelled());
    guest.client = None;
    assert!(restored.admit(&guest).is_some());
}

#[tokio::test]
async fn host_input_rechecks_role_device_and_write_rules_for_the_original_grant() {
    use model::share::{ClientKind, GuestAuthor, ShareRole};
    use provider::ports::mcp_scope::AgentShares;

    let host = shares(None);
    let group = Uuid::new_v4();
    let user = Uuid::new_v4();
    let device = Uuid::new_v4();
    let share = Uuid::new_v4();
    let mut author: GuestAuthor = serde_json::from_value(json!({
        "shareId":share, "userId":user, "groupId":group, "deviceId":device, "deviceKind":"mobile"
    }))
    .unwrap();
    let mut request: SetRequest = serde_json::from_value(json!({
        "resourceKind":"node", "groupId":group, "permission":"operate",
        "audience":"members", "recipients":[user], "requiredDeviceId":device
    }))
    .unwrap();
    host.set(request.clone()).await.unwrap();
    assert!(!host.allows_host_input(&author));
    host.apply(Outcome {
        revision: 1,
        accepted: vec![Accepted {
            share_id: share,
            resource_kind: ResourceKind::Node,
            resource_key: String::new(),
            group_id: Some(group),
            setting_id: host.publication().shares[0].setting_id,
            missing_recipients: vec![],
        }],
        ..Outcome::default()
    });
    assert!(host.allows_host_input(&author));
    assert!(!host.writable("agent-1", None));
    author.device_id = Some(Uuid::new_v4());
    assert!(!host.allows_host_input(&author));
    author.device_id = Some(device);
    author.grant.user_id = Uuid::new_v4();
    assert!(!host.allows_host_input(&author));
    author.grant.user_id = user;
    host.set_rules(vec![authz::Rule {
        subject: authz::Subject::Kind(ClientKind::Mobile),
        operation: authz::Operation::Write,
        when: authz::When::Always,
        allow: false,
        share_id: Some(share),
    }])
    .await
    .unwrap();
    assert!(!host.allows_host_input(&author));
    host.set_rules(vec![]).await.unwrap();
    assert!(host.allows_host_input(&author));
    request.permission = ShareRole::Collaborator;
    host.set(request).await.unwrap();
    assert!(!host.allows_host_input(&author));
}

#[tokio::test]
async fn single_agent_mcp_tracks_only_accepted_collaborators_and_restores_after_revocation() {
    use model::share::ShareRole;
    use provider::ports::mcp_scope::AgentShares;
    let shares = shares(None);
    let admits = |id: &str, grant| shares.writable(id, Some(grant));
    let group = Uuid::new_v4();
    let user = Uuid::new_v4();
    let id = Uuid::new_v4().to_string();
    let grant = VisitorGrant {
        share_id: Uuid::new_v4(),
        user_id: user,
    };
    let mut request = set(&id, group, &[user]);
    request.resource_kind = ResourceKind::Agent;
    request.permission = ShareRole::Submitter;
    assert_eq!(
        shares.set(request.clone()).await,
        Err(ErrorCode::InvalidMessage)
    );
    request.permission = ShareRole::Collaborator;
    shares.set(request).await.unwrap();
    assert!(!admits(&id, grant));
    let setting_id = shares.publication().shares[0].setting_id;
    shares.apply(Outcome {
        revision: 1,
        accepted: vec![Accepted {
            share_id: grant.share_id,
            resource_kind: ResourceKind::Agent,
            resource_key: id.clone(),
            group_id: Some(group),
            setting_id,
            missing_recipients: vec![],
        }],
        ..Outcome::default()
    });
    assert!(shares.writable(&id, None));
    assert!(admits(&id, grant));
    assert!(!admits("other", grant));
    assert!(!admits(
        &id,
        VisitorGrant {
            user_id: Uuid::new_v4(),
            ..grant
        }
    ));
    assert!(!admits(
        &id,
        VisitorGrant {
            share_id: Uuid::new_v4(),
            ..grant
        }
    ));
    shares
        .remove(ResourceKind::Agent, &id, Some(group))
        .await
        .unwrap();
    assert!(!admits(&id, grant));
    assert!(!shares.writable(&id, None));
}

#[tokio::test]
async fn changing_custom_limits_disconnects_and_restores_only_the_new_limits() {
    use model::share::{AccessLevel, CustomAccess, ShareRole};
    let store = Arc::new(MemoryStore::default());
    let host = shares(Some(store.clone()));
    let group = Uuid::new_v4();
    let guest = visitor(Uuid::new_v4(), group, Uuid::new_v4());
    let set_access = |files| {
        let mut request = set("w", group, &[]);
        request.permission = ShareRole::Custom(CustomAccess {
            files,
            ..CustomAccess::default()
        });
        request
    };
    host.set(set_access(AccessLevel::Edit))
        .await
        .expect("create");
    host.apply(accepted(&host, "w", group, guest.share_id));
    let registration = host.admit(&guest).expect("initial grant");
    host.set(set_access(AccessLevel::View))
        .await
        .expect("restrict");
    assert!(registration.cancellation().is_cancelled());
    assert_eq!(host.publication().shares[0].permission, ShareRole::Operate);
    let restored = shares(Some(store));
    assert_eq!(
        restored.admit(&guest).expect("restore").permission,
        set_access(AccessLevel::View).permission
    );
}
