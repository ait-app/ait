//! Host selection, tab affinity, bounded pending requests, cancellation and reply ownership.
use crate::protocol::{self, Register};
use model::{ErrorCode, ServerMessage, outbound::Outbound};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::sync::oneshot;

#[derive(Debug, Clone)]
struct Host {
    order: u64,
    label: String,
    workspace_scoped: bool,
    commands: BTreeSet<String>,
    outbound: Outbound,
}
#[derive(Debug)]
struct Pending {
    host: String,
    command: String,
    browser_id: Option<String>,
    workspace: Option<String>,
    remember: bool,
    reply: oneshot::Sender<Value>,
}
#[derive(Debug)]
struct TabOwner {
    host: String,
    workspace: Option<String>,
    /// Learning order; the least recently confirmed route is evicted when the map is full.
    learned: u64,
}
#[derive(Debug, Default)]
struct State {
    sequence: u64,
    learned: u64,
    hosts: BTreeMap<String, Host>,
    pending: BTreeMap<String, Pending>,
    affinity: BTreeMap<String, TabOwner>,
    stranded: BTreeMap<String, String>,
}
/// Most tab routes kept; also bounds an aggregated tab listing and the stranded set.
const MAX_ROUTES: usize = 4096;
/// Why a command could not be routed to a host.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Unroutable {
    NoHost,
    /// The tab's window disconnected; a fresh listing from a reconnected window reclaims it.
    Stranded,
    Ambiguous,
    TabNotFound,
    Unsupported,
    Internal,
}
/// Shared broker; host lifetimes are owned by physical WebSocket registrations.
#[derive(Debug, Clone, Default)]
pub struct Broker(Arc<Mutex<State>>);
/// Registration lease. Dropping it removes the host and settles its outstanding requests.
#[derive(Debug)]
pub(crate) struct Registration {
    broker: Broker,
    id: String,
}
impl Registration {
    /// Connection-owned subscription identity returned to the client.
    #[must_use]
    pub(crate) fn id(&self) -> &str {
        &self.id
    }
}
impl Drop for Registration {
    fn drop(&mut self) {
        self.broker.unregister(&self.id);
    }
}
struct PendingGuard {
    broker: Broker,
    id: String,
}
impl Drop for PendingGuard {
    fn drop(&mut self) {
        if let Ok(mut state) = self.broker.0.lock() {
            state.pending.remove(&self.id);
        }
    }
}
impl Host {
    fn descriptor(&self, id: &str) -> Value {
        json!({"browserHostId":id,"label":self.label,"canOpenTabs":self.commands.contains("new_tab")})
    }
}
impl Broker {
    /// Register the host's actual supported commands and allocate a releaseable lease.
    /// # Errors
    /// Rejects malformed declarations or exhausted host capacity.
    pub(crate) fn register(
        &self,
        request: Register,
        outbound: Outbound,
    ) -> Result<Registration, ErrorCode> {
        if request.host_kind.trim().is_empty()
            || request.host_kind.len() > 128
            || request.supported_commands.is_empty()
            || request.supported_commands.len() > protocol::COMMANDS.len()
            || request
                .supported_commands
                .iter()
                .any(|s| !protocol::COMMANDS.contains(&s.as_str()))
        {
            return Err(ErrorCode::InvalidMessage);
        }
        let mut state = self.0.lock().map_err(|_| ErrorCode::RegistryIo)?;
        if state.hosts.len() >= 128 {
            return Err(ErrorCode::ResourceExhausted);
        }
        state.sequence = state
            .sequence
            .checked_add(1)
            .ok_or(ErrorCode::ResourceExhausted)?;
        let order = state.sequence;
        let id = uuid::Uuid::new_v4().to_string();
        state.hosts.insert(
            id.clone(),
            Host {
                order,
                workspace_scoped: request.workspace_scoped,
                label: format!("{} · {order}", request.host_kind),
                commands: request.supported_commands.into_iter().collect(),
                outbound,
            },
        );
        Ok(Registration {
            broker: self.clone(),
            id,
        })
    }
    fn unregister(&self, id: &str) {
        let Ok(mut state) = self.0.lock() else {
            return;
        };
        if state.hosts.remove(id).is_none() {
            return;
        }
        let tabs: Vec<_> = state
            .affinity
            .iter()
            .filter(|(_, owner)| owner.host == id)
            .map(|(tab, _)| tab.clone())
            .collect();
        for tab in tabs {
            state.affinity.remove(&tab);
            if state.stranded.len() < MAX_ROUTES {
                state.stranded.insert(tab, id.to_owned());
            }
        }
        let ids: Vec<_> = state
            .pending
            .iter()
            .filter(|(_, p)| p.host == id)
            .map(|(key, _)| key.clone())
            .collect();
        for key in ids {
            if let Some(pending) = state.pending.remove(&key) {
                let _ = pending.reply.send(failure(&key, "browser_no_host", true));
            }
        }
    }
    /// List the connected windows that may serve agent requests.
    ///
    /// Only workspace-scoped registrations are listed, in registration order.
    ///
    /// # Returns
    ///
    /// One descriptor per window with its `browserHostId`, which is valid for as long as that
    /// registration lives, a display `label` and whether it can open tabs (`canOpenTabs`).
    /// A poisoned lock still yields the last consistent host set.
    #[must_use]
    pub fn hosts(&self) -> Vec<Value> {
        let state = self
            .0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut hosts: Vec<_> = state
            .hosts
            .iter()
            .filter(|(_, host)| host.workspace_scoped)
            .collect();
        hosts.sort_by_key(|(_, host)| host.order);
        hosts
            .into_iter()
            .map(|(id, host)| host.descriptor(id))
            .collect()
    }

    /// Validate a command, route it to the window that owns it and wait for the reply.
    ///
    /// Before validation, `new_tab` consumes an optional `args.browserHostId` that selects the
    /// destination window (older desktops receive the unchanged wire command), and a `new_tab` or
    /// `navigate` URL without a scheme such as `localhost:3000` gets an `http://` prefix.
    /// `list_tabs` fans out to every eligible window; other tab commands follow the learned
    /// route of their `browserId`.
    ///
    /// # Arguments
    ///
    /// * `command` - `{"command": <name>, "args": {...}}` from the agent catalog
    /// * `context` - Optional non-empty `agentId`, `cwd` and `workspaceId` strings forwarded to
    ///   the window; it cannot select a connection. An `agentId` restricts routing to
    ///   workspace-scoped windows.
    /// * `timeout` - Reply deadline per window, at most 120 seconds
    ///
    /// # Returns
    ///
    /// The window's reply with this call's `requestId`, annotated with the serving window's
    /// `browserHost`. A listing merges the tabs of every window that answered and reports the
    /// others under `unavailableHosts`.
    ///
    /// # Errors
    ///
    /// Failures are returned as `{"ok": false, "error": {code, message, retryable}}`:
    /// `browser_invalid_arguments` for a malformed command, `browser_unknown_error` for an
    /// invalid context or timeout, `browser_no_host`, `browser_host_ambiguous` (with
    /// `browserHosts`), `browser_tab_not_found` and `browser_unsupported` when routing fails,
    /// `browser_timeout` when the window does not answer in time, or the window's own error.
    /// A listing fails only when every window failed.
    pub async fn execute(&self, mut command: Value, context: Value, timeout: Duration) -> Value {
        let id = format!("browser_{}", uuid::Uuid::new_v4());
        // Destination selection belongs to the broker. Older desktop hosts receive the same
        // new_tab wire command as before.
        let destination = if command["command"] == "new_tab" {
            command
                .get_mut("args")
                .and_then(Value::as_object_mut)
                .and_then(|args| args.remove("browserHostId"))
        } else {
            None
        };
        if matches!(command["command"].as_str(), Some("new_tab" | "navigate"))
            && let Some(url) = command["args"]["url"].as_str()
        {
            let url = url.trim();
            if !has_scheme(url) && !url.is_empty() && !url.chars().any(char::is_whitespace) {
                command["args"]["url"] = json!(format!("http://{url}"));
            }
        }
        let Ok(command) = protocol::command(command) else {
            return failure(&id, "browser_invalid_arguments", false);
        };
        if !context.as_object().is_some_and(|map| {
            map.iter().all(|(key, value)| {
                ["agentId", "cwd", "workspaceId"].contains(&key.as_str())
                    && value.as_str().is_some_and(|s| !s.is_empty())
            })
        }) || timeout.is_zero()
            || timeout > Duration::from_secs(120)
        {
            return failure(&id, "browser_unknown_error", false);
        }
        let hosts = match self.select(
            &command,
            destination.as_ref(),
            context["agentId"].is_string(),
        ) {
            Ok(hosts) => hosts,
            Err(reason) => return reason.failure(&id, self),
        };
        if hosts.iter().any(|(_, host)| {
            !host
                .commands
                .contains(command["command"].as_str().unwrap_or_default())
        }) {
            return failure(&id, "browser_unsupported", false);
        }
        if hosts.len() == 1 {
            let mut reply = self
                .send(&hosts[0], &id, &command, &context, timeout, true)
                .await;
            annotate_host(&mut reply, &hosts[0]);
            return reply;
        }
        let futures = hosts.iter().enumerate().map(|(index, host)| {
            let child_id = format!("{id}:{index}");
            let command = &command;
            let context = &context;
            async move {
                self.send(host, &child_id, command, context, timeout, false)
                    .await
            }
        });
        let replies = futures_util::future::join_all(futures).await;
        self.merge_listing(&id, &hosts, replies, context["workspaceId"].as_str())
    }
    /// Merge a fan-out listing so one unresponsive window cannot hide the others' tabs.
    ///
    /// Tabs come from the windows that answered, whose routes are learned; the others are
    /// reported under `unavailableHosts` with their error. The listing fails with the first
    /// window's error only when every window failed, and refuses more than `MAX_ROUTES` tabs.
    fn merge_listing(
        &self,
        id: &str,
        hosts: &[(String, Host)],
        replies: Vec<Value>,
        workspace: Option<&str>,
    ) -> Value {
        if replies.iter().all(|reply| reply["ok"] != true) {
            let mut reply = replies
                .into_iter()
                .next()
                .unwrap_or_else(|| failure(id, "browser_no_host", true));
            reply["requestId"] = json!(id);
            return reply;
        }
        if replies
            .iter()
            .filter_map(|reply| reply["result"]["tabs"].as_array())
            .map(Vec::len)
            .sum::<usize>()
            > MAX_ROUTES
        {
            return failure(id, "browser_unknown_error", false);
        }
        let Ok(mut state) = self.0.lock() else {
            return failure(id, "browser_unknown_error", false);
        };
        let mut tabs = Vec::new();
        let mut unavailable = Vec::new();
        for (host, mut reply) in hosts.iter().zip(replies) {
            if reply["ok"] != true {
                unavailable.push(json!({
                    "browserHostId": host.0,
                    "label": host.1.label,
                    "error": reply["error"].take(),
                }));
                continue;
            }
            if state.hosts.contains_key(&host.0) {
                remember(&mut state, &host.0, &reply, workspace);
            }
            annotate_host(&mut reply, host);
            if let Some(values) = reply["result"]["tabs"].as_array_mut() {
                tabs.append(values);
            }
        }
        drop(state);
        let mut result = json!({"command":"list_tabs","tabs":tabs});
        if !unavailable.is_empty() {
            result["unavailableHosts"] = json!(unavailable);
        }
        json!({"requestId":id,"ok":true,"result":result})
    }
    fn select(
        &self,
        command: &Value,
        destination: Option<&Value>,
        agent: bool,
    ) -> Result<Vec<(String, Host)>, Unroutable> {
        let state = self.0.lock().map_err(|_| Unroutable::Internal)?;
        let hosts = || {
            state
                .hosts
                .iter()
                .filter(|(_, host)| !agent || host.workspace_scoped)
        };
        if hosts().next().is_none() {
            return Err(Unroutable::NoHost);
        }
        if command["command"] == "new_tab" {
            if let Some(destination) = destination {
                let (id, host) = destination
                    .as_str()
                    .and_then(|id| state.hosts.get_key_value(id))
                    .filter(|(_, host)| !agent || host.workspace_scoped)
                    .ok_or(Unroutable::NoHost)?;
                return Ok(vec![(id.clone(), host.clone())]);
            }
            let mut eligible = hosts().filter(|(_, host)| host.commands.contains("new_tab"));
            let (id, host) = eligible.next().ok_or(Unroutable::Unsupported)?;
            if eligible.next().is_some() {
                return Err(Unroutable::Ambiguous);
            }
            return Ok(vec![(id.clone(), host.clone())]);
        }
        if command["command"] == "list_tabs" {
            let mut hosts: Vec<_> = hosts().map(|(id, h)| (id.clone(), h.clone())).collect();
            hosts.sort_by_key(|(_, h)| h.order);
            return Ok(hosts);
        }
        if let Some(tab) = command["args"]["browserId"].as_str() {
            if let Some(owner) = state.affinity.get(tab) {
                return state
                    .hosts
                    .get(&owner.host)
                    .filter(|host| !agent || host.workspace_scoped)
                    .map(|h| vec![(owner.host.clone(), h.clone())])
                    .ok_or(Unroutable::NoHost);
            }
            if state.stranded.contains_key(tab) {
                return Err(Unroutable::Stranded);
            }
            if hosts().count() != 1 {
                return Err(Unroutable::TabNotFound);
            }
        }
        hosts()
            .max_by_key(|(_, host)| host.order)
            .map(|(id, h)| vec![(id.clone(), h.clone())])
            .ok_or(Unroutable::NoHost)
    }
    async fn send(
        &self,
        host: &(String, Host),
        id: &str,
        command: &Value,
        context: &Value,
        timeout: Duration,
        remember: bool,
    ) -> Value {
        let (reply, receive) = oneshot::channel();
        {
            let Ok(mut state) = self.0.lock() else {
                return failure(id, "browser_unknown_error", false);
            };
            if !state.hosts.contains_key(&host.0) {
                return failure(id, "browser_no_host", true);
            }
            if state.pending.len() >= 128 {
                return failure(id, "browser_unknown_error", true);
            }
            state.pending.insert(
                id.to_owned(),
                Pending {
                    host: host.0.clone(),
                    command: command["command"].as_str().unwrap_or_default().to_owned(),
                    browser_id: command["args"]["browserId"].as_str().map(str::to_owned),
                    remember,
                    workspace: context["workspaceId"].as_str().map(str::to_owned),
                    reply,
                },
            );
        }
        let _guard = PendingGuard {
            broker: self.clone(),
            id: id.to_owned(),
        };
        let mut params = context.clone();
        params["requestId"] = json!(id);
        params["subscriptionId"] = json!(host.0);
        params["command"] = command.clone();
        if host
            .1
            .outbound
            .send(&ServerMessage::Event {
                method: "browser.automation.execute.request".into(),
                params,
            })
            .is_err()
        {
            return failure(id, "browser_unknown_error", true);
        }
        match tokio::time::timeout(timeout, receive).await {
            Ok(Ok(reply)) => reply,
            Ok(Err(_)) => failure(id, "browser_no_host", true),
            // The window may still open the tab after this deadline; a blind retry duplicates it.
            Err(_) if command["command"] == "new_tab" => failure_with(
                id,
                "browser_timeout",
                "Browser tab creation timed out, but the tab may still have opened. Call browser_list_tabs before opening another tab.",
                false,
            ),
            Err(_) => failure(id, "browser_timeout", true),
        }
    }
    /// Accept a callback only from a registration owned by this physical connection.
    /// Malformed matching responses settle the pending call as a safe browser error.
    #[must_use]
    pub(crate) fn receive(&self, id: &str, payload: Value, owners: &BTreeSet<&str>) -> bool {
        let Ok(mut state) = self.0.lock() else {
            return false;
        };
        let Some(pending) = state.pending.get(id) else {
            return false;
        };
        if !owners.contains(pending.host.as_str()) {
            return false;
        }
        let valid = protocol::response(&payload, &pending.command)
            && payload.get("requestId").is_none_or(|value| value == id)
            && (payload["ok"] != true
                || pending
                    .browser_id
                    .as_deref()
                    .is_none_or(|tab| payload["result"]["browserId"] == tab));
        let Some(pending) = state.pending.remove(id) else {
            return false;
        };
        let mut reply = if valid {
            payload
        } else {
            failure(id, "browser_unknown_error", false)
        };
        protocol::defaults(&mut reply);
        reply["requestId"] = json!(id);
        if pending.remember {
            remember(
                &mut state,
                &pending.host,
                &reply,
                pending.workspace.as_deref(),
            );
        }
        let _ = pending.reply.send(reply);
        true
    }
}
fn annotate_host(reply: &mut Value, (id, host): &(String, Host)) {
    if reply["ok"] != true {
        return;
    }
    let result = &mut reply["result"];
    if result["command"] == "new_tab" {
        result["browserHost"] = host.descriptor(id);
    } else if let Some(tabs) = result["tabs"].as_array_mut() {
        for tab in tabs {
            tab["browserHost"] = host.descriptor(id);
        }
    }
}
fn remember(state: &mut State, host: &str, reply: &Value, workspace: Option<&str>) {
    if reply["ok"] != true {
        return;
    }
    let result = &reply["result"];
    if result["command"] == "close_tab" {
        if let Some(tab) = result["browserId"].as_str() {
            state.affinity.remove(tab);
            state.stranded.remove(tab);
        }
        return;
    }
    let tabs: BTreeSet<_> = if result["command"] == "list_tabs" {
        let tabs: BTreeSet<_> = result["tabs"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|tab| tab["browserId"].as_str())
            .collect();
        // A workspace listing is authoritative only for that workspace on this host.
        state.affinity.retain(|tab, owner| {
            owner.host != host
                || (workspace.is_some() && workspace != owner.workspace.as_deref())
                || tabs.contains(tab.as_str())
        });
        tabs
    } else {
        result["browserId"].as_str().into_iter().collect()
    };
    make_room(&mut state.affinity, &tabs);
    for tab in tabs {
        state.learned += 1;
        state.affinity.insert(
            tab.to_owned(),
            TabOwner {
                host: host.to_owned(),
                workspace: workspace.map(str::to_owned),
                learned: state.learned,
            },
        );
        state.stranded.remove(tab);
    }
}
/// Evict the least recently confirmed routes, other than `tabs`, so that `tabs` fit under
/// `MAX_ROUTES`.
///
/// Routes of tabs closed outside the agent are never confirmed again, so they age out instead
/// of blocking new tabs. An evicted tab is routed again after its window lists it.
fn make_room(affinity: &mut BTreeMap<String, TabOwner>, tabs: &BTreeSet<&str>) {
    let incoming = tabs
        .iter()
        .filter(|tab| !affinity.contains_key(**tab))
        .count();
    if affinity.len() + incoming <= MAX_ROUTES {
        return;
    }
    let mut ages: Vec<u64> = affinity
        .iter()
        .filter(|(tab, _)| !tabs.contains(tab.as_str()))
        .map(|(_, owner)| owner.learned)
        .collect();
    let excess = (affinity.len() + incoming - MAX_ROUTES).min(ages.len());
    let Some(last) = excess.checked_sub(1) else {
        return;
    };
    // Learning orders are unique, so exactly `excess` evictable routes are at or below it.
    let cutoff = *ages.select_nth_unstable(last).1;
    affinity.retain(|tab, owner| owner.learned > cutoff || tabs.contains(tab.as_str()));
}
/// Return whether `url` starts with an RFC 3986 scheme followed by `://`.
fn has_scheme(url: &str) -> bool {
    url.split_once("://").is_some_and(|(scheme, _)| {
        scheme
            .bytes()
            .next()
            .is_some_and(|b| b.is_ascii_alphabetic())
            && scheme
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.'))
    })
}
impl Unroutable {
    fn failure(self, id: &str, broker: &Broker) -> Value {
        match self {
            Self::NoHost => failure(id, "browser_no_host", true),
            Self::Stranded => failure_with(
                id,
                "browser_no_host",
                "The desktop window that owned this tab disconnected. Call browser_list_tabs to find the tab again, then retry with its browserId.",
                true,
            ),
            Self::Ambiguous => {
                let mut reply = failure(id, "browser_host_ambiguous", true);
                reply["error"]["browserHosts"] = json!(broker.hosts());
                reply
            }
            Self::TabNotFound => failure(id, "browser_tab_not_found", false),
            Self::Unsupported => failure(id, "browser_unsupported", false),
            Self::Internal => failure(id, "browser_unknown_error", false),
        }
    }
}
fn failure(id: &str, code: &str, retryable: bool) -> Value {
    let message = match code {
        "browser_host_ambiguous" => "Choose a browserHostId from browser_list_hosts",
        "browser_no_host" => {
            "Connect an updated Ait Desktop window to this Host, then list browser hosts again"
        }
        "browser_tab_not_found" => "List tabs to select a connected browser tab",
        "browser_unsupported" => "Browser host does not support this command",
        "browser_invalid_arguments" => {
            "Invalid browser arguments. Use a tab ID from browser_list_tabs, references from the latest snapshot, and an HTTP(S) URL for navigation."
        }
        "browser_timeout" => "Browser automation timed out",
        _ => "Browser automation failed",
    };
    failure_with(id, code, message, retryable)
}
fn failure_with(id: &str, code: &str, message: &str, retryable: bool) -> Value {
    json!({"requestId":id,"ok":false,"error":{"code":code,"message":message,"retryable":retryable}})
}
#[cfg(test)]
mod tests;
