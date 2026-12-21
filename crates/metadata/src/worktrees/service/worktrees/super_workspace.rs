//! Super workspaces: one directory holding a managed worktree of each member project.

use domain::workspace::identity::{SUPER_WORKSPACE_PROJECT_KEY, basename};
use domain::workspace::records::{
    PendingWorkspaceName, PersistedProjectKind, PersistedProjectRecord, PersistedWorkspaceKind,
    PersistedWorkspaceRecord, SuperWorkspace, SuperWorkspaceMember,
};
use domain::workspace::registry::{
    ActiveProjectInput, RegistryError, WorkspaceMutationContext, generate_workspace_id,
};
use domain::workspace::worktrees::{
    ManagedWorktreeCreate, OwnedSuperWorkspace, SuperWorkspaceCreation, SuperWorkspaceSlot,
    WorktreeCreateMode, WorktreeError,
};
use model::workspace::worktrees::ManagedWorktrees;

use super::{
    CreatedWorkspace, Worktrees, WorktreesError, first_prompt_title, map_registry, normalize_ref,
    random_slug, slugify,
};

/// Most member projects one super workspace may hold.
const MAX_MEMBERS: usize = 16;
/// Derived display name of the Project that owns every super workspace of a host.
const PROJECT_NAME: &str = "Super Workspaces";
/// Member directory name of a repository whose root has no usable name.
const UNNAMED_MEMBER: &str = "project";

/// A selected project resolved to its repository and its directory in the super workspace.
struct MemberSource {
    project: PersistedProjectRecord,
    repo_root: String,
    name: String,
}

/// The super workspace directory enclosing an archive target, and the Workspace that created it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct EnclosingSuperWorkspace {
    /// Directory and repositories to remove and unregister.
    pub(super) owned: OwnedSuperWorkspace,
    /// The super workspace record, whose members run teardown.
    pub(super) workspace_id: String,
}

impl Worktrees {
    /// Create a directory below the managed root with one worktree of each selected project,
    /// then register it as one Workspace of the super workspace Project.
    ///
    /// Each member is checked out at `<directory>/<repository directory name>` on a new branch
    /// named like the directory, from its repository's default base. Any failure removes the
    /// directory, every worktree created in it and the branches made for them.
    ///
    /// # Errors
    /// Returns validation, project selection, Git, registry, or rollback errors.
    pub(crate) fn create_super(
        &self,
        input: &SuperWorkspaceCreation,
        timestamp: &str,
    ) -> Result<CreatedWorkspace, WorktreesError> {
        if let Some(workspace_id) = &input.workspace_id
            && self
                .workspaces
                .get(workspace_id)
                .map_err(map_registry)?
                .is_some()
        {
            return Err(invalid("workspaceId already exists"));
        }
        let sources = self.member_sources(&input.project_ids)?;
        let slug = input
            .worktree_slug
            .as_deref()
            .map(slugify)
            .filter(|slug| !slug.is_empty())
            .map_or_else(random_slug, Ok)?;
        let repo_roots: Vec<String> = sources
            .iter()
            .map(|source| source.repo_root.clone())
            .collect();
        let directory = self
            .managed
            .create_super_directory(&directory_name(&slug), &repo_roots)?;
        let owned = OwnedSuperWorkspace {
            directory,
            repo_roots,
        };
        let mut members = Vec::with_capacity(sources.len());
        let cause = match self
            .create_members(&sources, &owned.directory, &mut members)
            .and_then(|()| self.record_super(input, members.clone(), &owned.directory, timestamp))
        {
            Ok(created) => return Ok(created),
            Err(cause) => cause,
        };
        if let Err(rollback) = self.managed.remove_super_directory(&owned) {
            return Err(WorktreesError::Rollback {
                cause: Box::new(cause),
                rollback,
            });
        }
        // A branch goes after its checkout. One that stays costs only its name: the next
        // creation takes another.
        for member in &members {
            let _ = self
                .managed
                .discard_branch(&member.main_repo_root, &member.branch);
        }
        Err(cause)
    }

    /// Resolve the selected projects in order: each active, in a Git repository of its own.
    fn member_sources(&self, project_ids: &[String]) -> Result<Vec<MemberSource>, WorktreesError> {
        if project_ids.is_empty() {
            return Err(invalid("A super workspace needs at least one project"));
        }
        if project_ids.len() > MAX_MEMBERS {
            return Err(invalid(&format!(
                "A super workspace holds at most {MAX_MEMBERS} projects"
            )));
        }
        let mut sources: Vec<MemberSource> = Vec::with_capacity(project_ids.len());
        for project_id in project_ids {
            if sources
                .iter()
                .any(|source| source.project.project_id == *project_id)
            {
                return Err(invalid(&format!("Project {project_id} is selected twice")));
            }
            let project = self.active_project(project_id)?;
            if is_super_project(&project) {
                return Err(invalid(
                    "The super workspace project cannot be a member of a super workspace",
                ));
            }
            let repo_root = self.managed.repository_root(&project.root_path)?;
            if let Some(other) = sources.iter().find(|source| source.repo_root == repo_root) {
                return Err(invalid(&format!(
                    "Projects {} and {} are in the same Git repository; select one of them",
                    other.project.display_name(),
                    project.display_name()
                )));
            }
            let name = member_name(&repo_root, &sources);
            sources.push(MemberSource {
                project,
                repo_root,
                name,
            });
        }
        Ok(sources)
    }

    /// Check out every member in `directory` on a branch named like it, adding each to
    /// `members` as it is created so a failure can undo the earlier ones.
    fn create_members(
        &self,
        sources: &[MemberSource],
        directory: &str,
        members: &mut Vec<SuperWorkspaceMember>,
    ) -> Result<(), WorktreesError> {
        let branch = basename(directory);
        for source in sources {
            let created = self.managed.create_member(
                &ManagedWorktreeCreate {
                    cwd: source.project.root_path.clone(),
                    slug: branch.clone(),
                    mode: WorktreeCreateMode::BranchOff {
                        base_ref: None,
                        branch_name: branch.clone(),
                    },
                },
                &SuperWorkspaceSlot {
                    directory: directory.to_owned(),
                    name: source.name.clone(),
                },
            )?;
            members.push(SuperWorkspaceMember {
                project_id: source.project.project_id.clone(),
                name: source.name.clone(),
                worktree_root: created.worktree_path,
                cwd: created.workspace_cwd,
                main_repo_root: created.repo_root,
                branch: created.branch_name,
                base_branch: created.base_branch.or(created.comparison_base_ref),
            });
        }
        Ok(())
    }

    /// Record the Workspace at `directory` with `members` under the super workspace Project.
    fn record_super(
        &self,
        input: &SuperWorkspaceCreation,
        members: Vec<SuperWorkspaceMember>,
        directory: &str,
        timestamp: &str,
    ) -> Result<CreatedWorkspace, WorktreesError> {
        let project = self
            .projects
            .get_or_create_active_by_root(&ActiveProjectInput {
                root_path: self.managed.super_project_root()?,
                kind: PersistedProjectKind::NonGit,
                display_name: PROJECT_NAME.to_owned(),
                project_key: Some(SUPER_WORKSPACE_PROJECT_KEY.to_owned()),
                timestamp: timestamp.to_owned(),
            })
            .map_err(map_registry)?;
        let workspace = PersistedWorkspaceRecord {
            workspace_id: input.workspace_id.clone().map_or_else(
                || generate_workspace_id().map_err(|_| WorktreesError::Registry),
                Ok,
            )?,
            project_id: project.project_id.clone(),
            cwd: directory.to_owned(),
            kind: PersistedWorkspaceKind::Directory,
            display_name: basename(directory),
            title: match &input.title {
                Some(title) => normalize_ref(Some(title)).map(str::to_owned),
                None => input
                    .first_agent_prompt
                    .as_deref()
                    .and_then(first_prompt_title),
            },
            branch: None,
            worktree_root: None,
            base_branch: None,
            is_paseo_owned_worktree: false,
            main_repo_root: None,
            created_at: timestamp.to_owned(),
            updated_at: timestamp.to_owned(),
            archived_at: None,
            github: None,
            auto_archived_change_request_url: None,
            pinned_at: None,
            labels: None,
            // Naming changes the title only: every member keeps its random branch.
            auto_name: input.title.is_none().then_some(PendingWorkspaceName {
                placeholder_branch: None,
            }),
            untrusted_source: None,
            super_workspace: Some(SuperWorkspace { members }),
            sandbox: None,
        };
        let stored = self.workspaces.upsert(
            &workspace,
            WorkspaceMutationContext {
                expects_initial_agent: input.expects_initial_agent.then_some(true),
            },
        );
        // An observer fails after the record is stored, and the registry logs it. Reporting
        // a failure would roll the directory back below an active Workspace.
        match stored {
            Ok(()) | Err(RegistryError::Observer) => Ok(CreatedWorkspace { workspace, project }),
            Err(error) => Err(map_registry(error)),
        }
    }
}

/// Whether `project` is the one that owns the super workspaces of this host.
pub(super) fn is_super_project(project: &PersistedProjectRecord) -> bool {
    project.project_key.as_deref() == Some(SUPER_WORKSPACE_PROJECT_KEY)
}

/// The super workspace whose directory holds `path`, preferring an active record over an
/// archived one and a newer over an older one, which matters once a directory name is reused.
///
/// A path inside a super workspace directory is never removed alone: the directory is the
/// unit an archive owns, so one member cannot disappear below a live super workspace.
pub(super) fn enclosing_super_workspace(
    managed: &dyn ManagedWorktrees,
    records: &[PersistedWorkspaceRecord],
    path: &str,
) -> Option<EnclosingSuperWorkspace> {
    records
        .iter()
        .filter(|workspace| workspace.super_workspace.is_some())
        .filter(|workspace| managed.contains(&workspace.cwd, path))
        .max_by(|left, right| {
            (!left.is_archived(), &left.created_at).cmp(&(!right.is_archived(), &right.created_at))
        })
        .and_then(|workspace| {
            let recorded = workspace.super_workspace.as_ref()?;
            Some(EnclosingSuperWorkspace {
                owned: OwnedSuperWorkspace {
                    directory: workspace.cwd.clone(),
                    repo_roots: recorded
                        .members
                        .iter()
                        .map(|member| member.main_repo_root.clone())
                        .collect(),
                },
                workspace_id: workspace.workspace_id.clone(),
            })
        })
}

/// Directory name for `slug`, which every member takes as its branch. The adapter tells a
/// super workspace directory from a repository directory by its hyphen, so a name without one
/// gets a prefix.
fn directory_name(slug: &str) -> String {
    if slug.contains('-') {
        slug.to_owned()
    } else {
        format!("super-{slug}")
    }
}

/// Directory name of the repository at `repo_root` inside the super workspace: the name of
/// its directory, with a number when an earlier member took it. Names that differ only in
/// case count as taken, because the default macOS and Windows file systems fold them.
fn member_name(repo_root: &str, taken: &[MemberSource]) -> String {
    let name = basename(repo_root);
    let base = if name.trim().is_empty()
        || matches!(name.as_str(), "." | "..")
        || name.contains(['/', '\\'])
    {
        UNNAMED_MEMBER.to_owned()
    } else {
        name
    };
    let free = |candidate: &str| {
        !taken
            .iter()
            .any(|source| source.name.to_lowercase() == candidate.to_lowercase())
    };
    if free(&base) {
        return base;
    }
    let mut suffix = 2_usize;
    loop {
        let candidate = format!("{base}-{suffix}");
        if free(&candidate) {
            return candidate;
        }
        suffix += 1;
    }
}

fn invalid(message: &str) -> WorktreesError {
    WorktreeError::Invalid(message.to_owned()).into()
}
