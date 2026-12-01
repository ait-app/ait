/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { useCreateFlowStore } from "@/stores/create-flow-store";
import type { UserMessageImageAttachment } from "@/types/stream";
import type { AgentAttachment } from "@ait/protocol/messages";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { useDraftAgentCreateFlow, type DraftCreateAttempt } from "./create-flow";
import { requestWorkspaceDraftAgent } from "./create-agent-request";
import { useSessionStore } from "@/stores/session-store";
import { validateDraftCreation } from "./workspace-tab-core";

vi.mock("@/attachments/encode-images", () => ({ encodeImages: vi.fn(async () => undefined) }));

describe("useDraftAgentCreateFlow", () => {
  beforeEach(() => {
    useCreateFlowStore.setState({ pendingByDraftId: {} });
  });

  it("creates a voice session without sending or handing off an empty first message", async () => {
    const handoff = vi.spyOn(useSessionStore.getState(), "handoffCreatedAgentUserMessage");
    let complete!: () => void;
    const creation = new Promise<void>((resolve) => {
      complete = resolve;
    });
    const createAgent = vi.fn(async () => {
      await creation;
      return { id: "voice-agent" };
    });
    const onCreateSuccess = vi.fn();
    const { result } = renderHook(() =>
      useDraftAgentCreateFlow({
        draftId: "voice-draft",
        getPendingServerId: () => "host",
        buildDraftAgent: () => ({}),
        validateBeforeCreate: () =>
          validateDraftCreation({
            composerState: {
              selectedProvider: "codex",
              providerDefinitions: [{ id: "codex" }],
              availableModels: [],
              effectiveModelId: "",
              isModelLoading: false,
            },
            autoSubmitConfig: null,
            workspaceDirectory: "/repo",
            hasClient: true,
          }),
        createRequest: async ({ attempt, text, cwd }) => {
          const agent = await requestWorkspaceDraftAgent(
            { createAgent } as unknown as DaemonClient,
            {
              workspaceId: "workspace",
              config: { provider: "codex", cwd },
              clientMessageId: attempt.clientMessageId,
              text,
            },
          );
          return { agentId: agent.id, result: agent };
        },
        onCreateSuccess,
      }),
    );
    await act(async () => {
      await expect(
        result.current.handleCreateFromInput({ text: "", attachments: [], cwd: "/repo" }),
      ).rejects.toThrow();
    });
    expect(createAgent).not.toHaveBeenCalled();
    let started!: ReturnType<typeof result.current.createEmptyAgent>;
    await act(async () => {
      started = result.current.createEmptyAgent("/repo");
    });
    expect(result.current.isSubmitting).toBe(true);
    expect(result.current.submittedStreamItems).toEqual([]);
    expect(result.current.pendingMessageSubmissions).toEqual([]);
    expect(createAgent).toHaveBeenCalledExactlyOnceWith({
      idempotencyKey: expect.any(String),
      clientMessageId: expect.any(String),
      config: { provider: "codex", cwd: "/repo" },
      workspaceId: "workspace",
    });
    await act(async () => {
      complete();
      await expect(started).resolves.toEqual({ id: "voice-agent" });
    });
    expect(onCreateSuccess).toHaveBeenCalledTimes(1);
    expect(handoff).not.toHaveBeenCalled();
    handoff.mockRestore();
  });

  it.each(["empty session", "message"])(
    "validates configuration before creating an Agent for %s and permits retry",
    async (intent) => {
      const createRequest = vi.fn(async () => ({
        agentId: "created-agent",
        result: { id: "created-agent" },
      }));
      const validateBeforeCreate = vi.fn<() => string | null>(
        () => "Model defaults are still loading",
      );
      const { result } = renderHook(() =>
        useDraftAgentCreateFlow({
          draftId: "draft",
          getPendingServerId: () => "host",
          buildDraftAgent: () => ({}),
          validateBeforeCreate,
          createRequest,
          onCreateSuccess: vi.fn(),
        }),
      );
      const create = () =>
        intent === "empty session"
          ? result.current.createEmptyAgent("/repo")
          : result.current.handleCreateFromInput({ text: "hello", attachments: [], cwd: "/repo" });
      await act(async () => {
        await expect(create()).rejects.toThrow("Model defaults are still loading");
      });
      expect(createRequest).not.toHaveBeenCalled();
      expect(result.current.isSubmitting).toBe(false);
      expect(result.current.formErrorMessage).toBe("Model defaults are still loading");
      validateBeforeCreate.mockReturnValue(null);
      await act(async () => {
        await create();
      });
      expect(createRequest).toHaveBeenCalledTimes(1);
    },
  );

  it("renders a prepared new-workspace submission before continuing it", async () => {
    const image: UserMessageImageAttachment = {
      id: "image-1",
      mimeType: "image/png",
      storageType: "web-indexeddb",
      storageKey: "image-key",
      createdAt: 123,
    };
    const attachment = {
      type: "review",
      cwd: "/repo",
      summary: "Review",
    } as unknown as AgentAttachment;
    const attempt: DraftCreateAttempt = {
      clientMessageId: "msg-prepared",
      text: "build this",
      timestamp: new Date("2026-05-25T00:00:00.000Z"),
      images: [image],
      attachments: [attachment],
    };
    const createRequest = vi.fn(
      async (ctx: {
        attempt: DraftCreateAttempt;
        text: string;
        images?: UserMessageImageAttachment[];
        attachments?: AgentAttachment[];
        cwd: string;
      }) => ({
        agentId: "agent-1",
        result: { id: "agent-1", ctx },
      }),
    );
    const onCreateSuccess = vi.fn();

    const { result } = renderHook(() =>
      useDraftAgentCreateFlow({
        draftId: "draft-1",
        getPendingServerId: () => "server-1",
        initialAttempt: attempt,
        buildDraftAgent: (currentAttempt) => ({ currentAttempt }),
        createRequest,
        onCreateSuccess,
      }),
    );

    expect(result.current.isSubmitting).toBe(true);
    expect(result.current.draftAgent).toEqual({ currentAttempt: attempt });
    expect(result.current.submittedStreamItems).toEqual([
      {
        kind: "user_message",
        id: "msg-prepared",
        clientMessageId: "msg-prepared",
        text: "build this",
        timestamp: attempt.timestamp,
        images: [image],
        attachments: [attachment],
      },
    ]);
    expect(createRequest).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.continueCreateFromAttempt({ attempt, cwd: "/repo" });
    });

    expect(createRequest).toHaveBeenCalledTimes(1);
    expect(createRequest).toHaveBeenCalledWith({
      attempt,
      text: "build this",
      images: [image],
      attachments: [attachment],
      cwd: "/repo",
    });
    expect(onCreateSuccess).toHaveBeenCalledTimes(1);
  });

  it("keeps the submitted preview when the pending provider selection disappears", () => {
    const attempt: DraftCreateAttempt = {
      clientMessageId: "msg-provider-handoff",
      text: "build this",
      timestamp: new Date("2026-05-25T00:00:00.000Z"),
    };
    const { result, rerender } = renderHook(
      ({ provider }: { provider: string | null }) =>
        useDraftAgentCreateFlow({
          draftId: "draft-handoff",
          getPendingServerId: () => "server-1",
          initialAttempt: attempt,
          buildDraftAgent: () => {
            if (!provider) throw new Error("Select a model");
            return { provider, model: "selected-model" };
          },
          createRequest: async () => ({ agentId: "agent-1", result: { id: "agent-1" } }),
          onCreateSuccess: () => undefined,
        }),
      { initialProps: { provider: "codex" } as { provider: string | null } },
    );
    expect(result.current.draftAgent).toEqual({ provider: "codex", model: "selected-model" });
    rerender({ provider: null });
    expect(result.current.isSubmitting).toBe(true);
    expect(result.current.draftAgent).toEqual({ provider: "codex", model: "selected-model" });
  });

  it("shows an invalid prepared selection as a form error instead of throwing in render", () => {
    const createRequest = vi.fn(async () => ({ agentId: "agent-1", result: { id: "agent-1" } }));
    const { result } = renderHook(() =>
      useDraftAgentCreateFlow({
        draftId: "draft-invalid",
        getPendingServerId: () => "server-1",
        initialAttempt: {
          clientMessageId: "msg-invalid",
          text: "build this",
          timestamp: new Date(0),
        },
        buildDraftAgent: () => {
          throw new Error("Select a model");
        },
        createRequest,
        onCreateSuccess: () => undefined,
      }),
    );
    expect(result.current.isSubmitting).toBe(false);
    expect(result.current.draftAgent).toBeNull();
    expect(result.current.formErrorMessage).toBe("Select a model");
    expect(createRequest).not.toHaveBeenCalled();
  });

  it("keeps a manual submission stable and lets a failed request retry with a new selection", async () => {
    let failRequest!: (error: Error) => void;
    const request = new Promise<never>((_resolve, reject) => {
      failRequest = reject;
    });
    const seenKeys = new Set<string>();
    const createAgent = vi.fn(async (options) => {
      if (seenKeys.has(options.idempotencyKey)) {
        throw new Error("Key was already used with different parameters");
      }
      seenKeys.add(options.idempotencyKey);
      if (seenKeys.size === 1) return await request;
      return { id: "agent-1" };
    });
    const client = { createAgent } as unknown as DaemonClient;
    const { result, rerender } = renderHook(
      ({ provider }: { provider: string | null }) =>
        useDraftAgentCreateFlow({
          draftId: "draft-manual",
          getPendingServerId: () => "server-1",
          buildDraftAgent: () => {
            if (!provider) throw new Error("Select a model");
            return { provider };
          },
          createRequest: async ({ attempt, text, cwd }) => {
            const agent = await requestWorkspaceDraftAgent(client, {
              workspaceId: "workspace-1",
              config: { provider: provider!, cwd },
              clientMessageId: attempt.clientMessageId,
              text,
            });
            return { agentId: agent.id, result: agent };
          },
          onCreateSuccess: () => undefined,
        }),
      { initialProps: { provider: "codex" } as { provider: string | null } },
    );
    let submission!: Promise<unknown>;
    const captureError = (error: unknown) => error;
    await act(async () => {
      submission = result.current
        .handleCreateFromInput({ text: "build this", attachments: [], cwd: "/repo" })
        .catch(captureError);
    });
    rerender({ provider: null });
    expect(result.current.draftAgent).toEqual({ provider: "codex" });
    await act(async () => {
      failRequest(new Error("Provider unavailable"));
      await submission;
    });
    expect(result.current.isSubmitting).toBe(false);
    expect(result.current.draftAgent).toBeNull();
    expect(result.current.formErrorMessage).toBe("Provider unavailable");
    rerender({ provider: "claude" });
    await act(async () => {
      await result.current.handleCreateFromInput({
        text: "try again",
        attachments: [],
        cwd: "/repo",
      });
    });
    expect(result.current.draftAgent).toEqual({ provider: "claude" });
    expect(result.current.formErrorMessage).toBe("");
    expect(createAgent).toHaveBeenCalledTimes(2);
    const [first, second] = createAgent.mock.calls.map(([options]) => options);
    expect(first.idempotencyKey).toBe(first.clientMessageId);
    expect(second.idempotencyKey).toBe(second.clientMessageId);
    expect(second.idempotencyKey).not.toBe(first.idempotencyKey);
    expect(second.initialPrompt).toBe("try again");
    expect(second.config.provider).toBe("claude");
  });

  it("keeps the creation and message identities when continuing the same attempt", async () => {
    const createAgent = vi.fn(async () => ({ id: "agent-1" }));
    const client = { createAgent } as unknown as DaemonClient;
    const attempt: DraftCreateAttempt = {
      clientMessageId: "draft-1:original-message",
      text: "build this",
      timestamp: new Date(0),
    };
    const { result } = renderHook(() =>
      useDraftAgentCreateFlow({
        draftId: "draft-1",
        getPendingServerId: () => "server-1",
        initialAttempt: attempt,
        buildDraftAgent: () => ({}),
        createRequest: async ({ attempt: current, text, cwd }) => {
          const agent = await requestWorkspaceDraftAgent(client, {
            workspaceId: "workspace-1",
            config: { provider: "opencode", cwd },
            clientMessageId: current.clientMessageId,
            text,
          });
          return { agentId: agent.id, result: agent };
        },
        onCreateSuccess: () => undefined,
      }),
    );
    await act(async () => {
      await result.current.continueCreateFromAttempt({ attempt, cwd: "/repo" });
      await result.current.continueCreateFromAttempt({ attempt, cwd: "/repo" });
    });
    expect(createAgent).toHaveBeenCalledTimes(2);
    expect(createAgent).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        idempotencyKey: attempt.clientMessageId,
        clientMessageId: attempt.clientMessageId,
      }),
    );
    expect(createAgent.mock.calls[0]).toEqual(createAgent.mock.calls[1]);
  });

  it("allows retrying an empty prompt when the draft still has context attachments", async () => {
    const attachment = {
      kind: "chat_history",
      id: "chat-history-1",
      attachment: {
        type: "text",
        mimeType: "text/plain",
        contextKind: "chat_history",
        title: "Chat history",
        text: "Previous conversation",
      },
      source: {
        serverId: "server-1",
        agentId: "agent-source",
      },
    } as const;
    const createRequest = vi.fn(async () => ({
      agentId: "agent-1",
      result: { id: "agent-1" },
    }));
    const onCreateSuccess = vi.fn();
    const validateBeforeCreate = vi.fn(() => null);

    const { result } = renderHook(() =>
      useDraftAgentCreateFlow({
        draftId: "draft-1",
        getPendingServerId: () => "server-1",
        buildDraftAgent: (currentAttempt) => ({ currentAttempt }),
        createRequest,
        onCreateSuccess,
        validateBeforeCreate,
      }),
    );

    await act(async () => {
      await result.current.handleCreateFromInput({
        text: "   ",
        attachments: [attachment],
        cwd: "/repo",
      });
    });

    expect(validateBeforeCreate).toHaveBeenCalledWith({ cwd: "/repo" });
    expect(createRequest).toHaveBeenCalledWith({
      attempt: expect.objectContaining({
        text: "",
        attachments: [attachment.attachment],
      }),
      text: "",
      attachments: [attachment.attachment],
      cwd: "/repo",
    });
    expect(onCreateSuccess).toHaveBeenCalledTimes(1);
  });
});

describe("useDraftAgentCreateFlow guards", () => {
  beforeEach(() => {
    useCreateFlowStore.setState({ pendingByDraftId: {} });
  });

  const attempt: DraftCreateAttempt = {
    clientMessageId: "draft-guards:message",
    text: "build this",
    timestamp: new Date(0),
  };

  it("refuses a second creation while the first is still running", async () => {
    let finish!: () => void;
    const createRequest = vi.fn(
      () =>
        new Promise<{ agentId: string; result: string }>((resolve) => {
          finish = () => resolve({ agentId: "agent-1", result: "agent-1" });
        }),
    );
    const { result } = renderHook(() =>
      useDraftAgentCreateFlow({
        draftId: "draft-busy",
        getPendingServerId: () => "host",
        buildDraftAgent: () => ({}),
        createRequest,
        onCreateSuccess: vi.fn(),
      }),
    );

    let first!: Promise<unknown>;
    await act(async () => {
      first = result.current.createEmptyAgent("/repo");
    });
    await act(async () => {
      await expect(result.current.createEmptyAgent("/repo")).rejects.toThrow(
        i18n.t("composer.errors.alreadyLoading"),
      );
    });
    expect(createRequest).toHaveBeenCalledOnce();

    await act(async () => {
      finish();
      await first;
    });
    expect(useCreateFlowStore.getState().pendingByDraftId["draft-busy"]?.lifecycle).toBe("sent");
  });

  it("asks for a host before creating", async () => {
    const createRequest = vi.fn();
    const { result } = renderHook(() =>
      useDraftAgentCreateFlow({
        draftId: "draft-no-host",
        getPendingServerId: () => null,
        buildDraftAgent: () => ({}),
        createRequest,
        onCreateSuccess: vi.fn(),
      }),
    );

    const noHost = i18n.t("composer.errors.noHostSelected");
    await act(async () => {
      await expect(result.current.createEmptyAgent("/repo")).rejects.toThrow(noHost);
    });
    expect(result.current.formErrorMessage).toBe(noHost);
    expect(result.current.isSubmitting).toBe(false);

    await act(async () => {
      await expect(
        result.current.continueCreateFromAttempt({ attempt, cwd: "/repo" }),
      ).rejects.toThrow(noHost);
    });
    expect(createRequest).not.toHaveBeenCalled();
  });

  it("reports a selection that cannot build a preview instead of submitting it", async () => {
    const createRequest = vi.fn();
    const { result } = renderHook(() =>
      useDraftAgentCreateFlow({
        draftId: "draft-unbuildable",
        getPendingServerId: () => "host",
        buildDraftAgent: () => {
          throw new Error("Select a model");
        },
        createRequest,
        onCreateSuccess: vi.fn(),
      }),
    );

    await act(async () => {
      await expect(result.current.createEmptyAgent("/repo")).rejects.toThrow("Select a model");
    });
    expect(result.current.formErrorMessage).toBe("Select a model");
    expect(createRequest).not.toHaveBeenCalled();
  });

  it("starts a stored attempt that was not already submitting", async () => {
    const onCreateSuccess = vi.fn();
    const { result } = renderHook(() =>
      useDraftAgentCreateFlow({
        draftId: "draft-continue",
        getPendingServerId: () => "host",
        buildDraftAgent: () => ({ provider: "codex" }),
        createRequest: async () => ({ agentId: null, result: "no-agent" }),
        onCreateSuccess,
      }),
    );
    expect(result.current.isSubmitting).toBe(false);

    await act(async () => {
      await result.current.continueCreateFromAttempt({ attempt, cwd: "/repo" });
    });

    expect(result.current.draftAgent).toEqual({ provider: "codex" });
    expect(onCreateSuccess).toHaveBeenCalledWith({ result: "no-agent", attempt });
  });

  it("rebuilds the preview of an active creation once its selection hydrates", () => {
    useCreateFlowStore.getState().setPending({
      draftId: "draft-hydrate",
      serverId: "host",
      agentId: null,
      clientMessageId: attempt.clientMessageId,
      text: attempt.text,
      timestamp: 0,
    });
    const { result, rerender } = renderHook(
      ({ provider }: { provider: string | null }) =>
        useDraftAgentCreateFlow({
          draftId: "draft-hydrate",
          getPendingServerId: () => "host",
          initialAttempt: attempt,
          buildDraftAgent: () => {
            if (!provider) throw new Error("Select a model");
            return { provider };
          },
          createRequest: vi.fn(),
          onCreateSuccess: vi.fn(),
        }),
      { initialProps: { provider: null } as { provider: string | null } },
    );
    expect(result.current.isSubmitting).toBe(false);

    rerender({ provider: "codex" });

    expect(result.current.isSubmitting).toBe(true);
    expect(result.current.draftAgent).toEqual({ provider: "codex" });
  });

  it("shows the failure of a creation abandoned elsewhere", () => {
    useCreateFlowStore.getState().setPending({
      draftId: "draft-abandoned",
      serverId: "host",
      agentId: null,
      clientMessageId: attempt.clientMessageId,
      text: attempt.text,
      timestamp: 0,
    });
    useCreateFlowStore
      .getState()
      .markLifecycle({ draftId: "draft-abandoned", lifecycle: "abandoned", errorMessage: "Lost" });
    const { result } = renderHook(() =>
      useDraftAgentCreateFlow({
        draftId: "draft-abandoned",
        getPendingServerId: () => "host",
        initialAttempt: attempt,
        buildDraftAgent: () => ({}),
        createRequest: vi.fn(),
        onCreateSuccess: vi.fn(),
      }),
    );

    expect(result.current.isSubmitting).toBe(false);
    expect(result.current.formErrorMessage).toBe("Lost");
  });
});
