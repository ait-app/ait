//! Loopback model and conversation for adapter tests that run an installed native CLI.
//!
//! The CLI is real and the model is not: [`ScriptedModel`] answers the Anthropic Messages and
//! `OpenAI` Responses protocols from directives in the user's prompt, so a published CLI can hold a
//! conversation without an account. [`hold_conversation`] is the conversation every adapter must
//! be able to hold with it.

use std::fmt::Write as _;
use std::path::Path;

use axum::{Json, Router, http::header::CONTENT_TYPE, response::IntoResponse, routing::post};
use provider_core::ports::agent_session::{
    AgentClient, AgentResumePurpose, AgentSession, AgentSessionSpec, AgentTurnEvent,
};
use serde_json::{Value, json};
use tokio_util::task::AbortOnDropHandle;

/// Prompt line that makes the model reply with the rest of the line.
const SAY: &str = "SAY ";
/// Prompt line that makes the model call the named tool with the JSON arguments that follow.
const CALL: &str = "CALL ";
/// Reply once the result of a called tool has reached the model.
const TOOL_FINISHED: &str = "scripted tool finished";

/// A loopback model server, stopped when dropped.
#[derive(Debug)]
pub struct ScriptedModel {
    origin: String,
    _server: AbortOnDropHandle<()>,
}

impl ScriptedModel {
    /// Serve `/v1/messages` and `/v1/responses` on a free loopback port.
    ///
    /// # Panics
    ///
    /// Panics when no loopback port can be bound.
    pub async fn start() -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("a loopback port should be free");
        let address = listener
            .local_addr()
            .expect("a bound listener has an address");
        let router = Router::new()
            .route("/v1/messages", post(messages))
            .route("/v1/responses", post(responses));
        Self {
            origin: format!("http://{address}"),
            _server: AbortOnDropHandle::new(tokio::spawn(async move {
                axum::serve(listener, router)
                    .await
                    .expect("the loopback model should keep serving");
            })),
        }
    }

    /// Origin of the server, without a trailing slash or `/v1`.
    #[must_use]
    pub fn origin(&self) -> &str {
        &self.origin
    }
}

/// What the model does with one request.
#[derive(Debug, PartialEq, Eq)]
enum Answer<'a> {
    Say(&'a str),
    Call { tool: &'a str, arguments: &'a str },
}

/// The last directive among `texts`, unless its tool result is already in the request.
fn answer<'a>(entries: impl Iterator<Item = Entry<'a>>, has_tools: bool) -> Answer<'a> {
    let mut answer = Answer::Say("no directive");
    for entry in entries {
        match entry {
            Entry::ToolResult => answer = Answer::Say(TOOL_FINISHED),
            Entry::Text(text) => {
                for line in text.lines() {
                    if let Some(reply) = line.strip_prefix(SAY) {
                        answer = Answer::Say(reply);
                    } else if let Some((tool, arguments)) = line
                        .strip_prefix(CALL)
                        .filter(|_| has_tools)
                        .and_then(|call| call.split_once(' '))
                    {
                        answer = Answer::Call { tool, arguments };
                    }
                }
            }
        }
    }
    answer
}

/// The parts of a request that decide the answer, in conversation order.
#[derive(Debug, Clone, Copy)]
enum Entry<'a> {
    Text(&'a str),
    ToolResult,
}

/// User texts and tool results of an Anthropic Messages request.
fn message_entries(body: &Value) -> impl Iterator<Item = Entry<'_>> {
    items(&body["messages"])
        .filter(|message| message["role"] == "user")
        .flat_map(|message| {
            message["content"]
                .as_str()
                .map(Entry::Text)
                .into_iter()
                .chain(items(&message["content"]).filter_map(|part| {
                    if part["type"] == "tool_result" {
                        Some(Entry::ToolResult)
                    } else {
                        part["text"].as_str().map(Entry::Text)
                    }
                }))
        })
}

/// User texts and tool results of an `OpenAI` Responses request.
fn response_entries(body: &Value) -> impl Iterator<Item = Entry<'_>> {
    items(&body["input"]).flat_map(|item| {
        let result = item["type"]
            .as_str()
            .is_some_and(|kind| kind.ends_with("_call_output"))
            .then_some(Entry::ToolResult);
        let texts = items(&item["content"])
            .filter(|_| item["role"] == "user")
            .filter_map(|part| part["text"].as_str().map(Entry::Text));
        result.into_iter().chain(texts)
    })
}

fn items(value: &Value) -> impl Iterator<Item = &Value> {
    value.as_array().into_iter().flatten()
}

async fn messages(Json(body): Json<Value>) -> impl IntoResponse {
    let has_tools = items(&body["tools"]).next().is_some();
    let (block, delta, stop) = match answer(message_entries(&body), has_tools) {
        Answer::Say(text) => (
            json!({"type":"text","text":""}),
            json!({"type":"text_delta","text":text}),
            "end_turn",
        ),
        Answer::Call { tool, arguments } => (
            json!({"type":"tool_use","id":format!("toolu_{}", uuid::Uuid::new_v4().simple()),
                "name":tool,"input":{}}),
            json!({"type":"input_json_delta","partial_json":arguments}),
            "tool_use",
        ),
    };
    event_stream(&[
        json!({"type":"message_start","message":{"id":format!("msg_{}", uuid::Uuid::new_v4().simple()),
            "type":"message","role":"assistant","model":body["model"],"content":[],
            "stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":10,"output_tokens":1}}}),
        json!({"type":"content_block_start","index":0,"content_block":block}),
        json!({"type":"content_block_delta","index":0,"delta":delta}),
        json!({"type":"content_block_stop","index":0}),
        json!({"type":"message_delta","delta":{"stop_reason":stop,"stop_sequence":null},
            "usage":{"output_tokens":3}}),
        json!({"type":"message_stop"}),
    ])
}

async fn responses(Json(body): Json<Value>) -> impl IntoResponse {
    let has_tools = items(&body["tools"]).next().is_some();
    let id = uuid::Uuid::new_v4().simple();
    let item = match answer(response_entries(&body), has_tools) {
        Answer::Say(text) => json!({"id":format!("msg_{id}"),"type":"message","role":"assistant",
            "status":"completed","content":[{"type":"output_text","text":text,"annotations":[]}]}),
        Answer::Call { tool, arguments } => json!({"id":format!("fc_{id}"),"type":"function_call",
            "call_id":format!("call_{id}"),"name":tool,"arguments":arguments,"status":"completed"}),
    };
    event_stream(&[
        json!({"type":"response.created",
            "response":{"id":format!("resp_{id}"),"status":"in_progress","output":[]}}),
        json!({"type":"response.output_item.added","output_index":0,"item":item}),
        json!({"type":"response.output_item.done","output_index":0,"item":item}),
        json!({"type":"response.completed","response":{"id":format!("resp_{id}"),
            "object":"response","status":"completed","output":[item],
            "usage":{"input_tokens":10,"output_tokens":3,"total_tokens":13,
                "input_tokens_details":{"cached_tokens":0},
                "output_tokens_details":{"reasoning_tokens":0}}}}),
    ])
}

fn event_stream(events: &[Value]) -> impl IntoResponse + use<> {
    let body = events.iter().fold(String::new(), |mut body, event| {
        let kind = event["type"].as_str().unwrap_or_default();
        write!(body, "event: {kind}\ndata: {event}\n\n").expect("writing to a String cannot fail");
        body
    });
    ([(CONTENT_TYPE, "text/event-stream")], body)
}

/// Hold the conversation every adapter must support with the CLI it launches: listed models, a
/// reply, a tool call that needs approval, and a reopened session that keeps its history and still
/// answers.
///
/// # Arguments
///
/// * `client` - Adapter under test, configured to reach a [`ScriptedModel`]
/// * `spec` - Session whose mode asks before the tool call runs
/// * `call` - Tool name and JSON arguments, separated by a space, that create `created`
/// * `created` - File that exists only once the approved tool has run
/// * `next` - Waits for the next event of a session, with the adapter suite's own time limit
///
/// # Panics
///
/// Panics at the first step the adapter and the CLI do not complete together.
pub async fn hold_conversation(
    client: &dyn AgentClient,
    spec: &AgentSessionSpec,
    call: &str,
    created: &Path,
    next: impl AsyncFn(&mut dyn AgentSession) -> AgentTurnEvent,
) {
    let catalog = client
        .discover(&spec.cwd)
        .await
        .expect("the models should be listed");
    assert!(!catalog.models.is_empty(), "the CLI should offer models");
    let mut session = client
        .create_session(spec)
        .await
        .expect("a session should start");
    let first = run_turn(session.as_mut(), "SAY first reply", spec, &next).await;
    assert_eq!(first, ("first reply".to_owned(), 0));

    let prompt = format!("{CALL}{call}");
    let (reply, approvals) = run_turn(session.as_mut(), &prompt, spec, &next).await;
    assert_eq!(reply, TOOL_FINISHED);
    assert_eq!(approvals, 1, "the tool call should ask once");
    assert!(created.exists(), "the approved tool should have run");

    let handle = session
        .persistence()
        .expect("a session with messages should be resumable");
    session.close().await.expect("the session should close");
    let texts = async || -> Vec<String> {
        client
            .history(&handle, &spec.cwd)
            .await
            .expect("the history should be readable")
            .iter()
            .filter_map(|entry| entry.item["text"].as_str().map(str::to_owned))
            .collect()
    };
    let saved = texts().await;
    for expected in ["SAY first reply", "first reply", &prompt, TOOL_FINISHED] {
        assert!(
            saved.iter().any(|text| text == expected),
            "{expected:?} is missing from {saved:?}"
        );
    }

    let mut resumed = client
        .resume_session(&handle, spec, AgentResumePurpose::Interactive)
        .await
        .expect("a session with messages should reopen");
    assert_eq!(
        resumed.persistence().map(|resumed| resumed.session_id),
        Some(handle.session_id.clone())
    );
    let reopened = run_turn(resumed.as_mut(), "SAY reopened reply", spec, &next).await;
    assert_eq!(reopened, ("reopened reply".to_owned(), 0));
    resumed
        .close()
        .await
        .expect("the reopened session should close");
    let continued = texts().await;
    assert_eq!(
        continued.get(..saved.len()),
        Some(saved.as_slice()),
        "reopening should keep the earlier history"
    );
    assert!(continued.iter().any(|text| text == "reopened reply"));
}

/// Run one turn, allowing every approval; returns the reply and how many approvals were asked.
async fn run_turn(
    session: &mut dyn AgentSession,
    prompt: &str,
    spec: &AgentSessionSpec,
    next: &impl AsyncFn(&mut dyn AgentSession) -> AgentTurnEvent,
) -> (String, usize) {
    session
        .start_turn(prompt, &spec.config)
        .await
        .expect("a turn should start");
    let mut approvals = 0;
    loop {
        match next(session).await {
            AgentTurnEvent::PermissionRequested(request) => {
                approvals += 1;
                let id = request["id"].as_str().expect("a request has an id");
                session
                    .respond_permission(id, &json!({"behavior":"allow"}))
                    .await
                    .expect("the approval should be accepted");
            }
            AgentTurnEvent::Completed(reply) => return (reply.unwrap_or_default(), approvals),
            AgentTurnEvent::Failed | AgentTurnEvent::Cancelled => {
                panic!(
                    "{prompt:?} did not complete: {:?}",
                    session.failure_message()
                )
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests;
