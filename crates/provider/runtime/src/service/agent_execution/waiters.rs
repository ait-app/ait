//! Waiters: the Agents registered on a target Agent, under its `ait.agent.waiters` label, to be
//! woken when the target's turn ends. A caller registers when it creates, prompts or waits for
//! the target, and only when it can be woken at all.

use std::cell::Cell;

use domain::agent_runtime::registry::AgentRuntimeRegistry;
use domain::agent_runtime::{AgentRuntimeStatus, PersistedAgentRuntimeRecord, labels};
use model::storage::daemon_config::DaemonConfigStore;

use super::{AgentExecution, ErrorCode};
use crate::rpc::agent_execution::ExecutionState;
use crate::service::agent_manager::attention::turned_off;

/// Daemon configuration field that turns waiter notifications off; absent means on.
const SETTING: &str = "agentWaitNotifications";

/// What registering a waiter on a target did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Registration {
    /// Not registered: the waiter cannot be woken, the target is gone or its waiters are full.
    Refused,
    /// An earlier call had already registered the waiter.
    Earlier,
    /// This call registered the waiter.
    Added,
}

impl Registration {
    /// Whether the waiter is registered after the call.
    pub(crate) const fn registered(self) -> bool {
        !matches!(self, Self::Refused)
    }
}

/// What delivering an input to a target did, as far as its waiters are concerned.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Delivery {
    /// The input was refused.
    Refused,
    /// The input was accepted but neither runs nor waits as a turn: an out-of-band command,
    /// or a replayed input whose turn already ended.
    Settled,
    /// The input runs, or waits to run, as a turn of the target.
    Turn,
}

/// Whether `waiter` can be woken when Agent `target` ends its turn.
///
/// # Arguments
///
/// * `waiter` - The calling Agent's durable record
/// * `target` - The full ID of the Agent it creates, prompts or waits for
/// * `auto_archives` - Whether the caller will be archived when its own turn ends
/// * `config` - Daemon configuration, which may turn waiter notifications off
///
/// # Returns
///
/// `false` for an internal or archived caller, the target itself, a caller that an unfinished
/// schedule run created, an automatically archived caller, or when the configuration turns
/// `agentWaitNotifications` off; `true` otherwise.
pub(crate) fn notifiable(
    waiter: &PersistedAgentRuntimeRecord,
    target: &str,
    auto_archives: bool,
    config: Option<&dyn DaemonConfigStore>,
) -> bool {
    let scheduled_run = waiter.labels.contains_key(labels::SCHEDULE_RUN)
        && !waiter.labels.contains_key(labels::SCHEDULE_RUN_ENDED);
    !waiter.internal
        && waiter.archived_at.is_none()
        && waiter.id != target
        && !scheduled_run
        && !auto_archives
        && !turned_off(config, SETTING)
}

impl ExecutionState {
    /// Whether `waiter` names an existing Agent that can be woken when `target` ends its turn.
    ///
    /// # Errors
    ///
    /// Returns `AgentIo` when the registry cannot be read.
    pub(crate) fn notifiable_waiter(&self, waiter: &str, target: &str) -> Result<bool, ErrorCode> {
        let Some(record) = self.registry.get(waiter).map_err(|_| ErrorCode::AgentIo)? else {
            return Ok(false);
        };
        Ok(notifiable(
            &record,
            target,
            self.owners.auto_archiving(waiter),
            self.manager.daemon_config(),
        ))
    }

    /// Register `waiter` on Agent `target` when it can be woken.
    ///
    /// # Returns
    ///
    /// What the call did; [`Registration::Refused`] when `waiter` cannot be woken, the target
    /// is gone or its waiters are full.
    ///
    /// # Errors
    ///
    /// Returns `AgentIo` when the registry cannot be read or written.
    pub(crate) fn register_waiter(
        &self,
        target: &str,
        waiter: &str,
    ) -> Result<Registration, ErrorCode> {
        if !self.notifiable_waiter(waiter, target)? {
            return Ok(Registration::Refused);
        }
        self.add_waiter(target, waiter)
    }

    /// Add `waiter`, already known to be notifiable, to the waiters of Agent `target`.
    ///
    /// # Returns
    ///
    /// What the call did, decided inside the same registry update that writes the label;
    /// [`Registration::Refused`] when the target is gone, can never notify (see
    /// [`never_notifies`]) or its waiters are full.
    ///
    /// # Errors
    ///
    /// Returns `AgentIo` when the registry cannot be written.
    pub(crate) fn add_waiter(&self, target: &str, waiter: &str) -> Result<Registration, ErrorCode> {
        let outcome = Cell::new(Registration::Refused);
        let updated = self
            .registry
            .update(target, &|record| {
                let mut next = record.clone();
                outcome.set(if never_notifies(record) {
                    Registration::Refused
                } else if registered(record, waiter) {
                    Registration::Earlier
                } else if labels::add_waiter(&mut next.labels, waiter) {
                    Registration::Added
                } else {
                    Registration::Refused
                });
                next
            })
            .map_err(|_| ErrorCode::AgentIo)?;
        Ok(if updated.is_some() {
            outcome.get()
        } else {
            Registration::Refused
        })
    }

    /// Settle the registration of `waiter` that delivering an input to Agent `target` made.
    ///
    /// An input that runs as a turn keeps the waiter registered, registering it again when a
    /// read released it between registration and admission; one that starts no turn withdraws
    /// the registration this call added, and the waiter is not told to expect a notice.
    ///
    /// # Arguments
    ///
    /// * `target` - The Agent the input was delivered to
    /// * `waiter` - The Agent registered before admission
    /// * `registration` - What registering before admission did
    /// * `delivery` - What the delivery did
    ///
    /// # Returns
    ///
    /// Whether `waiter` will be notified, the `notifies` of the send result.
    ///
    /// # Errors
    ///
    /// Returns `AgentIo` when the registry cannot be written.
    pub(crate) fn confirm_waiter(
        &self,
        target: &str,
        waiter: &str,
        registration: Registration,
        delivery: Delivery,
    ) -> Result<bool, ErrorCode> {
        match (registration, delivery) {
            (Registration::Refused, _) | (Registration::Earlier, Delivery::Settled) => Ok(false),
            // A registration that an earlier call made survives this input's rejection.
            (Registration::Earlier, Delivery::Refused) => Ok(true),
            (Registration::Added, Delivery::Refused | Delivery::Settled) => {
                self.release_waiter(target, waiter)?;
                Ok(false)
            }
            // A stale terminal read may have released the registration before admission.
            (Registration::Added | Registration::Earlier, Delivery::Turn) => {
                Ok(self.add_waiter(target, waiter)?.registered())
            }
        }
    }

    /// Remove `waiter` from the waiters of Agent `target`.
    ///
    /// # Returns
    ///
    /// Whether `waiter` was registered.
    ///
    /// # Errors
    ///
    /// Returns `AgentIo` when the registry cannot be written.
    pub(crate) fn release_waiter(&self, target: &str, waiter: &str) -> Result<bool, ErrorCode> {
        release(self.registry.as_ref(), target, waiter)
    }

    /// Whether `waiter` is registered on Agent `target`.
    ///
    /// # Errors
    ///
    /// Returns `AgentIo` when the registry cannot be read.
    pub(crate) fn is_waiting(&self, target: &str, waiter: &str) -> Result<bool, ErrorCode> {
        Ok(self
            .registry
            .get(target)
            .map_err(|_| ErrorCode::AgentIo)?
            .is_some_and(|record| registered(&record, waiter)))
    }
}

impl AgentExecution {
    /// Remove `waiter` from the waiters of Agent `target`, after its notification was admitted
    /// or when it can no longer be woken.
    ///
    /// # Returns
    ///
    /// Whether `waiter` was registered; `false` also when `target` does not exist.
    ///
    /// # Errors
    ///
    /// Returns `AgentIo` when the registry cannot be written.
    pub async fn release_waiter(&self, target: &str, waiter: &str) -> Result<bool, ErrorCode> {
        let registry = self.0.registry.clone();
        let (target, waiter) = (target.to_owned(), waiter.to_owned());
        tokio::task::spawn_blocking(move || release(registry.as_ref(), &target, &waiter))
            .await
            .map_err(|_| ErrorCode::AgentIo)?
    }

    /// Remove `waiter` from the waiters of Agent `target` after `waiter` read the target
    /// settled, unless the target's record shows a turn starting or running, or admitted input
    /// of the target still waits to run: a read that reports late must not withdraw the
    /// registration of a turn begun after it, nor of one that has yet to begin.
    ///
    /// # Returns
    ///
    /// Whether `waiter` was removed; `false` also when `target` does not exist, is in a turn
    /// or has input waiting.
    ///
    /// # Errors
    ///
    /// Returns `AgentIo` when the registry cannot be written or the input queue cannot be read.
    pub async fn release_settled_waiter(
        &self,
        target: &str,
        waiter: &str,
    ) -> Result<bool, ErrorCode> {
        let registry = self.0.registry.clone();
        let timeline = self.0.timeline.clone();
        let (target, waiter) = (target.to_owned(), waiter.to_owned());
        tokio::task::spawn_blocking(move || {
            let waits = timeline.has_pending_admission(&target);
            if waits.map_err(|_| ErrorCode::AgentIo)? {
                return Ok(false);
            }
            release_if(registry.as_ref(), &target, &waiter, settled)
        })
        .await
        .map_err(|_| ErrorCode::AgentIo)?
    }

    /// Whether admitted input of Agent `target` still waits to run as a turn: it is queued
    /// behind a turn, a preset lookup or a session start, or is being written to the provider.
    /// The target's record may show it idle meanwhile, although a turn of it is still to end.
    ///
    /// # Errors
    ///
    /// Returns `AgentIo` when the input queue cannot be read.
    pub async fn awaits_turn(&self, target: &str) -> Result<bool, ErrorCode> {
        let timeline = self.0.timeline.clone();
        let target = target.to_owned();
        tokio::task::spawn_blocking(move || timeline.has_pending_admission(&target))
            .await
            .map_err(|_| ErrorCode::AgentIo)?
            .map_err(|_| ErrorCode::AgentIo)
    }
}

/// Whether the changes of `record` never notify its waiters: it is an observed native subagent
/// or a schedule run's Agent, whose results the schedule runner reports.
///
/// Keep in step with `enqueue` in the daemon's `host/agent_notices.rs`, which ignores the
/// events of the same records.
fn never_notifies(record: &PersistedAgentRuntimeRecord) -> bool {
    record.observation.is_some() || record.labels.contains_key(labels::SCHEDULE_RUN)
}

fn registered(record: &PersistedAgentRuntimeRecord, waiter: &str) -> bool {
    labels::waiters(&record.labels)
        .iter()
        .any(|id| id == waiter)
}

/// Whether `record` shows no turn starting or running.
const fn settled(record: &PersistedAgentRuntimeRecord) -> bool {
    match record.last_status {
        AgentRuntimeStatus::Idle | AgentRuntimeStatus::Closed | AgentRuntimeStatus::Error => true,
        AgentRuntimeStatus::Initializing | AgentRuntimeStatus::Running => false,
    }
}

fn release(
    registry: &dyn AgentRuntimeRegistry,
    target: &str,
    waiter: &str,
) -> Result<bool, ErrorCode> {
    release_if(registry, target, waiter, |_| true)
}

/// Remove `waiter` from the waiters of `target` when `allowed` holds for the record, decided
/// inside the registry update that writes it; whether `waiter` was removed.
fn release_if(
    registry: &dyn AgentRuntimeRegistry,
    target: &str,
    waiter: &str,
    allowed: fn(&PersistedAgentRuntimeRecord) -> bool,
) -> Result<bool, ErrorCode> {
    let removed = Cell::new(false);
    registry
        .update(target, &|record| {
            let mut next = record.clone();
            removed.set(allowed(record) && labels::remove_waiter(&mut next.labels, waiter));
            next
        })
        .map_err(|_| ErrorCode::AgentIo)?;
    Ok(removed.get())
}
