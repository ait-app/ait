// Identity and audience were verified against the accepted Host setting.
permit(principal, action == Action::"admit", resource)
when {
    !context.revoked &&
    (context.requiredDevice == "" || context.requiredDevice == context.device) &&
    (context.scope != "agent" || ["read", "read_write"].contains(context.role))
};

// Host-book roles establish the baseline. Owner permits may extend read or write
// within a share, but cannot lift any of the boundaries below.
permit(principal, action == Action::"connect", resource);
permit(principal, action == Action::"read", resource)
when { ["read", "read_write", "operate"].contains(context.role) };
permit(principal, action == Action::"write", resource)
when { ["read_write", "operate"].contains(context.role) || context.target == "Inbox" };
permit(principal, action == Action::"admin", resource)
when { context.target == "Legacy" };

forbid(principal, action, resource)
when { context.target == "Owner" };
forbid(principal, action, resource)
when { context.target == "Legacy" && !(context.scope == "node" && context.role == "operate") };
forbid(principal, action, resource)
when { context.target == "Node" && context.scope != "node" };
forbid(principal, action, resource)
when {
    !["node", "project"].contains(context.scope) &&
    ["WorkspaceManage", "WorkspaceCreate", "WorktreeCreate", "WorktreeArchive",
     "WorkspaceOpen", "ProjectList", "Project", "WorktreePaths", "RepoRoot"].contains(context.target)
};

// Submission-only guests see just their own receipts. They cannot receive shared content.
forbid(principal, action, resource)
when { context.role == "write" && !["Handshake", "Inbox"].contains(context.target) };
forbid(principal, action, resource)
when { context.target == "Inbox" && context.role != "write" };

// Only a collaborator on an isolated Agent may submit text to it.
forbid(principal, action, resource)
when {
    context.scope == "agent" &&
    (!["Handshake", "Timeline", "Send"].contains(context.target) ||
     (context.target != "Handshake" && !context.exactAgent) ||
     (context.target == "Send" && context.role != "read_write"))
};

// The Host resolves creator labels and terminal handles before dispatch.
// Existing whole-node operators manage the entire Host.
forbid(principal, action, resource)
when {
    context.otherCreator && !(context.scope == "node" && context.role == "operate") &&
    ["AgentDrive", "AgentUpdate", "ParentAgentDrive", "Send", "Approve",
     "ItemsClose", "TerminalDrive"].contains(context.target)
};
