//! Launching OMP processes: probes, bare attaches and the opening of Agent sessions.

use std::collections::BTreeMap;

use domain::agent_runtime::{AgentPersistenceHandle, StoredAgentConfig};
use serde_json::{Value, json};
use tokio::time::Instant;

use crate::{
    LABEL, OmpClient, PROVIDER, config, history,
    interactions::Dialogs,
    roles,
    stream::Stream,
    transport::{Placement, Timeouts, Transport},
    usage,
};
use provider_core::ports::agent_session::{AgentSessionError, AgentSessionSpec};

use super::{
    Cancellation, Model, Session, Silence, Todos, TurnPhase, child_controls, command_catalog,
    persistence,
};

/// Start a disposable native capability reader in `cwd` that saves no session, bounded by
/// `timeouts`. Returns an invalid directory or startup failures.
pub(crate) async fn probe(
    client: &OmpClient,
    cwd: &str,
    timeouts: Timeouts,
) -> Result<Transport, AgentSessionError> {
    config::validate_spec(&AgentSessionSpec {
        provider: PROVIDER.to_owned(),
        cwd: cwd.to_owned(),
        config: StoredAgentConfig::default(),
        confinement: None,
        prompt_suggestions: false,
        workspace_id: None,
    })?;
    let launch = config::Launch {
        ephemeral: true,
        ..config::Launch::default()
    };
    start(client, cwd, &launch, Placement::default(), timeouts).await
}

/// Resume the session file `file` in a bare process placed as `spec` asks, with no Ait
/// extension or configuration, for one native session command such as `branch`. Returns an
/// invalid specification or startup failures.
pub(crate) async fn attach(
    client: &OmpClient,
    spec: &AgentSessionSpec,
    file: &str,
) -> Result<Transport, AgentSessionError> {
    config::validate_spec(spec)?;
    let launch = config::Launch {
        session: Some(file),
        ..config::Launch::default()
    };
    let timeouts = config::timeouts(&spec.config, client.timeouts);
    start(client, &spec.cwd, &launch, Placement::of(spec), timeouts).await
}

/// Spawn OMP with default settings and `launch`, and return it once it is ready. A failed
/// start closes the process.
async fn start(
    client: &OmpClient,
    cwd: &str,
    launch: &config::Launch<'_>,
    placement: Placement<'_>,
    timeouts: Timeouts,
) -> Result<Transport, AgentSessionError> {
    let args = config::launch_arguments(&StoredAgentConfig::default(), launch);
    let mut transport = Transport::spawn(client, cwd, &args, placement, timeouts)?;
    if let Err(error) = transport.initialize().await {
        let _ = transport.close().await;
        return Err(error);
    }
    Ok(transport)
}

/// Launch one session process for `config` and return it once its state is ready, with the
/// resume model and Fast selection in `launch` applied. A failed start closes the process.
pub(super) async fn connect(
    client: &OmpClient,
    cwd: &str,
    config: &StoredAgentConfig,
    launch: &config::Launch<'_>,
    placement: Placement<'_>,
) -> Result<(Transport, Value), AgentSessionError> {
    let mut args = config::launch_arguments(config, launch);
    let mut extensions = vec![persistence::extension()?];
    if client.vibe_host {
        extensions.push(crate::vibe::host::Host::extension()?);
    }
    for file in &extensions {
        args.extend([
            "--extension".to_owned(),
            file.path().to_string_lossy().into_owned(),
        ]);
    }
    let timeouts = config::timeouts(config, client.timeouts);
    let mut transport = Transport::spawn(client, cwd, &args, placement, timeouts)?;
    transport.retain_extensions(extensions);
    match prepare(&mut transport, launch).await {
        Ok(state) => Ok((transport, state)),
        Err(error) => {
            let _ = transport.close().await;
            Err(error)
        }
    }
}

async fn prepare(
    transport: &mut Transport,
    launch: &config::Launch<'_>,
) -> Result<Value, AgentSessionError> {
    transport.initialize().await?;
    // OMP sends structured `ask` dialogs only after this; OMP 18.18.8's HTML-form `ask` tool
    // still asks field by field, so a refusal only loses the fast path (O4).
    match transport
        .request("set_ask_dialog", json!({"enabled":true}))
        .await
    {
        Err(AgentSessionError::Rejected) => {
            tracing::debug!(provider = LABEL, "OMP refused set_ask_dialog");
        }
        result => {
            result?;
        }
    }
    subscribe_subagents(transport).await?;
    request_delta_updates(transport).await?;
    let mut state = transport.request("get_state", json!({})).await?;
    if let Some(model) = launch.resume_model {
        state = config::resume_model(transport, model, state).await?;
    }
    if let Some(enabled) = launch.fast {
        config::set_fast_mode(transport, &mut state, enabled).await?;
    }
    config::runtime(&state)?;
    Ok(state)
}

/// Subscribe to child session events, falling back to progress only, as Paseo does; an OMP
/// that refuses both still runs, without child timelines (D16).
async fn subscribe_subagents(transport: &mut Transport) -> Result<(), AgentSessionError> {
    for level in ["events", "progress"] {
        match transport
            .request("set_subagent_subscription", json!({"level":level}))
            .await
        {
            Err(AgentSessionError::Rejected) => {
                tracing::debug!(
                    provider = LABEL,
                    level,
                    "OMP refused a subagent subscription"
                );
            }
            result => return result.map(|_| ()),
        }
    }
    Ok(())
}

/// Ask OMP to send each `message_update` as its delta alone, as Paseo does (#13400).
///
/// OMP otherwise repeats the whole accumulated message in every update. Ait shows the delta
/// only, so a long reply, thought or tool-call argument stream costs quadratic output that
/// OMP has to spool while Ait falls behind, and OMP exits mid-turn when delivery fails. The
/// filter must name `events`; `null` keeps every event type. An OMP that predates the filter
/// refuses it, and one that predates `messageUpdates` echoes no mode: both keep sending full
/// updates, which are still shown.
///
/// # Errors
///
/// Returns transport failures; a refusal is not an error.
async fn request_delta_updates(transport: &mut Transport) -> Result<(), AgentSessionError> {
    match transport
        .request(
            "set_event_filter",
            json!({"events":null,"messageUpdates":"delta"}),
        )
        .await
    {
        Ok(active) if active["messageUpdates"] == "delta" => {}
        Ok(_) => {
            tracing::debug!(
                provider = LABEL,
                "OMP did not confirm delta message updates"
            );
        }
        Err(AgentSessionError::Rejected) => {
            tracing::debug!(provider = LABEL, "OMP refused set_event_filter");
        }
        Err(error) => return Err(error),
    }
    Ok(())
}

pub(crate) async fn open(
    client: &OmpClient,
    spec: &AgentSessionSpec,
    handle: Option<&AgentPersistenceHandle>,
) -> Result<Session, AgentSessionError> {
    open_scoped(client, spec, handle, None).await
}

/// Open a persistent worker with a native parentSession edge, validating it again on resume.
/// A missing or foreign journal is rejected before any worker input is sent.
pub(crate) async fn open_worker(
    client: &OmpClient,
    spec: &AgentSessionSpec,
    parent: &str,
    handle: Option<&AgentPersistenceHandle>,
) -> Result<Session, AgentSessionError> {
    open_scoped(client, spec, handle, Some(parent)).await
}

async fn connect_session(
    client: &OmpClient,
    spec: &AgentSessionSpec,
    session: Option<&str>,
) -> Result<(Transport, Value, Option<tempfile::NamedTempFile>), AgentSessionError> {
    // OMP refuses to start on a missing --model, so a resume keeps the session's model and
    // switches afterwards only to a listed one (D29).
    // The private startup overlay enables the RPC Goal driver and carries explicit roles;
    // omitted roles continue to inherit the native layered settings.
    let overlay = roles::overlay(&spec.config, true).await?;
    let overlay_path = overlay
        .as_ref()
        .map(|file| file.path().to_str().ok_or(AgentSessionError::Failed))
        .transpose()?;
    let launch = config::Launch {
        overlay: overlay_path,
        model: spec
            .config
            .model
            .as_deref()
            .filter(|_| session.is_none())
            .map(config::model_argument)
            .transpose()?,
        thinking: spec
            .config
            .thinking_option_id
            .as_deref()
            .and_then(config::thinking_level),
        session,
        resume_model: spec.config.model.as_deref().filter(|_| session.is_some()),
        fast: config::requested_fast_mode(&spec.config),
        ..config::Launch::default()
    };
    let (transport, state) = connect(
        client,
        &spec.cwd,
        &spec.config,
        &launch,
        Placement::of(spec),
    )
    .await?;
    Ok((transport, state, overlay))
}

/// Host tools OMP advertises before Vibe's own extension tools are appended.
pub(super) fn host_tools(mcp: Option<&crate::mcp::Mcp>) -> Vec<Value> {
    mcp.map_or_else(Vec::new, |mcp| mcp.definitions().to_vec())
}

async fn open_scoped(
    client: &OmpClient,
    spec: &AgentSessionSpec,
    handle: Option<&AgentPersistenceHandle>,
    parent: Option<&str>,
) -> Result<Session, AgentSessionError> {
    config::validate_spec(spec)?;
    let (journal, replayed) = match handle {
        Some(handle) => {
            let (journal, replayed) = history::resume(client, handle, &spec.cwd).await?;
            (Some(journal), replayed)
        }
        None => (None, None),
    };
    if let (Some(parent), Some(journal)) = (parent, &journal)
        && journal.header["parentSession"] != parent
    {
        return Err(AgentSessionError::Rejected);
    }
    let path = journal
        .as_ref()
        .map(|journal| journal.path.to_str().ok_or(AgentSessionError::Failed))
        .transpose()?;
    let persisted = replayed.is_some();
    let created_at = journal
        .as_ref()
        .and_then(|journal| journal.header["timestamp"].as_str())
        .map_or_else(|| chrono::Utc::now().to_rfc3339(), str::to_owned);
    let session = path.filter(|_| persisted);
    let (mut transport, mut state, overlay) = connect_session(client, spec, session).await?;
    if let Some(parent) = parent.filter(|_| handle.is_none()) {
        let changed = transport
            .request("new_session", json!({"parentSession":parent}))
            .await?;
        if changed["cancelled"] == true {
            return Err(AgentSessionError::Rejected);
        }
        state = transport.request("get_state", json!({})).await?;
    }
    let id = config::text(&state, "sessionId")?;
    if persisted && handle.is_some_and(|handle| handle.session_id != id) {
        return Err(AgentSessionError::Failed);
    }
    let mut stream = replayed.unwrap_or_else(|| Stream::new(id.to_owned(), client.images.clone()));
    let blobs = history::paths::blobs(client, Some(&spec.cwd))?;
    stream = stream.with_blobs(blobs.clone()).with_identity_lookups();
    // Restore current todos from OMP without replaying the transcript.
    stream.state_todos(&state);
    let mcp = crate::mcp::Mcp::open(&spec.config, &mut transport).await?;
    let mut vibe = if client.vibe_host {
        Some(crate::vibe::host::Host::new(
            client,
            spec,
            id,
            config::text(&state, "sessionFile")?,
            handle.and_then(|handle| handle.metadata.as_ref()?.get("aitVibeWorkers")),
        ))
    } else {
        None
    };
    if let Some(host) = &mut vibe {
        host.base_tools = host_tools(mcp.as_ref());
    }
    let mut commands = command_catalog::Commands::default();
    commands.observe_state(&state);
    let _ = commands.refresh(&mut transport);
    Ok(Session {
        client: client.clone(),
        transport,
        cwd: spec.cwd.clone(),
        state,
        config: spec.config.clone(),
        confinement: spec.confinement.clone(),
        workspace_id: spec.workspace_id.clone(),
        stream,
        dialogs: Dialogs::default(),
        active: None,
        pending_goal_start: None,
        closed: false,
        children: crate::subagents::Children::default().with_blobs(blobs),
        prompt_id: None,
        phase: TurnPhase::Idle,
        state_check: None,
        identity: None,
        next_state_check: Instant::now(),
        idle_without_outcome: None,
        cancellation: Cancellation::None,
        silence: Silence::new(),
        idle_abort: None,
        cancel_requests: BTreeMap::new(),
        input_requests: BTreeMap::new(),
        submitted: false,
        created_at,
        live: !persisted,
        todos: Todos::Current,
        usage: usage::Poller::default(),
        pending: BTreeMap::new(),
        child_controls: child_controls::Controls::default(),
        model: Model::Current,
        overlay,
        catalog: client.role_catalog(&spec.cwd).await.ok(),
        commands,
        vibe,
        mcp,
    })
}
