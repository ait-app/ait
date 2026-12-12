use std::collections::BTreeMap;

use domain::agent_runtime::registry::{AgentRuntimeRegistry, AgentRuntimeRegistryError};
use domain::agent_runtime::{AgentRuntimeStatus, PersistedAgentRuntimeRecord};

use super::FileBackedAgentRuntimeRegistry;

fn record(id: &str) -> PersistedAgentRuntimeRecord {
    PersistedAgentRuntimeRecord {
        model_preset: None,
        config_revision: 0,
        id: id.to_owned(),
        provider: "codex".to_owned(),
        cwd: "/tmp/project".to_owned(),
        workspace_id: Some("wks_0123456789abcdef".to_owned()),
        created_at: "2026-09-20T10:00:00.000Z".to_owned(),
        updated_at: "2026-09-20T10:01:00.000Z".to_owned(),
        last_activity_at: None,
        last_user_message_at: None,
        title: None,
        title_origin: None,
        labels: BTreeMap::new(),
        last_status: AgentRuntimeStatus::Closed,
        last_mode_id: None,
        config: None,
        runtime_info: None,
        features: Vec::new(),
        persistence: None,
        last_error: None,
        requires_attention: false,
        attention_reason: None,
        attention_timestamp: None,
        muted_attention: None,
        shared_attention: None,
        internal: false,
        archived_at: None,
        owner: None,
        observation: None,
    }
}

#[test]
fn committed_snapshots_are_shared_across_registry_clones_and_invalidated_after_commit() {
    let temp = tempfile::tempdir().unwrap();
    let registry = FileBackedAgentRuntimeRegistry::new(temp.path().join("agents.json"));
    registry.upsert(&record("agent")).unwrap();
    let before = registry.snapshot().unwrap();
    let other_reader = registry.clone();
    assert!(std::sync::Arc::ptr_eq(
        &before,
        &other_reader.snapshot().unwrap()
    ));
    registry
        .update("agent", &|current| {
            let mut next = current.clone();
            next.requires_attention = true;
            next
        })
        .unwrap();
    let after = other_reader.snapshot().unwrap();
    assert!(!std::sync::Arc::ptr_eq(&before, &after));
    assert!(!before[0].requires_attention);
    assert!(after[0].requires_attention);
    assert!(std::sync::Arc::ptr_eq(
        &after[0],
        &registry.get_shared("agent").unwrap().unwrap()
    ));
    assert!(registry.get_shared("absent").unwrap().is_none());
    assert_eq!(
        registry.get("agent").unwrap().as_ref(),
        Some(after[0].as_ref())
    );
}

#[test]
fn observed_bindings_remain_private_read_only_and_validate_their_parent() {
    use domain::agent_runtime::observation::{ObservationHealth, ObservedAgent, ObservedStatus};
    let temp = tempfile::tempdir().expect("temporary directory");
    let registry = FileBackedAgentRuntimeRegistry::new(temp.path().join("agents.json"));
    let mut child = record("child");
    child
        .labels
        .insert("ait.agent.parent-id".to_owned(), "parent".to_owned());
    child.observation = Some(ObservedAgent {
        revision: 0,
        root_agent_id: "parent".to_owned(),
        root_session_id: "native-root".to_owned(),
        parent_agent_id: "parent".to_owned(),
        native_id: "native-child".to_owned(),
        parent_native_id: "native-root".to_owned(),
        persistence: None,
        ready: false,
        status: ObservedStatus::Running,
        health: ObservationHealth::Stale,
        observed_at: child.updated_at.clone(),
        description: None,
        subtitle: None,
    });
    registry.upsert(&child).expect("pending binding");
    assert_eq!(registry.get("child").expect("read"), Some(child.clone()));
    let mut invalid = child.clone();
    invalid.persistence = Some(domain::agent_runtime::AgentPersistenceHandle {
        provider: "codex".to_owned(),
        session_id: "native-child".to_owned(),
        native_handle: None,
        metadata: None,
    });
    assert_eq!(
        registry.upsert(&invalid),
        Err(AgentRuntimeRegistryError::InvalidRecord)
    );
    invalid = child.clone();
    invalid.labels.clear();
    assert_eq!(
        registry.upsert(&invalid),
        Err(AgentRuntimeRegistryError::InvalidRecord)
    );
    assert_eq!(registry.get("child").expect("read"), Some(child));
}

#[test]
fn persists_updates_and_removals_across_reopen() {
    let temp = tempfile::tempdir().expect("temporary directory should exist");
    let path = temp.path().join("agents.json");
    let registry = FileBackedAgentRuntimeRegistry::new(path.clone());

    registry
        .upsert(&record("agent-1"))
        .expect("insert should persist");
    registry
        .update("agent-1", &|current| {
            let mut next = current.clone();
            next.title = Some("Renamed".to_owned());
            next
        })
        .expect("update should persist");

    let reopened = FileBackedAgentRuntimeRegistry::new(path.clone());
    assert_eq!(
        reopened
            .get("agent-1")
            .expect("read should succeed")
            .expect("record should exist")
            .title
            .as_deref(),
        Some("Renamed")
    );
    assert!(reopened.remove("agent-1").expect("remove should persist"));
    assert!(
        !reopened
            .remove("agent-1")
            .expect("missing remove is idempotent")
    );
    assert!(
        FileBackedAgentRuntimeRegistry::new(path)
            .list()
            .expect("reopen should succeed")
            .is_empty()
    );
}

#[test]
fn rejects_invalid_new_records_and_invalid_existing_files() {
    let temp = tempfile::tempdir().expect("temporary directory should exist");
    let path = temp.path().join("agents.json");
    let registry = FileBackedAgentRuntimeRegistry::new(path.clone());
    let mut invalid = record("");
    invalid.provider = String::new();
    assert_eq!(
        registry.upsert(&invalid),
        Err(AgentRuntimeRegistryError::InvalidRecord)
    );

    std::fs::write(&path, b"not json").expect("fixture should be writable");
    assert_eq!(
        FileBackedAgentRuntimeRegistry::new(path).initialize(),
        Err(AgentRuntimeRegistryError::InvalidFile)
    );
}

#[test]
fn update_cannot_change_agent_identity() {
    let temp = tempfile::tempdir().expect("temporary directory should exist");
    let registry = FileBackedAgentRuntimeRegistry::new(temp.path().join("agents.json"));
    registry
        .upsert(&record("agent-1"))
        .expect("insert should persist");

    assert_eq!(
        registry.update("agent-1", &|current| {
            let mut next = current.clone();
            next.id = "agent-2".to_owned();
            next
        }),
        Err(AgentRuntimeRegistryError::InvalidRecord)
    );
    assert!(
        registry
            .get("agent-1")
            .expect("read should succeed")
            .is_some()
    );
}

#[test]
fn committed_agent_mutations_wake_directory_observers() {
    let temp = tempfile::tempdir().expect("temporary directory should exist");
    let changes = model::changes::Changes::default();
    let mut receiver = changes.subscribe();
    let registry =
        FileBackedAgentRuntimeRegistry::new(temp.path().join("agents.json")).with_changes(changes);

    registry
        .upsert(&record("agent-1"))
        .expect("insert should persist");
    assert!(receiver.has_changed().expect("sender remains available"));
    receiver.borrow_and_update();

    registry
        .update("agent-1", &|current| {
            let mut next = current.clone();
            next.requires_attention = true;
            next
        })
        .expect("update should persist");
    assert!(receiver.has_changed().expect("sender remains available"));
    receiver.borrow_and_update();

    registry.remove("agent-1").expect("remove should persist");
    assert!(receiver.has_changed().expect("sender remains available"));
}

#[test]
fn unchanged_agent_records_do_not_wake_directory_observers() {
    let temp = tempfile::tempdir().expect("temporary directory should exist");
    let changes = model::changes::Changes::default();
    let registry = FileBackedAgentRuntimeRegistry::new(temp.path().join("agents.json"))
        .with_changes(changes.clone());
    let agent = record("agent-1");
    registry.upsert(&agent).expect("insert should persist");
    let receiver = changes.subscribe();

    assert_eq!(
        registry.update("agent-1", &Clone::clone),
        Ok(Some(agent.clone()))
    );
    assert_eq!(
        registry.update_status("agent-1", &Clone::clone),
        Ok(Some(agent.clone()))
    );
    assert_eq!(registry.upsert(&agent), Ok(()));
    assert!(!receiver.has_changed().expect("sender remains available"));
}

#[test]
fn status_updates_wake_observers_before_reaching_disk() {
    let temp = tempfile::tempdir().expect("temporary directory should exist");
    let path = temp.path().join("agents.json");
    let changes = model::changes::Changes::default();
    let mut receiver = changes.subscribe();
    let registry = FileBackedAgentRuntimeRegistry::new(path.clone()).with_changes(changes);
    registry
        .upsert(&record("agent-1"))
        .expect("insert should persist");
    receiver.borrow_and_update();

    let updated = registry
        .update_status("agent-1", &|current| {
            let mut next = current.clone();
            next.last_status = AgentRuntimeStatus::Running;
            next
        })
        .expect("status update should be accepted");

    assert_eq!(
        updated.map(|record| record.last_status),
        Some(AgentRuntimeStatus::Running)
    );
    assert!(receiver.has_changed().expect("sender remains available"));
    let on_disk = FileBackedAgentRuntimeRegistry::new(path.clone());
    assert_eq!(
        on_disk.get("agent-1").expect("read").map(|r| r.last_status),
        Some(AgentRuntimeStatus::Closed)
    );
    registry.flush().expect("flush should persist");
    let flushed = FileBackedAgentRuntimeRegistry::new(path);
    assert_eq!(
        flushed.get("agent-1").expect("read").map(|r| r.last_status),
        Some(AgentRuntimeStatus::Running)
    );
    assert!(
        flushed
            .interrupted_since()
            .expect("read")
            .is_some_and(|since| !since.is_empty()),
        "a flushed but unclosed file reports its change time"
    );
    registry.close().expect("close should persist");
    assert_eq!(
        FileBackedAgentRuntimeRegistry::new(temp.path().join("agents.json"))
            .interrupted_since()
            .expect("read"),
        None
    );
}

#[test]
fn status_updates_reject_invalid_records_and_identity_changes() {
    let temp = tempfile::tempdir().expect("temporary directory should exist");
    let registry = FileBackedAgentRuntimeRegistry::new(temp.path().join("agents.json"));
    registry
        .upsert(&record("agent-1"))
        .expect("insert should persist");

    let renamed = registry.update_status("agent-1", &|current| {
        let mut next = current.clone();
        next.id = "agent-2".to_owned();
        next
    });

    assert_eq!(renamed, Err(AgentRuntimeRegistryError::InvalidRecord));
    assert_eq!(registry.update_status("missing", &Clone::clone), Ok(None));
}

#[test]
fn legacy_labels_are_rewritten_on_load() {
    let temp = tempfile::tempdir().expect("temporary directory");
    let path = temp.path().join("agents.json");
    let mut legacy = record("agent");
    legacy
        .labels
        .insert("paseo.parent-agent-id".to_owned(), "parent".to_owned());
    std::fs::write(&path, serde_json::to_vec(&[legacy]).expect("encode")).expect("write");
    let current = BTreeMap::from([("ait.agent.parent-id".to_owned(), "parent".to_owned())]);

    let registry = FileBackedAgentRuntimeRegistry::new(path.clone());
    registry.initialize().expect("initialize");
    assert_eq!(registry.get("agent").unwrap().unwrap().labels, current);
    drop(registry);

    let document: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&path).expect("read")).expect("decode");
    assert_eq!(
        document["agents"][0]["labels"],
        serde_json::json!({"ait.agent.parent-id": "parent"})
    );
}
