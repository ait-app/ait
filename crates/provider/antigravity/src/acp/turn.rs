//! One owned worker reads a prompt and answers native callbacks without blocking host polling.
//!
//! Native callbacks are tool permissions and `ask_question` forms; both wait for the host.

use std::{
    collections::BTreeMap,
    sync::{Arc, Mutex},
    time::Duration,
};

use provider_core::ports::{
    agent_session::{AgentSessionError, AgentTurnEvent},
    diagnostics::{Category, Diagnostic},
};
use provider_native::{
    acp_permissions, acp_transport::Transport, diagnostics::Diagnostics, images::ImageStore,
};
use serde_json::{Value, json};
use tokio::{
    sync::{mpsc, oneshot},
    task::JoinHandle,
};

use super::{
    daemons::Daemons,
    projection::{PendingSteer, PendingSteers, Projection},
    questions, usage,
};

type Pending = Arc<Mutex<BTreeMap<String, acp_permissions::Pending>>>;

#[derive(Debug)]
struct Answer {
    id: String,
    response: Value,
    confirmation: oneshot::Sender<Result<(), AgentSessionError>>,
}

#[derive(Debug)]
struct CommittedImageSteer {
    client_message_id: Option<String>,
    image_sources: Vec<String>,
}

struct Controls {
    pending: Pending,
    answers: mpsc::Receiver<Answer>,
    cancel: mpsc::Receiver<()>,
    image_steers: mpsc::Receiver<CommittedImageSteer>,
}

impl Controls {
    fn capture(
        &self,
        message: &Value,
        session: &str,
        projection: &mut Projection,
    ) -> Result<(), AgentSessionError> {
        let mut pending = self.pending.lock().map_err(|_| AgentSessionError::Failed)?;
        let request = acp_permissions::admit(message, session, true, &mut pending, project)?;
        projection.flush_with_assistant_key();
        let events = &mut projection.stream.events;
        if request["kind"] == "question" {
            // AGY asks a step's question only once its permission check is settled. ACP carries no
            // notice of a check settled elsewhere, so withdraw it here; AGY awaits no reply.
            let call = &request["metadata"]["toolCallId"];
            events.extend(
                pending
                    .extract_if(.., |_, retained| {
                        retained.schema.is_none()
                            && retained.request["metadata"]["toolCallId"] == *call
                    })
                    .map(|(id, _)| AgentTurnEvent::PermissionResolved(id)),
            );
        }
        events.push_back(AgentTurnEvent::PermissionRequested(request));
        Ok(())
    }

    fn take_pending(
        &self,
    ) -> Result<BTreeMap<String, acp_permissions::Pending>, AgentSessionError> {
        let mut pending = self.pending.lock().map_err(|_| AgentSessionError::Failed)?;
        Ok(std::mem::take(&mut *pending))
    }

    fn resolve_pending(&self, projection: &mut Projection) -> Result<(), AgentSessionError> {
        for id in self.take_pending()?.into_keys() {
            projection
                .stream
                .events
                .push_back(AgentTurnEvent::PermissionResolved(id));
        }
        Ok(())
    }

    async fn cancel(
        &self,
        transport: &mut Transport,
        session: &str,
        projection: &mut Projection,
    ) -> Result<(), AgentSessionError> {
        projection.cancelling = true;
        let pending = self.take_pending()?;
        projection.stream.events.extend(
            pending
                .keys()
                .map(|id| AgentTurnEvent::PermissionResolved(id.clone())),
        );
        for retained in pending.into_values() {
            transport
                .send(&acp_permissions::cancelled(&retained))
                .await?;
        }
        transport
            .send(
                &json!({"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":session}}),
            )
            .await
    }

    async fn respond(
        &self,
        transport: &mut Transport,
        projection: &mut Projection,
        answer: &Answer,
    ) -> Result<(), AgentSessionError> {
        let (request, reply) = {
            let pending = self.pending.lock().map_err(|_| AgentSessionError::Failed)?;
            let retained = pending.get(&answer.id).ok_or(AgentSessionError::Rejected)?;
            (
                // A dismissed question refuses no tool.
                (answer.response["behavior"] == "deny" && retained.schema.is_none())
                    .then(|| retained.request.clone()),
                questions::resolve(retained, &answer.response)?,
            )
        };
        transport.send(&reply).await?;
        self.pending
            .lock()
            .map_err(|_| AgentSessionError::Failed)?
            .remove(&answer.id);
        projection
            .stream
            .events
            .push_back(AgentTurnEvent::PermissionResolved(answer.id.clone()));
        if let Some(request) = request {
            projection.permission_denied(&request);
        }
        Ok(())
    }
}

/// Bounded events and cancellation for the single worker that owns an admitted prompt.
#[derive(Debug)]
pub(super) struct Running {
    /// Events consumed by synchronous host polling or cancellation draining.
    pub(super) events: mpsc::Receiver<AgentTurnEvent>,
    /// Request native cancellation once; the prompt response remains authoritative.
    pub(super) cancel: mpsc::Sender<()>,
    pending: Pending,
    pending_steers: PendingSteers,
    image_steers: mpsc::Sender<CommittedImageSteer>,
    answers: mpsc::Sender<Answer>,
    task: Option<JoinHandle<Option<(Transport, Daemons)>>>,
}

impl Running {
    /// Register an in-flight mid-turn steering prompt before sending it to the harness.
    pub(super) fn push_pending_steer(
        &self,
        client_message_id: Option<String>,
        text: &str,
        image_sources: Vec<String>,
    ) {
        if let Ok(mut queue) = self.pending_steers.lock() {
            queue.push_back(PendingSteer {
                client_message_id,
                text: text.to_owned(),
                image_sources,
            });
        }
    }

    /// Remove a pending steer when the harness definitively refused to admit it.
    pub(super) fn remove_pending_steer(&self, client_message_id: Option<&str>, text: &str) {
        if let Ok(mut queue) = self.pending_steers.lock()
            && let Some(pos) = queue.iter().position(|item| {
                item.client_message_id.as_deref() == client_message_id && item.text == text
            })
        {
            queue.remove(pos);
        }
    }

    /// Emit a durable timeline entry for an admitted image-only steer (AGY emits no text echo).
    pub(super) fn emit_image_steer(
        &self,
        client_message_id: Option<String>,
        image_sources: Vec<String>,
    ) {
        let _ = self.image_steers.try_send(CommittedImageSteer {
            client_message_id,
            image_sources,
        });
    }
    /// Return live native approvals and questions, including their original choices, for
    /// client snapshots.
    pub(super) fn pending_permissions(&self) -> Vec<Value> {
        self.pending.lock().map_or_else(
            |_| Vec::new(),
            |pending| {
                pending
                    .values()
                    .map(|retained| retained.request.clone())
                    .collect()
            },
        )
    }

    /// Validate an answer to `id` without changing its authority or writing to AGY.
    /// Returns rejected for an expired request, a choice AGY did not advertise or an answer
    /// that fits no question AGY asked.
    pub(super) fn prepare_permission_response(
        &self,
        id: &str,
        response: &Value,
    ) -> Result<(), AgentSessionError> {
        let pending = self.pending.lock().map_err(|_| AgentSessionError::Failed)?;
        questions::resolve(
            pending.get(id).ok_or(AgentSessionError::Rejected)?,
            response,
        )?;
        Ok(())
    }

    /// Send the user's `response` for `id` and await its native write within `deadline`.
    /// Returns rejected for stale/invalid answers, or failed if delivery cannot be confirmed.
    pub(super) async fn respond_permission(
        &self,
        id: &str,
        response: &Value,
        deadline: Duration,
    ) -> Result<(), AgentSessionError> {
        self.prepare_permission_response(id, response)?;
        let (confirmation, confirmed) = oneshot::channel();
        tokio::time::timeout(deadline, async {
            self.answers
                .send(Answer {
                    id: id.to_owned(),
                    response: response.clone(),
                    confirmation,
                })
                .await
                .map_err(|_| AgentSessionError::Rejected)?;
            if let Ok(result) = confirmed.await {
                return result;
            }
            let pending = self.pending.lock().map_err(|_| AgentSessionError::Failed)?;
            Err(if pending.contains_key(id) {
                AgentSessionError::Failed
            } else {
                AgentSessionError::Rejected
            })
        })
        .await
        .map_err(|_| AgentSessionError::Failed)?
    }

    /// Reclaim an idle transport after the terminal event, or recycle a failed connection.
    pub(super) async fn finish(
        mut self,
    ) -> Result<Option<(Transport, Daemons)>, AgentSessionError> {
        self.task
            .take()
            .ok_or(AgentSessionError::Failed)?
            .await
            .map_err(|_| AgentSessionError::Failed)
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        if let Some(task) = &self.task {
            task.abort();
        }
    }
}

/// Transfer the admitted prompt to a bounded worker. Dropping its owner also kills the CLI group.
pub(super) fn spawn(
    transport: Transport,
    identity: (&str, &str, &str),
    images: ImageStore,
    completion_fixes: bool,
    daemons: Daemons,
) -> Running {
    let (session, turn, rpc) = identity;
    let (send, events) = mpsc::channel(128);
    let (cancel, receive_cancel) = mpsc::channel(1);
    let (image_steers, receive_image_steers) = mpsc::channel(32);
    let pending = Arc::new(Mutex::new(BTreeMap::new()));
    let pending_steers = Arc::new(Mutex::new(std::collections::VecDeque::new()));
    let (answers, receive_answers) = mpsc::channel(128);
    let mut controls = Controls {
        pending: pending.clone(),
        answers: receive_answers,
        cancel: receive_cancel,
        image_steers: receive_image_steers,
    };
    let session = session.to_owned();
    let turn = turn.to_owned();
    let rpc = rpc.to_owned();
    let steers = pending_steers.clone();
    let task = tokio::spawn(async move {
        let mut transport = transport;
        let mut projection = Projection::new(&turn, images)
            .with_session(&session)
            .with_pending_steers(steers);
        projection.completion_fixes = completion_fixes;
        projection.daemons = daemons;
        let result = receive(
            &mut transport,
            (&session, &turn, &rpc),
            &mut projection,
            &send,
            &mut controls,
        )
        .await;
        let cleanup = controls.resolve_pending(&mut projection);
        let result = result.and_then(|terminal| cleanup.map(|()| terminal));
        let terminal = result.unwrap_or_else(|_| {
            if transport.diagnostics.failure().is_none() {
                transport
                    .diagnostics
                    .observe(Diagnostic::new(Category::Protocol, "acp"), "session/prompt");
            }
            AgentTurnEvent::Failed
        });
        projection.finish(terminal == AgentTurnEvent::Cancelled);
        let reusable = matches!(terminal, AgentTurnEvent::Completed(_))
            || (completion_fixes && terminal == AgentTurnEvent::Cancelled);
        if !reusable {
            let _ = transport.close().await;
        }
        if drain(&mut projection, &send).await.is_err() || send.send(terminal).await.is_err() {
            return None;
        }
        reusable.then_some((transport, projection.daemons))
    });
    Running {
        events,
        cancel,
        pending,
        pending_steers,
        image_steers,
        answers,
        task: Some(task),
    }
}

async fn receive(
    transport: &mut Transport,
    identity: (&str, &str, &str),
    projection: &mut Projection,
    events: &mpsc::Sender<AgentTurnEvent>,
    controls: &mut Controls,
) -> Result<AgentTurnEvent, AgentSessionError> {
    let (session, turn, rpc) = identity;
    let mut cancellation = None;
    loop {
        drain(projection, events).await?;
        let message = tokio::select! {
            _ = controls.cancel.recv(), if cancellation.is_none() => {
                controls.cancel(transport, session, projection).await?;
                cancellation = Some(tokio::time::Instant::now() + Duration::from_secs(5));
                continue;
            }
            Some(steer) = controls.image_steers.recv() => {
                projection.emit_steered_user_message(
                    "",
                    &steer.image_sources,
                    steer.client_message_id.as_deref(),
                    None,
                );
                continue;
            }
            Some(answer) = controls.answers.recv() => {
                let result = controls.respond(transport, projection, &answer).await;
                let _ = answer.confirmation.send(result);
                if let Err(error) = result {
                    if error != AgentSessionError::Rejected {
                        return Err(error);
                    }
                } else if answer.response["behavior"] == "deny" && answer.response["interrupt"] == true
                    && cancellation.is_none()
                {
                    controls.cancel(transport, session, projection).await?;
                    cancellation = Some(tokio::time::Instant::now() + Duration::from_secs(5));
                }
                continue;
            }
            result = async {
                if let Some(deadline) = cancellation {
                    tokio::time::timeout_at(deadline, projection.daemons.receive(transport))
                        .await
                        .unwrap_or_else(|_| {
                            transport.diagnostics.observe(
                                Diagnostic::new(Category::Timeout, "acp"), "session/cancel"
                            );
                            Err(AgentSessionError::Failed)
                        })
                } else { projection.daemons.receive(transport).await }
            } => result?,
        };
        match message["method"].as_str() {
            Some("session/update") => {
                if message["params"]["sessionId"] != session || message.get("id").is_some() {
                    return Err(AgentSessionError::Failed);
                }
                projection.update(&message["params"]["update"])?;
            }
            Some("session/request_permission" | "elicitation/create") => {
                if message["params"]["sessionId"] != session {
                    return Err(AgentSessionError::Failed);
                }
                let admitted = if cancellation.is_some() {
                    project(&message).map(|pending| Some(acp_permissions::cancelled(&pending)))
                } else {
                    controls
                        .capture(&message, session, projection)
                        .map(|()| None)
                };
                match admitted {
                    Ok(Some(withdrawal)) => transport.send(&withdrawal).await?,
                    Ok(None) => {}
                    // AGY asks a question in chat when the client refuses its form.
                    Err(AgentSessionError::Rejected)
                        if message["method"] == "elicitation/create" =>
                    {
                        refuse(transport, &message, -32602, "Unsupported elicitation form").await?;
                    }
                    Err(error) => return Err(error),
                }
            }
            Some(_) => refuse(transport, &message, -32601, "Unsupported client method").await?,
            None if message["id"] == rpc => {
                let usage = usage::request(turn, &message["result"]["usage"])?;
                let terminal = settle(
                    projection,
                    &message,
                    controls.take_pending()?,
                    cancellation.is_some(),
                    &transport.diagnostics,
                );
                if let Some(usage) = usage {
                    projection
                        .stream
                        .events
                        .push_back(AgentTurnEvent::RequestUsage(usage));
                }
                return Ok(terminal);
            }
            None => return Err(AgentSessionError::Failed),
        }
    }
}

/// Only an ordinary prompt end with no pending callbacks can acknowledge a daemon launch.
fn settle(
    projection: &mut Projection,
    response: &Value,
    mut pending: BTreeMap<String, acp_permissions::Pending>,
    cancelling: bool,
    diagnostics: &Diagnostics,
) -> AgentTurnEvent {
    let can_detach =
        !cancelling && pending.is_empty() && response["result"]["stopReason"] == "end_turn";
    // Stream::settle flushes any remaining text using the turn-local key.
    projection.flush_with_assistant_key();
    let terminal = projection
        .stream
        .settle(response, &mut pending, diagnostics);
    if !matches!(terminal, AgentTurnEvent::Completed(_)) || !projection.has_running_tools() {
        return terminal;
    }
    if can_detach {
        projection.detach_daemons();
        if !projection.has_running_tools() {
            return terminal;
        }
    }
    let hint = if projection.completion_fixes {
        ""
    } else {
        " If you use an older release, upgrade agy to 1.5.15 or newer."
    };
    diagnostics.observe_failure(
        Diagnostic::new(Category::Protocol, "unfinished_tools"),
        &format!(
            "AGY ended the turn without confirming all tool results. Check the affected \
                  tools before retrying. Ait did not resend your input.{hint}"
        ),
        "session/prompt",
    );
    AgentTurnEvent::Failed
}

/// Project a native tool permission or question form into its retained host request.
fn project(message: &Value) -> Result<acp_permissions::Pending, AgentSessionError> {
    if message["method"] == "elicitation/create" {
        questions::capture(message)
    } else {
        acp_permissions::capture(message, crate::PROVIDER)
    }
}

/// Answer a native request this client does not serve; a notification takes no answer.
async fn refuse(
    transport: &mut Transport,
    message: &Value,
    code: i32,
    reason: &str,
) -> Result<(), AgentSessionError> {
    let Some(id) = message.get("id") else {
        return Ok(());
    };
    transport
        .send(&json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":reason}}))
        .await
}

async fn drain(
    projection: &mut Projection,
    events: &mpsc::Sender<AgentTurnEvent>,
) -> Result<(), AgentSessionError> {
    while let Some(event) = projection.stream.events.pop_front() {
        events
            .send(event)
            .await
            .map_err(|_| AgentSessionError::Failed)?;
    }
    Ok(())
}

/// Whether an event consumes the active turn exactly once.
pub(super) const fn terminal(event: &AgentTurnEvent) -> bool {
    matches!(
        event,
        AgentTurnEvent::Completed(_) | AgentTurnEvent::Cancelled | AgentTurnEvent::Failed
    )
}
