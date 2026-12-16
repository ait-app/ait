/** @vitest-environment jsdom */
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildDraftWorkspaceAttachmentScopeKey,
  useWorkspaceAttachmentsStore,
} from "@/attachments/workspace-attachments-store";
import type { ToastApi } from "@/components/toast-host";
import {
  useSessionStore,
  type ProjectDescriptor,
  type WorkspaceDescriptor,
} from "@/stores/session-store";
import { useWorkspaceDraftSubmissionStore } from "@/stores/workspace-draft-submission-store";
import { useForkAgent } from "./use-fork-agent";

const env = vi.hoisted(() => ({
  supportsFork: true,
  push: vi.fn(),
  navigateToWorkspace: vi.fn(),
}));

vi.mock("expo-router", () => ({ useRouter: () => ({ push: env.push }) }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_serverId: string, feature: string) =>
    feature === "agentForkContext" && env.supportsFork,
}));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  navigateToWorkspace: env.navigateToWorkspace,
}));
vi.mock("@/stores/draft-keys", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/stores/draft-keys")>()),
  generateDraftId: () => "draft_fork",
}));

const SERVER_ID = "server-a";
const AGENT_ID = "agent-1";
const DRAFT_ID = "draft_fork";

const buildAgentForkContext = vi.fn();
const toast = { show: vi.fn(), copied: vi.fn(), error: vi.fn() } satisfies ToastApi;

type ForkRequest = Parameters<ReturnType<typeof useForkAgent>>[0];
type ForkSource = ForkRequest["agent"];

function source(overrides: Partial<ForkSource> = {}): ForkSource {
  return {
    provider: "codex",
    cwd: " /repo ",
    currentModeId: null,
    model: null,
    thinkingOptionId: null,
    runtimeInfo: undefined,
    features: [],
    projectPlacement: null,
    ...overrides,
  } as ForkSource;
}

const forkPayload = {
  attachment: { kind: "chat_history", text: "earlier turns" },
  boundaryMessageId: "msg-9",
  boundaryCursor: { epoch: "e", seq: 9 },
  itemCount: 4,
};

function mount(options: { readOnly?: boolean; withToast?: boolean } = {}) {
  return renderHook(() =>
    useForkAgent({
      serverId: SERVER_ID,
      toast: options.withToast === false ? null : toast,
      readOnly: options.readOnly,
    }),
  );
}

function draftAttachments() {
  return useWorkspaceAttachmentsStore.getState().attachmentsByScope[
    buildDraftWorkspaceAttachmentScopeKey(DRAFT_ID)
  ];
}

function pushedRoute(): URL {
  const route = env.push.mock.calls[0]?.[0] as string;
  return new URL(route, "http://app.test");
}

beforeEach(() => {
  env.supportsFork = true;
  env.push.mockReset();
  env.navigateToWorkspace.mockReset();
  buildAgentForkContext.mockReset();
  buildAgentForkContext.mockResolvedValue(forkPayload);
  for (const mock of Object.values(toast)) mock.mockReset();
  useWorkspaceAttachmentsStore.setState({ attachmentsByScope: {} });
  useWorkspaceDraftSubmissionStore.setState({ setupByDraftId: {} });
  useSessionStore.setState((state) => ({ ...state, sessions: {} }));
  useSessionStore
    .getState()
    .initializeSession(SERVER_ID, { buildAgentForkContext } as unknown as DaemonClient);
});

afterEach(() => {
  cleanup();
  useSessionStore.setState((state) => ({ ...state, sessions: {} }));
});

describe("useForkAgent into a workspace tab", () => {
  it("opens a draft tab seeded with the chat history up to the chosen turn", async () => {
    const { result } = mount();
    const boundary = { boundaryMessageId: "msg-9" };

    await result.current({
      agentId: AGENT_ID,
      agent: source({
        currentModeId: "auto",
        model: "gpt-5.3-codex",
        thinkingOptionId: "high",
        features: [{ type: "toggle", id: "fast", label: "Fast", value: true }],
      }),
      workspaceId: "ws-1",
      target: "tab",
      boundary,
    });

    expect(buildAgentForkContext).toHaveBeenCalledWith(AGENT_ID, boundary);
    expect(draftAttachments()).toEqual([
      {
        kind: "chat_history",
        id: `chat_history:${DRAFT_ID}`,
        attachment: forkPayload.attachment,
        source: {
          serverId: SERVER_ID,
          agentId: AGENT_ID,
          boundaryMessageId: "msg-9",
          boundaryCursor: forkPayload.boundaryCursor,
          itemCount: 4,
        },
      },
    ]);
    expect(env.navigateToWorkspace).toHaveBeenCalledWith({
      serverId: SERVER_ID,
      workspaceId: "ws-1",
      target: {
        kind: "draft",
        draftId: DRAFT_ID,
        setup: {
          provider: "codex",
          cwd: " /repo ",
          modeId: "auto",
          model: "gpt-5.3-codex",
          thinkingOptionId: "high",
          featureValues: { fast: true },
        },
      },
    });
    expect(env.push).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("does not grant a fork the AIT session's unattended mode", async () => {
    const { result } = mount();
    await result.current({
      agentId: AGENT_ID,
      agent: source({
        provider: "ait-agent",
        runtimeInfo: { modeId: "yolo", model: "demo" },
      } as Partial<ForkSource>),
      workspaceId: "ws-1",
      target: "tab",
    });
    expect(env.navigateToWorkspace.mock.calls[0]?.[0].target.setup).toMatchObject({
      modeId: null,
      model: "demo",
    });
  });

  it("falls back to the running session's mode and model", async () => {
    const { result } = mount();

    await result.current({
      agentId: AGENT_ID,
      agent: source({
        runtimeInfo: { modeId: "plan", model: "opus", thinkingOptionId: "low" },
      } as Partial<ForkSource>),
      workspaceId: "ws-1",
      target: "tab",
    });

    expect(buildAgentForkContext).toHaveBeenCalledWith(AGENT_ID, undefined);
    expect(env.navigateToWorkspace.mock.calls[0]?.[0].target.setup).toMatchObject({
      modeId: "plan",
      model: "opus",
      thinkingOptionId: "low",
    });
  });

  it("opens a bare draft when the source agent has no provider", async () => {
    const { result } = mount();

    await result.current({
      agentId: AGENT_ID,
      agent: source({ provider: "" as ForkSource["provider"] }),
      workspaceId: "ws-1",
      target: "tab",
    });

    expect(env.navigateToWorkspace.mock.calls[0]?.[0].target).toEqual({
      kind: "draft",
      draftId: DRAFT_ID,
    });
  });

  it("needs a workspace to open the tab in", async () => {
    const { result } = mount();

    await result.current({ agentId: AGENT_ID, agent: source(), target: "tab" });

    expect(toast.error).toHaveBeenCalledWith("message.actions.forkMissingWorkspace");
    expect(buildAgentForkContext).not.toHaveBeenCalled();
    expect(env.navigateToWorkspace).not.toHaveBeenCalled();
  });
});

describe("useForkAgent into a new workspace", () => {
  it("routes to the new-workspace screen with the draft and its source project", async () => {
    const workspace = {
      id: "ws-1",
      projectId: "project-1",
      projectDisplayName: "Repo",
      projectRootPath: "/repo",
      workspaceDirectory: "/repo",
      projectKind: "git",
    } as unknown as WorkspaceDescriptor;
    useSessionStore.getState().setWorkspaces(SERVER_ID, new Map([["ws-1", workspace]]));
    const { result } = mount();

    await result.current({
      agentId: AGENT_ID,
      agent: source({
        projectPlacement: {
          projectKey: "key-1",
          projectName: "Repo",
          checkout: { cwd: " /repo/worktrees/a " },
        },
      } as Partial<ForkSource>),
      workspaceId: "ws-1",
      target: "workspace",
    });

    const route = pushedRoute();
    expect(route.pathname).toBe("/new");
    expect(Object.fromEntries(route.searchParams)).toEqual({
      serverId: SERVER_ID,
      dir: "/repo/worktrees/a",
      name: "Repo",
      projectId: "project-1",
      draftId: DRAFT_ID,
    });
    expect(useWorkspaceDraftSubmissionStore.getState().setupByDraftId[DRAFT_ID]).toEqual({
      setup: expect.objectContaining({ provider: "codex", cwd: " /repo " }),
      sourceDirectory: "/repo/worktrees/a",
    });
    expect(draftAttachments()).toHaveLength(1);
    expect(env.navigateToWorkspace).not.toHaveBeenCalled();
  });

  it("finds the project by key and root when no workspace is given", async () => {
    const project: ProjectDescriptor = {
      projectId: "project-7",
      projectKey: "key-7",
      projectDisplayName: "Repo",
      projectCustomName: null,
      projectRootPath: "/repo",
      projectKind: "git",
    };
    useSessionStore
      .getState()
      .setProjects(SERVER_ID, [
        { ...project, projectId: "project-other", projectRootPath: "/elsewhere" },
        project,
      ]);
    const { result } = mount();

    await result.current({
      agentId: AGENT_ID,
      agent: source({
        projectPlacement: { projectKey: "key-7", projectName: "Repo" },
      } as Partial<ForkSource>),
      target: "workspace",
    });

    const params = Object.fromEntries(pushedRoute().searchParams);
    expect(params.dir).toBe("/repo");
    expect(params.projectId).toBe("project-7");
  });

  it("omits the project and setup it cannot determine", async () => {
    const { result } = mount();

    await result.current({
      agentId: AGENT_ID,
      agent: source({ provider: "" as ForkSource["provider"], cwd: "  " }),
      target: "workspace",
    });

    expect(Object.fromEntries(pushedRoute().searchParams)).toEqual({
      serverId: SERVER_ID,
      draftId: DRAFT_ID,
    });
    expect(useWorkspaceDraftSubmissionStore.getState().setupByDraftId[DRAFT_ID]).toBeUndefined();
  });
});

describe("useForkAgent refusals", () => {
  const request: ForkRequest = {
    agentId: AGENT_ID,
    agent: source(),
    workspaceId: "ws-1",
    target: "tab",
  };

  it("says forking is unavailable on a host that cannot build fork context", async () => {
    env.supportsFork = false;
    const { result } = mount();

    await result.current(request);

    expect(toast.error).toHaveBeenCalledWith("message.actions.forkUnavailable");
    expect(buildAgentForkContext).not.toHaveBeenCalled();
  });

  it("never forks from a read-only surface", async () => {
    const { result } = mount({ readOnly: true });

    await result.current(request);

    expect(toast.error).toHaveBeenCalledWith("message.actions.forkUnavailable");
    expect(buildAgentForkContext).not.toHaveBeenCalled();
  });

  it("reports a disconnected host", async () => {
    useSessionStore.setState((state) => ({ ...state, sessions: {} }));
    const { result } = mount();

    await result.current(request);

    expect(toast.error).toHaveBeenCalledWith("workspace.terminal.hostDisconnected");
  });

  it("reports a host that returned no history to attach", async () => {
    buildAgentForkContext.mockResolvedValue({ ...forkPayload, attachment: null });
    const { result } = mount();

    await result.current(request);

    expect(toast.error).toHaveBeenCalledWith("message.actions.forkFailed");
    expect(draftAttachments()).toBeUndefined();
    expect(env.navigateToWorkspace).not.toHaveBeenCalled();
  });

  it("reports the host's own error", async () => {
    buildAgentForkContext.mockRejectedValue(new Error("timeline is empty"));
    const { result } = mount();

    await result.current(request);

    expect(toast.error).toHaveBeenCalledWith("timeline is empty");
  });

  it("stays quiet when there is no toast surface to report to", async () => {
    env.supportsFork = false;
    const { result } = mount({ withToast: false });

    await expect(result.current(request)).resolves.toBeUndefined();
    expect(buildAgentForkContext).not.toHaveBeenCalled();
  });
});
