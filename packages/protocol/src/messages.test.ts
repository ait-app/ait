import { describe, expect, test } from "vitest";
import {
  ArchiveWarningSchema,
  ArchiveWorkspaceRequestSchema,
  ArchiveWorkspaceResponseMessageSchema,
  FileExplorerRequestSchema,
  PaseoWorktreeArchiveRequestSchema,
  PaseoWorktreeArchiveResponseSchema,
  parseServerInfoStatusPayload,
  ProjectRemoveResponseSchema,
  SessionInboundMessageSchema,
  SessionOutboundMessageSchema,
  WorkspaceArchiveInspectRequestSchema,
  WorkspaceArchiveInspectResponseMessageSchema,
  WorkspaceProjectDescriptorPayloadSchema,
} from "./messages.js";
import { validateWSOutboundMessage } from "./validation/ws-outbound.js";

function workspaceDescriptor(overrides: Record<string, unknown> = {}) {
  return {
    id: "ws-1",
    projectId: "remote:github.com/acme/app",
    projectDisplayName: "acme/app",
    projectRootPath: "/repo/app",
    workspaceDirectory: "/repo/app",
    projectKind: "git",
    workspaceKind: "local_checkout",
    name: "app",
    status: "done",
    activityAt: null,
    diffStat: null,
    scripts: [],
    ...overrides,
  };
}

function fetchWorkspacesResponse(workspace: Record<string, unknown>) {
  return {
    type: "workspace.list.response",
    payload: {
      requestId: "req-1",
      entries: [workspace],
      pageInfo: {
        nextCursor: null,
        prevCursor: null,
        hasMore: false,
      },
    },
  };
}

describe("project icon message security", () => {
  test("rejects URL sources at the daemon boundary", () => {
    const parsed = SessionInboundMessageSchema.safeParse({
      type: "project.icon.set.request",
      projectId: "project-1",
      source: { type: "url", url: "http://127.0.0.1/private" },
      requestId: "request-1",
    });

    expect(parsed.success).toBe(false);
  });
});

describe("project icon revision compatibility", () => {
  const project = {
    projectId: "project-1",
    projectDisplayName: "Project",
    projectRootPath: "/repo/project",
    projectKind: "git" as const,
  };

  test("accepts an old project snapshot without an effective icon revision", () => {
    expect(WorkspaceProjectDescriptorPayloadSchema.parse(project)).toEqual(project);
  });

  test("accepts an effective icon revision on a new project snapshot", () => {
    expect(
      WorkspaceProjectDescriptorPayloadSchema.parse({
        ...project,
        projectIconRevision: "automatic:none:v1",
      }),
    ).toEqual({ ...project, projectIconRevision: "automatic:none:v1" });
  });
});

describe("workspace descriptor message compatibility", () => {
  test("old-shaped workspace.list.response without project still parses", () => {
    const parsed = SessionOutboundMessageSchema.parse(
      fetchWorkspacesResponse(workspaceDescriptor()),
    );

    expect(parsed.type).toBe("workspace.list.response");
    if (parsed.type !== "workspace.list.response") {
      throw new Error("Expected workspace.list.response");
    }
    expect(parsed.payload.entries[0]?.project).toBeUndefined();
  });

  test("new-shaped workspace.list.response with project placement parses", () => {
    const parsed = SessionOutboundMessageSchema.parse(
      fetchWorkspacesResponse(
        workspaceDescriptor({
          project: {
            projectKey: "remote:github.com/acme/app",
            projectName: "acme/app",
            checkout: {
              cwd: "/repo/app",
              isGit: true,
              currentBranch: "main",
              remoteUrl: "https://github.com/acme/app.git",
              worktreeRoot: "/repo/app",
              isPaseoOwnedWorktree: false,
              mainRepoRoot: null,
            },
          },
        }),
      ),
    );

    expect(parsed.type).toBe("workspace.list.response");
    if (parsed.type !== "workspace.list.response") {
      throw new Error("Expected workspace.list.response");
    }
    expect(parsed.payload.entries[0]?.project).toEqual({
      projectKey: "remote:github.com/acme/app",
      projectName: "acme/app",
      checkout: {
        cwd: "/repo/app",
        isGit: true,
        currentBranch: "main",
        remoteUrl: "https://github.com/acme/app.git",
        worktreeRoot: "/repo/app",
        isPaseoOwnedWorktree: false,
        mainRepoRoot: null,
      },
    });
  });

  test("adding project does not narrow existing descriptor fields", () => {
    const parsed = SessionOutboundMessageSchema.parse(
      fetchWorkspacesResponse(
        workspaceDescriptor({
          workspaceDirectory: undefined,
          projectKind: "non_git",
          workspaceKind: "directory",
          gitRuntime: null,
          githubRuntime: null,
          project: {
            projectKey: "/repo/local",
            projectName: "local",
            checkout: {
              cwd: "/repo/local",
              isGit: false,
              currentBranch: null,
              remoteUrl: null,
              worktreeRoot: null,
              isPaseoOwnedWorktree: false,
              mainRepoRoot: null,
            },
          },
        }),
      ),
    );

    expect(parsed.type).toBe("workspace.list.response");
    if (parsed.type !== "workspace.list.response") {
      throw new Error("Expected workspace.list.response");
    }
    expect(parsed.payload.entries[0]).toMatchObject({
      projectKind: "non_git",
      workspaceKind: "directory",
      workspaceDirectory: "/repo/app",
      gitRuntime: null,
      githubRuntime: null,
    });
  });
});

describe("provider usage list message contract", () => {
  test("accepts the usage list request as a namespaced correlated RPC", () => {
    const parsed = SessionInboundMessageSchema.parse({
      type: "provider.usage.list.request",
      requestId: "usage-1",
    });

    expect(parsed).toEqual({
      type: "provider.usage.list.request",
      requestId: "usage-1",
    });
  });

  test("accepts new providers and new usage windows as normalized data", () => {
    const parsed = SessionOutboundMessageSchema.parse({
      type: "provider.usage.list.response",
      payload: {
        requestId: "usage-2",
        fetchedAt: "2026-06-19T00:00:00.000Z",
        providers: [
          {
            providerId: "glm",
            displayName: "GLM coding plan",
            status: "available",
            planLabel: "GLM coding plan",
            fetchedAt: "2026-06-19T00:00:00.000Z",
            windows: [
              {
                id: "biweekly",
                label: "Biweekly",
                usedPct: 23,
                remainingPct: 77,
                resetsAt: "2026-07-03T00:00:00.000Z",
                tone: "ok",
              },
            ],
            balances: [
              {
                id: "credits",
                label: "Credits",
                remaining: 120,
                unit: "credits",
              },
            ],
            details: [{ id: "region", label: "Region", value: "US" }],
            error: null,
          },
        ],
      },
    });

    expect(parsed.type).toBe("provider.usage.list.response");
    if (parsed.type !== "provider.usage.list.response") {
      throw new Error("Expected provider.usage.list.response");
    }
    expect(parsed.payload.providers[0]?.providerId).toBe("glm");
    expect(parsed.payload.providers[0]?.windows[0]?.label).toBe("Biweekly");
  });

  test("keeps protocol numbers strict after API boundary normalization", () => {
    const parsed = SessionOutboundMessageSchema.safeParse({
      type: "provider.usage.list.response",
      payload: {
        requestId: "usage-3",
        fetchedAt: "2026-06-19T00:00:00.000Z",
        providers: [
          {
            providerId: "claude",
            displayName: "Claude",
            status: "available",
            planLabel: "Max 20x",
            windows: [
              {
                id: "session",
                label: "Session",
                usedPct: "7",
              },
            ],
          },
        ],
      },
    });

    expect(parsed.success).toBe(false);
  });
});

describe("provider usage ledger message contract", () => {
  const row = {
    calls: 1,
    failedCalls: 0,
    requests: 2,
    inputTokens: 10,
    outputTokens: 20,
    cacheReadTokens: 30,
    cacheWriteTokens: 40,
    reportedCostUsd: 0.25,
    costReportedRequests: 1,
    lowerBoundCalls: 0,
    missingCalls: 0,
  };

  test("round-trips a grouped range request", () => {
    const request = {
      type: "provider.usage.ledger.request",
      from: 1_762_560_000_000,
      to: 1_762_646_400_000,
      groupBy: ["provider", "model", "source", "outcome", "day"],
      requestId: "ledger-1",
    };

    expect(SessionInboundMessageSchema.parse(request)).toEqual(request);
  });

  test.each([{ groupBy: [] }, { groupBy: ["workspace"] }, { from: 1.5 }, { to: "1762646400000" }])(
    "rejects a malformed request %j",
    (override) => {
      const parsed = SessionInboundMessageSchema.safeParse({
        type: "provider.usage.ledger.request",
        from: 0,
        to: 86_400_000,
        groupBy: ["provider"],
        requestId: "ledger-bad",
        ...override,
      });

      expect(parsed.success).toBe(false);
    },
  );

  test("round-trips rows whose keys carry only the grouped dimensions", () => {
    const response = {
      type: "provider.usage.ledger.response",
      payload: {
        requestId: "ledger-2",
        rows: [
          { key: { provider: "codex", source: "user" }, ...row },
          { key: { day: "2025-11-08", outcome: "a-future-outcome" }, ...row },
        ],
        since: 1_762_560_000_000,
      },
    };

    const parsed = SessionOutboundMessageSchema.parse(response);

    expect(parsed).toEqual(response);
    expect(validateWSOutboundMessage({ type: "session", message: response })).toEqual({
      success: true,
      data: { type: "session", message: response },
    });
  });

  test("rejects negative or fractional counters", () => {
    for (const override of [{ calls: -1 }, { requests: 1.5 }, { reportedCostUsd: -0.01 }]) {
      const parsed = SessionOutboundMessageSchema.safeParse({
        type: "provider.usage.ledger.response",
        payload: {
          requestId: "ledger-3",
          rows: [{ key: {}, ...row, ...override }],
          since: 0,
        },
      });

      expect(parsed.success).toBe(false);
    }
  });
});

describe("diagnostics message contract", () => {
  test("accepts the diagnostics request as a simple namespaced RPC", () => {
    const parsed = SessionInboundMessageSchema.parse({
      type: "diagnostics.request",
      requestId: "diag-1",
    });

    expect(parsed).toEqual({
      type: "diagnostics.request",
      requestId: "diag-1",
    });
  });

  test("accepts a copyable diagnostics response", () => {
    const parsed = SessionOutboundMessageSchema.parse({
      type: "diagnostics.response",
      payload: {
        requestId: "diag-2",
        diagnostic: "Paseo diagnostics\n  Status: ok",
      },
    });

    expect(parsed.type).toBe("diagnostics.response");
    if (parsed.type !== "diagnostics.response") {
      throw new Error("Expected diagnostics.response");
    }
    expect(parsed.payload.diagnostic).toContain("Status: ok");
  });
});

describe("agent detach RPC", () => {
  test("parses the namespaced detach request", () => {
    const parsed = SessionInboundMessageSchema.parse({
      type: "agent.detach.request",
      agentId: "child-agent",
      requestId: "req-detach",
    });

    expect(parsed).toEqual({
      type: "agent.detach.request",
      agentId: "child-agent",
      requestId: "req-detach",
    });
  });

  test("parses the namespaced detach response", () => {
    const parsed = SessionOutboundMessageSchema.parse({
      type: "agent.detach.response",
      payload: {
        requestId: "req-detach",
        agentId: "child-agent",
        accepted: true,
        error: null,
      },
    });

    expect(parsed.type).toBe("agent.detach.response");
  });

  test("parses the agentDetach server feature gate", () => {
    const parsed = parseServerInfoStatusPayload({
      status: "server_info",
      serverId: "srv-test",
      features: {
        agentDetach: true,
      },
    });

    if (!parsed) {
      throw new Error("Expected server info payload to parse");
    }
    expect(parsed.features?.agentDetach).toBe(true);
  });

  test("parses the workspace-targeted session import feature gate", () => {
    const parsed = parseServerInfoStatusPayload({
      status: "server_info",
      serverId: "srv-test",
      features: {
        importSessionWorkspaceTarget: true,
      },
    });

    if (!parsed) {
      throw new Error("Expected server info payload to parse");
    }
    expect(parsed.features?.importSessionWorkspaceTarget).toBe(true);
  });

  test("parses the session import search feature gate", () => {
    const parsed = parseServerInfoStatusPayload({
      status: "server_info",
      serverId: "srv-test",
      features: {
        importSessionSearch: true,
      },
    });

    if (!parsed) {
      throw new Error("Expected server info payload to parse");
    }
    expect(parsed.features?.importSessionSearch).toBe(true);
  });
});

describe("agent setting action responses", () => {
  test("parses optional provider notices on mode and thinking responses", () => {
    const mode = SessionOutboundMessageSchema.parse({
      type: "agent.mode.set.response",
      payload: {
        requestId: "req-mode",
        agentId: "agent-1",
        accepted: true,
        error: null,
        notice: {
          type: "info",
          message: "This change applies next turn.",
        },
      },
    });
    const thinking = SessionOutboundMessageSchema.parse({
      type: "agent.thinking.set.response",
      payload: {
        requestId: "req-thinking",
        agentId: "agent-1",
        accepted: true,
        error: null,
      },
    });

    expect(mode.type).toBe("agent.mode.set.response");
    if (mode.type !== "agent.mode.set.response") {
      throw new Error("Expected agent.mode.set.response");
    }
    expect(mode.payload.notice).toEqual({
      type: "info",
      message: "This change applies next turn.",
    });
    expect(thinking.type).toBe("agent.thinking.set.response");
    if (thinking.type !== "agent.thinking.set.response") {
      throw new Error("Expected agent.thinking.set.response");
    }
    expect(thinking.payload.notice).toBeUndefined();
  });
});

describe("file explorer request compatibility", () => {
  test("acceptBinary is optional for old clients and accepted for new clients", () => {
    expect(
      FileExplorerRequestSchema.parse({
        type: "fs.explorer.request",
        cwd: "/repo/app",
        path: "image.png",
        mode: "file",
        requestId: "req-old",
      }),
    ).toEqual({
      type: "fs.explorer.request",
      cwd: "/repo/app",
      path: "image.png",
      mode: "file",
      requestId: "req-old",
    });

    expect(
      FileExplorerRequestSchema.parse({
        type: "fs.explorer.request",
        cwd: "/repo/app",
        path: "image.png",
        mode: "file",
        requestId: "req-new",
        acceptBinary: true,
      }),
    ).toMatchObject({
      type: "fs.explorer.request",
      requestId: "req-new",
      acceptBinary: true,
    });
  });
});

describe("paseo worktree archive request compatibility", () => {
  test("omitted scope defaults to workspace", () => {
    const parsed = PaseoWorktreeArchiveRequestSchema.parse({
      type: "workspace.worktree.archive.request",
      worktreePath: "/repo/app",
      requestId: "req-old-scope",
    });
    expect(parsed.scope).toBe("workspace");
  });

  test("scope worktree parses", () => {
    const parsed = PaseoWorktreeArchiveRequestSchema.parse({
      type: "workspace.worktree.archive.request",
      worktreePath: "/repo/app",
      scope: "worktree",
      requestId: "req-worktree-scope",
    });
    expect(parsed.scope).toBe("worktree");
  });

  test("unknown extra field is still accepted", () => {
    const parsed = PaseoWorktreeArchiveRequestSchema.parse({
      type: "workspace.worktree.archive.request",
      worktreePath: "/repo/app",
      requestId: "req-extra",
      extraField: "ignored",
    });
    expect(parsed).not.toHaveProperty("extraField");
    expect(parsed.scope).toBe("workspace");
  });

  test("force is optional and passes through when set", () => {
    const omitted = PaseoWorktreeArchiveRequestSchema.parse({
      type: "workspace.worktree.archive.request",
      worktreePath: "/repo/app",
      requestId: "req-no-force",
    });
    expect(omitted).not.toHaveProperty("force");

    const forced = PaseoWorktreeArchiveRequestSchema.parse({
      type: "workspace.worktree.archive.request",
      worktreePath: "/repo/app",
      force: true,
      requestId: "req-force",
    });
    expect(forced.force).toBe(true);
  });
});

describe("workspace archive guard messages", () => {
  test("archive workspace request omits force unless set", () => {
    const omitted = ArchiveWorkspaceRequestSchema.parse({
      type: "workspace.archive.request",
      workspaceId: "ws-1",
      requestId: "req-archive",
    });
    expect(omitted).not.toHaveProperty("force");

    const confirmedWarnings = [{ kind: "runningTerminals", count: 1, workspaceId: "ws-1" }];
    expect(ArchiveWorkspaceRequestSchema.parse({ ...omitted, confirmedWarnings })).toEqual({
      ...omitted,
      confirmedWarnings,
    });
    const forced = ArchiveWorkspaceRequestSchema.parse({
      type: "workspace.archive.request",
      workspaceId: "ws-1",
      force: true,
      requestId: "req-archive-force",
    });
    expect(forced.force).toBe(true);
  });

  test("archive warnings reject unknown kinds and non-positive counts", () => {
    expect(ArchiveWarningSchema.safeParse({ kind: "unreachableCommits", count: 0 }).success).toBe(
      false,
    );
    expect(ArchiveWarningSchema.safeParse({ kind: "somethingElse" }).success).toBe(false);
    expect(ArchiveWarningSchema.safeParse({ kind: "uncommittedChanges" }).success).toBe(true);
  });

  test("archive workspace response carries typed warnings", () => {
    const parsed = ArchiveWorkspaceResponseMessageSchema.parse({
      type: "workspace.archive.response",
      payload: {
        requestId: "req-archive",
        workspaceId: "ws-1",
        archivedAt: null,
        error: "blocked",
        warnings: [
          { kind: "uncommittedChanges" },
          { kind: "unreachableCommits", count: 2 },
          { kind: "runningAgents", workspaceId: "ws-1", count: 1 },
          { kind: "runningScripts", workspaceId: "ws-1", count: 1 },
          { kind: "runningSetup", workspaceId: "ws-1" },
          { kind: "runningTerminals", workspaceId: "ws-1", count: 2 },
        ],
      },
    });
    expect(parsed.payload.warnings).toHaveLength(6);
  });

  test("worktree archive response carries optional warnings", () => {
    const parsed = PaseoWorktreeArchiveResponseSchema.parse({
      type: "workspace.worktree.archive.response",
      payload: {
        success: false,
        error: { code: "NOT_ALLOWED", message: "Archive would lose work" },
        warnings: [{ kind: "uncommittedChanges" }],
        requestId: "req-wt-archive",
      },
    });
    expect(parsed.payload.warnings).toEqual([{ kind: "uncommittedChanges" }]);
  });

  test("project remove response reports blocked workspaces", () => {
    const parsed = ProjectRemoveResponseSchema.parse({
      type: "project.remove.response",
      payload: {
        requestId: "req-remove",
        projectId: "project-1",
        accepted: false,
        removedWorkspaceIds: [],
        error: "blocked",
        blocked: [
          {
            workspaceId: "ws-1",
            warnings: [{ kind: "runningTerminals", workspaceId: "ws-1", count: 2 }],
          },
        ],
      },
    });
    expect(parsed.payload.blocked).toEqual([
      {
        workspaceId: "ws-1",
        warnings: [{ kind: "runningTerminals", workspaceId: "ws-1", count: 2 }],
      },
    ]);
  });

  test("archive inspect request and response round-trip", () => {
    const request = WorkspaceArchiveInspectRequestSchema.parse({
      type: "workspace.archive.inspect.request",
      workspaceIds: ["ws-1", "ws-2"],
      requestId: "req-inspect",
    });
    expect(request.workspaceIds).toEqual(["ws-1", "ws-2"]);

    const response = WorkspaceArchiveInspectResponseMessageSchema.parse({
      type: "workspace.archive.inspect.response",
      payload: {
        requestId: "req-inspect",
        results: [
          {
            workspaceId: "ws-1",
            warnings: [{ kind: "runningSetup", workspaceId: "ws-1" }],
            error: null,
          },
          { workspaceId: "ws-2", warnings: [], error: "not found" },
        ],
        error: null,
      },
    });
    expect(response.payload.results).toHaveLength(2);
    expect(response.payload.results[1]).toMatchObject({ error: "not found" });
  });
});

describe("daemon update messages", () => {
  test("daemon update progress is a scoped outbound message", () => {
    const parsed = SessionOutboundMessageSchema.parse({
      type: "daemon.update.progress",
      payload: {
        requestId: "update-1",
        phase: "installing",
      },
    });

    expect(parsed).toEqual({
      type: "daemon.update.progress",
      payload: {
        requestId: "update-1",
        phase: "installing",
      },
    });
  });
});

describe("viewed timeline subscription messages", () => {
  test("parses a complete viewed-agent set and its acknowledgement", () => {
    const request = SessionInboundMessageSchema.parse({
      type: "agent.timeline.set_subscription.request",
      agentIds: ["agent-a", "agent-b"],
      requestId: "timeline-subscription-1",
    });
    const response = SessionOutboundMessageSchema.parse({
      type: "agent.timeline.set_subscription.response",
      payload: {
        agentIds: ["agent-a", "agent-b"],
        requestId: "timeline-subscription-1",
      },
    });

    expect({ request, response }).toEqual({
      request: {
        type: "agent.timeline.set_subscription.request",
        agentIds: ["agent-a", "agent-b"],
        requestId: "timeline-subscription-1",
      },
      response: {
        type: "agent.timeline.set_subscription.response",
        payload: {
          agentIds: ["agent-a", "agent-b"],
          requestId: "timeline-subscription-1",
        },
      },
    });
  });
});
