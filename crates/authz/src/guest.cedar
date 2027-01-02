// Identity and audience were verified against the accepted Host setting.
permit(principal, action == Action::"admit", resource)
when {
    !context.revoked &&
    (context.requiredDevice == "" || context.requiredDevice == context.device) &&
    (context.scope != "agent" || ["viewer", "collaborator"].contains(context.role))
};

// Host-book roles establish the baseline. Owner permits may extend read or write
// within a share, but cannot lift any of the boundaries below.
permit(principal, action == Action::"connect", resource);
permit(principal, action == Action::"read", resource)
when { ["viewer", "collaborator", "operate"].contains(context.role) };
permit(principal, action == Action::"write", resource)
when {
    context.role == "operate" || context.target == "Inbox" ||
    (context.role == "collaborator" && !["Approve", "GitPush", "GitRemote"].contains(context.target))
};

// Explicit capabilities are confined to their method targets. Directory access lets
// a guest select a workspace without opening its files, terminals or conversations.
permit(principal, action == Action::"read", resource)
when {
    context.role == "custom" && (
        ["Open", "WorkspaceList", "ProjectList", "Project", "WorkspaceInfo"].contains(context.target) ||
        (context.custom.files != "disabled" && (
            ["Path", "File", "Notepad", "RepoRoot"].contains(context.target) ||
            (context.target == "Download" && context.custom.download)
        )) ||
        (context.custom.git != "disabled" && ["Git", "WorktreePaths"].contains(context.target)) ||
        (context.custom.terminal != "disabled" && ["Terminal", "TerminalFilter"].contains(context.target)) ||
        (context.custom.agents != "disabled" &&
            (context.custom.agents == "all" || !context.otherCreator) && (
                ["Agent", "Timeline", "AgentFilter", "AgentCommands", "AgentSubscription",
                 "ParentAgent", "Catalog"].contains(context.target) ||
                (context.target == "AgentDownload" && context.custom.download)
            )
        )
    )
};

permit(principal, action == Action::"write", resource)
when {
    context.role == "custom" && (
        (context.custom.files == "edit" && ["File", "Edit", "Notepad"].contains(context.target)) ||
        (["local", "push"].contains(context.custom.git) && context.target == "Git") ||
        (context.custom.git == "push" && context.target == "GitPush") ||
        (context.custom.terminal == "edit" && ["TerminalCreate", "TerminalDrive"].contains(context.target)) ||
        (context.custom.agents != "disabled" && (
            (context.custom.create && context.target == "AgentCreate") ||
            (context.custom.control == "own" && (
                ["AgentDrive", "AgentUpdate", "ParentAgentDrive", "Send", "ItemsClose"].contains(context.target) ||
                (context.target == "Approve" && context.custom.approve)
            ))
        ))
    )
};
permit(principal, action == Action::"admin", resource)
when { context.target == "HostOperator" };

forbid(principal, action, resource)
when { context.target == "Owner" };
forbid(principal, action, resource)
when { context.target == "HostOperator" && !(context.scope == "node" && context.role == "operate") };
forbid(principal, action, resource)
when { context.target == "Node" && context.scope != "node" };
forbid(principal, action, resource)
when {
    !["node", "project"].contains(context.scope) &&
    ["WorkspaceManage", "WorkspaceCreate", "WorktreeCreate", "WorkspaceFork",
     "WorktreeArchive", "WorkspaceOpen", "ProjectList", "Project", "WorktreePaths",
     "RepoRoot"].contains(context.target)
};

// Submission-only guests see just their own receipts. They cannot receive shared content.
forbid(principal, action, resource)
when { context.role == "submitter" && !["Handshake", "Inbox"].contains(context.target) };
forbid(principal, action, resource)
when { context.target == "Inbox" && context.role != "submitter" };

// Only a collaborator on an isolated Agent may submit text to it.
forbid(principal, action, resource)
when {
    context.scope == "agent" &&
    (!["Handshake", "Timeline", "Send"].contains(context.target) ||
     (context.target != "Handshake" && !context.exactAgent) ||
     (context.target == "Send" && context.role != "collaborator"))
};

// The Host resolves creator labels and terminal handles before dispatch.
// Existing whole-node operators manage the entire Host.
forbid(principal, action, resource)
when {
    context.otherCreator && !(context.scope == "node" && context.role == "operate") &&
    ["AgentDrive", "AgentUpdate", "ParentAgentDrive", "Send", "Approve",
     "ItemsClose", "TerminalDrive"].contains(context.target)
};
