//! Resource bindings for component-owned methods.

/// How one method is confined to the guest's shared scope.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
pub enum GuestTarget {
    /// Connection negotiation without shared content.
    Handshake,
    /// Private task submission and receipts.
    Inbox,
    /// Only whole-Host operators, still subject to the method's read or write rules.
    HostOperator,
    /// Read the selected timeline.
    Timeline,
    /// Submit a message to the selected Agent.
    Send,
    /// Resolve a pending permission.
    Approve,
    /// Read a provider subagent through its parent.
    ParentAgent,
    /// Manage a provider subagent through its parent.
    ParentAgentDrive,
    /// Project configuration directory.
    RepoRoot,
    /// File mutations rooted at the working directory.
    Edit,
    /// Inspect or modify a local checkout.
    Git,
    /// Publish local commits to a remote.
    GitPush,
    /// Other remote mutations and forge management.
    GitRemote,
    /// Reveals nothing outside the scope.
    Open,
    /// Provider catalog read with an optional `cwd`.
    Catalog,
    /// `workspaceId` must name only workspaces inside the scope.
    Workspace,
    /// Read workspace metadata without changing attention or running scripts.
    WorkspaceInfo,
    /// As [`GuestTarget::Workspace`] for the Workspace notepad, with host-assigned attribution.
    Notepad,
    /// As [`GuestTarget::Workspace`] for renaming or archiving; project and node shares only.
    WorkspaceManage,
    /// Listed workspaces are filtered to the scope.
    WorkspaceList,
    /// Workspace creation is forced into the shared project; project and node shares only.
    WorkspaceCreate,
    /// Worktree creation is forced into the shared project; project and node shares only.
    WorktreeCreate,
    /// `sourceWorkspaceId` must name a workspace in scope, whose project the new one joins;
    /// project and node shares only.
    WorkspaceFork,
    /// Worktree archive names only workspaces and paths in scope; project and node shares only.
    WorktreeArchive,
    /// Opening reuses a workspace of the shared project; project and node shares only.
    WorkspaceOpen,
    /// Listed projects are filtered to the shared project; project and node shares only.
    ProjectList,
    /// `projectId` must name the shared project; project and node shares only.
    Project,
    /// Every listed path parameter that is present must be in scope and one must be present;
    /// project and node shares only.
    WorktreePaths,
    /// Host-wide project and workspace management; node shares only.
    Node,
    /// Agent creation is forced into the scope and labelled as guest-created.
    AgentCreate,
    /// The Agent named by this parameter must belong to the scope; read-only.
    Agent,
    /// The Agent named by this parameter must have been created by a guest of this
    /// share. Owner Agents keep the daemon MCP, which reaches every workspace, so
    /// guests may read them but never instruct them.
    AgentDrive,
    /// As [`GuestTarget::AgentDrive`], without changing labels.
    AgentUpdate,
    /// As [`GuestTarget::Agent`], without draft configurations.
    AgentCommands,
    /// Directory filters are forced to the scope.
    AgentFilter,
    /// Every listed Agent must belong to the scope.
    AgentSubscription,
    /// Every listed Agent and terminal must belong to the scope.
    ItemsClose,
    /// Terminal creation is forced into a workspace in scope.
    TerminalCreate,
    /// Terminal listings are forced to a workspace in scope.
    TerminalFilter,
    /// The terminal named by `terminalId` must belong to the scope. A subscription to a
    /// terminal the visitor did not create cannot claim its size.
    Terminal,
    /// The terminal named by `terminalId` must have been created by this visitor.
    TerminalDrive,
    /// `cwd` must resolve inside the scope.
    Path,
    /// As [`GuestTarget::Path`], or `cwd` is the notepad directory of a Workspace in scope: the
    /// Notepad tab opens that file with the file editor (ADR-297).
    File,
    /// As [`GuestTarget::Path`], within the guest's download token budget.
    Download,
    /// Read a scoped Agent's saved Timeline and bind its artifact to the visiting account.
    AgentDownload,
    /// Not available to guests.
    Owner,
}
