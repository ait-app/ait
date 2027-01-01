use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::Context;
mod agent_notices;
mod bot;
mod follow;
mod github;
mod hub;
mod layerfs_upkeep;
#[cfg(unix)]
mod mcp_socket;
mod notifications;
mod pr_follow;
mod push;
mod schedule;
mod voice;

use api::{Api, LocalAddress, Services};
use browser::broker::Broker;
use chrono::{SecondsFormat, Utc};
use domain::agent_runtime::registry::AgentRuntimeRegistry;
use filesystem::files::service::files::Files;
use filesystem::forge::local::{forge::LocalForge, github_projects::LocalGithubProjects};
use filesystem::forge::service::Forge;
use filesystem::git::local::{
    checkout::LocalCheckout, provisioning::LocalDirectorySource, turn_changes::GitTurnChanges,
    worktrees::LocalManagedWorktrees,
};
use filesystem::git::service::checkout::Checkout;
use filesystem::git::service::git_fetch::changes::CheckoutChanges;
use filesystem::workspace_runtime::WorkspaceRuntime;
use metadata::automation::local::LocalWorkspaceAutomation;
use metadata::automation::service::WorkspaceAutomation;
use metadata::daemon::service::{Daemon, DaemonRuntime};
use metadata::directory::service::directory::{Directory, DirectoryDependencies};
use metadata::directory::service::github_projects::GithubProjects;
use metadata::directory::service::workspace_names::WorkspaceNames;
use metadata::directory::service::workspace_state::WorkspaceState;
use metadata::labels::service::WorkspaceLabels;
use metadata::notepad::service::WorkspaceNotepads;
use metadata::worktrees::local::LocalDirectoryMeter;
use metadata::worktrees::service::storage::WorkspaceStorage;
use metadata::worktrees::service::workspace_recovery::WorkspaceRecovery;
use metadata::worktrees::service::worktrees::Worktrees;
use metadata::worktrees::service::worktrees::provisioning::WorkspaceWorktrees;
use model::LifecycleIntent;
use model::summary::SummaryGenerator;
use model::workspace::registry::{ProjectRegistry, WorkspaceRegistry};
use persistence::storage::agent_runtime::FileBackedAgentRuntimeRegistry;
use persistence::storage::daemon_config::FileDaemonConfigStore;
use persistence::storage::project_config::LocalProjectConfigStore;
use persistence::storage::project_icon::LocalProjectIconStore;
use persistence::storage::registry::{FileBackedProjectRegistry, FileBackedWorkspaceRegistry};
use persistence::storage::summary_config::LocalSummaryConfiguration;
use persistence::storage::workspace_labels::FileWorkspaceLabelStore;
use provider::Providers;
use provider::service::agent_execution::{AgentExecution, ExecutionDependencies};
use provider::service::agent_manager::AgentManager;
use provider::service::agent_mcp::AgentMcp;
use provider::service::agent_mcp::tokens::AgentTokens;
use provider::service::agent_runtime::AgentRuntimeDirectory;
use provider::service::workspace_attention::AgentWorkspaceAttention;
use provider::storage::usage_ledger::SqliteUsageLedger;
use tokio::net::TcpListener;

use crate::config::Config;
use crate::data_layout;
use crate::instance::InstanceLease;

type HostLink = host_link::service::Service<
    crate::device::HttpCenter,
    crate::device::Store,
    crate::device::StatusRelay,
>;

pub(super) struct Server {
    listener: TcpListener,
    #[cfg(unix)]
    mcp_socket: Option<mcp_socket::McpSocket>,
    api: Api,
    // Own the directory lock until all accepted connections have stopped.
    instance: Arc<InstanceLease>,
    managed: HostLink,
    publication: hub::Worker,
    /// Host usage ledger, closed off the async runtime after the API has stopped.
    usage_ledger: Option<Arc<SqliteUsageLedger>>,
    /// Agent records closed, with their deferred status written, before the lease is released.
    agent_status: FileBackedAgentRuntimeRegistry,
    /// Background `LayerFS` worktree upkeep task, stopped cleanly on shutdown or drop.
    layerfs_upkeep: layerfs_upkeep::Handle,
}

/// Process-owned listener and data-directory lease, retained across runtime restarts and diagnostics.
#[derive(Debug)]
pub(crate) struct Startup {
    listener: std::net::TcpListener,
    instance: Arc<InstanceLease>,
}

impl Startup {
    /// Reserve `listen` before creating state in `directory`, then acquire its exclusive lease.
    /// Returns listener or directory-lock errors without touching state on a port failure.
    pub(crate) fn bind(directory: &std::path::Path, listen: SocketAddr) -> anyhow::Result<Self> {
        let listener = match std::net::TcpListener::bind(listen) {
            Ok(listener) => listener,
            Err(_) if InstanceLease::held(directory) => {
                anyhow::bail!("server data directory is already in use")
            }
            Err(error) => return Err(error).context("bind server listener"),
        };
        listener
            .set_nonblocking(true)
            .context("configure server listener")?;
        let instance = Arc::new(InstanceLease::acquire(directory)?);
        Ok(Self { listener, instance })
    }

    /// Retain only the directory lease for diagnostics after the TCP listener has closed.
    pub(crate) fn lease(&self) -> Arc<InstanceLease> {
        self.instance.clone()
    }

    /// Assemble a new runtime over the reserved listener while retaining the process lease.
    /// Returns descriptor, storage, capability-assembly, or MCP-listener errors.
    pub(crate) async fn server(
        &self,
        config: Config,
        diagnostics: Option<Arc<dyn metadata::daemon::ports::DaemonDiagnostics>>,
    ) -> anyhow::Result<Server> {
        let listener = self
            .listener
            .try_clone()
            .context("retain server listener")?;
        let listener = TcpListener::from_std(listener).context("adopt server listener")?;
        let instance = Arc::new(self.instance.next_runtime()?);
        Server::assemble(config, diagnostics, listener, instance).await
    }
}

impl Server {
    #[cfg(test)]
    pub(crate) async fn bind(config: Config) -> anyhow::Result<Self> {
        let directory = config.data_dir.clone();
        let listen = config.listen;
        let startup = tokio::task::spawn_blocking(move || Startup::bind(&directory, listen))
            .await
            .context("join server instance acquisition")??;
        startup.server(config, None).await
    }

    async fn assemble(
        config: Config,
        diagnostics: Option<Arc<dyn metadata::daemon::ports::DaemonDiagnostics>>,
        listener: TcpListener,
        instance: Arc<InstanceLease>,
    ) -> anyhow::Result<Self> {
        let data_dir = config.data_dir.clone();
        #[cfg(not(unix))]
        anyhow::ensure!(
            config.mcp_socket.is_none(),
            "MCP sockets require a Unix platform"
        );
        #[cfg(unix)]
        let mcp_socket_path = config.mcp_socket.clone();
        let token = config.token.clone();
        let web_origins = config.web_origins.clone();
        let hub_notifications = config.hub_notifications;
        let address = listener
            .local_addr()
            .context("read server listener address")?;
        anyhow::ensure!(
            address.ip() == config.listen.ip()
                && (config.listen.port() == 0 || address.port() == config.listen.port()),
            "reserved server listener does not match startup configuration"
        );
        let agent_tokens = AgentTokens::new();
        let launch_agent_tokens = agent_tokens.clone();
        #[cfg(unix)]
        let mcp_socket = match mcp_socket_path {
            Some(path) => Some(mcp_socket::McpSocket::bind(&path).await?),
            None => None,
        };
        let launch_instance = instance.clone();
        let (composed, device, usage_ledger) = tokio::task::spawn_blocking(move || {
            let device = crate::device::load_state(&config.data_dir, launch_instance.server_id)?;
            let usage_ledger = open_usage_ledger(&config.data_dir);
            let mut composed = compose_services(
                &config,
                address,
                &launch_instance,
                launch_agent_tokens,
                usage_ledger.as_ref(),
            )?;
            if let Some(diagnostics) = diagnostics {
                let mut dependencies = composed.services.metadata.into_dependencies();
                dependencies.daemon = dependencies.daemon.with_diagnostics(diagnostics);
                composed.services.metadata = metadata::Service::new(dependencies);
            }
            Ok::<_, anyhow::Error>((composed, device, usage_ledger))
        })
        .await
        .context("join server initialization")??;
        let mut api = Api::new(
            address,
            instance.server_id.to_string(),
            instance.instance_id.to_string(),
            token,
            composed.services,
        )?
        .with_agent_tokens(agent_tokens)?
        .with_browser_origins(web_origins)?
        .with_share_store(Arc::new(persistence::storage::hub::FileOutbox::new(
            data_layout::hub_shares(&data_dir),
        )))?;
        let (store, state) = device;
        let center = crate::device::HttpCenter::new()?;
        let relay = crate::device::StatusRelay::new(
            api.claim_managed_relay()?,
            &data_dir,
            instance.clone(),
            center.clone(),
        );
        let managed =
            host_link::service::Service::new(center, store, relay, state, instance.instance_id);
        api.set_publication_control(managed.handle())?;
        let publication = hub::start(
            &api,
            composed.sources,
            &data_dir,
            instance.clone(),
            hub_notifications,
        )
        .await?;
        composed.follower.start(api.clone());
        Ok(Self {
            listener,
            #[cfg(unix)]
            mcp_socket,
            api,
            instance,
            managed,
            publication,
            usage_ledger,
            agent_status: composed.agent_status,
            layerfs_upkeep: composed.layerfs_upkeep,
        })
    }

    pub(crate) fn address(&self) -> SocketAddr {
        self.listener
            .local_addr()
            .expect("bound TCP listener has a local address")
    }

    pub(crate) async fn serve(
        self,
        shutdown: impl Future<Output = ()> + Send + 'static,
    ) -> anyhow::Result<Option<LifecycleIntent>> {
        let Self {
            listener,
            #[cfg(unix)]
            mcp_socket,
            api,
            instance,
            managed,
            publication,
            usage_ledger,
            agent_status,
            layerfs_upkeep,
        } = self;
        let cancel = tokio_util::sync::CancellationToken::new();
        let manager_cancel = cancel.clone();
        let manager = tokio::spawn(managed.run(manager_cancel));
        let result: anyhow::Result<()> = async {
            let shutdown_api = api.clone();
            let shutdown_manager = cancel.clone();
            let server = axum::serve(
                listener,
                api.router()
                    .into_make_service_with_connect_info::<LocalAddress>(),
            )
            .with_graceful_shutdown(async move {
                tokio::select! {
                    () = shutdown => {},
                    () = shutdown_api.wait_draining() => {},
                }
                shutdown_manager.cancel();
                shutdown_api.begin_shutdown();
            })
            .into_future();
            let socket_server = async {
                #[cfg(unix)]
                if let Some(socket) = mcp_socket {
                    return socket.serve(api.clone()).await;
                }
                api.wait_draining().await;
                Ok(())
            };
            tokio::pin!(server, socket_server);
            // Readiness changes in the signal future before HTTP acceptance stops.
            // Also clean up WS tasks if the HTTP server terminates with an error.
            let (result, socket_result) = tokio::select! {
                result = &mut server => (Some(result), None),
                result = &mut socket_server => (None, Some(result)),
                () = api.wait_draining() => (None, None),
            };
            api.begin_shutdown();
            tokio::time::timeout(Duration::from_secs(15), async {
                let tcp = async {
                    match result {
                        Some(result) => result,
                        None => server.await,
                    }
                };
                let socket = async {
                    match socket_result {
                        Some(result) => result,
                        None => socket_server.await,
                    }
                };
                let (result, socket_result, ()) = tokio::join!(tcp, socket, api.wait_closed());
                result.context("serve HTTP")?;
                socket_result
            })
            .await
            .context("server shutdown exceeded 15 seconds")??;
            Ok(())
        }
        .await;
        cancel.cancel();
        layerfs_upkeep.cancel();
        let manager_result = match tokio::time::timeout(Duration::from_secs(15), manager).await {
            Ok(joined) => joined.context("join publication manager"),
            Err(_) => Err(anyhow::anyhow!(
                "publication manager shutdown exceeded deadline"
            )),
        };
        let lifecycle_intent = api.lifecycle_intent();
        // Always flush publication, even when serving or the manager failed.
        publication.shutdown().await;
        // Drop routers and application storage before the data-directory instance lease.
        drop(api);
        // Closing waits for queued ledger writes, so it runs off the async runtime; any owner
        // that outlives this close drops without waiting.
        if let Some(ledger) = usage_ledger
            && tokio::task::spawn_blocking(move || ledger.close())
                .await
                .is_err()
        {
            tracing::error!("usage ledger close failed");
        }
        persist_agent_status(agent_status, result.is_ok()).await;
        drop(instance);
        // The serving error explains a failed shutdown better than its consequences.
        result?;
        manager_result?;
        Ok(lifecycle_intent)
    }
}

/// Write deferred Agent status while this process still owns the data directory.
///
/// After a complete shutdown (`finished`), closing stops owners that outlive this runtime from
/// overwriting a later runtime's file. A shutdown that timed out may still have the provider
/// worker settling sessions, so the store stays open for those writes and the next start
/// recovers from the unclosed file. Failures are logged; shutdown continues.
async fn persist_agent_status(agent_status: FileBackedAgentRuntimeRegistry, finished: bool) {
    let persisted = tokio::task::spawn_blocking(move || {
        if finished {
            agent_status.close()
        } else {
            agent_status.flush()
        }
    });
    match persisted.await {
        Ok(Ok(())) => {}
        Ok(Err(error)) => {
            tracing::error!(%error, "Agent status could not be written on shutdown");
        }
        Err(_) => tracing::error!("Agent status write did not complete"),
    }
}

/// Services and lifecycle handles assembled before the API starts accepting requests.
struct ComposedServices {
    services: Services,
    sources: hub::sources::Sources,
    agent_status: FileBackedAgentRuntimeRegistry,
    layerfs_upkeep: layerfs_upkeep::Handle,
    follower: pr_follow::Follower,
}

fn compose_services(
    config: &Config,
    address: SocketAddr,
    instance: &Arc<InstanceLease>,
    agent_tokens: Arc<AgentTokens>,
    usage_ledger: Option<&Arc<SqliteUsageLedger>>,
) -> anyhow::Result<ComposedServices> {
    let storage = open_directory_registries(config)?;
    let skills = compose_skills(&config.data_dir)?;
    let server_id = instance.server_id.to_string();
    let adapters = LocalAdapters::new(&config.data_dir);
    let ProviderSetup {
        providers,
        generator: summary_generator,
        names: workspace_names,
        presets: provider_presets,
    } = compose_providers(&config.data_dir, &storage, &adapters, usage_ledger);
    let (workspace, upkeep) =
        compose_workspace_services(&adapters, &storage, &server_id, &workspace_names);
    let (agent_mcp, scopes) = compose_agent_mcp(address, agent_tokens, &adapters.config);
    let daemon = compose_daemon(adapters.config.clone(), address, &server_id)?;
    let timeline = open_timeline(&config.data_dir)?;
    let terminals = compose_terminals(&config.data_dir, &storage);
    let (agent_activity, terminal_activity, layerfs_upkeep) =
        compose_layerfs_upkeep(upkeep, &storage, &timeline, &terminals);
    let (directory, runtime) = compose_active_directory(
        config,
        &adapters,
        &storage,
        server_id,
        DirectoryHooks {
            worktrees: &workspace.worktrees,
            workspace_names: &workspace_names,
            activities: [agent_activity, terminal_activity],
        },
    )?;
    let agent_execution = compose_provider(
        (
            storage.agents.clone(),
            timeline.clone(),
            agent_mcp,
            usage_ledger,
            adapters.turn_changes(),
        ),
        (&storage.workspaces, &storage.projects, &config.data_dir),
        instance,
        providers,
        (
            directory.clone(),
            summary_generator.clone(),
            workspace_names.clone(),
            workspace.automation.clone(),
            provider_presets,
        ),
    )?;
    let (schedules, bots, wait_observer) = compose_background(
        config,
        &agent_execution,
        (&storage.workspaces, &storage.projects, &storage.agents),
        (&directory, &workspace.worktrees, scopes, &adapters),
    )?;
    let filesystem = compose_filesystem(config, &storage, &runtime, &adapters);
    let follower = pr_follow::Follower {
        config: adapters.config,
        forge: adapters.forge,
        workspaces: storage.workspaces.clone(),
        agents: storage.agents.clone(),
        execution: agent_execution.clone(),
        timeline,
        runtime,
    };
    let metadata = compose_metadata(
        config,
        &storage,
        daemon,
        directory,
        workspace_names,
        workspace,
    )?;
    let provider = provider::Service::new(provider::Dependencies {
        execution: agent_execution.clone(),
        summary_generator,
        skills,
    });
    let voice = voice::compose(agent_execution, &config.data_dir)?;
    let services = Services {
        bot: bots,
        metadata,
        filesystem,
        provider,
        schedule: schedules,
        browser: Broker::default(),
        voice,
        terminal: terminals,
        wait_observer,
    };
    Ok(ComposedServices {
        services,
        sources: storage.publication_sources(),
        agent_status: storage.agents,
        layerfs_upkeep,
        follower,
    })
}

struct DirectoryHooks<'a> {
    worktrees: &'a Arc<Mutex<Worktrees>>,
    workspace_names: &'a WorkspaceNames,
    activities: [Arc<dyn model::workspace::attention::WorkspaceActivitySource>; 2],
}

fn compose_active_directory(
    config: &Config,
    adapters: &LocalAdapters,
    storage: &Registries,
    server_id: String,
    hooks: DirectoryHooks<'_>,
) -> anyhow::Result<(Directory, WorkspaceRuntime)> {
    let (directory, runtime) = compose_directory(config, adapters, storage, server_id)?;
    let mut directory = directory
        .with_worktrees(Arc::new(WorkspaceWorktrees::new(hooks.worktrees.clone())))
        .with_workspace_names(hooks.workspace_names.clone());
    for activity in hooks.activities {
        directory = directory.with_activity_source(activity);
    }
    Ok((directory, runtime))
}

fn compose_metadata(
    config: &Config,
    storage: &Registries,
    daemon: Daemon,
    directory: Directory,
    workspace_names: WorkspaceNames,
    workspace: WorkspaceServices,
) -> anyhow::Result<metadata::Service> {
    Ok(metadata::Service::new(metadata::Dependencies {
        workspace_names,
        push_tokens: compose_push(&config.data_dir, Arc::new(storage.agents.clone()))?,
        daemon,
        github_projects: GithubProjects::new(
            directory.clone(),
            Box::new(LocalGithubProjects::new()),
        ),
        directory,
        workspace_labels: compose_workspace_labels(config, &storage.workspaces)?,
        workspace_notepads: compose_workspace_notepads(config, &storage.workspaces),
        workspace_automation: workspace.automation,
        workspace_state: workspace.state,
        worktrees: workspace.worktrees,
        workspace_recovery: workspace.recovery,
        workspace_storage: workspace.storage,
    }))
}

/// Rebuild input activity that deferred `agents.json` writes lost in a crash, then persist it.
/// A cleanly closed or legacy file needs no recovery. It must run before Agent execution starts,
/// because `recover_turns` derives restart keys from the input timestamps. Recovery only restores
/// timestamps, so a failure is logged and startup continues with the stored state.
fn recover_agent_status(
    agents: &FileBackedAgentRuntimeRegistry,
    timeline: &provider::storage::timeline::Timeline,
) {
    let since = match agents.interrupted_since() {
        Ok(Some(since)) => since,
        Ok(None) => return,
        Err(error) => {
            tracing::warn!(%error, "Agent status change time is unreadable; skipping recovery");
            return;
        }
    };
    match provider::service::agent_runtime::status_recovery::recover_status(
        agents, timeline, &since,
    ) {
        Ok(0) => {}
        Ok(recovered) => {
            tracing::info!(
                recovered,
                "Recovered Agent input activity from the timeline"
            );
            if let Err(error) = agents.flush() {
                tracing::warn!(%error, "Recovered Agent status could not be written yet");
            }
        }
        Err(error) => tracing::warn!(?error, "Agent status recovery failed"),
    }
}

/// Compose the injected Agent MCP and the scoped-credential registry it issues from.
///
/// `tokens` must be the registry the API resolves Agent tokens from, and the returned registry
/// the one Bots and the scheduler use, so every session receives a credential that the MCP
/// route resolves.
fn compose_agent_mcp(
    address: SocketAddr,
    tokens: Arc<AgentTokens>,
    config: &FileDaemonConfigStore,
) -> (AgentMcp, Arc<::bot::mcp::Scopes>) {
    let scopes = ::bot::mcp::Scopes::new();
    let mcp = AgentMcp::new(address, tokens, Arc::new(config.clone()))
        .require_share_store()
        .with_scopes(scopes.clone());
    (mcp, scopes)
}

fn compose_workspace_labels(
    config: &Config,
    workspaces: &FileBackedWorkspaceRegistry,
) -> anyhow::Result<WorkspaceLabels> {
    Ok(WorkspaceLabels::new(Box::new(
        FileWorkspaceLabelStore::new(&config.data_dir, workspaces.clone()),
    ))?)
}

fn compose_workspace_notepads(
    config: &Config,
    workspaces: &FileBackedWorkspaceRegistry,
) -> WorkspaceNotepads {
    let store = persistence::storage::notepad::FileNotepadStore::new(data_layout::notepads(
        &config.data_dir,
    ));
    WorkspaceNotepads::new(Arc::new(store), Box::new(workspaces.clone()))
}

/// Background services and the port through which Agent reads report what a waiter has seen;
/// the port is for the API state.
type Background = (
    ::schedule::service::Schedules,
    ::bot::service::Bots,
    Option<Arc<dyn model::agent_wait::WaitObserver>>,
);

/// Compose the Bot and schedule services, feed Agent attention, terminal attention and
/// schedule run results into the Bots' notification inbox, and notify waiting Agents.
fn compose_background(
    config: &Config,
    execution: &AgentExecution,
    (workspaces, projects, agents): (
        &FileBackedWorkspaceRegistry,
        &FileBackedProjectRegistry,
        &FileBackedAgentRuntimeRegistry,
    ),
    (directory, worktrees, scopes, adapters): (
        &Directory,
        &Arc<Mutex<Worktrees>>,
        Arc<::bot::mcp::Scopes>,
        &LocalAdapters,
    ),
) -> anyhow::Result<Background> {
    let bots = bot::compose(
        &config.data_dir,
        workspaces,
        projects,
        execution.clone(),
        scopes.clone(),
        Arc::new(WorkspaceWorktrees::new(worktrees.clone())),
    )?;
    let notifier = notifications::Notifier::current(bots.clone());
    if let Some(notifier) = &notifier {
        notifier.forward_attention(&execution.events(), Arc::new(agents.clone()));
    } else {
        tracing::warn!("no async runtime; Workspace Bot notifications are disabled");
    }
    if let Ok(runtime) = tokio::runtime::Handle::try_current() {
        bots.attach_follow(
            &runtime,
            Arc::new(follow::ForgePulls {
                forge: Arc::new(Mutex::new(Forge::new(Box::new(adapters.forge.clone())))),
                workspaces: Arc::new(workspaces.clone()),
            }),
            Arc::new(follow::AgentWorkers {
                agents: Arc::new(agents.clone()),
                execution: execution.clone(),
            }),
        );
    } else {
        tracing::warn!("no async runtime; Workspace Bot tickets do not follow pull requests");
    }
    let schedules = schedule::compose(
        &config.data_dir,
        execution.clone(),
        directory.clone(),
        worktrees.clone(),
        (scopes, notifier),
    )?;
    let observer = compose_agent_notices(execution, agents, &adapters.config);
    Ok((schedules, bots, observer))
}

/// Start turning the status changes of waited-for Agents into notices for their waiters;
/// `None`, with a warning, outside an async runtime.
fn compose_agent_notices(
    execution: &AgentExecution,
    agents: &FileBackedAgentRuntimeRegistry,
    config: &FileDaemonConfigStore,
) -> Option<Arc<dyn model::agent_wait::WaitObserver>> {
    if tokio::runtime::Handle::try_current().is_err() {
        tracing::warn!("no async runtime; waiting Agents are not notified");
        return None;
    }
    Some(agent_notices::spawn(
        &execution.events(),
        Arc::new(agents.clone()),
        execution.clone(),
        Arc::new(config.clone()),
    ))
}

fn compose_filesystem(
    config: &Config,
    storage: &Registries,
    runtime: &WorkspaceRuntime,
    adapters: &LocalAdapters,
) -> filesystem::Service {
    let forge = runtime
        .forge_service(Box::new(adapters.forge.clone()))
        .with_review_cache(&config.data_dir)
        .with_workspaces(Arc::new(storage.workspaces.clone()));
    let (checkout, git_fetch) = compose_git(adapters, &storage.workspaces);
    let git_fetch = git_fetch
        .with_agent_turns(Arc::new(storage.agents.clone()))
        .with_checkout_changes(storage.checkout_changes.clone());
    filesystem::Service::new(filesystem::Dependencies {
        checkout,
        git_fetch,
        forge,
        files: compose_files(config),
    })
}

fn open_directory_registries(config: &Config) -> anyhow::Result<Registries> {
    let projects = FileBackedProjectRegistry::new(data_layout::projects(&config.data_dir));
    let workspaces = FileBackedWorkspaceRegistry::new(data_layout::workspaces(&config.data_dir));
    projects.initialize()?;
    workspaces.initialize()?;
    let changes = model::changes::Changes::default();
    let agents = FileBackedAgentRuntimeRegistry::new(data_layout::agents(&config.data_dir))
        .with_changes(changes.clone());
    agents.initialize()?;
    Ok(Registries {
        projects,
        workspaces,
        agents,
        changes,
        checkout_changes: CheckoutChanges::default(),
    })
}

struct Registries {
    projects: FileBackedProjectRegistry,
    workspaces: FileBackedWorkspaceRegistry,
    agents: FileBackedAgentRuntimeRegistry,
    changes: model::changes::Changes,
    /// Checkouts the Workspace runtime cache saw change, read by the checkout status publisher.
    checkout_changes: CheckoutChanges,
}

impl Registries {
    fn publication_sources(&self) -> hub::sources::Sources {
        hub::sources::Sources {
            projects: Arc::new(self.projects.clone()),
            workspaces: Arc::new(self.workspaces.clone()),
            agents: Arc::new(self.agents.clone()),
            changes: self.changes.clone(),
        }
    }
}

fn compose_terminals(
    data_dir: &std::path::Path,
    storage: &Registries,
) -> terminal::service::Terminals {
    let mut terminals = terminal::service::Terminals::new(
        Box::new(storage.workspaces.clone()),
        Box::new(storage.projects.clone()),
        terminal_runtime(data_dir),
    );
    terminals.set_directory_changes(storage.changes.clone());
    let adopted = terminals.adopt();
    if adopted > 0 {
        tracing::info!(adopted, "terminals adopted from the terminal host");
    }
    terminals
}

/// PTYs live in a terminal host started from this executable, so they outlive the daemon
/// (ADR-345). Without one, terminals run inside the daemon and end with it.
fn terminal_runtime(data_dir: &std::path::Path) -> Box<dyn terminal::ports::Runtime> {
    // Unit tests run inside the test harness, which cannot serve as a terminal host.
    #[cfg(all(unix, not(test)))]
    {
        let socket = data_layout::terminal_host_socket(data_dir);
        if let Ok(Ok(runtime)) = std::env::current_exe()
            .map(|executable| terminal::host::HostRuntime::connect(&socket, &executable))
        {
            return Box::new(runtime);
        }
        tracing::warn!("terminal host unavailable; terminals end with the daemon");
    }
    #[cfg(any(not(unix), test))]
    let _ = data_dir;
    Box::new(terminal::local::LocalRuntime)
}

/// The live daemon configuration and the local Git and forge adapters shared by every Host
/// service: one set of diff caches, live configuration for worktree lookups, and one forge host
/// cache.
struct LocalAdapters {
    config: FileDaemonConfigStore,
    worktrees: std::path::PathBuf,
    checkout: LocalCheckout,
    forge: LocalForge,
}

impl LocalAdapters {
    fn new(data_dir: &std::path::Path) -> Self {
        let config = FileDaemonConfigStore::with_defaults(data_layout::daemon_config(data_dir));
        let worktrees = data_layout::worktrees(data_dir);
        Self {
            checkout: LocalCheckout::new(worktrees.clone())
                .with_daemon_config(Arc::new(config.clone())),
            config,
            forge: github::forge(),
            worktrees,
        }
    }

    /// The managed worktrees with live configuration.
    fn managed_worktrees(&self) -> LocalManagedWorktrees {
        LocalManagedWorktrees::new(self.worktrees.clone(), Arc::new(self.forge.clone()))
            .with_daemon_config(Arc::new(self.config.clone()))
    }

    /// The working tree change observer wired to live managed worktrees.
    fn turn_changes(&self) -> GitTurnChanges {
        GitTurnChanges::default().with_worktrees(self.managed_worktrees())
    }
}

fn compose_git(
    adapters: &LocalAdapters,
    workspace_registry: &FileBackedWorkspaceRegistry,
) -> (Checkout, filesystem::git::service::git_fetch::GitFetch) {
    let checkout = Checkout::new(Box::new(adapters.checkout.clone()))
        .with_workspace_registry(Arc::new(workspace_registry.clone()));
    let fetch = filesystem::git::service::git_fetch::GitFetch::new(Arc::new(
        filesystem::git::local::git_fetch::LocalGitFetch::new(adapters.worktrees.clone()),
    ));
    (checkout, fetch)
}

struct UpkeepHooks {
    managed_worktrees: LocalManagedWorktrees,
    automation: LocalWorkspaceAutomation,
    automation_changes: model::changes::Changes,
}

struct WorkspaceServices {
    automation: Arc<Mutex<WorkspaceAutomation>>,
    state: WorkspaceState,
    recovery: WorkspaceRecovery,
    storage: WorkspaceStorage,
    worktrees: Arc<Mutex<Worktrees>>,
}

fn compose_workspace_services(
    adapters: &LocalAdapters,
    storage: &Registries,
    server_id: &str,
    workspace_names: &WorkspaceNames,
) -> (WorkspaceServices, UpkeepHooks) {
    let managed = adapters.managed_worktrees();
    let worktrees = Arc::new(Mutex::new(
        compose_worktrees(
            managed.clone(),
            &storage.projects,
            &storage.workspaces,
            server_id,
        )
        .with_workspace_names(Arc::new(workspace_names.clone())),
    ));
    let automation_changes = model::changes::Changes::default();
    let automation_runtime = LocalWorkspaceAutomation::new(Arc::new(LocalProjectConfigStore))
        .with_activity_changes(automation_changes.clone());
    let workspace_automation = Arc::new(Mutex::new(WorkspaceAutomation::new(
        Box::new(storage.workspaces.clone()),
        Box::new(automation_runtime.clone()),
    )));
    let workspace_state = WorkspaceState::new(
        Box::new(AgentWorkspaceAttention::new(Box::new(
            storage.agents.clone(),
        ))),
        Box::new(storage.workspaces.clone()),
    );
    let shared_storage = Arc::new(managed.clone());
    let workspace_storage = WorkspaceStorage::new(
        Box::new(storage.workspaces.clone()),
        Box::new(managed.clone()),
        Arc::new(LocalDirectoryMeter::default().with_shared_storage(shared_storage.clone())),
    )
    .with_shared_storage(shared_storage);
    let workspace_recovery = WorkspaceRecovery::new(
        Box::new(storage.workspaces.clone()),
        Box::new(storage.projects.clone()),
        Box::new(managed.clone()),
    );
    (
        WorkspaceServices {
            automation: workspace_automation,
            state: workspace_state,
            recovery: workspace_recovery,
            storage: workspace_storage,
            worktrees,
        },
        UpkeepHooks {
            managed_worktrees: managed,
            automation: automation_runtime,
            automation_changes,
        },
    )
}

struct ProviderSetup {
    providers: Providers,
    generator: Arc<dyn SummaryGenerator>,
    names: WorkspaceNames,
    presets: provider::service::presets::PresetService,
}

/// Share the same live configuration between foreground launches, summaries and presets.
fn compose_providers(
    data_dir: &std::path::Path,
    storage: &Registries,
    adapters: &LocalAdapters,
    usage_ledger: Option<&Arc<SqliteUsageLedger>>,
) -> ProviderSetup {
    let config_store = &adapters.config;
    let registry = &storage.workspaces;
    let commands = config_store.clone();
    let workspaces = registry.clone();
    let mut providers = provider_builtin::providers_with_launch_commands(
        data_dir,
        move |provider| commands.provider_launch_command(provider).ok(),
        move |id| {
            let workspace = workspaces.get(id).ok()??;
            match workspace.super_workspace {
                None => Some(Vec::new()),
                Some(group) if group.members.is_empty() => None,
                Some(group) => Some(
                    group
                        .members
                        .into_iter()
                        .map(|member| member.worktree_root.into())
                        .collect(),
                ),
            }
        },
    );
    if let Some(ledger) = usage_ledger {
        providers = providers.with_usage_ledger(ledger.clone());
    }
    let summary_generator = providers.summary_generator(Arc::new(LocalSummaryConfiguration::new(
        Arc::new(config_store.clone()),
    )));
    let workspace_names = WorkspaceNames::new(
        Arc::new(registry.clone()),
        api::summary_source(summary_generator.clone()),
        Arc::new(adapters.checkout.clone()),
    );
    let presets = provider::service::presets::PresetService::new(Arc::new(config_store.clone()));
    ProviderSetup {
        providers,
        generator: summary_generator,
        names: workspace_names,
        presets,
    }
}

fn compose_directory(
    config: &Config,
    adapters: &LocalAdapters,
    storage: &Registries,
    server_id: String,
) -> anyhow::Result<(Directory, WorkspaceRuntime)> {
    let creations =
        persistence::storage::creation::open(&data_layout::creation_receipts(&config.data_dir))
            .map_err(|_| anyhow::anyhow!("initialize creation receipts"))?;
    let directory = Directory::new(DirectoryDependencies {
        projects: Box::new(storage.projects.clone()),
        workspaces: Box::new(storage.workspaces.clone()),
        source: Box::new(LocalDirectorySource),
        config_store: Box::new(LocalProjectConfigStore),
        icon_store: Box::new(LocalProjectIconStore::new(
            data_layout::project_icons(&config.data_dir),
            &config.data_dir,
        )),
        server_id,
    })
    .with_changes(storage.changes.clone())
    .with_creations(creations);
    // Checkout facts wake only Workspace directory observers, not Agent or Hub projections.
    let runtime = WorkspaceRuntime::new(
        Box::new(adapters.checkout.clone()),
        Box::new(adapters.forge.clone()),
    )
    .with_checkout_changes(storage.checkout_changes.clone());
    let runtime = match directory.workspace_changes() {
        Some(workspace_changes) => runtime.with_changes(workspace_changes),
        None => runtime,
    };
    Ok((
        directory.with_runtime_source(Arc::new(runtime.clone())),
        runtime,
    ))
}

/// How long daemon startup waits for `LayerFS` worktrees to be mounted again.
const STARTUP_REMOUNT_LIMIT: Duration = Duration::from_secs(20);

fn compose_worktrees(
    managed: LocalManagedWorktrees,
    projects: &FileBackedProjectRegistry,
    workspaces: &FileBackedWorkspaceRegistry,
    server_id: &str,
) -> Worktrees {
    managed.remount_worktrees_within(STARTUP_REMOUNT_LIMIT);
    adopt_saved_bases(&managed, workspaces);
    purge_removed_worktrees(managed.clone());
    let worktrees = Worktrees::new(
        Box::new(projects.clone()),
        Box::new(workspaces.clone()),
        Box::new(managed),
        server_id.to_owned(),
    );
    // Left active by a daemon that did not archive it with its last super workspace.
    worktrees.archive_empty_super_project(&Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true));
    worktrees
}

/// Shared Workspace activity sources and the background `LayerFS` upkeep handle built from them.
type UpkeepSources = (
    Arc<dyn model::workspace::attention::WorkspaceActivitySource>,
    Arc<dyn model::workspace::attention::WorkspaceActivitySource>,
    layerfs_upkeep::Handle,
);

fn compose_layerfs_upkeep(
    hooks: UpkeepHooks,
    storage: &Registries,
    timeline: &provider::storage::timeline::Timeline,
    terminals: &terminal::service::Terminals,
) -> UpkeepSources {
    let agent_activity: Arc<dyn model::workspace::attention::WorkspaceActivitySource> = Arc::new(
        AgentWorkspaceAttention::new(Box::new(storage.agents.clone()))
            .with_timeline(timeline.clone()),
    );
    let terminal_activity: Arc<dyn model::workspace::attention::WorkspaceActivitySource> =
        Arc::new(terminals.activity_source());
    let handle = layerfs_upkeep::spawn(layerfs_upkeep::UpkeepDependencies {
        managed: hooks.managed_worktrees,
        workspaces: Arc::new(storage.workspaces.clone()),
        agents: Arc::new(storage.agents.clone()),
        activity_sources: vec![agent_activity.clone(), terminal_activity.clone()],
        automation: hooks.automation,
        directory_changes: storage.changes.subscribe(),
        automation_changes: hooks.automation_changes.subscribe(),
    });
    (agent_activity, terminal_activity, handle)
}

/// Delete, on a background thread, archived checkouts an earlier run did not finish deleting.
fn purge_removed_worktrees(managed: LocalManagedWorktrees) {
    let spawned = std::thread::Builder::new()
        .name("worktree-trash-purge".to_owned())
        .spawn(move || managed.purge_removed());
    if let Err(error) = spawned {
        tracing::warn!(%error, "could not start trashed worktree purge");
    }
}

/// Give worktrees that have no base branch of their own the base their workspace saved: the
/// ones created before bases were recorded. A worktree that needs nothing costs a few small
/// file reads and no Git command, so this runs on every start.
fn adopt_saved_bases(managed: &LocalManagedWorktrees, workspaces: &FileBackedWorkspaceRegistry) {
    match workspaces.list() {
        Ok(records) => {
            let adopted = managed.adopt_saved_bases(&records);
            if adopted > 0 {
                tracing::info!(
                    adopted,
                    "recorded saved base branches for existing worktrees"
                );
            }
        }
        Err(error) => {
            tracing::warn!(%error, "could not read workspaces to record their base branches");
        }
    }
}

fn compose_daemon(
    config_store: FileDaemonConfigStore,
    address: SocketAddr,
    server_id: &str,
) -> anyhow::Result<Daemon> {
    let daemon = Daemon::new(
        DaemonRuntime {
            server_id: server_id.to_owned(),
            version: Some(model::BUILD_VERSION.to_owned()),
            pid: std::process::id(),
            executable: std::env::current_exe()
                .context("resolve server executable")?
                .to_string_lossy()
                .into_owned(),
            started_at: Some(Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)),
            listen: address.to_string(),
        },
        Box::new(config_store),
    );
    let daemon = daemon.with_host_sampler(Box::new(
        metadata::daemon::local::LocalHostSampler::default(),
    ));
    daemon.get_config().context("initialize daemon config")?;
    Ok(daemon)
}

fn open_timeline(
    data_dir: &std::path::Path,
) -> anyhow::Result<provider::storage::timeline::Timeline> {
    provider::storage::timeline::Timeline::open(&data_layout::timeline(data_dir))
        .map_err(|_| anyhow::anyhow!("initialize Agent timeline"))
}

/// Open the independent BTW store under `data_dir`, preserving side-question receipts.
fn open_side_store(
    data_dir: &std::path::Path,
) -> anyhow::Result<provider::storage::side::SideStore> {
    provider::storage::side::SideStore::open(&data_layout::side_questions(data_dir))
        .map_err(|_| anyhow::anyhow!("initialize Agent side-question store"))
}

/// Open `agents/usage.sqlite3` under `data_dir`, queueing recovery of calls left running.
///
/// Returns `None` after logging the failure, so the host starts without recording calls.
fn open_usage_ledger(data_dir: &std::path::Path) -> Option<Arc<SqliteUsageLedger>> {
    match SqliteUsageLedger::open_at_startup(data_dir) {
        Ok(ledger) => Some(Arc::new(ledger)),
        Err(error) => {
            tracing::error!(%error, "usage ledger unavailable; provider calls are not recorded");
            None
        }
    }
}

fn compose_provider(
    agent_runtime: (
        FileBackedAgentRuntimeRegistry,
        provider::storage::timeline::Timeline,
        AgentMcp,
        Option<&Arc<SqliteUsageLedger>>,
        GitTurnChanges,
    ),
    registries: (
        &FileBackedWorkspaceRegistry,
        &FileBackedProjectRegistry,
        &std::path::Path,
    ),
    instance: &Arc<InstanceLease>,
    providers: Providers,
    metadata: (
        Directory,
        Arc<dyn SummaryGenerator>,
        WorkspaceNames,
        Arc<Mutex<WorkspaceAutomation>>,
        provider::service::presets::PresetService,
    ),
) -> anyhow::Result<AgentExecution> {
    let (directory, generator, names, workspace_automation, presets) = metadata;
    let (agent_runtime_registry, timeline, mcp, usage_ledger, turn_changes) = agent_runtime;
    recover_agent_status(&agent_runtime_registry, &timeline);
    let (workspace_registry, project_registry, data_dir) = registries;
    let mut manager = AgentManager::new(Box::new(agent_runtime_registry.clone()))
        .with_agent_mcp(mcp)
        .with_side_store(open_side_store(data_dir)?)
        .with_catalog_cache(data_layout::provider_catalog(data_dir))
        .with_timeline(timeline)
        .with_creations(directory.creations())
        .with_summary_generation(generator)
        .with_turn_changes(Arc::new(turn_changes))
        .with_workspace_names(Arc::new(names))
        .with_workspaces(Arc::new(workspace_registry.clone()))
        .with_data_directory(data_dir.to_path_buf())
        .with_daemon_config(presets.daemon_config())
        .with_presets(presets);
    if let Some(ledger) = usage_ledger {
        manager = manager.with_usage_ledger(ledger.clone());
    }
    providers.register(&mut manager)?;
    let execution = AgentExecution::spawn(ExecutionDependencies {
        manager,
        directory: AgentRuntimeDirectory::new(
            Box::new(agent_runtime_registry.clone()),
            Box::new(workspace_registry.clone()),
            Box::new(project_registry.clone()),
        )
        .with_directory_sync(directory.directory_sync()),
        registry: Box::new(agent_runtime_registry),
        workspaces: Box::new(workspace_registry.clone()),
        lifetime: instance.clone(),
        import_directory: Some(Arc::new(directory)),
        workspace_automation: Some(Arc::new(
            metadata::collaboration::SharedWorkspaceSetup::new(workspace_automation),
        )),
        projects: Box::new(project_registry.clone()),
    })
    .context("start Provider worker")?;
    // No client should wait for a cold Provider probe; a failure leaves discovery on demand.
    if let Err(error) = execution.warm_providers() {
        tracing::warn!(?error, "provider.catalog.warm_failed");
    }
    Ok(execution)
}

#[cfg(test)]
mod tests;

fn compose_push(
    data_dir: &std::path::Path,
    agents: Arc<dyn AgentRuntimeRegistry>,
) -> anyhow::Result<metadata::push::service::PushTokens> {
    let tokens = metadata::push::service::PushTokens::open(
        Box::new(persistence::storage::push::FileTokenStore::new(
            data_layout::push_tokens(data_dir),
        )),
        Utc::now().timestamp_millis(),
    )
    .map_err(|_| anyhow::anyhow!("initialize push token leases"))?;
    Ok(tokens.with_delivery(
        push::NativePush::from_environment(|name| std::env::var(name).ok())?,
        agents,
    ))
}

fn compose_skills(data: &std::path::Path) -> anyhow::Result<provider::skills::service::Skills> {
    let data = data
        .canonicalize()
        .context("resolve skills data directory")?;
    let home = std::env::var_os("AIT_SERVER_SKILLS_HOME")
        .or_else(|| std::env::var_os("HOME"))
        .map_or_else(|| data_layout::agent_home(&data), std::path::PathBuf::from);
    let source = std::env::var_os("AIT_SERVER_SKILLS_BUNDLE").map_or_else(
        || data_layout::skills_bundle(&data),
        std::path::PathBuf::from,
    );
    let targets = [".agents/skills", ".claude/skills", ".codex/skills"].map(|path| home.join(path));
    let store = provider::skills::local::LocalSkills::new(
        &source,
        &targets,
        &data_layout::skills_state(&data),
    )
    .map_err(|error| anyhow::anyhow!("invalid skills configuration: {error:?}"))?
    .with_bundled();
    let mut skills = provider::skills::service::Skills::new(Box::new(store));
    if let Err(error) = skills.distribute() {
        tracing::warn!(?error, "automatic Agent skill distribution failed");
    }
    Ok(skills)
}

fn compose_files(config: &Config) -> Files {
    Files::new(Box::new(filesystem::files::local::LocalFiles::new(
        std::env::var_os("HOME").map_or_else(|| config.data_dir.clone(), std::path::PathBuf::from),
        &config.data_dir,
    )))
}
