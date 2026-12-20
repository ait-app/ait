//! Composition of Workspace provisioning and the initial native Agent under one receipt.

use std::sync::Arc;

use domain::creation::protocol::{Kind, Phase, Snapshot};
use metadata::directory::rpc::directory::WorkspaceCreated;
use model::creation::Creations;
use model::events::Subscription;
use model::outbound::{Outbound, QueueError};
use model::runtime::Runtime;
use model::{Context, ErrorCode};
use serde_json::{Value, json};
use tracing::Instrument;

use crate::Shared;

/// Whether a `workspace.create` request also launches an initial Agent, which this module
/// composes; a plain creation stays with metadata.
pub(super) fn launches_agent(params: &Value) -> bool {
    params.get("agent").is_some_and(|agent| !agent.is_null())
}

/// Provision a Workspace and its initial Agent under one creation receipt.
///
/// # Errors
/// Returns an encoding or queue failure when the response cannot be delivered.
pub(super) async fn request(mut context: Context, state: &Shared) -> Result<(), QueueError> {
    let input = match prepare(&mut context, state).await {
        Ok(input) => input,
        Err(error) => return context.respond(Err(error)),
    };
    if let Some(subscription) = &input.subscription {
        subscription.activate()?;
    }
    // Provisioning the Workspace and launching its initial Agent can hold a native process
    // for seconds. The composition is tracked independently so the metadata worker returns
    // to its queue while the receipt, the response and the upsert event settle in order.
    let outbound = context.outbound.clone();
    let request_id = context.request.id.clone();
    let params = std::mem::take(&mut context.request.params);
    let composition = Composition {
        runtime: state.runtime.clone(),
        metadata: state.metadata.clone(),
        provider: state.provider.clone(),
    };
    drop(context);
    state.tasks.spawn(
        async move {
            let result = create(&composition, &input, params).await;
            match result {
                Ok(value) => {
                    let event = (!value["workspace"].is_null())
                        .then(|| json!({"kind":"upsert","workspace":value["workspace"]}));
                    let _ = outbound.respond(request_id, Ok(value));
                    if let Some(params) = event {
                        let _ = outbound.send(&model::ServerMessage::Event {
                            method: "workspace.update".to_owned(),
                            params,
                        });
                    }
                }
                Err(error) => {
                    let _ = outbound.respond(request_id, Err(error));
                }
            }
        }
        .instrument(tracing::Span::current()),
    );
    Ok(())
}
/// Owned dependencies retained by one tracked Workspace creation.
struct Composition {
    runtime: Arc<Runtime>,
    metadata: Arc<metadata::dispatch::State>,
    provider: Arc<provider::dispatch::State>,
}

struct Input {
    agent: Value,
    intent: Value,
    source: Value,
    subscription: Option<Subscription>,
}

async fn prepare(context: &mut Context, state: &Shared) -> Result<Input, ErrorCode> {
    if state.provider.agent_execution.is_none() {
        return Err(ErrorCode::UnsupportedCapability);
    }
    let request: domain::workspace::protocol::directory::WorkspaceCreateRequest =
        serde_json::from_value(context.request.params.clone())
            .map_err(|_| ErrorCode::InvalidMessage)?;
    let mut agent = request.agent.ok_or(ErrorCode::InvalidMessage)?;
    let fields = agent.as_object_mut().ok_or(ErrorCode::InvalidMessage)?;
    fields.remove("author");
    if let Some(author) = context.actor.message_author() {
        fields.insert("author".into(), json!(author));
    }
    let intent = provider::rpc::agent_execution::workspace_creation::validate(&agent)?;
    let observe = request.subscribe.unwrap_or(false);
    if observe && context.available_subscriptions == 0 {
        return Err(ErrorCode::ResourceExhausted);
    }
    let key = request
        .idempotency_key
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    validate_agent_identity(state, &agent, &key).await?;
    context.request.params["idempotencyKey"] = json!(key);
    let subscription = if observe {
        let creations = Arc::new(state.metadata.creations.clone());
        let outbound = context.outbound.clone();
        Some(
            context
                .runtime
                .run_shared(Some(creations), ErrorCode::RegistryIo, move |creations| {
                    creations.observe(Kind::Workspace, &key, outbound)
                })
                .await?,
        )
    } else {
        None
    };
    Ok(Input {
        agent,
        intent,
        source: context.request.params["source"].clone(),
        subscription,
    })
}

async fn validate_agent_identity(
    state: &Shared,
    agent: &Value,
    key: &str,
) -> Result<(), ErrorCode> {
    let Some(id) = agent["agentId"].as_str().map(str::to_owned) else {
        return Ok(());
    };
    let creations = Arc::new(state.metadata.creations.clone());
    let key = key.to_owned();
    let existing = state
        .runtime
        .run_shared(Some(creations), ErrorCode::RegistryIo, move |creations| {
            creations.snapshot(Kind::Workspace, &key)
        })
        .await?;
    if existing.is_none() && provider::dispatch::contains_identity(&state.provider, id).await? {
        return Err(ErrorCode::IdempotencyConflict);
    }
    Ok(())
}

async fn create(
    composition: &Composition,
    input: &Input,
    params: Value,
) -> Result<Value, ErrorCode> {
    let intent = input.intent.clone();
    // Provisioning runs Git once per member of a super workspace. The clone shares every
    // internally synchronized adapter, so the directory lock is held only while copying the
    // handle and directory reads do not wait for the checkouts.
    let mut created = composition
        .runtime
        .run_shared(
            composition.metadata.directory.clone(),
            ErrorCode::RegistryIo,
            move |directory| {
                let directory = directory.lock().map_err(|_| ErrorCode::RegistryIo)?.clone();
                metadata::directory::rpc::directory::workspace_creation_with_agent(
                    &directory, params, intent,
                )
                .map_err(Into::into)
            },
        )
        .await?;
    if let Some(workspace) = created.created_worktree_id.clone()
        && composition.metadata.workspace_automation.is_some()
    {
        // Setup is a separate workspace resource; its failure does not erase a provisioned checkout.
        let _ = composition
            .runtime
            .run_queued(
                composition.metadata.workspace_automation.clone(),
                ErrorCode::RegistryIo,
                move |automation| {
                    automation
                        .start_created_setup(&workspace)
                        .map(|_| ())
                        .map_err(|_| ErrorCode::RegistryIo)
                },
            )
            .await;
    }
    if let Some(receipt) = created.pending_agent.take() {
        finish(composition, input, &mut created, receipt).await?;
    } else {
        await_replay(composition, &mut created).await?;
    }
    Ok(created.value)
}

async fn await_replay(
    composition: &Composition,
    created: &mut WorkspaceCreated,
) -> Result<(), ErrorCode> {
    let mut snapshot: Snapshot = serde_json::from_value(created.value["creation"].clone())
        .map_err(|_| ErrorCode::RegistryIo)?;
    if !finished(&snapshot) {
        snapshot = await_finished(composition, snapshot.idempotency_key).await?;
    }
    if snapshot.phase == Phase::Completed
        && let Some(id) = snapshot.agent_id.clone()
        && !provider::dispatch::contains_identity(&composition.provider, id).await?
    {
        return Err(ErrorCode::AgentNotFound);
    }
    created.value["agent"] = json!(snapshot.agent);
    created.value["error"] = json!(snapshot.error);
    created.value["creation"] = json!(snapshot);
    Ok(())
}

/// Wait for the in-flight creation that owns `key` to reach a terminal phase.
///
/// Every committed transition is published to observers, so this re-reads the receipt only
/// after progress instead of polling the store.
async fn await_finished(composition: &Composition, key: String) -> Result<Snapshot, ErrorCode> {
    let creations = Arc::new(composition.metadata.creations.clone());
    let (outbound, mut progress) = Outbound::new();
    let failed = outbound.failure();
    let first_key = key.clone();
    // Observe before reading so no later transition goes unnoticed.
    let (progress_guard, mut snapshot) = composition
        .runtime
        .run_shared_queued(
            Some(creations.clone()),
            ErrorCode::RegistryIo,
            move |creations| {
                let guard = creations.observe(Kind::Workspace, &first_key, outbound)?;
                Ok((guard, current(creations, &first_key)?))
            },
        )
        .await?;
    progress_guard
        .activate()
        .map_err(|_| ErrorCode::RegistryIo)?;
    while !finished(&snapshot) {
        tokio::select! {
            progressed = progress.recv() => {
                progressed.ok_or(ErrorCode::RegistryIo)?;
            }
            () = failed.cancelled() => return Err(ErrorCode::RegistryIo),
        }
        let key = key.clone();
        snapshot = composition
            .runtime
            .run_shared_queued(
                Some(creations.clone()),
                ErrorCode::RegistryIo,
                move |creations| current(creations, &key),
            )
            .await?;
    }
    Ok(snapshot)
}

fn current(creations: &Creations, key: &str) -> Result<Snapshot, ErrorCode> {
    creations
        .snapshot(Kind::Workspace, key)?
        .ok_or(ErrorCode::RegistryIo)
}

fn finished(snapshot: &Snapshot) -> bool {
    snapshot.phase.is_terminal()
}

async fn finish(
    composition: &Composition,
    input: &Input,
    created: &mut WorkspaceCreated,
    receipt: Snapshot,
) -> Result<(), ErrorCode> {
    let execution = composition
        .provider
        .agent_execution
        .as_ref()
        .ok_or(ErrorCode::UnsupportedCapability)?;
    let result = execution
        .execute(
            "internal.workspace.agent.create",
            json!({
                "agent":input.agent,"creation":receipt,"source":input.source,
            }),
        )
        .await;
    let creations = Arc::new(composition.metadata.creations.clone());
    let snapshot = composition
        .runtime
        .run_shared_queued(Some(creations), ErrorCode::RegistryIo, move |creations| {
            let mut snapshot = creations
                .snapshot(Kind::Workspace, &receipt.idempotency_key)?
                .ok_or(ErrorCode::RegistryIo)?;
            if let Err(error) = result
                && !snapshot.phase.is_terminal()
            {
                snapshot =
                    creations.advance(&snapshot, Phase::Failed, None, Some(error.to_string()))?;
            }
            Ok(snapshot)
        })
        .await?;
    created.value["agent"] = json!(snapshot.agent);
    created.value["error"] = json!(snapshot.error);
    created.value["creation"] = json!(snapshot);
    Ok(())
}

#[cfg(test)]
mod tests;
