//! Tool metadata and schemas, filtered by installed RPC capabilities.

use std::borrow::Cow;
use std::collections::BTreeMap;
use std::sync::OnceLock;
use std::sync::atomic::{AtomicU64, Ordering};

use domain::bot::permissions::{Holder, ToolAccess, tool_access};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::Shared;

use super::Scope;

/// A retired name a tool still answers to in `tools/call`, with the argument names it used
/// (ADR-295). Aliases are not listed by `tools/list`. Remove every alias, this type and the
/// argument rewriting in 0.4.0 (docs/plans/README.md, compatibility cleanup).
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Alias {
    /// The retired tool name.
    pub(super) name: String,
    /// Retired argument names mapped to the current ones.
    #[serde(default)]
    arguments: BTreeMap<String, String>,
    /// Calls made under this name since the daemon started.
    #[serde(skip)]
    uses: AtomicU64,
}

impl Alias {
    /// Rename retired top-level `arguments` to their current names; a current name already
    /// present wins.
    pub(super) fn rewrite(&self, arguments: &mut Value) {
        let Some(arguments) = arguments.as_object_mut() else {
            return;
        };
        for (retired, current) in &self.arguments {
            if let Some(value) = arguments.remove(retired) {
                arguments.entry(current.as_str()).or_insert(value);
            }
        }
    }

    /// Count one call under this name and log the count each time it doubles, so the log shows
    /// whether a retired name is still in use without growing with every call.
    pub(super) fn record(&self, tool: &str) {
        let uses = self.uses.fetch_add(1, Ordering::Relaxed) + 1;
        if uses.is_power_of_two() {
            tracing::info!(alias = %self.name, tool, uses, "retired MCP tool name called");
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
/// One embedded tool definition with its complete required capability set.
pub(super) struct Tool {
    /// Stable MCP name used by discovery and execution: `<domain>[_<object>]_<verb>`.
    pub(super) name: String,
    /// Short human-readable name for clients.
    title: String,
    /// Retired names still accepted by `tools/call`.
    #[serde(default)]
    pub(super) aliases: Vec<Alias>,
    description: String,
    /// RPC/event methods which must all be installed before exposing this tool.
    pub(super) methods: Vec<String>,
    /// Closed input schema using the vocabulary supported by the private validator.
    pub(super) input_schema: Value,
    read_only: bool,
    /// Whether the tool archives, kills or deletes something.
    #[serde(default)]
    destructive: bool,
    /// Whether sibling Hosts of the account may call it, and host callers may route it to them.
    #[serde(default)]
    pub(super) peer: bool,
}

/// Arguments only Bot sessions may pass, by tool; every other caller's schema omits them, so
/// validation refuses them (ADR-274: only the Bot names the ticket a new Agent joins).
const BOT_ARGUMENTS: [(&str, &str); 1] = [("agent_create", "ticketId")];

/// Argument naming the Host, by its `serverId`, that runs a call of a tool marked for peers;
/// only host callers are offered it.
pub(super) const HOST_ARGUMENT: &str = "hostId";

impl Tool {
    /// Return public MCP metadata for `scope`'s caller without exposing internal RPC method
    /// mappings.
    pub(super) fn descriptor(&self, scope: Option<&Scope>) -> Value {
        let description = match (scope.is_some(), self.name.as_str()) {
            (true, "agent_create") => {
                "Create and start an agent. provider is a provider/model pair: copy a model's \
                 providerModel from provider_model_list verbatim. Before delegating, call \
                 provider_usage_get for the target provider and exact model; unknown health \
                 is not healthy, and do not automatically switch models. workspaceId defaults to your \
                 allowed workspace. Omit cwd; Ait resolves the directory. Use one permitted Bot \
                 launch configuration. Omit settings only when the model identifies it uniquely. \
                 Returns after initial prompt admission. When the result has notifies true, an \
                 agent_notice input tells you when the agent \
                 finishes, fails, is stopped or waits for approval: do not poll, do not call \
                 agent_wait and do not predict the result; continue other work or end your \
                 turn. Reuse idempotencyKey on retries."
            }
            (true, "schedule_create")
                if scope.is_some_and(|scope| scope.grant.permissions.agent_configs.is_some()) =>
            {
                "Schedule a new agent for each cron run. Supply the same approved provider/model \
                 and settings as agent_create. Timezone defaults to UTC."
            }
            (true, "terminal_create") => {
                "Create a managed PTY in an allowed workspace. workspaceId defaults to your \
                 workspace. Omit cwd; Ait resolves the directory."
            }
            (true, "terminal_list") => {
                "List managed terminals in an allowed workspace. workspaceId defaults to your \
                 workspace. Omit cwd."
            }
            (true, "provider_model_list") => {
                "Discover models for one provider in the Bot's root workspace. Omit cwd; \
                 Ait resolves the directory. Each model's providerModel is the exact provider \
                 argument that selects it in agent_create."
            }
            (true, "provider_get") => {
                "Inspect provider modes and draft features in the Bot's root workspace. \
                 Omit cwd; Ait resolves the directory."
            }
            (true, "provider_usage_get") => {
                "Query account quota pools and target model health before delegating work in \
                 the Bot's root workspace. Omit cwd; Ait resolves the directory. provider is \
                 a provider id; model is an exact model id from provider_model_list. Reports \
                 remaining quota, reset times, recent consumption, freshness and unknown \
                 mappings without assuming health or changing models."
            }
            _ => self.description.as_str(),
        };
        json!({
            "name":self.name,"title":self.title,"description":description,
            "inputSchema":self.schema(scope),
            "annotations":{"title":self.title,"readOnlyHint":self.read_only,
                "destructiveHint":self.destructive,"openWorldHint":self.name.starts_with("browser_")}
        })
    }

    /// Whether the tool changes nothing: no record, process or Agent.
    pub(super) const fn read_only(&self) -> bool {
        self.read_only
    }

    /// Whether `scope`'s caller may run this tool on another Host: only host callers, and only
    /// for tools marked for peers.
    pub(super) const fn routable(&self, scope: Option<&Scope>) -> bool {
        scope.is_none() && self.peer
    }

    /// The input schema `scope`'s caller sees and is validated against: without arguments
    /// reserved for Bot sessions unless the caller is one, and, for host callers of a tool
    /// marked for peers, with the optional `hostId` that runs it on another Host. Scoped
    /// callers cannot choose `cwd`; their Workspace determines the directory.
    pub(super) fn schema(&self, scope: Option<&Scope>) -> Cow<'_, Value> {
        let bot = scope.is_some_and(|scope| scope.caller.kind.holder() == Holder::Bot);
        let withheld = !bot && BOT_ARGUMENTS.iter().any(|(tool, _)| *tool == self.name);
        let routable = self.routable(scope);
        let omit_cwd = scope.is_some() && self.input_schema["properties"].get("cwd").is_some();
        if !withheld && !routable && !omit_cwd {
            return Cow::Borrowed(&self.input_schema);
        }
        let mut schema = self.input_schema.clone();
        if let Some(properties) = schema["properties"].as_object_mut() {
            if withheld {
                for (_, argument) in BOT_ARGUMENTS.iter().filter(|(tool, _)| *tool == self.name) {
                    properties.remove(*argument);
                }
            }
            if omit_cwd {
                properties.remove("cwd");
            }
            if self.name == "schedule_create"
                && scope.is_some_and(|scope| scope.grant.permissions.agent_configs.is_some())
                && let Some((create, _)) = resolve("agent_create")
            {
                properties.insert(
                    "settings".to_owned(),
                    create.input_schema["properties"]["settings"].clone(),
                );
            }
            if routable {
                properties.insert(
                    HOST_ARGUMENT.to_owned(),
                    json!({"type":"string","minLength":1}),
                );
            }
        }
        Cow::Owned(schema)
    }
}

/// Return the once-decoded immutable catalog embedded in this binary.
pub(super) fn all() -> &'static [Tool] {
    static TOOLS: OnceLock<Vec<Tool>> = OnceLock::new();
    TOOLS.get_or_init(|| {
        serde_json::from_str(include_str!("catalog.json"))
            .expect("embedded MCP tool catalog is valid JSON")
    })
}

/// Find the tool called `name`, by its current name or a retired one; the alias is returned so
/// the caller can rewrite retired arguments and record the use.
pub(super) fn resolve(name: &str) -> Option<(&'static Tool, Option<&'static Alias>)> {
    all().iter().find_map(|tool| {
        if tool.name == name {
            return Some((tool, None));
        }
        let alias = tool.aliases.iter().find(|alias| alias.name == name)?;
        Some((tool, Some(alias)))
    })
}

/// Iterate installed tools visible to a caller: the host sees every tool except Bot-only and
/// worker ones, a scoped caller only the tools its current grant allows.
pub(super) fn granted<'a>(
    state: &'a Shared,
    scope: Option<&'a Scope>,
    browser_enabled: bool,
) -> impl Iterator<Item = &'static Tool> + 'a {
    installed(state).filter(move |tool| {
        if !browser_enabled && tool.name.starts_with("browser_") {
            return false;
        }
        scope.map_or_else(
            || {
                !matches!(
                    tool_access(&tool.name),
                    ToolAccess::BotOnly | ToolAccess::Worker
                )
            },
            |scope| scope.allows(&tool.name),
        )
    })
}

/// Find installed tool `name` marked for calls from sibling Hosts, by its current name only.
pub(super) fn for_peers(state: &Shared, name: &str) -> Option<&'static Tool> {
    installed(state).find(|tool| tool.peer && tool.name == name)
}

#[cfg(test)]
mod tests;

/// Iterate tools whose complete method set is implemented in `state`.
fn installed(state: &Shared) -> impl Iterator<Item = &'static Tool> + '_ {
    all().iter().filter(|tool| {
        tool.methods
            .iter()
            .all(|method| state.info.implemented_capabilities.contains(method))
    })
}
