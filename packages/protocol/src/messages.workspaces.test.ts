import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  ProjectCheckoutLitePayloadSchema,
  RecentProviderSessionDescriptorPayloadSchema,
  SessionInboundMessageSchema,
  SessionOutboundMessageSchema,
  WorkspaceCreateRequestSchema,
  WorkspaceDescriptorPayloadSchema,
  WorkspaceScriptPayloadSchema,
} from "./messages.js";
import { SUPER_WORKSPACE_MAX_PROJECTS } from "./super-workspace.js";
import { validateWSOutboundMessage } from "./validation/ws-outbound.js";

describe("workspace message schemas", () => {
  test("parses mark-unread request and response", () => {
    expect(
      SessionInboundMessageSchema.parse({
        type: "workspace.mark_unread.request",
        workspaceId: "workspace-1",
        requestId: "req-mark-unread",
      }),
    ).toEqual({
      type: "workspace.mark_unread.request",
      workspaceId: "workspace-1",
      requestId: "req-mark-unread",
    });

    expect(
      SessionOutboundMessageSchema.parse({
        type: "workspace.mark_unread.response",
        payload: {
          requestId: "req-mark-unread",
          workspaceId: "workspace-1",
          markedAgentId: "agent-1",
          success: true,
          error: null,
        },
      }),
    ).toEqual({
      type: "workspace.mark_unread.response",
      payload: {
        requestId: "req-mark-unread",
        workspaceId: "workspace-1",
        markedAgentId: "agent-1",
        success: true,
        error: null,
      },
    });
  });

  test("parses blocked setup status and the explicit setup run RPC", () => {
    expect(
      SessionInboundMessageSchema.parse({
        type: "workspace.setup.run.request",
        workspaceId: "workspace-fork",
        requestId: "run-setup",
      }),
    ).toMatchObject({ type: "workspace.setup.run.request", workspaceId: "workspace-fork" });

    expect(
      SessionOutboundMessageSchema.parse({
        type: "workspace.setup.progress",
        payload: {
          workspaceId: "workspace-fork",
          status: "blocked",
          detail: {
            type: "worktree_setup",
            worktreePath: "/repo/fork",
            branchName: "fork",
            log: "",
            commands: [],
          },
          error: null,
          blockedSource: {
            kind: "change_request",
            forge: "github",
            number: 42,
            headRepository: "contributor/paseo",
          },
        },
      }),
    ).toMatchObject({ payload: { status: "blocked", blockedSource: { number: 42 } } });

    expect(
      SessionOutboundMessageSchema.parse({
        type: "workspace.setup.run.response",
        payload: {
          requestId: "run-setup",
          workspaceId: "workspace-fork",
          started: true,
          error: null,
        },
      }),
    ).toMatchObject({ type: "workspace.setup.run.response", payload: { started: true } });
  });

  test("parses workspace.list.request", () => {
    const parsed = SessionInboundMessageSchema.parse({
      type: "workspace.list.request",
      requestId: "req-1",
      filter: {
        query: "repo",
        projectId: "proj-12",
        idPrefix: "/Users/me",
      },
      sort: [{ key: "activity_at", direction: "desc" }],
      page: { limit: 50 },
      subscribe: {},
    });

    expect(parsed.type).toBe("workspace.list.request");
  });

  test("parses project.add request and response", () => {
    expect(
      SessionInboundMessageSchema.parse({
        type: "project.add.request",
        requestId: "req-add-project",
        cwd: "/repo",
      }),
    ).toEqual({
      type: "project.add.request",
      requestId: "req-add-project",
      cwd: "/repo",
    });

    expect(
      SessionOutboundMessageSchema.parse({
        type: "project.add.response",
        payload: {
          requestId: "req-add-project",
          project: {
            projectId: "/repo",
            projectDisplayName: "repo",
            projectCustomName: null,
            projectRootPath: "/repo",
            projectKind: "git",
          },
          error: null,
        },
      }),
    ).toEqual({
      type: "project.add.response",
      payload: {
        requestId: "req-add-project",
        project: {
          projectId: "/repo",
          projectDisplayName: "repo",
          projectCustomName: null,
          projectRootPath: "/repo",
          projectKind: "git",
        },
        error: null,
      },
    });
  });

  test("parses active-scoped agent.list.request as an optional extension", () => {
    const legacy = SessionInboundMessageSchema.parse({
      type: "agent.list.request",
      requestId: "req-agents-legacy",
      page: { limit: 50 },
    });
    const activeScoped = SessionInboundMessageSchema.parse({
      type: "agent.list.request",
      requestId: "req-agents-active",
      scope: "active",
      page: { limit: 50 },
      subscribe: {},
    });

    expect(legacy.type).toBe("agent.list.request");
    expect(activeScoped.type).toBe("agent.list.request");
    if (activeScoped.type !== "agent.list.request") {
      throw new Error("Expected agent.list.request");
    }
    expect(activeScoped.scope).toBe("active");
  });

  test("parses optional sequenced directory requests and responses", () => {
    expect(
      SessionInboundMessageSchema.parse({
        type: "project.list.request",
        requestId: "projects-sync",
        sync: { generation: "daemon-generation", afterSeq: 7 },
      }),
    ).toMatchObject({ sync: { generation: "daemon-generation", afterSeq: 7 } });
    expect(
      SessionInboundMessageSchema.parse({
        type: "workspace.list.request",
        requestId: "workspaces-sync",
        sync: { generation: "daemon-generation", afterSeq: 11 },
      }),
    ).toMatchObject({ sync: { generation: "daemon-generation", afterSeq: 11 } });
    expect(
      SessionInboundMessageSchema.parse({
        type: "agent.list.request",
        requestId: "agents-sync",
        scope: "active",
        sync: { generation: "daemon-generation", afterSeq: 13 },
      }),
    ).toMatchObject({ sync: { generation: "daemon-generation", afterSeq: 13 } });

    const response = SessionOutboundMessageSchema.parse({
      type: "project.list.response",
      payload: {
        requestId: "projects-sync",
        projects: [
          {
            projectId: "project-1",
            projectDisplayName: "Project",
            projectRootPath: "/repo",
            projectKind: "git",
            syncSeq: 12,
          },
        ],
        sync: {
          generation: "daemon-generation",
          headSeq: 12,
          mode: "changes",
          removals: [{ id: "project-removed", seq: 10 }],
        },
      },
    });
    expect(response).toMatchObject({
      payload: {
        projects: [{ projectId: "project-1", syncSeq: 12 }],
        sync: { headSeq: 12, removals: [{ id: "project-removed", seq: 10 }] },
      },
    });
  });

  test("parses agent.update without project placement", () => {
    const result = SessionOutboundMessageSchema.safeParse({
      type: "agent.update",
      payload: {
        kind: "upsert",
        agent: {
          id: "agent-1",
          provider: "codex",
          cwd: "/tmp/repo",
          model: null,
          features: [],
          thinkingOptionId: null,
          effectiveThinkingOptionId: null,
          createdAt: "2026-04-04T00:00:00.000Z",
          updatedAt: "2026-04-04T00:00:00.000Z",
          lastUserMessageAt: null,
          status: "running",
          capabilities: {
            supportsStreaming: true,
            supportsSessionPersistence: true,
            supportsDynamicModes: true,
            supportsMcpServers: true,
            supportsReasoningStream: true,
            supportsToolInvocations: true,
          },
          currentModeId: null,
          availableModes: [],
          pendingPermissions: [],
          persistence: null,
          title: null,
          labels: {},
          requiresAttention: false,
          attentionReason: null,
        },
      },
    });

    expect(result.success).toBe(true);
  });

  test("parses paginated agent.history.get.request and response", () => {
    const request = SessionInboundMessageSchema.parse({
      type: "agent.history.get.request",
      requestId: "req-history",
      page: { limit: 25, cursor: "cursor-1" },
      sort: [{ key: "updated_at", direction: "desc" }],
    });
    const response = SessionOutboundMessageSchema.parse({
      type: "agent.history.get.response",
      payload: {
        requestId: "req-history",
        entries: [],
        pageInfo: {
          nextCursor: "cursor-2",
          prevCursor: "cursor-1",
          hasMore: true,
        },
      },
    });

    expect(request.type).toBe("agent.history.get.request");
    expect(response.type).toBe("agent.history.get.response");
  });

  test("parses recent provider session descriptors without legacy handle fields", () => {
    const parsed = RecentProviderSessionDescriptorPayloadSchema.parse({
      providerId: "custom-codex",
      providerLabel: "Custom Codex",
      providerHandleId: "thread-1",
      cwd: "/tmp/repo",
      title: "Resume this",
      firstPromptPreview: "first prompt",
      lastPromptPreview: "last prompt",
      lastActivityAt: "2026-04-30T12:34:56.000Z",
    });

    expect(parsed).toEqual({
      providerId: "custom-codex",
      providerLabel: "Custom Codex",
      providerHandleId: "thread-1",
      cwd: "/tmp/repo",
      title: "Resume this",
      firstPromptPreview: "first prompt",
      lastPromptPreview: "last prompt",
      lastActivityAt: "2026-04-30T12:34:56.000Z",
    });
  });

  test("parses fetch_recent_provider_sessions request and response", () => {
    const request = SessionInboundMessageSchema.parse({
      type: "provider.sessions.recent.list.request",
      requestId: "req-recent-provider-sessions",
      cwd: "/tmp/repo",
      providers: ["my-claude"],
      since: "2026-04-30T00:00:00.000Z",
      limit: 25,
    });
    const response = SessionOutboundMessageSchema.parse({
      type: "provider.sessions.recent.list.response",
      payload: {
        requestId: "req-recent-provider-sessions",
        entries: [
          {
            providerId: "my-claude",
            providerLabel: "My Claude",
            providerHandleId: "thread-1",
            cwd: "/tmp/repo",
            title: "Resume this",
            firstPromptPreview: "first prompt",
            lastPromptPreview: "last prompt",
            lastActivityAt: "2026-04-30T12:34:56.000Z",
          },
        ],
      },
    });

    expect(request.type).toBe("provider.sessions.recent.list.request");
    expect(request.providers).toEqual(["my-claude"]);
    expect(request.query).toBeUndefined();
    expect(response.payload).toEqual({
      requestId: "req-recent-provider-sessions",
      entries: [
        {
          providerId: "my-claude",
          providerLabel: "My Claude",
          providerHandleId: "thread-1",
          cwd: "/tmp/repo",
          title: "Resume this",
          firstPromptPreview: "first prompt",
          lastPromptPreview: "last prompt",
          lastActivityAt: "2026-04-30T12:34:56.000Z",
        },
      ],
    });
  });

  test("parses session import search requests and per-provider errors", () => {
    const request = SessionInboundMessageSchema.parse({
      type: "provider.sessions.recent.list.request",
      requestId: "req-search-provider-sessions",
      query: "invoice",
    });
    const response = SessionOutboundMessageSchema.parse({
      type: "provider.sessions.recent.list.response",
      payload: {
        requestId: "req-search-provider-sessions",
        entries: [],
        providerErrors: [{ provider: "codex", message: "Codex listing timed out" }],
      },
    });

    expect(request.query).toBe("invoice");
    if (response.type !== "provider.sessions.recent.list.response") {
      throw new Error("expected provider.sessions.recent.list.response");
    }
    expect(response.payload.providerErrors).toEqual([
      { provider: "codex", message: "Codex listing timed out" },
    ]);
  });

  test("parses fetch_recent_provider_sessions response with filteredAlreadyImportedCount", () => {
    const response = SessionOutboundMessageSchema.parse({
      type: "provider.sessions.recent.list.response",
      payload: {
        requestId: "req-recent-provider-sessions",
        entries: [],
        filteredAlreadyImportedCount: 3,
      },
    });

    if (response.type !== "provider.sessions.recent.list.response") {
      throw new Error("expected provider.sessions.recent.list.response");
    }
    expect(response.payload.filteredAlreadyImportedCount).toBe(3);
  });

  test("parses provider session preview request and response", () => {
    const request = SessionInboundMessageSchema.parse({
      type: "provider.sessions.preview.get.request",
      requestId: "req-preview",
      providerId: "deepseek-harness",
      providerHandleId: "native-session-1",
      cwd: "/tmp/repo",
      limit: 50,
    });
    expect(request.type).toBe("provider.sessions.preview.get.request");
    const response = SessionOutboundMessageSchema.parse({
      type: "provider.sessions.preview.get.response",
      payload: {
        requestId: "req-preview",
        providerId: "deepseek-harness",
        providerHandleId: "native-session-1",
        cwd: "/tmp/repo",
        title: "Native conversation",
        lastActivityAt: "2026-11-11T12:00:00.000Z",
        active: false,
        entries: [
          {
            key: "item-1",
            timestamp: "2026-11-11T11:59:00.000Z",
            item: { type: "user_message", text: "question" },
          },
          {
            key: "item-2",
            turnId: "turn-1",
            timestamp: "2026-11-11T11:59:30.000Z",
            item: { type: "assistant_message", text: "answer" },
          },
        ],
        olderCursor: "opaque-cursor",
        hasOlder: true,
      },
    });
    if (response.type !== "provider.sessions.preview.get.response") {
      throw new Error("expected provider.sessions.preview.get.response");
    }
    expect(response.payload.entries).toHaveLength(2);
    expect(response.payload.olderCursor).toBe("opaque-cursor");
    expect(response.payload.hasOlder).toBe(true);
  });

  test("preview request rejects oversized limits and cursors", () => {
    const base = {
      type: "provider.sessions.preview.get.request",
      requestId: "req-preview-invalid",
      providerId: "deepseek-harness",
      providerHandleId: "native-session-1",
      cwd: "/tmp/repo",
    };
    expect(() => SessionInboundMessageSchema.parse({ ...base, limit: 101 })).toThrow();
    expect(() => SessionInboundMessageSchema.parse({ ...base, limit: 0 })).toThrow();
    expect(() =>
      SessionInboundMessageSchema.parse({ ...base, cursor: "x".repeat(4097) }),
    ).toThrow();
    expect(() => SessionInboundMessageSchema.parse({ ...base, cursor: "" })).toThrow();
  });

  test("parses new and legacy import agent requests", () => {
    const newRequest = SessionInboundMessageSchema.parse({
      type: "agent.import.request",
      requestId: "req-import-new",
      providerId: "custom-codex",
      providerHandleId: "thread-1",
      cwd: "/tmp/repo",
    });
    const legacyRequest = SessionInboundMessageSchema.parse({
      type: "agent.import.request",
      requestId: "req-import-legacy",
      provider: "custom-codex",
      sessionId: "thread-1",
      cwd: "/tmp/repo",
    });

    expect(newRequest).toEqual({
      type: "agent.import.request",
      requestId: "req-import-new",
      providerId: "custom-codex",
      providerHandleId: "thread-1",
      cwd: "/tmp/repo",
    });
    expect(legacyRequest).toEqual({
      type: "agent.import.request",
      requestId: "req-import-legacy",
      provider: "custom-codex",
      sessionId: "thread-1",
      cwd: "/tmp/repo",
    });
  });

  test("parses workspace.open.request", () => {
    const parsed = SessionInboundMessageSchema.parse({
      type: "workspace.open.request",
      cwd: "/tmp/repo",
      requestId: "req-open",
    });

    expect(parsed.type).toBe("workspace.open.request");
  });

  test("parses a GitHub clone response that registers a project without a workspace", () => {
    const request = SessionInboundMessageSchema.parse({
      type: "project.github.clone.request",
      repo: "a/b",
      cloneProtocol: "https",
      targetDirectory: "~/workspace",
      requestId: "req-clone",
    });
    const response = SessionOutboundMessageSchema.parse({
      type: "project.github.clone.response",
      payload: {
        requestId: "req-clone",
        repo: "a/b",
        checkoutPath: "/tmp/b",
        project: {
          projectId: "project-b",
          projectDisplayName: "b",
          projectRootPath: "/tmp/b",
          projectKind: "git",
        },
        error: null,
      },
    });

    expect(request.type).toBe("project.github.clone.request");
    if (request.type !== "project.github.clone.request") {
      throw new Error("expected project.github.clone.request");
    }
    expect(request.cloneProtocol).toBe("https");
    expect(response.type).toBe("project.github.clone.response");
    if (response.type !== "project.github.clone.response") {
      throw new Error("expected project.github.clone.response");
    }
    expect(response.payload.project?.projectId).toBe("project-b");
  });

  test("parses opt-in GitHub clone progress messages", () => {
    const request = SessionInboundMessageSchema.parse({
      type: "project.github.clone.request",
      repo: "a/b",
      cloneProtocol: "https",
      targetDirectory: "~/workspace",
      progress: true,
      requestId: "req-clone",
    });
    const progress = SessionOutboundMessageSchema.parse({
      type: "project.github.clone.progress",
      payload: {
        requestId: "req-clone",
        repo: "a/b",
        phase: "receiving",
        percent: 44,
      },
    });

    expect(request).toMatchObject({ progress: true });
    expect(progress).toEqual({
      type: "project.github.clone.progress",
      payload: {
        requestId: "req-clone",
        repo: "a/b",
        phase: "receiving",
        percent: 44,
      },
    });
    expect(
      SessionOutboundMessageSchema.safeParse({
        type: "project.github.clone.progress",
        payload: {
          requestId: "req-clone",
          repo: "a/b",
          phase: "receiving",
          percent: 101,
        },
      }).success,
    ).toBe(false);
  });

  test("rejects invalid project GitHub clone protocols", () => {
    const request = SessionInboundMessageSchema.safeParse({
      type: "project.github.clone.request",
      repo: "a/b",
      cloneProtocol: "ftp",
      targetDirectory: "~/workspace",
      requestId: "req-clone",
    });

    expect(request.success).toBe(false);
  });

  test("rejects project GitHub clone repo paths shorter than owner slash repo", () => {
    const request = SessionInboundMessageSchema.safeParse({
      type: "project.github.clone.request",
      repo: "ab",
      targetDirectory: "~/workspace",
      requestId: "req-clone",
    });
    const response = SessionOutboundMessageSchema.safeParse({
      type: "project.github.clone.response",
      payload: {
        requestId: "req-clone",
        repo: "ab",
        checkoutPath: null,
        project: null,
        error: "failed",
      },
    });

    expect(request.success).toBe(false);
    expect(response.success).toBe(false);
  });

  test("rejects invalid workspace update payload", () => {
    const result = SessionOutboundMessageSchema.safeParse({
      type: "workspace.update",
      payload: {
        kind: "upsert",
        workspace: {
          id: "ws-invalid",
          projectId: "proj-invalid",
          workspaceDirectory: "/repo",
          projectDisplayName: "repo",
          projectRootPath: "/repo",
          projectKind: "non_git",
          workspaceKind: "directory",
          name: "",
          status: "not-a-bucket",
          activityAt: null,
          scripts: [],
        },
      },
    });

    expect(result.success).toBe(false);
  });

  test("parses workspace descriptors with scripts", () => {
    const parsed = SessionOutboundMessageSchema.parse({
      type: "workspace.update",
      payload: {
        kind: "upsert",
        workspace: {
          id: "ws-1",
          projectId: "proj-1",
          projectDisplayName: "repo",
          projectRootPath: "/repo",
          workspaceDirectory: "/repo",
          projectKind: "non_git",
          workspaceKind: "directory",
          name: "repo",
          status: "done",
          activityAt: null,
          scripts: [
            {
              scriptName: "web",
              hostname: "web.paseo.localhost",
              port: 3000,
              lifecycle: "running",
              health: "healthy",
            },
          ],
        },
      },
    });

    expect(parsed.type).toBe("workspace.update");
    if (parsed.type !== "workspace.update" || parsed.payload.kind !== "upsert") {
      throw new Error("Expected workspace.update upsert payload");
    }
    expect(parsed.payload.workspace.scripts).toEqual([
      {
        scriptName: "web",
        type: "service",
        hostname: "web.paseo.localhost",
        port: 3000,
        lifecycle: "running",
        health: "healthy",
        exitCode: null,
        terminalId: null,
      },
    ]);
  });

  test("requires an explicit workspace directory and the current project and workspace kinds", () => {
    const workspace = {
      id: "w",
      projectId: "p",
      projectDisplayName: "repo",
      projectRootPath: "/repo",
      workspaceDirectory: "/repo/sub",
      projectKind: "git",
      workspaceKind: "local_checkout",
      name: "repo",
      status: "done",
      activityAt: null,
    };
    expect(WorkspaceDescriptorPayloadSchema.parse(workspace)).toMatchObject(workspace);
    for (const invalid of [
      { projectKind: "directory" },
      { workspaceKind: "checkout" },
      { workspaceDirectory: undefined },
    ]) {
      expect(WorkspaceDescriptorPayloadSchema.safeParse({ ...workspace, ...invalid }).success).toBe(
        false,
      );
    }
  });

  test("normalizes 0.3.x checkout ownership through the WebSocket validator", () => {
    const payload = {
      cwd: "/tree/sub",
      requestId: "status",
      error: null,
      isGit: true,
      repoRoot: "/tree",
      mainRepoRoot: "/main",
      currentBranch: "topic",
      isDirty: false,
      baseRef: "main",
      aheadBehind: null,
      aheadOfOrigin: null,
      behindOfOrigin: null,
      hasRemote: false,
      remoteUrl: null,
    };
    const frame = (flags: Record<string, unknown>) => ({
      type: "session",
      message: { type: "checkout.status.get.response", payload: { ...payload, ...flags } },
    });
    const current = frame({ isManagedWorktree: true });
    for (const input of [
      current,
      frame({ isPaseoOwnedWorktree: true }),
      frame({ isManagedWorktree: true, isPaseoOwnedWorktree: false }),
    ]) {
      expect(validateWSOutboundMessage(input)).toEqual({ success: true, data: current });
    }
    expect(validateWSOutboundMessage(frame({})).success).toBe(false);
  });

  test("normalizes only the old host ownership key and keeps the explicit root", () => {
    const checkout = {
      cwd: "/tree/sub",
      isGit: true,
      currentBranch: "topic",
      remoteUrl: null,
      worktreeRoot: "/tree",
      mainRepoRoot: "/main",
      isPaseoOwnedWorktree: true,
    };
    const parsed = ProjectCheckoutLitePayloadSchema.parse(checkout);
    expect(parsed).toMatchObject({ worktreeRoot: "/tree", isManagedWorktree: true });
    expect(parsed).not.toHaveProperty("isPaseoOwnedWorktree");
    expect(
      ProjectCheckoutLitePayloadSchema.parse({ ...checkout, isManagedWorktree: false })
        .isManagedWorktree,
    ).toBe(false);
    expect(
      ProjectCheckoutLitePayloadSchema.safeParse({ ...checkout, mainRepoRoot: null }).success,
    ).toBe(false);
    expect(
      ProjectCheckoutLitePayloadSchema.safeParse({ ...checkout, worktreeRoot: undefined }).success,
    ).toBe(false);
  });

  test("preserves a managed worktree slug", () => {
    const parsed = WorkspaceDescriptorPayloadSchema.parse({
      id: "owned-worktree",
      projectId: "project",
      projectDisplayName: "repo",
      projectRootPath: "/repo",
      workspaceDirectory: "/paseo/worktrees/project/feature/packages/app",
      worktreeSlug: "feature",
      projectKind: "git",
      workspaceKind: "worktree",
      name: "feature",
      status: "done",
      activityAt: null,
      scripts: [],
    });

    expect(parsed.worktreeSlug).toBe("feature");
  });

  test("defaults omitted workspace archiving state and preserves present timestamps", () => {
    const baseWorkspace = {
      id: "ws-archiving",
      projectId: "proj-archiving",
      projectDisplayName: "repo",
      projectRootPath: "/repo",
      workspaceDirectory: "/repo",
      projectKind: "git",
      workspaceKind: "worktree",
      name: "feature",
      status: "done",
      activityAt: null,
      scripts: [],
    } as const;
    const archivingAt = "2026-04-30T20:45:00.000Z";

    expect(WorkspaceDescriptorPayloadSchema.parse(baseWorkspace).archivingAt).toBeNull();
    expect(
      WorkspaceDescriptorPayloadSchema.parse({
        ...baseWorkspace,
        archivingAt,
      }).archivingAt,
    ).toBe(archivingAt);
  });

  // The protocol `statusEnteredAt` field is optional and defaults to null.
  // Old daemons omit it entirely and old clients must keep accepting that.
  test("defaults statusEnteredAt to null for legacy descriptors", () => {
    const baseWorkspace = {
      id: "ws-status-entered",
      projectId: "proj",
      projectDisplayName: "repo",
      projectRootPath: "/repo",
      workspaceDirectory: "/repo",
      projectKind: "git",
      workspaceKind: "worktree",
      name: "feature",
      status: "running",
      activityAt: null,
      scripts: [],
    } as const;
    expect(WorkspaceDescriptorPayloadSchema.parse(baseWorkspace).statusEnteredAt).toBeNull();
  });

  test("preserves statusEnteredAt when present", () => {
    const baseWorkspace = {
      id: "ws-status-entered",
      projectId: "proj",
      projectDisplayName: "repo",
      projectRootPath: "/repo",
      workspaceDirectory: "/repo",
      projectKind: "git",
      workspaceKind: "worktree",
      name: "feature",
      status: "running",
      activityAt: null,
      scripts: [],
    } as const;
    const statusEnteredAt = "2026-05-12T10:00:00.000Z";
    expect(
      WorkspaceDescriptorPayloadSchema.parse({
        ...baseWorkspace,
        statusEnteredAt,
      }).statusEnteredAt,
    ).toBe(statusEnteredAt);
  });

  test("preserves explicit statusEnteredAt: null for empty workspaces", () => {
    // The server emits `statusEnteredAt: null` for workspaces with no
    // contributing agents (the "done with no agents" case). The client must
    // distinguish this from "field omitted" — both parse to null, but the
    // round-trip must not lose the explicit null.
    const baseWorkspace = {
      id: "ws-status-entered",
      projectId: "proj",
      projectDisplayName: "repo",
      projectRootPath: "/repo",
      workspaceDirectory: "/repo",
      projectKind: "git",
      workspaceKind: "worktree",
      name: "feature",
      status: "done",
      activityAt: null,
      scripts: [],
    } as const;
    const parsed = WorkspaceDescriptorPayloadSchema.parse({
      ...baseWorkspace,
      statusEnteredAt: null,
    });
    expect(parsed.statusEnteredAt).toBeNull();
  });

  test("parses legacy workspace descriptor enum values", () => {
    const parsed = SessionOutboundMessageSchema.parse({
      type: "workspace.update",
      payload: {
        kind: "upsert",
        workspace: {
          id: "legacy-workspace",
          projectId: "legacy-project",
          projectDisplayName: "repo",
          projectRootPath: "/repo",
          workspaceDirectory: "/repo",
          projectKind: "non_git",
          workspaceKind: "directory",
          name: "repo",
          status: "done",
          activityAt: null,
          scripts: [],
        },
      },
    });

    expect(parsed.type).toBe("workspace.update");
    if (parsed.type !== "workspace.update" || parsed.payload.kind !== "upsert") {
      throw new Error("Expected workspace.update upsert payload");
    }
    expect(parsed.payload.workspace.projectKind).toBe("non_git");
    expect(parsed.payload.workspace.workspaceKind).toBe("directory");
  });

  test("parses workspace script management request and response payloads", () => {
    expect(
      SessionInboundMessageSchema.parse({
        type: "workspace.script.stop.request",
        requestId: "req-script-stop",
        workspaceId: "ws-repo",
        scriptName: "web",
      }),
    ).toMatchObject({ type: "workspace.script.stop.request", scriptName: "web" });

    expect(
      SessionOutboundMessageSchema.parse({
        type: "workspace.script.start.response",
        payload: {
          requestId: "req-script-start",
          workspaceId: "ws-repo",
          scriptName: "web",
          script: {
            scriptName: "web",
            runId: "run-1",
            type: "service",
            hostname: "web--repo.localhost",
            port: 3000,
            lifecycle: "running",
            health: "healthy",
            terminalId: "terminal-1",
          },
          error: null,
        },
      }),
    ).toMatchObject({
      type: "workspace.script.start.response",
      payload: { script: { runId: "run-1", terminalId: "terminal-1", lifecycle: "running" } },
    });
  });

  test("parses script_status_update payload", () => {
    const parsed = SessionOutboundMessageSchema.parse({
      type: "script_status_update",
      payload: {
        workspaceId: "ws-repo",
        scripts: [
          {
            scriptName: "web",
            hostname: "web.paseo.localhost",
            port: null,
            lifecycle: "stopped",
            health: null,
          },
        ],
      },
    });

    expect(parsed.type).toBe("script_status_update");
    expect(parsed.payload.workspaceId).toBe("ws-repo");
    expect(parsed.payload.scripts[0]).toMatchObject({
      type: "service",
      exitCode: null,
    });
  });

  test("omits retired proxy fields from workspace script payloads", () => {
    const parsed = WorkspaceScriptPayloadSchema.parse({
      scriptName: "web",
      type: "service",
      hostname: "web",
      port: 3000,
      lifecycle: "running",
      health: null,
      proxyUrl: "retired",
      localProxyUrl: "retired",
      publicProxyUrl: "retired",
    });

    expect(parsed).toEqual({
      scriptName: "web",
      type: "service",
      hostname: "web",
      port: 3000,
      lifecycle: "running",
      health: null,
      exitCode: null,
      terminalId: null,
    });
  });

  test("parses workspace.setup.progress payload", () => {
    const parsed = SessionOutboundMessageSchema.parse({
      type: "workspace.setup.progress",
      payload: {
        workspaceId: "ws-feature-a",
        status: "completed",
        detail: {
          type: "worktree_setup",
          worktreePath: "/repo/.ait-server/worktrees/feature-a",
          branchName: "feature-a",
          log: "done",
          commands: [
            {
              index: 1,
              command: "npm install",
              cwd: "/repo/.ait-server/worktrees/feature-a",
              log: "done",
              status: "completed",
              exitCode: 0,
              durationMs: 100,
            },
          ],
        },
        error: null,
      },
    });

    expect(parsed.type).toBe("workspace.setup.progress");
  });

  test("parses workspace.setup.status.request", () => {
    const parsed = SessionInboundMessageSchema.parse({
      type: "workspace.setup.status.request",
      workspaceId: "ws-feature-a",
      requestId: "req-status",
    });

    expect(parsed.type).toBe("workspace.setup.status.request");
  });

  test("parses workspace.setup.status.response payload", () => {
    const parsed = SessionOutboundMessageSchema.parse({
      type: "workspace.setup.status.response",
      payload: {
        requestId: "req-status",
        workspaceId: "ws-feature-a",
        snapshot: {
          status: "completed",
          detail: {
            type: "worktree_setup",
            worktreePath: "/repo/.ait-server/worktrees/feature-a",
            branchName: "feature-a",
            log: "done",
            commands: [],
          },
          error: null,
        },
      },
    });

    expect(parsed.type).toBe("workspace.setup.status.response");
  });

  test("parses workspace.list.response with optional runtime fields", () => {
    const checks = [
      { name: "legacy", status: "success", url: null },
      {
        name: "deploy",
        status: "pending",
        url: null,
        traits: ["manual", "action_required", "future-forge-trait"],
      },
    ];
    const parsed = SessionOutboundMessageSchema.parse({
      type: "workspace.list.response",
      payload: {
        requestId: "req-workspaces",
        entries: [
          {
            id: "ws-main",
            projectId: "remote:github.com/acme/repo",
            projectDisplayName: "acme/repo",
            projectRootPath: "/tmp/repo",
            workspaceDirectory: "/tmp/repo",
            projectKind: "git",
            workspaceKind: "local_checkout",
            name: "main",
            status: "done",
            activityAt: null,
            diffStat: {
              additions: 3,
              deletions: 1,
            },
            gitRuntime: {
              currentBranch: "main",
              remoteUrl: "https://github.com/acme/repo.git",
              isManagedWorktree: false,
              isDirty: true,
              aheadBehind: {
                ahead: 2,
                behind: 1,
              },
              aheadOfOrigin: 2,
              behindOfOrigin: 1,
            },
            githubRuntime: {
              featuresEnabled: true,
              pullRequest: {
                url: "https://github.com/acme/repo/pull/123",
                title: "Runtime payloads",
                state: "open",
                baseRefName: "main",
                headRefName: "workspace-git-service",
                isMerged: false,
                checks,
              },
              error: null,
              refreshedAt: "2026-04-12T00:00:00.000Z",
            },
          },
        ],
        pageInfo: {
          nextCursor: null,
          prevCursor: null,
          hasMore: false,
        },
      },
    });

    expect(parsed.type).toBe("workspace.list.response");
    expect(parsed.payload.entries[0]?.gitRuntime).toMatchObject({
      currentBranch: "main",
      isDirty: true,
      aheadOfOrigin: 2,
    });
    expect(parsed.payload.entries[0]?.githubRuntime?.pullRequest?.title).toBe("Runtime payloads");
    expect(parsed.payload.entries[0]?.githubRuntime?.pullRequest?.checks).toEqual(checks);
  });

  test("older workspace parsers ignore additive runtime fields", () => {
    const message = {
      type: "workspace.list.response",
      payload: {
        requestId: "req-workspaces",
        entries: [
          {
            id: "ws-main",
            projectId: "remote:github.com/acme/repo",
            projectDisplayName: "acme/repo",
            projectRootPath: "/tmp/repo",
            projectKind: "git",
            workspaceKind: "local_checkout",
            name: "main",
            status: "done",
            activityAt: null,
            diffStat: null,
            gitRuntime: {
              currentBranch: "main",
              remoteUrl: "https://github.com/acme/repo.git",
              isManagedWorktree: false,
              isDirty: false,
              aheadBehind: {
                ahead: 0,
                behind: 0,
              },
              aheadOfOrigin: 0,
              behindOfOrigin: 0,
            },
            githubRuntime: {
              featuresEnabled: true,
              pullRequest: null,
              error: null,
              refreshedAt: "2026-04-12T00:00:00.000Z",
            },
          },
        ],
        pageInfo: {
          nextCursor: null,
          prevCursor: null,
          hasMore: false,
        },
      },
    };

    const legacyWorkspaceSchema = z.object({
      id: z.string(),
      projectId: z.string(),
      projectDisplayName: z.string(),
      projectRootPath: z.string(),
      projectKind: z.enum(["git", "non_git"]),
      workspaceKind: z.enum(["local_checkout", "worktree", "directory"]),
      name: z.string(),
      status: z.enum(["needs_input", "failed", "running", "attention", "done"]),
      activityAt: z.string().nullable(),
      diffStat: z
        .object({
          additions: z.number(),
          deletions: z.number(),
        })
        .nullable()
        .optional(),
    });
    const legacyMessageSchema = z.object({
      type: z.literal("workspace.list.response"),
      payload: z.object({
        requestId: z.string(),
        entries: z.array(legacyWorkspaceSchema),
        pageInfo: z.object({
          nextCursor: z.string().nullable(),
          prevCursor: z.string().nullable(),
          hasMore: z.boolean(),
        }),
      }),
    });

    const parsed = legacyMessageSchema.parse(message);

    expect(parsed.payload.entries[0]).toEqual({
      id: "ws-main",
      projectId: "remote:github.com/acme/repo",
      projectDisplayName: "acme/repo",
      projectRootPath: "/tmp/repo",
      projectKind: "git",
      workspaceKind: "local_checkout",
      name: "main",
      status: "done",
      activityAt: null,
      diffStat: null,
    });
  });

  test("workspace summary parses without forge and round-trips forge when present", () => {
    const baseWorkspace = {
      id: "ws-forge",
      projectId: "proj",
      projectDisplayName: "repo",
      projectRootPath: "/repo",
      workspaceDirectory: "/repo",
      projectKind: "git",
      workspaceKind: "worktree",
      name: "feature",
      status: "done",
      activityAt: null,
      scripts: [],
    } as const;

    // Old daemon: forge omitted -> parses, field absent (client falls back to github).
    expect(WorkspaceDescriptorPayloadSchema.parse(baseWorkspace).forge).toBeUndefined();

    // New daemon: forge present -> round-trips (open string, like the PR-status forge).
    expect(
      WorkspaceDescriptorPayloadSchema.parse({ ...baseWorkspace, forge: "gitlab" }).forge,
    ).toBe("gitlab");
  });

  test("workspace.create.request rejects old flat backing shape and accepts new source envelope", () => {
    // Old flat shape with backing enum must be rejected.
    const oldFlat = WorkspaceCreateRequestSchema.safeParse({
      type: "workspace.create.request",
      requestId: "req-old",
      backing: "worktree",
      cwd: "/tmp/repo",
      branch: "feat/my-feature",
    });
    expect(oldFlat.success).toBe(false);

    // New envelope shape with source discriminated union must be accepted.
    const newWorktree = WorkspaceCreateRequestSchema.parse({
      type: "workspace.create.request",
      requestId: "req-worktree",
      source: {
        kind: "worktree",
        cwd: "/tmp/repo",
        action: "checkout",
        refName: "feat/my-feature",
      },
    });
    expect(newWorktree.type).toBe("workspace.create.request");
    expect(newWorktree.source.kind).toBe("worktree");

    const branchOff = WorkspaceCreateRequestSchema.parse({
      type: "workspace.create.request",
      requestId: "req-branch-off",
      source: {
        kind: "worktree",
        cwd: "/tmp/repo",
        action: "branch-off",
        branchName: "feature/auth",
        worktreeSlug: "feature-auth",
      },
    });
    expect(branchOff.source).toEqual({
      kind: "worktree",
      cwd: "/tmp/repo",
      action: "branch-off",
      branchName: "feature/auth",
      worktreeSlug: "feature-auth",
    });

    // Directory source must also be accepted.
    const newDirectory = WorkspaceCreateRequestSchema.parse({
      type: "workspace.create.request",
      requestId: "req-dir",
      source: {
        kind: "directory",
        path: "/tmp/repo",
      },
    });
    expect(newDirectory.type).toBe("workspace.create.request");
    expect(newDirectory.source.kind).toBe("directory");
  });

  test("workspace.create.request carries read-only confinement only on a directory source", () => {
    const readOnly = WorkspaceCreateRequestSchema.parse({
      type: "workspace.create.request",
      requestId: "req-readonly",
      source: { kind: "directory", path: "/tmp/repo", sandbox: "read_only" },
    });
    expect(readOnly.source).toEqual({ kind: "directory", path: "/tmp/repo", sandbox: "read_only" });

    const sandboxedWorktree = WorkspaceCreateRequestSchema.parse({
      type: "workspace.create.request",
      requestId: "req-sandboxed",
      source: { kind: "worktree", cwd: "/tmp/repo", sandbox: "worktree_writes" },
    });
    expect(sandboxedWorktree.source).toMatchObject({ sandbox: "worktree_writes" });

    const parse = (source: Record<string, unknown>) =>
      WorkspaceCreateRequestSchema.safeParse({
        type: "workspace.create.request",
        requestId: "req-invalid",
        source,
      }).success;
    expect(parse({ kind: "worktree", cwd: "/tmp/repo", sandbox: "read_only" })).toBe(false);
    expect(parse({ kind: "directory", path: "/tmp/repo", sandbox: "worktree_writes" })).toBe(false);
  });

  test("workspace.create.request accepts a super workspace of 1 to 16 projects", () => {
    const parse = (source: Record<string, unknown>) =>
      WorkspaceCreateRequestSchema.safeParse({
        type: "workspace.create.request",
        requestId: "req-super",
        source: { kind: "super_workspace", ...source },
      });
    const source = {
      kind: "super_workspace",
      projectIds: ["proj-ait", "proj-server"],
      worktreeSlug: "holy-gorilla",
    };
    expect(parse(source).data?.source).toEqual(source);
    expect(parse({ projectIds: ["proj-ait"] }).data?.source).toEqual({
      kind: "super_workspace",
      projectIds: ["proj-ait"],
    });

    const projectIds = (count: number) => Array.from({ length: count }, (_, index) => `p${index}`);
    expect(parse({ projectIds: projectIds(SUPER_WORKSPACE_MAX_PROJECTS) }).success).toBe(true);
    expect(parse({ projectIds: projectIds(SUPER_WORKSPACE_MAX_PROJECTS + 1) }).success).toBe(false);
    expect(parse({ projectIds: [] }).success).toBe(false);
    expect(parse({}).success).toBe(false);
  });

  test("carries super workspace members on a directory descriptor", () => {
    const base = {
      id: "ws-super",
      projectId: "proj-super",
      projectDisplayName: "Super Workspaces",
      projectRootPath: "/data/worktrees/.super-workspaces",
      workspaceDirectory: "/data/worktrees/holy-gorilla",
      projectKind: "non_git",
      workspaceKind: "directory",
      name: "holy-gorilla",
      status: "done",
      activityAt: null,
      scripts: [],
    };
    expect(WorkspaceDescriptorPayloadSchema.parse(base).superWorkspace).toBeUndefined();

    const superWorkspace = {
      members: [
        {
          projectId: "proj-ait",
          name: "ait",
          worktreeRoot: "/data/worktrees/holy-gorilla/ait",
          branch: "holy-gorilla",
        },
      ],
    };
    const parsed = WorkspaceDescriptorPayloadSchema.parse({ ...base, superWorkspace });
    expect(parsed.superWorkspace).toEqual(superWorkspace);
    expect(parsed.workspaceKind).toBe("directory");
  });

  test("parses an isolated directory and the RPC that applies it", () => {
    const isolatedDirectory = { sourceDirectory: "/work/notes" };
    const parsed = WorkspaceDescriptorPayloadSchema.parse({
      id: "ws-copy",
      projectId: "proj-notes",
      projectDisplayName: "notes",
      projectRootPath: "/work/notes",
      workspaceDirectory: "/data/worktrees/hash/brave-otter",
      projectKind: "non_git",
      workspaceKind: "directory",
      name: "brave-otter",
      status: "done",
      activityAt: null,
      scripts: [],
      isolatedDirectory,
    });
    expect(parsed.isolatedDirectory).toEqual(isolatedDirectory);

    const request = {
      type: "workspace.directory.apply.request",
      requestId: "req-apply",
      workspaceId: "ws-copy",
    };
    expect(SessionInboundMessageSchema.parse(request)).toEqual(request);
    expect(SessionInboundMessageSchema.parse({ ...request, force: true })).toMatchObject({
      force: true,
    });
    expect(SessionInboundMessageSchema.safeParse({ ...request, workspaceId: "" }).success).toBe(
      false,
    );

    const payload = {
      requestId: "req-apply",
      workspaceId: "ws-copy",
      written: 0,
      deleted: 0,
      conflicts: ["notes.md"],
    };
    const type = "workspace.directory.apply.response";
    expect(SessionOutboundMessageSchema.parse({ type, payload })).toEqual({
      type,
      payload: { ...payload, error: null },
    });
  });

  test("parses turn checkpoint rewinds and forks", () => {
    const rewind = {
      type: "workspace.turn.rewind.request",
      requestId: "req-turn",
      workspaceId: "ws-1",
      commit: "c0ffee",
    };
    const fork = {
      type: "workspace.turn.fork.request",
      requestId: "req-turn",
      sourceWorkspaceId: "ws-1",
      commit: "c0ffee",
    };
    for (const request of [rewind, fork, { ...fork, branchName: "again", title: "Again" }]) {
      expect(SessionInboundMessageSchema.parse(request)).toEqual(request);
      expect(SessionInboundMessageSchema.safeParse({ ...request, commit: "" }).success).toBe(false);
    }

    const requestId = "req-turn";
    for (const response of [
      {
        type: "workspace.turn.rewind.response",
        payload: { requestId, commit: "c0ffee", error: null },
      },
      {
        type: "workspace.turn.rewind.response",
        payload: { requestId, commit: null, error: "Busy", errorCode: "workspace_busy" },
      },
      {
        type: "workspace.turn.fork.response",
        payload: { requestId, workspace: null, error: "Unknown", errorCode: "unknown_workspace" },
      },
    ]) {
      expect(SessionOutboundMessageSchema.parse(response)).toEqual(response);
    }
  });

  test.each(["add", "remove"])("parses the super workspace member %s RPC", (operation) => {
    const request = {
      type: `workspace.member.${operation}.request`,
      requestId: "req-member",
      workspaceId: "ws-super",
      projectId: "proj-server",
    };
    expect(SessionInboundMessageSchema.parse(request)).toEqual(request);
    expect(SessionInboundMessageSchema.safeParse({ ...request, projectId: "" }).success).toBe(
      false,
    );

    const type = `workspace.member.${operation}.response`;
    const failure = {
      type,
      payload: {
        requestId: "req-member",
        workspace: null,
        error: "The project is not a member.",
        errorCode: "invalid_request",
      },
    };
    expect(SessionOutboundMessageSchema.parse(failure)).toEqual(failure);

    const members = [
      {
        projectId: "proj-ait",
        name: "ait",
        worktreeRoot: "/data/worktrees/holy-gorilla/ait",
        branch: "holy-gorilla",
      },
    ];
    const updated = SessionOutboundMessageSchema.parse({
      type,
      payload: {
        requestId: "req-member",
        workspace: {
          id: "ws-super",
          projectId: "proj-super",
          projectDisplayName: "Super Workspaces",
          projectRootPath: "/data/worktrees/.super-workspaces",
          workspaceDirectory: "/data/worktrees/holy-gorilla",
          projectKind: "non_git",
          workspaceKind: "directory",
          name: "holy-gorilla",
          status: "done",
          activityAt: null,
          scripts: [],
          superWorkspace: { members },
        },
        error: null,
      },
    });
    expect(updated).toMatchObject({
      type,
      payload: { workspace: { superWorkspace: { members } }, error: null },
    });
  });

  test("marks read-only workspaces with readOnly and keeps sandbox closed", () => {
    const baseWorkspace = {
      id: "ws-readonly",
      projectId: "proj-readonly",
      projectDisplayName: "repo",
      projectRootPath: "/repo",
      workspaceDirectory: "/repo",
      projectKind: "git",
      workspaceKind: "local_checkout",
      name: "repo",
      status: "done",
      activityAt: null,
      scripts: [],
    } as const;

    expect(WorkspaceDescriptorPayloadSchema.parse(baseWorkspace).readOnly).toBeUndefined();
    const readOnly = WorkspaceDescriptorPayloadSchema.parse({ ...baseWorkspace, readOnly: true });
    expect(readOnly.readOnly).toBe(true);
    expect(readOnly.sandbox).toBeUndefined();
    expect(
      WorkspaceDescriptorPayloadSchema.safeParse({ ...baseWorkspace, sandbox: "read_only" })
        .success,
    ).toBe(false);
  });
});
