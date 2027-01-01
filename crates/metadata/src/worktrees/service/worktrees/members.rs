//! Adding a project to a super workspace and removing one from it.
//!
//! The host composes one edit from several calls: [`Worktrees::begin_member_edit`] claims the
//! Workspace, a member's setup or teardown runs without holding this service, and
//! [`Worktrees::add_member`] or [`Worktrees::remove_member`] changes checkout and record.

use std::collections::HashSet;
use std::sync::{Arc, Mutex, PoisonError};

use domain::workspace::identity::basename;
use domain::workspace::records::{PersistedWorkspaceRecord, SuperWorkspace, SuperWorkspaceMember};
use domain::workspace::registry::RegistryError;
use domain::workspace::worktrees::{ManagedWorktreeCreate, SuperWorkspaceSlot, WorktreeCreateMode};

use super::super_workspace::{
    MAX_MEMBERS, NOT_A_SUPER_WORKSPACE, invalid, member_name, member_record,
};
use super::{Worktrees, WorktreesError, map_registry, references};

/// Business rejection while another request changes the members of the same Workspace.
const EDIT_IN_PROGRESS: &str =
    "The projects of this workspace are already being changed; try again when that finishes";
/// Business rejection while the Workspace's setup runs.
const SETUP_IN_PROGRESS: &str =
    "The setup of this workspace is still running; wait for setup to finish";

/// Workspaces whose members are being changed.
#[derive(Debug, Clone, Default)]
pub(super) struct ActiveEdits(Arc<Mutex<HashSet<String>>>);

/// Exclusive right to change the members of one super workspace, released on drop.
///
/// It spans the calls of one edit and the member's setup start, so no second edit can start
/// setup or teardown in between.
#[derive(Debug)]
pub struct MemberEdit {
    workspace_id: String,
    active: ActiveEdits,
}

impl Drop for MemberEdit {
    fn drop(&mut self) {
        self.active
            .0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&self.workspace_id);
    }
}

impl MemberEdit {
    /// Workspace whose members this edit changes.
    #[must_use]
    pub fn workspace_id(&self) -> &str {
        &self.workspace_id
    }
}

/// The rejection of a member change while the Workspace's setup runs.
///
/// Setup runs once per Workspace at a time, so a new member's would be skipped, and a member
/// must not disappear below its own.
#[must_use]
pub fn setup_in_progress() -> WorktreesError {
    invalid(SETUP_IN_PROGRESS)
}

impl Worktrees {
    /// Claim the super workspace `workspace_id` for one change of its members.
    ///
    /// # Errors
    /// Returns an unknown or archived Workspace, one that is not a super workspace, a change
    /// already in progress, and registry failures.
    pub fn begin_member_edit(&self, workspace_id: &str) -> Result<MemberEdit, WorktreesError> {
        self.super_workspace(workspace_id)?;
        let claimed = self
            .member_edits
            .0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(workspace_id.to_owned());
        if !claimed {
            return Err(invalid(EDIT_IN_PROGRESS));
        }
        Ok(MemberEdit {
            workspace_id: workspace_id.to_owned(),
            active: self.member_edits.clone(),
        })
    }

    /// Check out project `project_id` as a new member and record it.
    ///
    /// The member's branch has the name every other member's has. An existing local branch of
    /// that name is continued, so a member that was removed comes back with its work; otherwise
    /// the branch starts from the repository's default base. A failure removes the checkout and
    /// a branch made by this call.
    ///
    /// # Returns
    /// The updated record.
    ///
    /// # Errors
    /// Returns validation, project selection, Git, registry, or rollback errors.
    pub fn add_member(
        &self,
        edit: &MemberEdit,
        project_id: &str,
        timestamp: &str,
    ) -> Result<PersistedWorkspaceRecord, WorktreesError> {
        let (workspace, recorded) = self.super_workspace(&edit.workspace_id)?;
        let (repo_root, slot) = self.new_member(&workspace, &recorded.members, project_id)?;
        let branch = basename(&workspace.cwd);
        let continued = self.managed.has_local_branch(&repo_root.root, &branch);
        let mode = if continued {
            WorktreeCreateMode::Continue {
                branch_name: branch.clone(),
            }
        } else {
            WorktreeCreateMode::BranchOff {
                base_ref: None,
                branch_name: branch.clone(),
            }
        };
        let created = self.managed.create_member(
            &ManagedWorktreeCreate {
                cwd: repo_root.cwd,
                slug: branch,
                mode,
            },
            &slot,
        )?;
        let member = member_record(project_id.to_owned(), slot.name.clone(), created);
        let cause = match self.store_members(&edit.workspace_id, timestamp, &|members| {
            members.push(member.clone());
        }) {
            Ok(updated) => return Ok(updated),
            Err(cause) => cause,
        };
        if let Err(rollback) = self.managed.remove_member(&slot, &member.main_repo_root) {
            return Err(WorktreesError::Rollback {
                cause: Box::new(cause),
                rollback,
            });
        }
        if !continued {
            // One that stays costs only its name, and the next attempt continues it.
            let _ = self
                .managed
                .discard_branch(&member.main_repo_root, &member.branch);
        }
        Err(cause)
    }

    /// Check that the member of project `project_id` can be removed.
    ///
    /// # Returns
    /// The Workspace record with that member alone, whose teardown can run next.
    ///
    /// # Errors
    /// Returns validation and registry failures, as [`Self::remove_member`] does.
    pub fn removable_member(
        &self,
        edit: &MemberEdit,
        project_id: &str,
    ) -> Result<PersistedWorkspaceRecord, WorktreesError> {
        let (workspace, recorded) = self.super_workspace(&edit.workspace_id)?;
        let Some(member) = recorded
            .members
            .iter()
            .find(|member| member.project_id == project_id)
        else {
            return Err(invalid(&format!(
                "Project {project_id} is not in this workspace"
            )));
        };
        if recorded.members.len() == 1 {
            return Err(invalid(
                "This is the last project of the workspace; archive the workspace instead",
            ));
        }
        let user = self
            .workspaces
            .list()
            .map_err(map_registry)?
            .into_iter()
            .find(|other| {
                other.workspace_id != workspace.workspace_id
                    && !other.is_archived()
                    && references(&*self.managed, other, &member.worktree_root)
            });
        if let Some(user) = user {
            return Err(invalid(&format!(
                "Workspace {} is open in this project's worktree; archive that workspace first",
                user.display_name()
            )));
        }
        let member = member.clone();
        Ok(PersistedWorkspaceRecord {
            super_workspace: Some(SuperWorkspace {
                members: vec![member],
            }),
            ..workspace
        })
    }

    /// Delete the checkout of project `project_id` and drop the member from the record. The
    /// branch stays.
    ///
    /// The member is checked again: the registry may have changed while its teardown ran.
    ///
    /// # Returns
    /// The updated record.
    ///
    /// # Errors
    /// Returns validation, filesystem, or registry failures. A checkout that could not be
    /// removed stays recorded.
    pub fn remove_member(
        &self,
        edit: &MemberEdit,
        project_id: &str,
        timestamp: &str,
    ) -> Result<PersistedWorkspaceRecord, WorktreesError> {
        let removed = self.removable_member(edit, project_id)?;
        for member in removed
            .super_workspace
            .iter()
            .flat_map(|only| &only.members)
        {
            self.managed.remove_member(
                &SuperWorkspaceSlot {
                    directory: removed.cwd.clone(),
                    name: member.name.clone(),
                },
                &member.main_repo_root,
            )?;
        }
        self.store_members(&edit.workspace_id, timestamp, &|members| {
            members.retain(|member| member.project_id != project_id);
        })
    }

    /// The active super workspace `id` and its members.
    fn super_workspace(
        &self,
        id: &str,
    ) -> Result<(PersistedWorkspaceRecord, SuperWorkspace), WorktreesError> {
        let workspace = self
            .workspaces
            .get(id)
            .map_err(map_registry)?
            .filter(|workspace| !workspace.is_archived())
            .ok_or_else(|| WorktreesError::UnknownWorkspace(id.to_owned()))?;
        let recorded = workspace
            .super_workspace
            .clone()
            .ok_or_else(|| invalid(NOT_A_SUPER_WORKSPACE))?;
        Ok((workspace, recorded))
    }

    /// Check that project `project_id` can join `members`, and choose its place in `workspace`.
    fn new_member(
        &self,
        workspace: &PersistedWorkspaceRecord,
        members: &[SuperWorkspaceMember],
        project_id: &str,
    ) -> Result<(MemberRepository, SuperWorkspaceSlot), WorktreesError> {
        if members.iter().any(|member| member.project_id == project_id) {
            return Err(invalid(&format!(
                "Project {project_id} is already in this workspace"
            )));
        }
        if members.len() >= MAX_MEMBERS {
            return Err(invalid(&format!(
                "A super workspace holds at most {MAX_MEMBERS} projects"
            )));
        }
        let (project, root) = self.member_project(project_id)?;
        if let Some(other) = members.iter().find(|member| member.main_repo_root == root) {
            return Err(invalid(&format!(
                "Project {} is in the same Git repository as {}, which is already in this \
                 workspace",
                project.display_name(),
                other.name
            )));
        }
        let taken: Vec<&str> = members.iter().map(|member| member.name.as_str()).collect();
        let name = member_name(&root, &taken);
        Ok((
            MemberRepository {
                root,
                cwd: project.root_path,
            },
            SuperWorkspaceSlot {
                directory: workspace.cwd.clone(),
                name,
            },
        ))
    }

    /// Apply `change` to the members of the active super workspace `id`.
    ///
    /// # Errors
    /// Returns `UnknownWorkspace`, changing nothing, when it was archived or removed
    /// meanwhile, and registry failures.
    fn store_members(
        &self,
        id: &str,
        timestamp: &str,
        change: &dyn Fn(&mut Vec<SuperWorkspaceMember>),
    ) -> Result<PersistedWorkspaceRecord, WorktreesError> {
        let stored = self.workspaces.update(id, &|workspace| {
            let mut workspace = workspace.clone();
            if !workspace.is_archived()
                && let Some(recorded) = &mut workspace.super_workspace
            {
                change(&mut recorded.members);
                timestamp.clone_into(&mut workspace.updated_at);
            }
            workspace
        });
        match stored {
            // An observer fails after the record is stored, and the registry logs it.
            Err(RegistryError::Observer) => self.workspaces.get(id),
            stored => stored,
        }
        .map_err(map_registry)?
        .filter(|workspace| !workspace.is_archived())
        .ok_or_else(|| WorktreesError::UnknownWorkspace(id.to_owned()))
    }
}

/// Repository a new member is checked out from.
struct MemberRepository {
    /// Main checkout root.
    root: String,
    /// Project directory inside the repository.
    cwd: String,
}
