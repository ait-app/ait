//! Serialized management of the MCP servers in every CLI's user-level configuration.

/// Client methods implemented by this component; owner-only, since they read credentials and
/// decide which programs the CLIs run.
pub(crate) const METHODS: &[MethodSpec] = &[
    MethodSpec::request("agent.mcp.list.request"),
    MethodSpec::request("agent.mcp.get.request"),
    MethodSpec::request("agent.mcp.set_enabled.request"),
    MethodSpec::request("agent.mcp.save.request"),
    MethodSpec::request("agent.mcp.remove.request"),
];

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use model::ErrorCode;
use model::methods::{Method, MethodSpec, split};
use model::rpc::{decode, encode};
use provider_core::ports::native_mcp::{McpEdit, McpTransport, NativeMcp};
use serde_json::Value;

use super::inventory::{Held, Inventory, Source, Status, preferred, valid_new_name};
use super::plan::Plan;
use super::protocol::{
    Cell, Config, GetRequest, GetResponse, Mode, ProviderInfo, RemoveRequest, SaveRequest, Secrets,
    ServerInfo, SetEnabledRequest, Snapshot, State,
};

/// The host's own file of set-aside entries, in the data directory.
const PARKED_FILE: &str = "parked-mcp-servers.json";
/// Fresh reads attempted when a CLI rewrites its file while a change is being written.
const ATTEMPTS: usize = 3;
/// Longest existing name that can still be addressed.
const MAX_EXISTING_NAME: usize = 256;

/// MCP server coordinator; the host serializes access under its service lock.
#[derive(Debug)]
pub struct McpServers {
    sources: Vec<Source>,
    parked: PathBuf,
}

impl McpServers {
    /// Manage the CLIs in `sources`, given as provider id and configuration port in display
    /// order, keeping set-aside entries under `data_dir`.
    #[must_use]
    pub fn new(sources: Vec<(String, Box<dyn NativeMcp>)>, data_dir: &Path) -> Self {
        Self {
            sources: sources
                .into_iter()
                .map(|(id, native)| Source { id, native })
                .collect(),
            parked: data_dir.join(PARKED_FILE),
        }
    }

    /// Handle one `agent.mcp.<operation>` request from fresh reads of every file.
    ///
    /// # Arguments
    /// * `method` - The request's method, unconsumed.
    /// * `params` - Request parameters.
    ///
    /// # Errors
    /// Returns validation errors, `McpNotFound`, `McpUnsupported`, `McpConflict` or `McpIo`.
    /// Errors never carry configuration contents.
    pub fn execute(&mut self, method: &Method, params: Value) -> Result<Value, ErrorCode> {
        let (root, path) = method.split();
        let ("agent", ("mcp", operation)) = (root, split(path)) else {
            return Err(ErrorCode::MethodNotFound);
        };
        match operation {
            "list" => {
                if !params.as_object().is_some_and(serde_json::Map::is_empty) {
                    return Err(ErrorCode::InvalidMessage);
                }
            }
            "get" => return self.get(&decode(params)?),
            "set_enabled" => {
                let request: SetEnabledRequest = decode(params)?;
                self.apply(|inventory, plan| set_enabled(inventory, plan, &request))?;
            }
            "save" => {
                let request: SaveRequest = decode(params)?;
                self.apply(|inventory, plan| save(inventory, plan, &request))?;
            }
            "remove" => {
                let request: RemoveRequest = decode(params)?;
                self.apply(|inventory, plan| remove(inventory, plan, &request.name))?;
            }
            _ => return Err(ErrorCode::MethodNotFound),
        }
        encode(snapshot(&self.load()), ErrorCode::McpIo)
    }

    fn load(&self) -> Inventory<'_> {
        Inventory::load(&self.sources, &self.parked)
    }

    /// Plan a change from a fresh read and commit it, starting over when a file changed meanwhile.
    fn apply(
        &self,
        change: impl Fn(&Inventory<'_>, &mut Plan<'_>) -> Result<(), ErrorCode>,
    ) -> Result<(), ErrorCode> {
        for _ in 0..ATTEMPTS {
            let inventory = self.load();
            let mut plan = Plan::new(&inventory, &self.parked);
            change(&inventory, &mut plan)?;
            match plan.commit() {
                Err(ErrorCode::McpConflict) => {}
                outcome => return outcome,
            }
        }
        Err(ErrorCode::McpConflict)
    }

    fn get(&self, request: &GetRequest) -> Result<Value, ErrorCode> {
        let inventory = self.load();
        let holders = inventory.holders(&request.name).filter(|(index, _)| {
            request
                .provider
                .as_ref()
                .is_none_or(|id| inventory.sources[*index].id == *id)
        });
        let (index, held) = preferred(holders).ok_or(ErrorCode::McpNotFound)?;
        let transport = held.transport.as_ref().ok_or(ErrorCode::McpUnsupported)?;
        encode(
            GetResponse {
                name: request.name.clone(),
                provider: inventory.sources[index].id.clone(),
                config: masked(transport),
            },
            ErrorCode::McpIo,
        )
    }
}

/// The definition with every environment and header value withheld.
fn masked(transport: &McpTransport) -> Config {
    let mask = |values: &BTreeMap<String, String>| -> Secrets {
        values.keys().map(|name| (name.clone(), None)).collect()
    };
    match transport {
        McpTransport::Stdio {
            command,
            args,
            env,
            cwd,
        } => Config::Stdio {
            command: command.clone(),
            args: args.clone(),
            cwd: cwd.clone(),
            env: mask(env),
        },
        McpTransport::Remote {
            sse: false,
            url,
            headers,
        } => Config::Http {
            url: url.clone(),
            headers: mask(headers),
        },
        McpTransport::Remote {
            sse: true,
            url,
            headers,
        } => Config::Sse {
            url: url.clone(),
            headers: mask(headers),
        },
    }
}

/// A summary safe to show: the program without arguments, or the address without credentials,
/// query and fragment.
fn endpoint(transport: &McpTransport) -> String {
    match transport {
        McpTransport::Stdio { command, .. } => command.clone(),
        McpTransport::Remote { url, .. } => url::Url::parse(url)
            .ok()
            .filter(url::Url::has_host)
            .map_or_else(String::new, |mut url| {
                url.set_query(None);
                url.set_fragment(None);
                // Both succeed for an address with a host.
                let _ = url.set_username("");
                let _ = url.set_password(None);
                url.to_string()
            }),
    }
}

fn server(inventory: &Inventory<'_>, name: &str) -> ServerInfo {
    let holders: Vec<_> = inventory.holders(name).map(|(_, held)| held).collect();
    let shown = inventory
        .shown(name)
        .and_then(|held| held.transport.as_ref());
    let secret_keys: BTreeSet<&String> = holders
        .iter()
        .filter_map(|held| held.transport.as_ref())
        .flat_map(|transport| match transport {
            McpTransport::Stdio { env, .. } => env.keys(),
            McpTransport::Remote { headers, .. } => headers.keys(),
        })
        .collect();
    let cells = inventory
        .providers
        .iter()
        .enumerate()
        .filter(|(_, provider)| provider.status == Status::Ready)
        .map(|(index, provider)| {
            let state = match provider.servers.get(name) {
                Some(held) if held.enabled => State::Enabled,
                Some(_) => State::Disabled,
                None if holders
                    .iter()
                    .any(|held| inventory.can_copy(held, name, index)) =>
                {
                    State::Absent
                }
                None => State::Unsupported,
            };
            Cell {
                provider: inventory.sources[index].id.clone(),
                state,
            }
        })
        .collect();
    ServerInfo {
        name: name.to_owned(),
        kind: shown.map_or(super::protocol::Kind::Unknown, |transport| {
            transport.kind().into()
        }),
        endpoint: shown.map_or_else(String::new, endpoint),
        secret_keys: secret_keys.into_iter().cloned().collect(),
        differs: holders
            .windows(2)
            .any(|pair| pair[0].transport != pair[1].transport),
        cells,
    }
}

fn snapshot(inventory: &Inventory<'_>) -> Snapshot {
    let providers = inventory
        .sources
        .iter()
        .zip(&inventory.providers)
        .map(|(source, provider)| ProviderInfo {
            id: source.id.clone(),
            status: provider.status,
            config_path: source
                .native
                .files()
                .last()
                .map_or_else(String::new, |path| path.display().to_string()),
            transports: source
                .native
                .transports()
                .iter()
                .map(|kind| (*kind).into())
                .collect(),
            supports_cwd: source.native.supports_cwd(),
        })
        .collect();
    let servers = inventory
        .names()
        .into_iter()
        .map(|name| server(inventory, name))
        .collect();
    Snapshot { providers, servers }
}

/// The index of a CLI whose configuration can be changed.
fn ready(inventory: &Inventory<'_>, id: &str) -> Result<usize, ErrorCode> {
    let index = inventory.index(id).ok_or(ErrorCode::InvalidMessage)?;
    match inventory.providers[index].status {
        Status::Ready => Ok(index),
        Status::Missing => Err(ErrorCode::McpUnsupported),
        Status::Unreadable => Err(ErrorCode::McpIo),
    }
}

/// The definition to copy to `target`: every holder must agree on the connection.
fn copy_source<'a>(
    inventory: &'a Inventory<'_>,
    name: &'a str,
    target: usize,
) -> Result<&'a Held, ErrorCode> {
    let holders: Vec<_> = inventory.holders(name).map(|(_, held)| held).collect();
    if holders.is_empty() {
        return Err(ErrorCode::McpNotFound);
    }
    if holders
        .windows(2)
        .any(|pair| pair[0].transport != pair[1].transport)
    {
        return Err(ErrorCode::McpConflict);
    }
    holders
        .into_iter()
        .find(|held| inventory.can_copy(held, name, target))
        .ok_or(ErrorCode::McpUnsupported)
}

fn set_enabled(
    inventory: &Inventory<'_>,
    plan: &mut Plan<'_>,
    request: &SetEnabledRequest,
) -> Result<(), ErrorCode> {
    let SetEnabledRequest {
        name,
        provider,
        enabled,
    } = request;
    let index = ready(inventory, provider)?;
    let by_removal = inventory.sources[index].native.disables_by_removal();
    match inventory.providers[index].servers.get(name) {
        Some(held) if held.enabled == *enabled => Ok(()),
        Some(held) if held.parked => {
            plan.native(index, name, McpEdit::Restore(&held.raw))?;
            plan.unpark(provider, name)
        }
        Some(held) if by_removal => {
            // Stored before it is removed, so the definition is never only in memory.
            plan.park(index, name, held.raw.clone())?;
            plan.native(index, name, McpEdit::Remove)
        }
        Some(_) => plan.native(index, name, McpEdit::SetEnabled(*enabled)),
        None if *enabled => {
            let source = copy_source(inventory, name, index)?;
            let transport = source.transport.as_ref().ok_or(ErrorCode::McpUnsupported)?;
            plan.native(index, name, McpEdit::Upsert(transport))
        }
        None => Ok(()),
    }
}

/// Fill the values the client left out from the entry `source` holds.
fn fill(
    values: &Secrets,
    stored: Option<&BTreeMap<String, String>>,
) -> Result<BTreeMap<String, String>, ErrorCode> {
    values
        .iter()
        .map(|(name, value)| {
            let value = value
                .clone()
                .or_else(|| stored?.get(name).cloned())
                .ok_or(ErrorCode::InvalidMessage)?;
            Ok((name.clone(), value))
        })
        .collect()
}

fn transport(inventory: &Inventory<'_>, request: &SaveRequest) -> Result<McpTransport, ErrorCode> {
    let stored = request.source.as_ref().and_then(|id| {
        let index = inventory.index(id)?;
        inventory.providers[index]
            .servers
            .get(&request.name)?
            .transport
            .as_ref()
    });
    let remote = |sse, url: &String, headers: &Secrets| {
        let (stored_url, stored) = match stored {
            Some(McpTransport::Remote { url, headers, .. }) => (Some(url), Some(headers)),
            Some(McpTransport::Stdio { .. }) | None => (None, None),
        };
        // An address the CLI completes from its environment is only checked once it is changed.
        if stored_url != Some(url)
            && !url::Url::parse(url)
                .is_ok_and(|url| url.has_host() && matches!(url.scheme(), "http" | "https"))
        {
            return Err(ErrorCode::InvalidMessage);
        }
        Ok(McpTransport::Remote {
            sse,
            url: url.clone(),
            headers: fill(headers, stored)?,
        })
    };
    match &request.config {
        Config::Stdio {
            command,
            args,
            cwd,
            env,
        } => {
            if command.trim().is_empty() {
                return Err(ErrorCode::InvalidMessage);
            }
            let stored = match stored {
                Some(McpTransport::Stdio { env, .. }) => Some(env),
                Some(McpTransport::Remote { .. }) | None => None,
            };
            Ok(McpTransport::Stdio {
                command: command.clone(),
                args: args.clone(),
                env: fill(env, stored)?,
                cwd: cwd.clone().filter(|cwd| !cwd.is_empty()),
            })
        }
        Config::Http { url, headers } => remote(false, url, headers),
        Config::Sse { url, headers } => remote(true, url, headers),
    }
}

fn save(
    inventory: &Inventory<'_>,
    plan: &mut Plan<'_>,
    request: &SaveRequest,
) -> Result<(), ErrorCode> {
    let name = &request.name;
    if name.is_empty() || name.len() > MAX_EXISTING_NAME || request.providers.is_empty() {
        return Err(ErrorCode::InvalidMessage);
    }
    let exists = inventory.holders(name).next().is_some();
    match request.mode {
        Mode::Create if exists => return Err(ErrorCode::McpConflict),
        Mode::Create if !valid_new_name(name) => return Err(ErrorCode::InvalidMessage),
        Mode::Update if !exists => return Err(ErrorCode::McpNotFound),
        Mode::Create | Mode::Update => {}
    }
    let transport = transport(inventory, request)?;
    let has_cwd = matches!(transport, McpTransport::Stdio { cwd: Some(_), .. });
    let targets = request
        .providers
        .iter()
        .collect::<BTreeSet<_>>()
        .into_iter()
        .map(|id| ready(inventory, id))
        .collect::<Result<Vec<_>, _>>()?;
    let source = request.source.as_ref().and_then(|id| inventory.index(id));
    if !inventory.agree(name, &transport, &targets, source) {
        return Err(ErrorCode::McpUnsupported);
    }
    for index in targets {
        let native = &inventory.sources[index].native;
        if !native.transports().contains(&transport.kind()) || (has_cwd && !native.supports_cwd()) {
            return Err(ErrorCode::McpUnsupported);
        }
        match inventory.providers[index].servers.get(name) {
            Some(held) if held.transport.is_none() => return Err(ErrorCode::McpUnsupported),
            Some(held) if held.parked => {
                plan.update_parked(index, name, &transport)?;
                continue;
            }
            None if !inventory.accepts_new_name(name, index) => {
                return Err(ErrorCode::McpUnsupported);
            }
            Some(_) | None => {}
        }
        plan.native(index, name, McpEdit::Upsert(&transport))?;
    }
    Ok(())
}

fn remove(inventory: &Inventory<'_>, plan: &mut Plan<'_>, name: &str) -> Result<(), ErrorCode> {
    for (index, held) in inventory.holders(name) {
        if !held.parked {
            plan.native(index, name, McpEdit::Remove)?;
        }
    }
    // A CLI that is missing or unreadable keeps its set-aside entry: the user could not see it.
    for (source, provider) in inventory.sources.iter().zip(&inventory.providers) {
        if provider.status == Status::Ready {
            plan.unpark(&source.id, name)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
