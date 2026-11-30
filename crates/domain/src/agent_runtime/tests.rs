use serde_json::json;

use super::{AgentAttentionReason, AgentRuntimeStatus, PersistedAgentRuntimeRecord};

#[test]
fn decodes_paseo_stored_agent_defaults() {
    let record: PersistedAgentRuntimeRecord = serde_json::from_value(json!({
        "id": "agent-1",
        "provider": "codex",
        "cwd": "/tmp/project",
        "createdAt": "2026-09-20T10:00:00.000Z",
        "updatedAt": "2026-09-20T10:01:00.000Z"
    }))
    .expect("Paseo-compatible record should decode");

    assert_eq!(record.last_status, AgentRuntimeStatus::Closed);
    assert!(record.labels.is_empty());
    assert!(!record.requires_attention);
    assert!(!record.internal);
}

#[test]
fn preserves_provider_runtime_fields_on_round_trip() {
    let input = json!({
        "id": "agent-1",
        "provider": "codex",
        "cwd": "/tmp/project",
        "workspaceId": "wks_0123456789abcdef",
        "createdAt": "2026-09-20T10:00:00.000Z",
        "updatedAt": "2026-09-20T10:01:00.000Z",
        "lastStatus": "idle",
        "config": {"model": "gpt-6", "thinkingOptionId": "high"},
        "persistence": {"provider": "codex", "sessionId": "thread-1"},
        "features": [{"type": "toggle", "id": "search", "value": true}],
        "owner": {"kind": "daemon", "executionId": "run-1"}
    });
    let record: PersistedAgentRuntimeRecord =
        serde_json::from_value(input.clone()).expect("record should decode");

    let output = serde_json::to_value(record).expect("record should encode");
    assert_eq!(output["config"]["model"], "gpt-6");
    assert_eq!(output["persistence"]["sessionId"], "thread-1");
    assert_eq!(output["owner"], input["owner"]);
}

#[test]
fn the_mute_mark_silences_only_the_attention_it_names_and_is_stored_only_when_set() {
    let mut record: PersistedAgentRuntimeRecord = serde_json::from_value(json!({
        "id": "agent-1",
        "provider": "codex",
        "cwd": "/tmp/project",
        "createdAt": "2026-09-20T10:00:00.000Z",
        "updatedAt": "2026-09-20T10:01:00.000Z",
        "requiresAttention": true,
        "attentionReason": "finished",
        "attentionTimestamp": "2026-09-20T10:01:00.000Z"
    }))
    .expect("a record written before the mark existed should decode");
    assert!(!record.mutes_attention());
    assert!(
        serde_json::to_value(&record)
            .expect("record should encode")
            .get("mutedAttention")
            .is_none()
    );

    record
        .muted_attention
        .clone_from(&record.attention_timestamp);
    assert!(record.mutes_attention());
    assert_eq!(
        serde_json::to_value(&record).expect("record should encode")["mutedAttention"],
        "2026-09-20T10:01:00.000Z"
    );

    // A later attention, whatever raised it, is not the muted one.
    record.attention_reason = Some(AgentAttentionReason::Permission);
    record.attention_timestamp = Some("2026-09-20T10:05:00.000Z".to_owned());
    assert!(!record.mutes_attention());
    record.attention_timestamp = None;
    assert!(!record.mutes_attention());
}
