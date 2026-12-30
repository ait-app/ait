use std::sync::Arc;

use model::outbound::{Frame, Outbound};
use model::{Context, Lifecycle, Limits, Payload, ServerInfo};
use serde_json::json;

use super::*;
use crate::dispatch::State;
use crate::worktrees::protocol::storage::{
    CompactOutcomeEntry, CompactResponse, DoctorOutcomeEntry, DoctorResponse, EntryStatus,
    LayerFsStoreEntry, ScanState, StorageEntry, StorageSnapshot,
};

const GET: &str = "workspace.storage.get.request";
const SCAN: &str = "workspace.storage.scan.request";
const COMPACT: &str = "workspace.storage.compact.request";
const DOCTOR: &str = "workspace.storage.doctor.request";

fn state(root: &std::path::Path) -> State {
    let runtime = Arc::new(Runtime::new(ServerInfo {
        server_id: "test".to_owned(),
        version: None,
        instance_id: "instance".to_owned(),
        listen: "127.0.0.1:0".to_owned(),
        lifecycle: Lifecycle::Ready,
        protocol: model::VERSION,
        capabilities: Vec::new(),
        implemented_capabilities: Vec::new(),
        features: Vec::new(),
        limits: Limits::default(),
    }));
    crate::test_support::state(root, runtime)
}

/// Route one request through the crate's dispatcher and return its response envelope.
async fn respond(state: &State, method: &str, params: Value) -> Value {
    let (outbound, mut receiver) = Outbound::new();
    let context = Context {
        request: Payload {
            id: "request".to_owned(),
            params,
        },
        runtime: state.runtime.clone(),
        outbound,
        actor: model::share::Actor::Owner,
        available_subscriptions: 0,
    };
    let mut connection = crate::connection::Connection::default();
    crate::dispatch::dispatch(method.into(), context, state, &mut connection)
        .await
        .unwrap();
    let queued = receiver.try_recv().unwrap();
    let Frame::Text(text) = &queued.message else {
        panic!("expected a JSON response");
    };
    serde_json::from_str(text).unwrap()
}

#[tokio::test]
async fn requests_are_routed_to_the_scan_and_reading_it_needs_no_job() {
    let root = tempfile::tempdir().unwrap();
    let state = state(root.path());
    let idle = json!({"state":"idle","startedAt":null,"completedAt":null,"entries":[]});
    let jobs = state.runtime.jobs.clone().acquire_many_owned(3).await;
    assert_eq!(respond(&state, GET, json!({})).await["result"], idle);
    drop(jobs);

    // No Workspace is registered, so the scan is over before the response.
    let scanned = respond(&state, SCAN, json!({})).await;
    assert_eq!(scanned["result"]["state"], "complete");
    assert_eq!(scanned["result"]["entries"], json!([]));
    assert_eq!(respond(&state, GET, json!({})).await, scanned);
    assert_eq!(
        respond(&state, "workspace.storage.clear.request", json!({})).await["code"],
        "method_not_found"
    );

    state.runtime.cancellation.cancel();
    assert_eq!(
        respond(&state, SCAN, json!({})).await["code"],
        "server_draining"
    );
}

#[tokio::test]
async fn only_an_empty_object_is_accepted() {
    let root = tempfile::tempdir().unwrap();
    let state = state(root.path());
    for method in [GET, SCAN] {
        for params in [
            json!(null),
            json!([]),
            json!("scan"),
            json!({"workspaceId":"wks_a"}),
        ] {
            assert_eq!(
                execute(
                    &state.workspace_storage,
                    &state.runtime,
                    &method.into(),
                    params.clone()
                ),
                Err(ErrorCode::InvalidMessage),
                "{method} {params}"
            );
        }
    }
    assert_eq!(
        state.workspace_storage.snapshot(),
        StorageSnapshot::default()
    );
}

#[tokio::test]
async fn an_unreadable_registry_starts_nothing() {
    let root = tempfile::tempdir().unwrap();
    std::fs::write(root.path().join("workspaces.json"), "{").unwrap();
    let state = state(root.path());

    assert_eq!(
        respond(&state, SCAN, json!({})).await["code"],
        "registry_io"
    );
    assert_eq!(
        state.workspace_storage.snapshot(),
        StorageSnapshot::default()
    );
}

#[test]
fn a_snapshot_has_the_contracted_field_names_and_status_strings() {
    let entry =
        |reclaim_path: Option<&str>, status, bytes, truncated, layerfs_store: Option<&str>| {
            StorageEntry {
                workspace_id: "wks_a".to_owned(),
                path: "/worktrees/a".to_owned(),
                reclaim_path: reclaim_path.map(str::to_owned),
                status,
                bytes,
                truncated,
                layerfs_store: layerfs_store.map(str::to_owned),
            }
        };
    let snapshot = StorageSnapshot {
        state: ScanState::Scanning,
        started_at: Some("2026-12-22T10:00:00.000Z".to_owned()),
        completed_at: None,
        entries: vec![
            entry(
                Some("/worktrees/a"),
                EntryStatus::Measured,
                Some(4096),
                true,
                None,
            ),
            entry(Some("/worktrees"), EntryStatus::Pending, None, false, None),
            entry(None, EntryStatus::Missing, None, false, None),
            entry(None, EntryStatus::Failed, None, false, None),
        ],
        layerfs_stores: Vec::new(),
    };
    let expected = |reclaim_path: Option<&str>, status, bytes: Option<u64>, truncated| {
        json!({
            "workspaceId":"wks_a","path":"/worktrees/a","reclaimPath":reclaim_path,
            "status":status,"bytes":bytes,"truncated":truncated
        })
    };

    assert_eq!(
        serde_json::to_value(snapshot).expect("serialize snapshot"),
        json!({
            "state":"scanning",
            "startedAt":"2026-12-22T10:00:00.000Z",
            "completedAt":null,
            "entries":[
                expected(Some("/worktrees/a"), "measured", Some(4096), true),
                expected(Some("/worktrees"), "pending", None, false),
                expected(None, "missing", None, false),
                expected(None, "failed", None, false),
            ]
        })
    );
    assert_eq!(
        serde_json::to_value([ScanState::Idle, ScanState::Complete]).expect("serialize states"),
        json!(["idle", "complete"])
    );
}

#[test]
fn layerfs_snapshot_and_maintenance_responses_match_wire_contract() {
    let layerfs_snapshot = StorageSnapshot {
        state: ScanState::Complete,
        started_at: Some("2026-12-30T10:00:00.000Z".to_owned()),
        completed_at: Some("2026-12-30T10:00:02.000Z".to_owned()),
        entries: vec![StorageEntry {
            workspace_id: "wks_a".to_owned(),
            path: "/worktrees/a".to_owned(),
            reclaim_path: Some("/worktrees/a".to_owned()),
            status: EntryStatus::Measured,
            bytes: Some(8192),
            truncated: false,
            layerfs_store: Some("store-1".to_owned()),
        }],
        layerfs_stores: vec![LayerFsStoreEntry {
            store: "store-1".to_owned(),
            physical_bytes: 2048,
            logical_bytes: 8192,
            stored_bytes: 1024,
            reusable_bytes: 512,
            mounted_workspaces: 2,
            needs_compact: true,
        }],
    };
    assert_eq!(
        serde_json::to_value(layerfs_snapshot).expect("serialize layerfs snapshot"),
        json!({
            "state":"complete",
            "startedAt":"2026-12-30T10:00:00.000Z",
            "completedAt":"2026-12-30T10:00:02.000Z",
            "entries":[{
                "workspaceId":"wks_a","path":"/worktrees/a","reclaimPath":"/worktrees/a",
                "status":"measured","bytes":8192,"truncated":false,"layerfsStore":"store-1"
            }],
            "layerfsStores":[{
                "store":"store-1","physicalBytes":2048,"logicalBytes":8192,
                "storedBytes":1024,"reusableBytes":512,"mountedWorkspaces":2,"needsCompact":true
            }]
        })
    );
    assert_eq!(
        serde_json::to_value(CompactResponse {
            outcomes: vec![CompactOutcomeEntry {
                store: "store-1".to_owned(),
                freed_bytes: 512,
                physical_bytes_before: 2048,
                physical_bytes_after: 1536,
                busy_workspaces: 0,
            }],
            layerfs_stores: Vec::new(),
        })
        .expect("serialize compact"),
        json!({
            "outcomes":[{
                "store":"store-1","freedBytes":512,
                "physicalBytesBefore":2048,"physicalBytesAfter":1536,"busyWorkspaces":0
            }]
        })
    );
    assert_eq!(
        serde_json::to_value(DoctorResponse {
            outcomes: vec![DoctorOutcomeEntry {
                store: "store-1".to_owned(),
                ok: false,
                message: Some("corrupt pack".to_owned()),
            }],
        })
        .expect("serialize doctor"),
        json!({
            "outcomes":[{"store":"store-1","ok":false,"message":"corrupt pack"}]
        })
    );
}

#[tokio::test]
async fn compact_and_doctor_route_validate_and_respect_draining() {
    let root = tempfile::tempdir().expect("tempdir");
    let state = state(root.path());
    // Both run outside the 3 short-job permits, so full short-job permits do not block them.
    let jobs = state.runtime.jobs.clone().acquire_many_owned(3).await;
    assert_eq!(
        respond(&state, COMPACT, json!({})).await["result"],
        json!({"outcomes":[]})
    );
    assert_eq!(
        respond(&state, DOCTOR, json!({"store":"store-1"})).await["result"],
        json!({"outcomes":[]})
    );
    drop(jobs);

    for method in [COMPACT, DOCTOR] {
        for invalid in [
            json!(null),
            json!([]),
            json!({"store": ""}),
            json!({"store": "   "}),
            json!({"unknown": true}),
        ] {
            assert_eq!(
                execute(
                    &state.workspace_storage,
                    &state.runtime,
                    &method.into(),
                    invalid.clone()
                ),
                Err(ErrorCode::InvalidMessage),
                "{method} {invalid}"
            );
        }
    }

    state.runtime.cancellation.cancel();
    assert_eq!(
        respond(&state, COMPACT, json!({})).await["code"],
        "server_draining"
    );
    assert_eq!(
        respond(&state, DOCTOR, json!({})).await["code"],
        "server_draining"
    );
}
