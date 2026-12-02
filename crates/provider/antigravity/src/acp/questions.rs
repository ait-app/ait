//! Native `ask_question` forms shown as one host question per native question.
//!
//! AGY asks its questions through `elicitation/create` when the client supports forms, and as
//! chat text otherwise. Question `n` of a form is the property `q<n>`, a choice list (`oneOf`
//! for one answer, an array of `anyOf` items for several), followed by `q<n>_other`, its
//! free-form answer; a question without choices is `q<n>_other` alone, titled with the
//! question. The shared form projection lists properties by key, so every question would show
//! twice, under its property key and in key order. This module folds each pair into one
//! question in the native order and answers both properties from it.

use serde_json::{Map, Value, json};

use provider_core::ports::agent_session::AgentSessionError;
use provider_native::{
    acp_permissions::{self, Pending},
    acp_questions::{self, choices},
};

/// Property keys of one native question: the one that identifies it, and the free-form text
/// paired with its choice list.
type Fields = (String, Option<String>);

/// Native questions of a form in order, or `None` for a form `ask_question` does not send.
///
/// Such a form keeps the shared projection, whose answers are coerced to the property type.
fn layout(properties: &Map<String, Value>) -> Option<Vec<Fields>> {
    let mut questions = Vec::new();
    let mut fields = 0;
    while fields < properties.len() {
        let select = format!("q{}", questions.len() + 1);
        let other = format!("{select}_other");
        let listed = properties
            .get(&select)
            .map(|property| choices(property).get("enum").is_some());
        let written = properties
            .get(&other)
            .map(|property| property["type"] == "string" && property.get("enum").is_none());
        let question = match (listed, written) {
            (Some(true), Some(true)) => (select, Some(other)),
            (Some(true), None) => (select, None),
            (None, Some(true)) => (other, None),
            (None, None) | (Some(false), _) | (_, Some(false)) => return None,
        };
        fields += 1 + usize::from(question.1.is_some());
        questions.push(question);
    }
    Some(questions)
}

/// Host question for the native question at `position`, answered under the keys in `fields`.
fn question(properties: &Map<String, Value>, position: usize, fields: &Fields) -> Value {
    let (key, other) = fields;
    let property = &properties[key];
    let listed = choices(property);
    let options = listed["enumNames"]
        .as_array()
        .or_else(|| listed["enum"].as_array())
        .into_iter()
        .flatten()
        .map(|label| json!({"label":label}))
        .collect::<Vec<_>>();
    let mut question = json!({
        "id":key,
        // AGY names no question; answers come back under this label.
        "header":format!("Q{}", position + 1),
        "question":property["title"].as_str().unwrap_or(key),
        "allowOther":other.is_some() || options.is_empty(),
        "options":options,
        "multiSelect":property["type"] == "array",
        "allowEmpty":false,
    });
    if property["type"] == "array" {
        question["answerFormat"] = json!("array");
    }
    if let Some(other) = other {
        question["otherKey"] = json!(other);
    }
    question
}

/// Project a native question form into a host question request.
///
/// # Arguments
///
/// * `message` - Native `elicitation/create` callback.
///
/// # Returns
/// The retained callback. A form laid out as `ask_question` sends it has one host question per
/// native question; any other supported form keeps the shared one question per property.
///
/// # Errors
///
/// Returns `AgentSessionError::Failed` for a missing native identity, and
/// `AgentSessionError::Rejected` for another mode or a schema the question UI cannot show.
pub(super) fn capture(message: &Value) -> Result<Pending, AgentSessionError> {
    let mut pending = acp_permissions::form(message, crate::PROVIDER)?;
    let questions = pending
        .schema
        .as_ref()
        .and_then(|schema| schema["properties"].as_object())
        .and_then(|properties| {
            let layout = layout(properties)?;
            Some(
                layout
                    .iter()
                    .enumerate()
                    .map(|(position, fields)| question(properties, position, fields))
                    .collect::<Vec<_>>(),
            )
        });
    if let Some(questions) = questions {
        pending.request["input"]["questions"] = json!(questions);
    }
    Ok(pending)
}

/// Validate a host answer and build its exact native callback reply.
///
/// # Arguments
///
/// * `pending` - Retained tool permission, or form retained by [`capture`].
/// * `response` - Host answer; question-UI `answers` are keyed by question header or identity.
///
/// # Returns
/// The native JSON-RPC reply: a selected option for a permission, or an `accept` or `decline`
/// action for a form, with the answers under their native property keys when accepted.
///
/// # Errors
///
/// Returns `AgentSessionError::Rejected` for an answer the callback does not accept, such as an
/// answer to an unknown question or free-form text for a question that takes none, and
/// `AgentSessionError::Failed` for a retained form without question identities.
pub(super) fn resolve(pending: &Pending, response: &Value) -> Result<Value, AgentSessionError> {
    let folded = pending
        .schema
        .as_ref()
        .and_then(|schema| schema["properties"].as_object())
        .is_some_and(|properties| layout(properties).is_some());
    let native = if folded {
        acp_questions::answer(pending, response)?
    } else {
        None
    };
    acp_permissions::resolve(pending, native.as_ref().unwrap_or(response))
}

#[cfg(test)]
mod tests;
