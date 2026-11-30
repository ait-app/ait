//! One owned worker reads a prompt and answers native callbacks without blocking host polling.

use std::{
    collections::BTreeMap,
    sync::{Arc, Mutex},
    time::Duration,
};

use provider_core::ports::{
    agent_session::{AgentSessionError, AgentTurnEvent},
    diagnostics::{Category, Diagnostic},
};
use provider_native::{acp_permissions, acp_transport::Transport, images::ImageStore};
use serde_json::{Value, json};
use tokio::{
    sync::{mpsc, oneshot},
    task::JoinHandle,
};

use super::{projection::Projection, usage};

type Pending = Arc<Mutex<BTreeMap<String, acp_permissions::Pending>>>;

#[derive(Debug)]
struct Answer {
    id: String,
    response: Value,
    confirmation: oneshot::Sender<Result<(), AgentSessionError>>,
}

struct Controls {
    pending: Pending,
    answers: mpsc::Receiver<Answer>,
    cancel: mpsc::Receiver<()>,
}

impl Controls {
    fn capture(
        &self,
        message: &Value,
        session: &str,
        projection: &mut Projection,
    ) -> Result<(), AgentSessionError> {
        let request = acp_permissions::admit(
            message,
            session,
            true,
            &mut *self.pending.lock().map_err(|_| AgentSessionError::Failed)?,
            |message| acp_permissions::capture(message, crate::PROVIDER),
        )?;
        projection.stream.flush();
        projection
            .stream
            .events
            .push_back(AgentTurnEvent::PermissionRequested(request));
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
                (answer.response["behavior"] == "deny").then(|| retained.request.clone()),
                acp_permissions::resolve(retained, &answer.response)?,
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
    answers: mpsc::Sender<Answer>,
    task: Option<JoinHandle<Option<Transport>>>,
}

impl Running {
    /// Return live native approvals, including their original choices, for client snapshots.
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
    /// Returns rejected for an expired request or a choice AGY did not advertise.
    pub(super) fn prepare_permission_response(
        &self,
        id: &str,
        response: &Value,
    ) -> Result<(), AgentSessionError> {
        let pending = self.pending.lock().map_err(|_| AgentSessionError::Failed)?;
        acp_permissions::resolve(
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
    pub(super) async fn finish(mut self) -> Result<Option<Transport>, AgentSessionError> {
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
) -> Running {
    let (session, turn, rpc) = identity;
    let (send, events) = mpsc::channel(128);
    let (cancel, receive_cancel) = mpsc::channel(1);
    let pending = Arc::new(Mutex::new(BTreeMap::new()));
    let (answers, receive_answers) = mpsc::channel(128);
    let mut controls = Controls {
        pending: pending.clone(),
        answers: receive_answers,
        cancel: receive_cancel,
    };
    let session = session.to_owned();
    let turn = turn.to_owned();
    let rpc = rpc.to_owned();
    let task = tokio::spawn(async move {
        let mut transport = transport;
        let mut projection = Projection::new(&turn, images);
        projection.completion_fixes = completion_fixes;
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
        let reusable = matches!(terminal, AgentTurnEvent::Completed(_));
        if !reusable {
            let _ = transport.close().await;
        }
        if drain(&mut projection, &send).await.is_err() || send.send(terminal).await.is_err() {
            return None;
        }
        reusable.then_some(transport)
    });
    Running {
        events,
        cancel,
        pending,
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
                    tokio::time::timeout_at(deadline,transport.receive()).await.unwrap_or_else(|_| {
                        transport.diagnostics.observe(Diagnostic::new(Category::Timeout,"acp"),"session/cancel");
                        Err(AgentSessionError::Failed)
                    })
                } else { transport.receive().await }
            } => result?,
        };
        match message["method"].as_str() {
            Some("session/update") => {
                if message["params"]["sessionId"] != session || message.get("id").is_some() {
                    return Err(AgentSessionError::Failed);
                }
                projection.update(&message["params"]["update"])?;
            }
            Some("session/request_permission") => {
                if message["params"]["sessionId"] != session {
                    return Err(AgentSessionError::Failed);
                }
                if cancellation.is_some() {
                    let pending = acp_permissions::capture(&message, crate::PROVIDER)?;
                    transport
                        .send(&acp_permissions::cancelled(&pending))
                        .await?;
                    continue;
                }
                controls.capture(&message, session, projection)?;
            }
            Some(_) => {
                if let Some(id) = message.get("id") {
                    transport.send(&json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Unsupported client method"}})).await?;
                }
            }
            None if message["id"] == rpc => {
                let mut terminal = projection.stream.settle(
                    &message,
                    &mut controls.take_pending()?,
                    &transport.diagnostics,
                );
                if matches!(terminal, AgentTurnEvent::Completed(_))
                    && projection.has_running_tools()
                {
                    transport.diagnostics.observe_failure(
                        Diagnostic::new(Category::Protocol, "unfinished_tools"),
                        "AGY ended the turn while tools were still running. Completion could not be confirmed. Upgrade agy to 1.5.15 or newer if using an older release; the input will not be retried automatically.",
                        "session/prompt",
                    );
                    terminal = AgentTurnEvent::Failed;
                }
                if let Some(usage) = usage::request(turn, &message["result"]["usage"])? {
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
