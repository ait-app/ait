use serde_json::json;

use provider_core::{ports::agent_session::AgentTurnEvent, protocol::timeline::NativeItem};

/// Split accepted input into durable rows within the timeline's escaped JSON budget.
/// Preserves text, attachment previews and client identity.
pub(super) fn timeline(
    conversation: &str,
    turn: &str,
    text: &str,
    sources: &[String],
    client_message_id: Option<&str>,
) -> Vec<AgentTurnEvent> {
    let timestamp = chrono::Utc::now().to_rfc3339();
    build_timeline(
        &MessageMeta {
            conversation,
            turn,
            client_message_id,
            timestamp: &timestamp,
        },
        text,
        sources,
    )
}

/// Split one replayed user message into durable rows using its historical `timestamp`.
pub(super) fn replayed(
    conversation: &str,
    turn: &str,
    text: &str,
    sources: &[String],
    timestamp: &str,
) -> Vec<AgentTurnEvent> {
    build_timeline(
        &MessageMeta {
            conversation,
            turn,
            client_message_id: None,
            timestamp,
        },
        text,
        sources,
    )
}

/// Split an admitted mid-turn steer into durable rows using either its native `message_id` or a
/// turn-scoped steer sequence when native echo omits an ID.
pub(super) fn steered(
    conversation: &str,
    turn: &str,
    text: &str,
    sources: &[String],
    client_message_id: Option<&str>,
    message_id: Option<&str>,
    steer_seq: usize,
) -> Vec<AgentTurnEvent> {
    let timestamp = chrono::Utc::now().to_rfc3339();
    let base_key = message_id.filter(|id| !id.is_empty()).map_or_else(
        || format!("native:antigravity:{conversation}:{turn}:steer:{steer_seq}"),
        |msg_id| format!("native:antigravity:{conversation}:user:{msg_id}"),
    );
    build_timeline_with_keys(
        turn,
        client_message_id,
        &timestamp,
        text,
        sources,
        |index| {
            if index == 0 {
                base_key.clone()
            } else {
                format!("{base_key}:part:{index}")
            }
        },
    )
}

struct MessageMeta<'a> {
    conversation: &'a str,
    turn: &'a str,
    client_message_id: Option<&'a str>,
    timestamp: &'a str,
}

fn build_timeline(meta: &MessageMeta<'_>, text: &str, sources: &[String]) -> Vec<AgentTurnEvent> {
    build_timeline_with_keys(
        meta.turn,
        meta.client_message_id,
        meta.timestamp,
        text,
        sources,
        |index| {
            format!(
                "native:antigravity:{}:{}:user:{index}",
                meta.conversation, meta.turn
            )
        },
    )
}

fn build_timeline_with_keys(
    turn: &str,
    client_message_id: Option<&str>,
    timestamp: &str,
    text: &str,
    sources: &[String],
    mut key_for: impl FnMut(usize) -> String,
) -> Vec<AgentTurnEvent> {
    // A control byte can occupy six JSON bytes; leave space for timeline metadata.
    const INPUT_TEXT_BYTES: usize = 96 * 1024;
    let mut remaining = text;
    let mut events = Vec::new();
    loop {
        let end = remaining.floor_char_boundary(INPUT_TEXT_BYTES.min(remaining.len()));
        let key = key_for(events.len());
        let mut item = json!({"type":"user_message","messageId":key,"text":&remaining[..end]});
        if events.is_empty() {
            if let Some(id) = client_message_id {
                item["clientMessageId"] = json!(id);
            }
            if !sources.is_empty() {
                item["imageSources"] = json!(sources);
            }
        }
        events.push(AgentTurnEvent::Timeline(NativeItem {
            key,
            turn_id: Some(turn.to_owned()),
            timestamp: timestamp.to_owned(),
            item,
        }));
        remaining = &remaining[end..];
        if remaining.is_empty() {
            return events;
        }
    }
}
