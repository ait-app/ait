//! Answers to native forms that an adapter folded into one host question per native question.
//!
//! Some ACP servers send one question as two form properties: a choice list and a free-form
//! text. An adapter that shows such a pair as one host question records the property keys on
//! it: `id` names the choice list, or the text of a question without choices, and `otherKey`
//! names the free-form text paired with a choice list. This module converts the answers to
//! those questions back into native form content.

use serde_json::{Map, Value, json};

use super::acp_permissions::Pending;
use provider_core::ports::agent_session::AgentSessionError;

/// Choices of a normalized form property: its items for a multiple choice, else itself.
///
/// # Arguments
///
/// * `property` - Property of the schema retained by [`super::acp_permissions::form`].
///
/// # Returns
/// The value that carries the `enum` and `enumNames` of the property, if it lists choices.
#[must_use]
pub fn choices(property: &Value) -> &Value {
    if property["type"] == "array" {
        &property["items"]
    } else {
        property
    }
}

/// Native value of the choice the host shows as `label`, if the property lists it.
fn native(listed: &Value, label: &str) -> Option<Value> {
    let position = listed["enumNames"]
        .as_array()
        .or_else(|| listed["enum"].as_array())?
        .iter()
        .position(|name| name == label)?;
    listed["enum"].get(position).cloned()
}

/// Add the native content of one answered question to `content`.
fn fill(
    content: &mut Map<String, Value>,
    question: &Value,
    property: &Value,
    answer: &Value,
) -> Result<(), AgentSessionError> {
    let key = question["id"].as_str().ok_or(AgentSessionError::Failed)?;
    let listed = choices(property);
    let texts = match answer {
        Value::String(text) => vec![text.as_str()],
        Value::Array(items) if property["type"] == "array" => items
            .iter()
            .map(|item| item.as_str().ok_or(AgentSessionError::Rejected))
            .collect::<Result<_, _>>()?,
        _ => return Err(AgentSessionError::Rejected),
    };
    let mut selected = Vec::new();
    let mut written = Vec::new();
    for text in texts.into_iter().filter(|text| !text.trim().is_empty()) {
        match native(listed, text) {
            Some(value) => selected.push(value),
            None => written.push(text),
        }
    }
    if listed.get("enum").is_none() {
        if let Some(text) = written.first() {
            content.insert(key.to_owned(), json!(text));
        }
        return Ok(());
    }
    if property["type"] == "array" {
        if !selected.is_empty() {
            content.insert(key.to_owned(), json!(selected));
        }
    } else if let Some(value) = selected.into_iter().next() {
        content.insert(key.to_owned(), value);
    }
    if !written.is_empty() {
        let other = question["otherKey"]
            .as_str()
            .ok_or(AgentSessionError::Rejected)?;
        content.insert(other.to_owned(), json!(written.join(", ")));
    }
    Ok(())
}

/// Convert a host answer to folded questions into native form content.
///
/// # Arguments
///
/// * `pending` - Form whose host questions an adapter replaced with folded ones.
/// * `response` - Host answer; question-UI `answers` are keyed by question header or identity.
///
/// # Returns
/// The answer with native `content` for [`super::acp_permissions::resolve`], or `None` when
/// `response` needs no conversion: a tool permission, a refusal, or an answer that already has
/// `content`.
///
/// # Errors
///
/// Returns `AgentSessionError::Rejected` for an answer to an unknown question, a value of the
/// wrong shape, or free-form text for a question that takes none, and
/// `AgentSessionError::Failed` for a retained request without question identities.
pub fn answer(pending: &Pending, response: &Value) -> Result<Option<Value>, AgentSessionError> {
    let (Some(schema), Some(answers)) = (
        &pending.schema,
        response["updatedInput"]["answers"].as_object(),
    ) else {
        return Ok(None);
    };
    if response["behavior"] != "allow" || response["updatedInput"].get("content").is_some() {
        return Ok(None);
    }
    let questions = pending.request["input"]["questions"]
        .as_array()
        .ok_or(AgentSessionError::Failed)?;
    let mut content = Map::new();
    let mut answered = 0;
    for question in questions {
        let Some(answer) = ["header", "id"]
            .iter()
            .filter_map(|field| question[*field].as_str())
            .find_map(|name| answers.get(name))
        else {
            continue;
        };
        answered += 1;
        let key = question["id"].as_str().ok_or(AgentSessionError::Failed)?;
        fill(&mut content, question, &schema["properties"][key], answer)?;
    }
    // Every submitted answer must belong to a question; a header never equals another identity.
    if answered != answers.len() {
        return Err(AgentSessionError::Rejected);
    }
    Ok(Some(
        json!({"behavior":"allow","updatedInput":{"content":content}}),
    ))
}

#[cfg(test)]
mod tests;
