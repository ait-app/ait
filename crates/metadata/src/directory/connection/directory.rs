//! Workspace directory subscriptions owned by one physical connection.

use std::sync::{Arc, Mutex};

use domain::workspace::protocol::directory::WorkspaceListRequest;
use model::outbound::QueueError;
use model::{Context, ErrorCode};

use crate::dispatch::State;

pub(crate) async fn subscribe(
    mut context: Context,
    state: &State,
    connection: &mut crate::connection::Connection,
) -> Result<(), QueueError> {
    if context.available_subscriptions == 0 {
        return context.respond(Err(ErrorCode::ResourceExhausted));
    }
    let params = std::mem::take(&mut context.request.params);
    let request: WorkspaceListRequest = match serde_json::from_value(params) {
        Ok(request) => request,
        Err(_) => return context.respond(Err(ErrorCode::InvalidMessage)),
    };
    let id = uuid::Uuid::new_v4().to_string();
    let observer_id = id.clone();
    let prepared = state
        .runtime
        .run_queued(
            Some(state.directory.clone()),
            ErrorCode::RegistryIo,
            move |directory| {
                // Subscribe before the snapshot so no committed change is missed in between.
                let changes = directory
                    .workspace_changes()
                    .map(|changes| changes.subscribe());
                crate::directory::rpc::directory::listing::prepare(directory, request, observer_id)
                    .map(|(value, observation)| (value, observation, changes))
                    .map_err(Into::into)
            },
        )
        .await;
    let (value, mut observation, changes) = match prepared {
        Ok(prepared) => prepared,
        Err(error) => return context.respond(Err(error)),
    };
    let outbound = context.outbound.clone();
    context.respond(Ok(value))?;
    observation.activate();
    let observation = Arc::new(Mutex::new(observation));
    let directory = state.directory.clone();
    let runtime = state.runtime.clone();
    let read_runtime = runtime.clone();
    let read = move || {
        let runtime = read_runtime.clone();
        let directory = directory.clone();
        let observation = observation.clone();
        async move {
            let update = move |directory: &mut crate::directory::service::directory::Directory| {
                observation
                    .lock()
                    .map_err(|_| ErrorCode::RegistryIo)?
                    .update(directory)
                    .map_err(Into::into)
            };
            runtime
                .run_directory_read(Some(directory), ErrorCode::RegistryIo, update)
                .await
        }
    };
    let subscription = if let Some(changes) = changes {
        model::polling::Subscription::spawn_on_changes(runtime, outbound, changes, read)
    } else {
        model::polling::Subscription::spawn(runtime, outbound, read)
    };
    connection.directories.insert(id, subscription);
    Ok(())
}
