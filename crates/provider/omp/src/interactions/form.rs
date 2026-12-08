//! OMP 19.1+ `ask` tool: one `form` request carries the whole HTML `<form>` and is answered
//! with `{data}`, the submitted value of every named field. Each field becomes one question
//! of a single card; the card cannot preselect, so preselected options are marked
//! "Recommended" and an unanswered single choice or text keeps OMP's preset value.

mod fields;
mod html;

use std::collections::HashSet;

use serde_json::{Map, Value, json};

use crate::PROVIDER;
use fields::{Choice, Choices, Field, Kind, Text};
use provider_core::ports::agent_session::AgentSessionError;

/// Option description marking an option the form preselected.
const RECOMMENDED: &str = "Recommended";
/// Bound on the values of one answer, as a structured `ask` answer is bounded.
const MAX_VALUES: usize = 128;

/// Map a `form` request to one question card.
///
/// # Arguments
///
/// * `native` - The native `extension_ui_request`.
/// * `id` - Its identity.
///
/// # Returns
///
/// The card, or `None` for a form without named fields, which has nothing to ask.
///
/// # Errors
///
/// Returns `AgentSessionError::Failed` when the request carries no `html` text.
pub(super) fn request(native: &Value, id: &str) -> Result<Option<Value>, AgentSessionError> {
    let fields = keyed(native)?;
    let questions: Vec<Value> = fields
        .iter()
        .map(|(key, field)| question(key, field))
        .collect();
    let title = match fields.as_slice() {
        [] => return Ok(None),
        [(_, field)] => field.question.clone(),
        _ => format!("Answer {} questions", fields.len()),
    };
    Ok(Some(
        json!({"id":id,"provider":PROVIDER,"name":"ask","kind":"question","title":title,
        "input":{"questions":questions},"actions":super::actions(),
        "metadata":{"extensionUiMethod":"form"}}),
    ))
}

/// Build the native reply to an answered form card.
///
/// # Arguments
///
/// * `id` - Native request identity.
/// * `native` - The native `form` request.
/// * `answers` - The host's answers by answer key: option labels or typed text.
///
/// # Returns
///
/// `{data}` with option values in place of labels, an array for a checkbox group or multiple
/// select, and OMP's preset value for an unanswered single choice or text field.
///
/// # Errors
///
/// Returns `AgentSessionError::Rejected` for an unknown answer key, a value that is not text,
/// an unknown option where no typed answer is accepted, a repeated option, several typed
/// answers, or several answers to a single choice or text field.
pub(super) fn answer(
    id: &str,
    native: &Value,
    answers: &Map<String, Value>,
) -> Result<Value, AgentSessionError> {
    let fields = keyed(native).map_err(|_| AgentSessionError::Rejected)?;
    if answers
        .keys()
        .any(|key| !fields.iter().any(|(field, _)| field == key))
    {
        return Err(AgentSessionError::Rejected);
    }
    let mut data = Map::new();
    for (key, field) in &fields {
        let values = values(answers.get(key))?;
        let value = match &field.kind {
            Kind::Choice(choices) => choice_value(choices, &values)?,
            Kind::Text(text) => Some(text_value(text, &values)?),
        };
        if let Some(value) = value {
            data.entry(field.name.clone()).or_insert(value);
        }
    }
    Ok(json!({"type":"extension_ui_response","id":id,"data":data}))
}

/// Fields with unique answer keys: the field name, suffixed `#2`, `#3` … when repeated.
fn keyed(native: &Value) -> Result<Vec<(String, Field)>, AgentSessionError> {
    let html = native["html"].as_str().ok_or(AgentSessionError::Failed)?;
    let mut keys = HashSet::new();
    Ok(fields::read(html)
        .into_iter()
        .map(|field| {
            let mut key = field.name.clone();
            let mut repeat = 1;
            while !keys.insert(key.clone()) {
                repeat += 1;
                key = format!("{}#{repeat}", field.name);
            }
            (key, field)
        })
        .collect())
}

fn question(key: &str, field: &Field) -> Value {
    let mut question = json!({"answerKey":key,"header":fields::humanize(&field.name),
        "question":field.question,"options":[],"multiSelect":false,"allowOther":false,
        "answerFormat":"array"});
    if !field.description.is_empty() {
        question["description"] = json!(field.description.join("\n\n"));
    }
    let allow_empty = match &field.kind {
        Kind::Choice(choices) => {
            question["options"] = json!(
                shown(choices)
                    .into_iter()
                    .map(|(label, choice)| {
                        let mut option = json!({"label":label});
                        if choice.checked {
                            option["description"] = json!(RECOMMENDED);
                        }
                        option
                    })
                    .collect::<Vec<_>>()
            );
            question["multiSelect"] = json!(choices.multi);
            question["allowOther"] = json!(choices.other);
            !field.required || (!choices.multi && choices.default_value().is_some())
        }
        Kind::Text(text) => {
            if text.multiline {
                question["multiline"] = json!(true);
            }
            let placeholder = if text.value.is_empty() {
                &text.placeholder
            } else {
                &text.value
            };
            if !placeholder.is_empty() {
                question["placeholder"] = json!(placeholder);
            }
            !field.required || !text.value.is_empty()
        }
    };
    question["allowEmpty"] = json!(allow_empty);
    question
}

/// Enabled options with unique labels: a repeated label shows its value in parentheses.
fn shown(choices: &Choices) -> Vec<(String, &Choice)> {
    let mut labels = HashSet::new();
    choices
        .options
        .iter()
        .filter(|choice| !choice.disabled)
        .map(|choice| {
            let label = if labels.insert(choice.label.as_str()) {
                choice.label.clone()
            } else {
                format!("{} ({})", choice.label, choice.value)
            };
            (label, choice)
        })
        .collect()
}

/// The text values of one answer: an array, a single string, or nothing when absent.
fn values(answer: Option<&Value>) -> Result<Vec<&str>, AgentSessionError> {
    let values = match answer {
        None => Vec::new(),
        Some(Value::String(text)) => vec![text.as_str()],
        Some(Value::Array(items)) => items
            .iter()
            .map(Value::as_str)
            .collect::<Option<Vec<_>>>()
            .ok_or(AgentSessionError::Rejected)?,
        Some(_) => return Err(AgentSessionError::Rejected),
    };
    if values.len() > MAX_VALUES
        || values
            .iter()
            .any(|value| value.len() > super::MAX_ANSWER || value.contains('\0'))
    {
        return Err(AgentSessionError::Rejected);
    }
    Ok(values)
}

fn choice_value(choices: &Choices, values: &[&str]) -> Result<Option<Value>, AgentSessionError> {
    let shown = shown(choices);
    let mut selected: Vec<&str> = Vec::with_capacity(values.len());
    let mut typed = None;
    for value in values {
        if let Some((_, choice)) = shown.iter().find(|(label, _)| label == value) {
            if selected.contains(&choice.value.as_str()) {
                return Err(AgentSessionError::Rejected);
            }
            selected.push(&choice.value);
        } else if choices.other && typed.is_none() && !value.trim().is_empty() {
            typed = Some(value.trim());
        } else {
            return Err(AgentSessionError::Rejected);
        }
    }
    if choices.array() {
        selected.extend(typed);
        return Ok(Some(json!(selected)));
    }
    match (selected.as_slice(), typed) {
        ([], None) if choices.multi => Ok(None),
        ([], None) => Ok(choices.default_value().map(|value| json!(value))),
        (&[value], None) | ([], Some(value)) => Ok(Some(json!(value))),
        _ => Err(AgentSessionError::Rejected),
    }
}

fn text_value(text: &Text, values: &[&str]) -> Result<Value, AgentSessionError> {
    match values {
        [] | [""] => Ok(json!(text.value)),
        [value] => Ok(json!(value)),
        _ => Err(AgentSessionError::Rejected),
    }
}

#[cfg(test)]
mod tests;
