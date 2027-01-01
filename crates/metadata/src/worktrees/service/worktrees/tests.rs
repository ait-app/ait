use std::path::Path;
use std::sync::{Arc, Mutex};

use domain::workspace::registry::{ProjectMutation, WorkspaceMutation};
use domain::workspace::worktrees::{
    AppliedDirectory, CreatedIsolatedDirectory, IsolatedDirectoryCreate, ManagedWorktreeFork,
    OwnedSuperWorkspace, SuperWorkspaceSlot,
};
use model::workspace::registry::{MutationListener, MutationSubscription};

use super::*;

mod archive;
mod isolated;
mod provisioning;
mod super_workspace;
mod turns;

#[test]
fn rollback_failures_preserve_the_original_transport_error_category() {
    for (error, kind) in [
        (
            WorktreeError::NotGitRepository,
            WorktreeFailureKind::NotGitRepository,
        ),
        (
            WorktreeError::DirectoryIsolationUnavailable,
            WorktreeFailureKind::NotGitRepository,
        ),
        (WorktreeError::NotAllowed, WorktreeFailureKind::NotAllowed),
        (
            WorktreeError::BranchAlreadyCheckedOut("feature".to_owned()),
            WorktreeFailureKind::BranchAlreadyCheckedOut,
        ),
        (
            WorktreeError::MissingCheckoutTarget,
            WorktreeFailureKind::MissingCheckoutTarget,
        ),
        (
            WorktreeError::UnknownBranch("missing".to_owned()),
            WorktreeFailureKind::UnknownBranch,
        ),
        (
            WorktreeError::Invalid("invalid name".to_owned()),
            WorktreeFailureKind::Other,
        ),
        (WorktreeError::ForgeUnavailable, WorktreeFailureKind::Other),
        (
            WorktreeError::Io("disk failure".to_owned()),
            WorktreeFailureKind::Other,
        ),
    ] {
        let original = WorktreesError::Worktree(error);
        assert_eq!(original.kind(), kind);
        let failed_cleanup = WorktreesError::Rollback {
            cause: Box::new(original),
            rollback: WorktreeError::Io("cleanup failed".to_owned()),
        };
        assert_eq!(failed_cleanup.kind(), kind);
        assert!(failed_cleanup.to_string().contains("cleanup failed"));
    }
    for error in [
        WorktreesError::Registry,
        WorktreesError::UnknownProject("missing".to_owned()),
        WorktreesError::ArchivedProject("archived".to_owned()),
        WorktreesError::ProjectMismatch {
            project_id: "prj".to_owned(),
            root_path: "/repo".to_owned(),
            cwd: "/elsewhere".to_owned(),
        },
    ] {
        assert_eq!(error.kind(), WorktreeFailureKind::Other);
    }
}

#[test]
fn git_creation_upgrades_a_plain_project_but_refuses_an_archived_project_before_git() {
    let projects = Projects::default();
    let mut plain = project("plain");
    plain.kind = PersistedProjectKind::NonGit;
    plain.custom_name = Some("My project".to_owned());
    projects.upsert(&plain).unwrap();
    let managed = Managed::default();
    let workspaces = Workspaces::default();
    let service = service(&projects, &workspaces, &managed);
    service
        .create(&create_input(Some("plain")), "created")
        .unwrap();
    let upgraded = projects.get("plain").unwrap().unwrap();
    assert_eq!(upgraded.kind, PersistedProjectKind::Git);
    assert_eq!(upgraded.custom_name, plain.custom_name);
    assert_eq!(upgraded.updated_at, "created");
    projects.archive("plain", "archived").unwrap();
    assert!(matches!(
        service.create(&create_input(Some("plain")), "retry"),
        Err(WorktreesError::ArchivedProject(_))
    ));
    assert_eq!(workspaces.list().unwrap().len(), 1);
    assert_eq!(managed.state.lock().unwrap().created_inputs.len(), 1);
}

#[test]
fn selected_project_accepts_its_root_descendants_and_linked_worktrees() {
    for (root_path, cwd) in [
        ("/repo", "/repo"),
        ("/repo", "/repo/app"),
        ("/repo", "/managed/hash/topic/app"),
        ("/repo/app", "/repo/packages"),
        ("/managed/hash/topic", "/repo"),
        ("/plain", "/plain/nested"),
    ] {
        let projects = Projects::default();
        let mut selected = project("prj_selected");
        root_path.clone_into(&mut selected.root_path);
        projects.upsert(&selected).unwrap();
        let managed = Managed::default();
        let service = service(&projects, &Workspaces::default(), &managed);
        let mut input = create_input(Some("prj_selected"));
        cwd.clone_into(&mut input.cwd);

        let created = service.create(&input, "created").unwrap();

        assert_eq!(created.workspace.project_id, "prj_selected", "{cwd}");
        assert_eq!(managed.state.lock().unwrap().created_inputs[0].cwd, cwd);
    }
}

#[test]
fn selected_project_refuses_a_source_in_another_repository_before_git() {
    for (root_path, cwd, expected) in [
        (
            "/repo",
            "/elsewhere/app",
            WorktreesError::ProjectMismatch {
                project_id: "prj_selected".to_owned(),
                root_path: "/repo".to_owned(),
                cwd: "/elsewhere/app".to_owned(),
            },
        ),
        (
            "/plain",
            "/repo",
            WorktreesError::ProjectMismatch {
                project_id: "prj_selected".to_owned(),
                root_path: "/plain".to_owned(),
                cwd: "/repo".to_owned(),
            },
        ),
        (
            "/repo",
            "/repo/nested",
            WorktreesError::ProjectMismatch {
                project_id: "prj_selected".to_owned(),
                root_path: "/repo".to_owned(),
                cwd: "/repo/nested".to_owned(),
            },
        ),
        (
            "/repo",
            "/plain",
            WorktreesError::Worktree(WorktreeError::NotGitRepository),
        ),
    ] {
        let projects = Projects::default();
        let mut selected = project("prj_selected");
        root_path.clone_into(&mut selected.root_path);
        projects.upsert(&selected).unwrap();
        let workspaces = Workspaces::default();
        let managed = Managed::default();
        let service = service(&projects, &workspaces, &managed);
        let mut input = create_input(Some("prj_selected"));
        cwd.clone_into(&mut input.cwd);

        assert_eq!(service.create(&input, "created"), Err(expected));

        assert!(workspaces.list().unwrap().is_empty());
        assert!(managed.state.lock().unwrap().created_inputs.is_empty());
    }
}

#[test]
fn prompt_branch_names_are_bounded_at_a_word_boundary_when_possible() {
    for (input, expected) in [
        ("a".repeat(80), "a".repeat(50)),
        (
            format!("{} {} {}", "a".repeat(30), "b".repeat(8), "c".repeat(30)),
            format!("{}-{}", "a".repeat(30), "b".repeat(8)),
        ),
    ] {
        assert_eq!(slugify(&input), expected);
    }
}

#[derive(Debug, Clone, Default)]
pub(in crate::worktrees::service) struct Projects(Arc<Mutex<Vec<PersistedProjectRecord>>>);

impl ProjectRegistry for Projects {
    fn initialize(&self) -> Result<(), RegistryError> {
        Ok(())
    }

    fn exists_on_disk(&self) -> bool {
        true
    }

    fn list(&self) -> Result<Vec<PersistedProjectRecord>, RegistryError> {
        Ok(self.0.lock().expect("projects").clone())
    }

    fn get(&self, id: &str) -> Result<Option<PersistedProjectRecord>, RegistryError> {
        Ok(self
            .0
            .lock()
            .expect("projects")
            .iter()
            .find(|project| project.project_id == id)
            .cloned())
    }

    fn get_or_create_active_by_root(
        &self,
        input: &ActiveProjectInput,
    ) -> Result<PersistedProjectRecord, RegistryError> {
        let mut records = self.0.lock().expect("projects");
        if let Some(project) = records
            .iter()
            .find(|project| project.root_path == input.root_path && !project.is_archived())
        {
            return Ok(project.clone());
        }
        let project = PersistedProjectRecord {
            project_id: format!("prj_{}", records.len() + 1),
            root_path: input.root_path.clone(),
            kind: input.kind,
            display_name: input.display_name.clone(),
            project_key: input.project_key.clone(),
            custom_name: None,
            custom_icon_revision: None,
            created_at: input.timestamp.clone(),
            updated_at: input.timestamp.clone(),
            archived_at: None,
        };
        records.push(project.clone());
        Ok(project)
    }

    fn upsert(&self, record: &PersistedProjectRecord) -> Result<(), RegistryError> {
        let mut records = self.0.lock().expect("projects");
        if let Some(existing) = records
            .iter_mut()
            .find(|project| project.project_id == record.project_id)
        {
            existing.clone_from(record);
        } else {
            records.push(record.clone());
        }
        Ok(())
    }

    fn update(
        &self,
        id: &str,
        update: &dyn Fn(&PersistedProjectRecord) -> PersistedProjectRecord,
    ) -> Result<Option<PersistedProjectRecord>, RegistryError> {
        let mut records = self.0.lock().expect("projects");
        let Some(record) = records.iter_mut().find(|project| project.project_id == id) else {
            return Ok(None);
        };
        *record = update(record);
        Ok(Some(record.clone()))
    }

    fn archive(&self, id: &str, timestamp: &str) -> Result<(), RegistryError> {
        self.update(id, &|project| {
            let mut project = project.clone();
            project.archived_at = Some(timestamp.to_owned());
            project
        })?;
        Ok(())
    }

    fn remove(&self, id: &str) -> Result<(), RegistryError> {
        self.0
            .lock()
            .expect("projects")
            .retain(|project| project.project_id != id);
        Ok(())
    }

    fn subscribe_to_mutations(
        &self,
        _listener: MutationListener<ProjectMutation>,
    ) -> Box<dyn MutationSubscription> {
        Box::new(Subscription)
    }
}

#[derive(Debug, Clone, Default)]
pub(in crate::worktrees::service) struct Workspaces {
    pub(in crate::worktrees::service) records: Arc<Mutex<Vec<PersistedWorkspaceRecord>>>,
    contexts: Arc<Mutex<Vec<WorkspaceMutationContext>>>,
    fail_upsert: Arc<Mutex<bool>>,
    /// Store the record, then report that a mutation listener failed.
    fail_observer: Arc<Mutex<bool>>,
    /// Archive the record right before an update reaches it, as another caller would.
    archive_first: Arc<Mutex<bool>>,
}

impl WorkspaceRegistry for Workspaces {
    fn initialize(&self) -> Result<(), RegistryError> {
        Ok(())
    }

    fn exists_on_disk(&self) -> bool {
        true
    }

    fn list(&self) -> Result<Vec<PersistedWorkspaceRecord>, RegistryError> {
        Ok(self.records.lock().expect("workspaces").clone())
    }

    fn get(&self, id: &str) -> Result<Option<PersistedWorkspaceRecord>, RegistryError> {
        Ok(self
            .records
            .lock()
            .expect("workspaces")
            .iter()
            .find(|workspace| workspace.workspace_id == id)
            .cloned())
    }

    fn upsert(
        &self,
        record: &PersistedWorkspaceRecord,
        context: WorkspaceMutationContext,
    ) -> Result<(), RegistryError> {
        if *self.fail_upsert.lock().expect("fail flag") {
            return Err(RegistryError::Io);
        }
        self.contexts.lock().expect("contexts").push(context);
        let mut records = self.records.lock().expect("workspaces");
        if let Some(existing) = records
            .iter_mut()
            .find(|workspace| workspace.workspace_id == record.workspace_id)
        {
            existing.clone_from(record);
        } else {
            records.push(record.clone());
        }
        if *self.fail_observer.lock().expect("observer flag") {
            return Err(RegistryError::Observer);
        }
        Ok(())
    }

    fn update(
        &self,
        id: &str,
        update: &dyn Fn(&PersistedWorkspaceRecord) -> PersistedWorkspaceRecord,
    ) -> Result<Option<PersistedWorkspaceRecord>, RegistryError> {
        if *self.fail_upsert.lock().expect("fail flag") {
            return Err(RegistryError::Io);
        }
        let mut records = self.records.lock().expect("workspaces");
        let Some(record) = records
            .iter_mut()
            .find(|workspace| workspace.workspace_id == id)
        else {
            return Ok(None);
        };
        if *self.archive_first.lock().expect("archive flag") {
            record.archived_at = Some("meanwhile".to_owned());
        }
        *record = update(record);
        if *self.fail_observer.lock().expect("observer flag") {
            return Err(RegistryError::Observer);
        }
        Ok(Some(record.clone()))
    }

    fn archive(
        &self,
        id: &str,
        timestamp: &str,
        _context: &WorkspaceArchiveContext,
    ) -> Result<(), RegistryError> {
        self.update(id, &|workspace| {
            let mut workspace = workspace.clone();
            workspace.archived_at = Some(timestamp.to_owned());
            workspace
        })?;
        Ok(())
    }

    fn remove(&self, id: &str) -> Result<(), RegistryError> {
        self.records
            .lock()
            .expect("workspaces")
            .retain(|workspace| workspace.workspace_id != id);
        Ok(())
    }

    fn subscribe_to_mutations(
        &self,
        _listener: MutationListener<WorkspaceMutation>,
    ) -> Box<dyn MutationSubscription> {
        Box::new(Subscription)
    }

    fn block_all_mutations_until_restart(&self) -> Result<(), RegistryError> {
        Ok(())
    }
}

#[derive(Debug)]
struct Subscription;
impl MutationSubscription for Subscription {}

#[derive(Debug, Clone)]
pub(in crate::worktrees::service) struct Managed {
    state: Arc<Mutex<ManagedState>>,
}

#[derive(Debug)]
struct ManagedState {
    fail_remove: bool,
    directory_inputs: Vec<(String, domain::workspace::worktrees::DirectoryGit)>,
    listed: Vec<ManagedWorktreeInfo>,
    created_inputs: Vec<ManagedWorktreeCreate>,
    /// Forks asked for; each one gives `create_result` with the wanted branch.
    forked: Vec<ManagedWorktreeFork>,
    /// Checkout and commit of each rewind, in order.
    rewound: Vec<(String, String)>,
    removed: Vec<String>,
    create_result: CreatedManagedWorktree,
    /// Names asked of `create_super_directory`, in order.
    super_directories: Vec<String>,
    /// Repositories each `create_super_directory` call named, in order.
    super_repositories: Vec<Vec<String>>,
    /// Names that are already a branch in some repository.
    taken_branches: Vec<String>,
    /// Repository and branch of each `discard_branch` call, in order.
    discarded: Vec<(String, String)>,
    /// Members created in super workspace directories, in order.
    members: Vec<(ManagedWorktreeCreate, SuperWorkspaceSlot)>,
    /// Member directory name whose creation fails.
    fail_member: Option<String>,
    removed_super: Vec<OwnedSuperWorkspace>,
    /// Repository and name of the branches `has_local_branch` finds.
    local_branches: Vec<(String, String)>,
    /// Members removed from super workspace directories with their repositories, in order.
    removed_members: Vec<(SuperWorkspaceSlot, String)>,
    /// Isolated directories created at `/managed/copy/<slug>`, in order.
    isolated: Vec<IsolatedDirectoryCreate>,
    /// Whether the host cannot make isolated directories.
    isolation_unavailable: bool,
    /// Root and force of each `apply_isolated_directory` call, in order.
    applied: Vec<(String, bool)>,
    apply_result: AppliedDirectory,
}

impl Default for Managed {
    fn default() -> Self {
        Self {
            state: Arc::new(Mutex::new(ManagedState {
                fail_remove: false,
                directory_inputs: Vec::new(),
                listed: vec![ManagedWorktreeInfo {
                    path: "/managed/hash/topic".to_owned(),
                    created_at: "2026-01-01T00:00:00.000Z".to_owned(),
                    branch_name: Some("topic".to_owned()),
                    head: Some("a".repeat(40)),
                }],
                created_inputs: Vec::new(),
                forked: Vec::new(),
                rewound: Vec::new(),
                removed: Vec::new(),
                super_directories: Vec::new(),
                super_repositories: Vec::new(),
                taken_branches: Vec::new(),
                discarded: Vec::new(),
                members: Vec::new(),
                fail_member: None,
                removed_super: Vec::new(),
                local_branches: Vec::new(),
                removed_members: Vec::new(),
                isolated: Vec::new(),
                isolation_unavailable: false,
                applied: Vec::new(),
                apply_result: AppliedDirectory::default(),
                create_result: CreatedManagedWorktree {
                    repo_root: "/repo".to_owned(),
                    source_cwd: "/repo/app".to_owned(),
                    workspace_cwd: "/managed/hash/topic/app".to_owned(),
                    worktree_path: "/managed/hash/topic".to_owned(),
                    branch_name: "topic".to_owned(),
                    comparison_base_ref: Some("refs/heads/main".to_owned()),
                    base_branch: None,
                    remote_url: Some("git@github.com:Acme/Repo.git".to_owned()),
                },
            })),
        }
    }
}

impl Managed {
    /// Worktrees and super workspace directories removed so far.
    pub(in crate::worktrees::service) fn removals(&self) -> Vec<String> {
        let state = self.state.lock().expect("managed");
        state
            .removed
            .iter()
            .chain(state.removed_super.iter().map(|owned| &owned.directory))
            .cloned()
            .collect()
    }
}

/// `path` with the link `/link` to the managed root followed, as the local adapter does.
fn resolved(path: &str) -> std::path::PathBuf {
    Path::new(path).strip_prefix("/link").map_or_else(
        |_| Path::new(path).to_path_buf(),
        |below| Path::new("/managed").join(below),
    )
}

/// `relative` below `root`, without a separator left behind by an empty `relative`.
fn joined(root: &str, relative: &Path) -> String {
    Path::new(root)
        .join(relative)
        .components()
        .collect::<std::path::PathBuf>()
        .to_string_lossy()
        .into_owned()
}

impl ManagedWorktrees for Managed {
    fn prepare_directory(
        &self,
        cwd: &str,
        intent: &domain::workspace::worktrees::DirectoryGit,
    ) -> Result<(), WorktreeError> {
        self.state
            .lock()
            .unwrap()
            .directory_inputs
            .push((cwd.to_owned(), intent.clone()));
        Ok(())
    }

    fn list(&self, _cwd: &str) -> Result<Vec<ManagedWorktreeInfo>, WorktreeError> {
        Ok(self.state.lock().expect("managed").listed.clone())
    }

    fn repository_root(&self, cwd: &str) -> Result<String, WorktreeError> {
        // The repository a test creates worktrees from is one wherever it lies.
        let created_from = self
            .state
            .lock()
            .expect("managed")
            .create_result
            .repo_root
            .clone();
        // Most specific first: `/repo/nested` and `/plain/nested` are repositories of their own.
        [
            "/repo/nested",
            "/plain/nested",
            "/repo",
            "/managed/hash",
            "/elsewhere",
            &created_from,
        ]
        .into_iter()
        .find(|root| self.contains(root, cwd))
        .map(|root| root.replace("/managed/hash", "/repo"))
        .ok_or(WorktreeError::NotGitRepository)
    }

    fn create(
        &self,
        input: &ManagedWorktreeCreate,
    ) -> Result<CreatedManagedWorktree, WorktreeError> {
        let mut state = self.state.lock().expect("managed");
        state.created_inputs.push(input.clone());
        Ok(state.create_result.clone())
    }

    fn isolated_source(&self, cwd: &str) -> Result<Option<String>, WorktreeError> {
        let state = self.state.lock().expect("managed");
        Ok(state.isolated.iter().find_map(|input| {
            let root = format!("/managed/copy/{}", input.slug);
            let relative = Path::new(cwd).strip_prefix(root).ok()?;
            Some(joined(&input.source, relative))
        }))
    }

    fn create_isolated_directory(
        &self,
        input: &IsolatedDirectoryCreate,
    ) -> Result<CreatedIsolatedDirectory, WorktreeError> {
        let mut state = self.state.lock().expect("managed");
        if state.isolation_unavailable {
            return Err(WorktreeError::DirectoryIsolationUnavailable);
        }
        state.isolated.push(input.clone());
        let root = format!("/managed/copy/{}", input.slug);
        let relative = Path::new(&input.cwd)
            .strip_prefix(&input.source)
            .expect("cwd is in the source");
        Ok(CreatedIsolatedDirectory {
            source: input.source.clone(),
            workspace_cwd: joined(&root, relative),
            root,
        })
    }

    fn apply_isolated_directory(
        &self,
        root: &str,
        force: bool,
    ) -> Result<AppliedDirectory, WorktreeError> {
        let mut state = self.state.lock().expect("managed");
        state.applied.push((root.to_owned(), force));
        Ok(state.apply_result.clone())
    }

    fn rewind(&self, worktree: &OwnedWorktree, commit: &str) -> Result<(), WorktreeError> {
        let mut state = self.state.lock().expect("managed");
        state
            .rewound
            .push((worktree.path.clone(), commit.to_owned()));
        Ok(())
    }

    fn fork(&self, input: &ManagedWorktreeFork) -> Result<CreatedManagedWorktree, WorktreeError> {
        let mut state = self.state.lock().expect("managed");
        state.forked.push(input.clone());
        Ok(CreatedManagedWorktree {
            branch_name: input.branch_name.clone(),
            ..state.create_result.clone()
        })
    }
    fn super_project_root(&self) -> Result<String, WorktreeError> {
        Ok("/managed/.super-workspaces".to_owned())
    }

    fn create_super_directory(
        &self,
        name: &str,
        repo_roots: &[String],
    ) -> Result<String, WorktreeError> {
        let mut state = self.state.lock().expect("managed");
        state.super_directories.push(name.to_owned());
        state.super_repositories.push(repo_roots.to_vec());
        let free = std::iter::once(name.to_owned())
            .chain((1_u32..=u32::MAX).map(|suffix| format!("{name}-{suffix}")))
            .find(|candidate| !state.taken_branches.contains(candidate))
            .expect("a free suffix");
        Ok(format!("/managed/{free}"))
    }

    fn discard_branch(&self, repo_root: &str, branch: &str) -> Result<(), WorktreeError> {
        self.state
            .lock()
            .expect("managed")
            .discarded
            .push((repo_root.to_owned(), branch.to_owned()));
        Ok(())
    }

    fn create_member(
        &self,
        input: &ManagedWorktreeCreate,
        slot: &SuperWorkspaceSlot,
    ) -> Result<CreatedManagedWorktree, WorktreeError> {
        let repo_root = self.repository_root(&input.cwd)?;
        let mut state = self.state.lock().expect("managed");
        if state.fail_member.as_deref() == Some(slot.name.as_str()) {
            return Err(WorktreeError::Io("member denied".to_owned()));
        }
        state.members.push((input.clone(), slot.clone()));
        let (WorktreeCreateMode::BranchOff { branch_name, .. }
        | WorktreeCreateMode::Continue { branch_name }) = &input.mode
        else {
            return Err(WorktreeError::Invalid(
                "members branch off or continue".to_owned(),
            ));
        };
        let worktree_path = format!("{}/{}", slot.directory, slot.name);
        let relative = Path::new(&input.cwd)
            .strip_prefix(&repo_root)
            .expect("source is in its repository");
        Ok(CreatedManagedWorktree {
            // Collecting the components drops the separator an empty `relative` leaves behind.
            workspace_cwd: Path::new(&worktree_path)
                .join(relative)
                .components()
                .collect::<std::path::PathBuf>()
                .to_string_lossy()
                .into_owned(),
            repo_root,
            source_cwd: input.cwd.clone(),
            worktree_path,
            branch_name: branch_name.clone(),
            comparison_base_ref: Some("refs/heads/main".to_owned()),
            base_branch: None,
            remote_url: None,
        })
    }

    fn remove_member(
        &self,
        slot: &SuperWorkspaceSlot,
        repo_root: &str,
    ) -> Result<(), WorktreeError> {
        let mut state = self.state.lock().expect("managed");
        if state.fail_remove {
            return Err(WorktreeError::Io("cleanup denied".into()));
        }
        state
            .removed_members
            .push((slot.clone(), repo_root.to_owned()));
        Ok(())
    }

    fn has_local_branch(&self, repo_root: &str, branch: &str) -> bool {
        self.state
            .lock()
            .expect("managed")
            .local_branches
            .iter()
            .any(|(root, name)| root == repo_root && name == branch)
    }

    fn remove_super_directory(&self, owned: &OwnedSuperWorkspace) -> Result<(), WorktreeError> {
        let mut state = self.state.lock().expect("managed");
        if state.fail_remove {
            return Err(WorktreeError::Io("cleanup denied".into()));
        }
        state.removed_super.push(owned.clone());
        Ok(())
    }

    fn owned(&self, path: &str) -> Result<OwnedWorktree, WorktreeError> {
        if self.contains("/managed/hash/topic", path) {
            return Ok(OwnedWorktree {
                path: "/managed/hash/topic".to_owned(),
                repo_root: Some("/repo".to_owned()),
            });
        }
        if let Some(name) = Path::new(path)
            .strip_prefix("/managed/copy")
            .ok()
            .and_then(|below| below.components().next())
        {
            return Ok(OwnedWorktree {
                path: joined("/managed/copy", Path::new(&name)),
                repo_root: None,
            });
        }
        // Like the local adapter, any second-level directory of the managed root passes.
        self.state
            .lock()
            .expect("managed")
            .members
            .iter()
            .map(|(_, slot)| format!("{}/{}", slot.directory, slot.name))
            .find(|member| self.contains(member, path))
            .map(|path| OwnedWorktree {
                path,
                repo_root: None,
            })
            .ok_or(WorktreeError::NotAllowed)
    }

    fn path_for_slug(&self, _repo_root: &str, slug: &str) -> Result<String, WorktreeError> {
        Ok(format!("/managed/hash/{slug}"))
    }

    fn contains(&self, root: &str, candidate: &str) -> bool {
        resolved(candidate).starts_with(resolved(root))
    }

    fn remove(&self, worktree: &OwnedWorktree) -> Result<(), WorktreeError> {
        if self.state.lock().unwrap().fail_remove {
            return Err(WorktreeError::Io("cleanup denied".into()));
        }
        self.state
            .lock()
            .expect("managed")
            .removed
            .push(worktree.path.clone());
        Ok(())
    }
}

#[test]
fn create_reuses_source_project_and_records_paseo_placement() {
    let projects = Projects::default();
    projects
        .0
        .lock()
        .expect("projects")
        .push(project("prj_source"));
    let workspaces = Workspaces::default();
    workspaces
        .records
        .lock()
        .expect("workspaces")
        .push(workspace("source", "/repo/app", "/repo", "prj_source"));
    let managed = Managed::default();
    let service = service(&projects, &workspaces, &managed);

    let created = service
        .create(
            &CreateWorktree {
                linked_work: None,
                workspace_id: None,
                title: None,
                branch_name: None,
                base_branch: None,
                cwd: "/repo/app".to_owned(),
                project_id: None,
                worktree_slug: Some(" Topic Name! ".to_owned()),
                ref_name: Some("main".to_owned()),
                action: CreateAction::BranchOff,
                checkout_source: None,
                first_agent_prompt: Some("\n  Review   the change carefully\nmore".to_owned()),
                expects_initial_agent: true,
                sandbox: None,
            },
            "2026-01-02T00:00:00.000Z",
        )
        .expect("create workspace");

    assert_eq!(created.project.project_id, "prj_source");
    assert_eq!(created.workspace.kind, PersistedWorkspaceKind::Worktree);
    assert_eq!(created.workspace.cwd, "/managed/hash/topic/app");
    assert_eq!(
        created.workspace.worktree_root.as_deref(),
        Some("/managed/hash/topic")
    );
    assert_eq!(created.workspace.main_repo_root.as_deref(), Some("/repo"));
    assert!(created.workspace.is_managed_worktree);
    assert_eq!(
        created.workspace.base_branch.as_deref(),
        Some("refs/heads/main"),
        "without a recorded base the comparison base is retained"
    );
    assert_eq!(
        created.workspace.title.as_deref(),
        Some("Review the change carefully")
    );
    assert_eq!(
        workspaces.contexts.lock().expect("contexts")[0].expects_initial_agent,
        Some(true)
    );
    let state = managed.state.lock().expect("managed");
    assert_eq!(state.created_inputs[0].slug, "topic-name");
    assert_eq!(
        state.created_inputs[0].mode,
        WorktreeCreateMode::BranchOff {
            base_ref: Some("main".to_owned()),
            branch_name: "topic-name".to_owned()
        }
    );
}

#[test]
fn create_retains_the_recorded_base_branch_over_the_comparison_commit() {
    let projects = Projects::default();
    projects
        .0
        .lock()
        .expect("projects")
        .push(project("prj_source"));
    let workspaces = Workspaces::default();
    let managed = Managed::default();
    {
        let mut state = managed.state.lock().expect("managed");
        state.create_result.comparison_base_ref = Some("a".repeat(40));
        state.create_result.base_branch = Some("release/2.0".to_owned());
    }

    let created = service(&projects, &workspaces, &managed)
        .create(
            &create_input(Some("prj_source")),
            "2026-01-02T00:00:00.000Z",
        )
        .expect("create workspace");

    assert_eq!(
        created.workspace.base_branch.as_deref(),
        Some("release/2.0")
    );
}

#[test]
fn missing_explicit_project_is_refused_before_git() {
    let projects = Projects::default();
    let workspaces = Workspaces::default();
    let managed = Managed::default();
    let service = service(&projects, &workspaces, &managed);
    let error = service
        .create(&create_input(Some("missing")), "2026-01-02T00:00:00.000Z")
        .expect_err("missing project");
    assert_eq!(error, WorktreesError::UnknownProject("missing".to_owned()));
    assert!(
        managed
            .state
            .lock()
            .expect("managed")
            .created_inputs
            .is_empty()
    );
}

#[test]
fn registry_write_failure_rolls_back_created_worktree() {
    let projects = Projects::default();
    let workspaces = Workspaces::default();
    *workspaces.fail_upsert.lock().expect("fail flag") = true;
    let managed = Managed::default();
    let service = service(&projects, &workspaces, &managed);
    assert_eq!(
        service.create(&create_input(None), "2026-01-02T00:00:00.000Z"),
        Err(WorktreesError::Registry)
    );
    assert_eq!(
        managed.state.lock().expect("managed").removed,
        ["/managed/hash/topic"]
    );
}

#[test]
fn workspace_scope_keeps_worktree_until_last_active_reference() {
    let projects = Projects::default();
    let workspaces = Workspaces::default();
    workspaces.records.lock().expect("workspaces").extend([
        workspace("one", "/managed/hash/topic", "/managed/hash/topic", "prj"),
        workspace("two", "/managed/hash/topic", "/managed/hash/topic", "prj"),
    ]);
    let managed = Managed::default();
    let service = service(&projects, &workspaces, &managed);
    let first = service
        .archive(
            &ArchiveWorktree {
                worktree_path: Some("/managed/hash/topic".to_owned()),
                repo_root: None,
                worktree_slug: None,
                branch_name: None,
                workspace_id: Some("one".to_owned()),
                scope: ArchiveScope::Workspace,
            },
            "2026-01-03T00:00:00.000Z",
        )
        .expect("first archive");
    assert_eq!(first.workspace_ids, ["one"]);
    assert!(managed.state.lock().expect("managed").removed.is_empty());

    let second = service
        .archive(
            &ArchiveWorktree {
                workspace_id: Some("two".to_owned()),
                ..archive_input(ArchiveScope::Workspace)
            },
            "2026-01-03T00:00:01.000Z",
        )
        .expect("second archive");
    assert_eq!(second.workspace_ids, ["two"]);
    assert_eq!(
        managed.state.lock().expect("managed").removed,
        ["/managed/hash/topic"]
    );
}

#[test]
fn explicit_workspace_archive_uses_the_records_backing_worktree() {
    let projects = Projects::default();
    let workspaces = Workspaces::default();
    workspaces
        .records
        .lock()
        .expect("workspaces")
        .push(workspace(
            "one",
            "/managed/hash/topic/app",
            "/managed/hash/topic",
            "prj",
        ));
    let managed = Managed::default();
    let service = service(&projects, &workspaces, &managed);

    let archived = service
        .archive(
            &ArchiveWorktree {
                worktree_path: Some("/external/unrelated".to_owned()),
                workspace_id: Some("one".to_owned()),
                ..archive_input(ArchiveScope::Workspace)
            },
            "2026-01-03T00:00:00.000Z",
        )
        .expect("explicit archive");

    assert_eq!(archived.workspace_ids, ["one"]);
    assert_eq!(
        managed.state.lock().expect("managed").removed,
        ["/managed/hash/topic"]
    );
}

#[test]
fn workspace_scope_does_not_delete_a_directory_workspace_inside_managed_root() {
    let projects = Projects::default();
    let workspaces = Workspaces::default();
    let mut record = workspace(
        "directory",
        "/managed/hash/topic",
        "/managed/hash/topic",
        "prj",
    );
    record.kind = PersistedWorkspaceKind::Directory;
    record.is_managed_worktree = false;
    record.worktree_root = None;
    record.main_repo_root = None;
    workspaces.records.lock().expect("workspaces").push(record);
    let managed = Managed::default();
    let service = service(&projects, &workspaces, &managed);

    let archived = service
        .archive(
            &archive_input(ArchiveScope::Workspace),
            "2026-01-03T00:00:00.000Z",
        )
        .expect("directory archive");

    assert_eq!(archived.workspace_ids, ["directory"]);
    assert!(managed.state.lock().expect("managed").removed.is_empty());
}

#[test]
fn repeated_workspace_archive_removes_residual_owned_worktree() {
    let projects = Projects::default();
    let workspaces = Workspaces::default();
    let mut record = workspace(
        "archived",
        "/managed/hash/topic",
        "/managed/hash/topic",
        "prj",
    );
    record.archived_at = Some("2026-01-02T00:00:00.000Z".to_owned());
    workspaces.records.lock().expect("workspaces").push(record);
    let managed = Managed::default();
    let service = service(&projects, &workspaces, &managed);

    let archived = service
        .archive(
            &ArchiveWorktree {
                workspace_id: Some("archived".to_owned()),
                ..archive_input(ArchiveScope::Workspace)
            },
            "2026-01-03T00:00:00.000Z",
        )
        .expect("repeated archive");

    assert!(archived.workspace_ids.is_empty());
    assert_eq!(
        managed.state.lock().expect("managed").removed,
        ["/managed/hash/topic"]
    );
}

#[test]
fn worktree_scope_archives_all_descendant_workspaces_and_removes_directory() {
    let projects = Projects::default();
    let workspaces = Workspaces::default();
    workspaces.records.lock().expect("workspaces").extend([
        workspace("one", "/managed/hash/topic", "/managed/hash/topic", "prj"),
        workspace(
            "two",
            "/managed/hash/topic/packages/app",
            "/managed/hash/topic",
            "prj",
        ),
        workspace("other", "/repo", "/repo", "prj"),
    ]);
    let managed = Managed::default();
    let service = service(&projects, &workspaces, &managed);
    let archived = service
        .archive(
            &archive_input(ArchiveScope::Worktree),
            "2026-01-03T00:00:00.000Z",
        )
        .expect("worktree archive");
    assert_eq!(archived.workspace_ids, ["one", "two"]);
    assert_eq!(
        managed.state.lock().expect("managed").removed,
        ["/managed/hash/topic"]
    );
    let active = workspaces
        .list()
        .expect("list")
        .into_iter()
        .filter(|workspace| !workspace.is_archived())
        .map(|workspace| workspace.workspace_id)
        .collect::<Vec<_>>();
    assert_eq!(active, ["other"]);
}

#[test]
fn worktree_scope_rejects_non_owned_target() {
    let projects = Projects::default();
    let workspaces = Workspaces::default();
    let managed = Managed::default();
    let service = service(&projects, &workspaces, &managed);
    let error = service
        .archive(
            &ArchiveWorktree {
                worktree_path: Some("/external/worktree".to_owned()),
                ..archive_input(ArchiveScope::Worktree)
            },
            "2026-01-03T00:00:00.000Z",
        )
        .expect_err("external archive");
    assert_eq!(error.kind(), WorktreeFailureKind::NotAllowed);
}

#[test]
fn checkout_requires_target_before_calling_adapter() {
    let projects = Projects::default();
    let workspaces = Workspaces::default();
    let managed = Managed::default();
    let service = service(&projects, &workspaces, &managed);
    let mut input = create_input(None);
    input.action = CreateAction::Checkout;
    input.ref_name = None;
    let error = service
        .create(&input, "2026-01-02T00:00:00.000Z")
        .expect_err("missing checkout target");
    assert_eq!(error.kind(), WorktreeFailureKind::MissingCheckoutTarget);
    assert!(
        managed
            .state
            .lock()
            .expect("managed")
            .created_inputs
            .is_empty()
    );
}

#[test]
fn checkout_defaults_its_directory_name_to_the_selected_branch() {
    let projects = Projects::default();
    let workspaces = Workspaces::default();
    let managed = Managed::default();
    let service = service(&projects, &workspaces, &managed);
    let mut input = create_input(None);
    input.action = CreateAction::Checkout;
    input.worktree_slug = None;
    input.ref_name = Some("Release/Version.2".into());
    service.create(&input, "2026-01-02T00:00:00.000Z").unwrap();
    assert_eq!(
        managed.state.lock().unwrap().created_inputs[0].slug,
        "release-version-2"
    );
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
fn sandboxed_creation_persists_and_projects_the_isolation_level() {
    let projects = Projects::default();
    let workspaces = Workspaces::default();
    let managed = Managed::default();
    let service = service(&projects, &workspaces, &managed);
    let mut input = create_input(None);
    input.sandbox = Some(WorkspaceSandbox::WorktreeWrites);

    let created = service
        .create(&input, "2026-01-02T00:00:00.000Z")
        .expect("create sandboxed workspace");

    assert_eq!(created.workspace.sandbox, input.sandbox);
    assert_eq!(
        workspaces.records.lock().expect("workspaces")[0].sandbox,
        input.sandbox
    );
    let descriptor = domain::workspace::protocol::projection::workspace_descriptor(
        &created.workspace,
        Some(&created.project),
    );
    assert_eq!(descriptor.sandbox, input.sandbox);
    assert_eq!(
        serde_json::to_value(&descriptor).expect("descriptor")["sandbox"],
        "worktree_writes"
    );
}

#[test]
fn read_only_level_is_rejected_before_git_work_on_a_new_worktree() {
    let projects = Projects::default();
    let workspaces = Workspaces::default();
    let managed = Managed::default();
    let service = service(&projects, &workspaces, &managed);
    let mut input = create_input(None);
    input.sandbox = Some(WorkspaceSandbox::ReadOnly);

    let error = service
        .create(&input, "2026-01-02T00:00:00.000Z")
        .expect_err("directory-only level");

    assert_eq!(
        error,
        WorktreeError::Invalid(READ_ONLY_NEEDS_DIRECTORY.to_owned()).into()
    );
    assert!(
        managed
            .state
            .lock()
            .expect("managed")
            .created_inputs
            .is_empty()
    );
    assert!(workspaces.records.lock().expect("workspaces").is_empty());
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
#[test]
fn sandboxed_creation_is_rejected_before_git_work_without_an_os_sandbox() {
    let projects = Projects::default();
    let workspaces = Workspaces::default();
    let managed = Managed::default();
    let service = service(&projects, &workspaces, &managed);
    let mut input = create_input(None);
    input.sandbox = Some(WorkspaceSandbox::WorktreeWrites);

    let error = service
        .create(&input, "2026-01-02T00:00:00.000Z")
        .expect_err("unsupported platform");

    assert_eq!(
        error,
        WorktreeError::Invalid(SANDBOX_UNSUPPORTED.to_owned()).into()
    );
    assert!(
        managed
            .state
            .lock()
            .expect("managed")
            .created_inputs
            .is_empty()
    );
}

pub(in crate::worktrees::service) fn service(
    projects: &Projects,
    workspaces: &Workspaces,
    managed: &Managed,
) -> Worktrees {
    Worktrees::new(
        Box::new(projects.clone()),
        Box::new(workspaces.clone()),
        Box::new(managed.clone()),
        "server-test".to_owned(),
    )
}

fn create_input(project_id: Option<&str>) -> CreateWorktree {
    CreateWorktree {
        linked_work: None,
        workspace_id: None,
        title: None,
        branch_name: None,
        base_branch: None,
        cwd: "/repo/app".to_owned(),
        project_id: project_id.map(str::to_owned),
        worktree_slug: Some("topic".to_owned()),
        ref_name: Some("main".to_owned()),
        action: CreateAction::BranchOff,
        checkout_source: None,
        first_agent_prompt: None,
        expects_initial_agent: false,
        sandbox: None,
    }
}

fn archive_input(scope: ArchiveScope) -> ArchiveWorktree {
    ArchiveWorktree {
        worktree_path: Some("/managed/hash/topic".to_owned()),
        repo_root: None,
        worktree_slug: None,
        branch_name: None,
        workspace_id: None,
        scope,
    }
}

fn project(id: &str) -> PersistedProjectRecord {
    PersistedProjectRecord {
        project_id: id.to_owned(),
        root_path: "/repo".to_owned(),
        kind: PersistedProjectKind::Git,
        display_name: "repo".to_owned(),
        project_key: Some("remote:github.com/acme/repo".to_owned()),
        custom_name: None,
        custom_icon_revision: None,
        created_at: "2026-01-01T00:00:00.000Z".to_owned(),
        updated_at: "2026-01-01T00:00:00.000Z".to_owned(),
        archived_at: None,
    }
}

pub(in crate::worktrees::service) fn workspace(
    id: &str,
    cwd: &str,
    worktree_root: &str,
    project_id: &str,
) -> PersistedWorkspaceRecord {
    PersistedWorkspaceRecord {
        workspace_id: id.to_owned(),
        project_id: project_id.to_owned(),
        cwd: cwd.to_owned(),
        kind: PersistedWorkspaceKind::Worktree,
        display_name: id.to_owned(),
        title: None,
        branch: Some("topic".to_owned()),
        worktree_root: Some(worktree_root.to_owned()),
        base_branch: Some("refs/heads/main".to_owned()),
        is_managed_worktree: true,
        main_repo_root: Some("/repo".to_owned()),
        created_at: "2026-01-01T00:00:00.000Z".to_owned(),
        updated_at: "2026-01-01T00:00:00.000Z".to_owned(),
        archived_at: None,
        github: None,
        auto_archived_change_request_url: None,
        pinned_at: None,
        labels: None,
        auto_name: None,
        untrusted_source: None,
        super_workspace: None,
        sandbox: None,
    }
}
