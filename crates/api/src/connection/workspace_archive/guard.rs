//! Archive risk inspection and refusal summaries.

use std::collections::{BTreeMap, BTreeSet};

use domain::workspace::protocol::directory::{ArchiveBlockedWorkspace, ArchiveWarning};
use metadata::automation::service::AutomationActivity;
use metadata::worktrees::service::worktrees::{ArchiveGuard, DisposingCheckout};
use model::ErrorCode;

use crate::Shared;

/// Safe summary for the inline error of a refused archive.
pub(super) const SUMMARY: &str = "Archive refused because it would lose unsaved work or interrupt running activity; pass force to archive anyway";

/// Risks of archiving a selected set of Workspaces.
#[derive(Debug, Default)]
pub(super) struct GuardReport {
    /// Selected Workspaces that exist and are active, in requested order.
    pub(super) active_workspace_ids: Vec<String>,
    /// Selected Workspaces that do not exist.
    pub(super) missing_workspace_ids: Vec<String>,
    warnings: BTreeMap<String, Vec<ArchiveWarning>>,
    unregistered: Vec<ArchiveWarning>,
}

impl GuardReport {
    /// Whether archiving would lose or interrupt anything.
    pub(super) fn blocks(&self) -> bool {
        !self.warnings.is_empty() || !self.unregistered.is_empty()
    }

    /// Whether the requested identity does not exist.
    pub(super) fn is_missing(&self, workspace_id: &str) -> bool {
        self.missing_workspace_ids
            .iter()
            .any(|missing| missing == workspace_id)
    }

    /// Warnings for one Workspace, in stable order.
    pub(super) fn warnings_for(&self, workspace_id: &str) -> Vec<ArchiveWarning> {
        self.warnings.get(workspace_id).cloned().unwrap_or_default()
    }

    /// Flat warnings for a single Workspace or a batch, deduplicating checkout warnings.
    pub(super) fn flat(&self) -> Vec<ArchiveWarning> {
        let mut flat = self.unregistered.clone();
        let mut checkout_warnings = (false, false);
        for workspace_id in &self.active_workspace_ids {
            for warning in self.warnings_for(workspace_id) {
                match warning {
                    ArchiveWarning::UncommittedChanges => {
                        if !checkout_warnings.0 {
                            checkout_warnings.0 = true;
                            flat.push(ArchiveWarning::UncommittedChanges);
                        }
                    }
                    ArchiveWarning::UnreachableCommits { count } => {
                        if !checkout_warnings.1 {
                            checkout_warnings.1 = true;
                            flat.push(ArchiveWarning::UnreachableCommits { count });
                        }
                    }
                    warning => flat.push(warning),
                }
            }
        }
        flat
    }

    /// Blocked Workspaces for batch removal responses.
    pub(super) fn blocked(&self) -> Vec<ArchiveBlockedWorkspace> {
        self.active_workspace_ids
            .iter()
            .filter_map(|workspace_id| {
                let warnings = self.warnings_for(workspace_id);
                (!warnings.is_empty()).then(|| ArchiveBlockedWorkspace {
                    workspace_id: workspace_id.clone(),
                    warnings,
                })
            })
            .collect()
    }

    fn push(&mut self, workspace_id: &str, warning: ArchiveWarning) {
        self.warnings
            .entry(workspace_id.to_owned())
            .or_default()
            .push(warning);
    }
}

/// Inspect the selected Workspaces as one archive operation.
pub(super) async fn report(
    state: &Shared,
    workspace_ids: &[String],
    except_agent: Option<String>,
) -> Result<GuardReport, ErrorCode> {
    if workspace_ids.is_empty() {
        return Ok(GuardReport::default());
    }
    let guard = worktree_guard(state, workspace_ids).await?;
    assemble(state, guard, except_agent).await
}

/// Inspect a selection the worktree owner already resolved.
pub(super) async fn report_from_selection(
    state: &Shared,
    guard: ArchiveGuard,
    except_agent: Option<String>,
) -> Result<GuardReport, ErrorCode> {
    assemble(state, guard, except_agent).await
}

async fn assemble(
    state: &Shared,
    guard: ArchiveGuard,
    except_agent: Option<String>,
) -> Result<GuardReport, ErrorCode> {
    let mut report = GuardReport {
        active_workspace_ids: guard.active_workspace_ids.clone(),
        missing_workspace_ids: guard.missing_workspace_ids,
        ..GuardReport::default()
    };
    add_unsaved_warnings(&mut report, guard.disposing_checkouts);
    if report.active_workspace_ids.is_empty() {
        return Ok(report);
    }
    let active = report.active_workspace_ids.clone();
    let agents =
        provider::dispatch::running_workspaces(&state.provider, active.clone(), except_agent)
            .await?;
    let terminals = terminal::dispatch::running_workspaces(&state.terminal, active.clone()).await?;
    let automation = automation_activity(state, active).await?;
    let active_ids = report.active_workspace_ids.clone();
    for workspace_id in &active_ids {
        if let Some(count) = agents.get(workspace_id).copied().filter(|count| *count > 0) {
            report.push(
                workspace_id,
                ArchiveWarning::RunningAgents {
                    workspace_id: workspace_id.clone(),
                    count,
                },
            );
        }
        if let Some(activity) = automation.get(workspace_id) {
            if activity.scripts > 0 {
                report.push(
                    workspace_id,
                    ArchiveWarning::RunningScripts {
                        workspace_id: workspace_id.clone(),
                        count: activity.scripts,
                    },
                );
            }
            if activity.setup_running {
                report.push(
                    workspace_id,
                    ArchiveWarning::RunningSetup {
                        workspace_id: workspace_id.clone(),
                    },
                );
            }
        }
        if let Some(count) = terminals
            .get(workspace_id)
            .copied()
            .filter(|count| *count > 0)
        {
            report.push(
                workspace_id,
                ArchiveWarning::RunningTerminals {
                    workspace_id: workspace_id.clone(),
                    count,
                },
            );
        }
    }
    Ok(report)
}

fn add_unsaved_warnings(report: &mut GuardReport, checkouts: Vec<DisposingCheckout>) {
    for checkout in checkouts {
        let mut warnings = Vec::new();
        if checkout.unsaved.uncommitted_changes {
            warnings.push(ArchiveWarning::UncommittedChanges);
        }
        if checkout.unsaved.unreachable_commits > 0 {
            warnings.push(ArchiveWarning::UnreachableCommits {
                count: checkout.unsaved.unreachable_commits,
            });
        }
        if checkout.workspace_ids.is_empty() {
            report.unregistered.extend(warnings);
        } else {
            for id in checkout.workspace_ids {
                report
                    .warnings
                    .entry(id)
                    .or_default()
                    .extend_from_slice(&warnings);
            }
        }
    }
}

async fn worktree_guard(
    state: &Shared,
    workspace_ids: &[String],
) -> Result<ArchiveGuard, ErrorCode> {
    if state.metadata.worktrees.is_some() {
        let ids = workspace_ids.to_vec();
        let guard = state
            .runtime
            .run_queued(
                state.metadata.worktrees.clone(),
                ErrorCode::RegistryIo,
                move |worktrees| Ok(worktrees.archive_guard(&ids)),
            )
            .await?;
        return guard.map_err(|error| {
            tracing::warn!(%error, "archive guard could not inspect managed worktrees");
            ErrorCode::RegistryIo
        });
    }
    // Without the worktrees owner, archiving only records state, so no checkout is removed.
    without_worktrees(state, workspace_ids).await
}

async fn without_worktrees(
    state: &Shared,
    workspace_ids: &[String],
) -> Result<ArchiveGuard, ErrorCode> {
    let records = state
        .runtime
        .run_queued(
            state.metadata.directory.clone(),
            ErrorCode::RegistryIo,
            move |directory| {
                directory
                    .list_workspaces()
                    .map_err(|_| ErrorCode::RegistryIo)
            },
        )
        .await?;
    let mut active_workspace_ids = Vec::new();
    let mut missing_workspace_ids = Vec::new();
    let mut seen = BTreeSet::new();
    for id in workspace_ids {
        if !seen.insert(id.as_str()) {
            continue;
        }
        match records
            .iter()
            .find(|workspace| workspace.workspace_id == *id)
        {
            None => missing_workspace_ids.push(id.clone()),
            Some(workspace) if !workspace.is_archived() => active_workspace_ids.push(id.clone()),
            Some(_) => {}
        }
    }
    Ok(ArchiveGuard {
        active_workspace_ids,
        missing_workspace_ids,
        disposing_checkouts: Vec::new(),
    })
}

async fn automation_activity(
    state: &Shared,
    workspace_ids: Vec<String>,
) -> Result<BTreeMap<String, AutomationActivity>, ErrorCode> {
    if state.metadata.workspace_automation.is_none() {
        return Ok(BTreeMap::new());
    }
    state
        .runtime
        .run_queued(
            state.metadata.workspace_automation.clone(),
            ErrorCode::RegistryIo,
            move |automation| {
                automation
                    .running_workspaces(&workspace_ids)
                    .map_err(|_| ErrorCode::RegistryIo)
            },
        )
        .await
}

#[cfg(test)]
mod tests;
