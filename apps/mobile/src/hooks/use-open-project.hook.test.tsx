/** @vitest-environment jsdom */
import type { ProjectGithubCloneProgressMessage } from "@ait/protocol/messages";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonServerInfo } from "@/stores/session-store";
import { useSessionStore } from "@/stores/session-store";
import { useCloneGithubProject, useOpenProject } from "./use-open-project";

type ProgressHandler = (message: ProjectGithubCloneProgressMessage) => void;

const runtime = vi.hoisted(() => ({
  hasClient: true,
  connected: true,
  requestedServerIds: [] as string[],
  acceptProjectSnapshot: vi.fn(),
  addProject: vi.fn(),
  cloneGithubProject: vi.fn(),
  on: vi.fn(),
}));

const client = {
  addProject: runtime.addProject,
  cloneGithubProject: runtime.cloneGithubProject,
  on: runtime.on,
};

vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({ acceptProjectSnapshot: runtime.acceptProjectSnapshot }),
  useHostRuntimeClient: (serverId: string) => {
    runtime.requestedServerIds.push(serverId);
    return runtime.hasClient ? client : null;
  },
  useHostRuntimeIsConnected: () => runtime.connected,
}));

const SERVER_ID = "server-1";
const project = {
  projectId: "project-1",
  projectDisplayName: "project",
  projectRootPath: "/repo/project",
  projectKind: "git" as const,
};

function setFeatures(features: Record<string, boolean>): void {
  useSessionStore
    .getState()
    .updateSessionServerInfo(SERVER_ID, { serverId: SERVER_ID, features } as DaemonServerInfo);
}

function hydrated(): boolean | undefined {
  return useSessionStore.getState().sessions[SERVER_ID]?.hasHydratedWorkspaces;
}

beforeEach(() => {
  runtime.hasClient = true;
  runtime.connected = true;
  runtime.requestedServerIds.length = 0;
  runtime.acceptProjectSnapshot.mockReset();
  runtime.addProject.mockReset();
  runtime.cloneGithubProject.mockReset();
  runtime.on.mockReset();
  runtime.addProject.mockResolvedValue({ project, error: null });
  runtime.cloneGithubProject.mockResolvedValue({ project, error: null });
  useSessionStore.setState((state) => ({ ...state, sessions: {} }));
  useSessionStore.getState().initializeSession(SERVER_ID, null);
  setFeatures({ projectAdd: true, stableProjectIdentity: true });
});

afterEach(() => {
  cleanup();
  useSessionStore.setState((state) => ({ ...state, sessions: {} }));
});

describe("useOpenProject", () => {
  it("adds the project on the host and registers it locally", async () => {
    const { result } = renderHook(() => useOpenProject(` ${SERVER_ID} `));

    await expect(result.current(" /repo/project ")).resolves.toEqual({ ok: true, project });

    expect(runtime.requestedServerIds).toContain(SERVER_ID);
    expect(runtime.addProject).toHaveBeenCalledExactlyOnceWith("/repo/project");
    expect(runtime.acceptProjectSnapshot).toHaveBeenCalledExactlyOnceWith(
      SERVER_ID,
      expect.objectContaining({ projectId: "project-1", projectRootPath: "/repo/project" }),
    );
    expect(hydrated()).toBe(true);
  });

  it.each([
    ["projectAdd", { projectAdd: false, stableProjectIdentity: true }],
    ["stable project identity", { projectAdd: true, stableProjectIdentity: false }],
  ])("asks for a host update when the host lacks %s", async (_label, features) => {
    setFeatures(features);
    const { result } = renderHook(() => useOpenProject(SERVER_ID));

    await expect(result.current("/repo/project")).resolves.toEqual({
      ok: false,
      errorCode: null,
      error: "Update the host to add projects without creating a workspace.",
    });
    expect(runtime.addProject).not.toHaveBeenCalled();
  });

  it("returns the host's refusal without registering anything", async () => {
    runtime.addProject.mockResolvedValue({
      project: null,
      error: "No such directory",
      errorCode: "directory_not_found",
    });
    const { result } = renderHook(() => useOpenProject(SERVER_ID));

    await expect(result.current("/missing")).resolves.toEqual({
      ok: false,
      errorCode: "directory_not_found",
      error: "No such directory",
    });
    expect(runtime.acceptProjectSnapshot).not.toHaveBeenCalled();
  });

  it("fails quietly without a host, a connection, or a client", async () => {
    const silent = { ok: false, errorCode: null, error: null };

    const noHost = renderHook(() => useOpenProject(null));
    await expect(noHost.result.current("/repo/project")).resolves.toEqual(silent);

    runtime.connected = false;
    const offline = renderHook(() => useOpenProject(SERVER_ID));
    await expect(offline.result.current("/repo/project")).resolves.toEqual(silent);

    runtime.connected = true;
    runtime.hasClient = false;
    const noClient = renderHook(() => useOpenProject(SERVER_ID));
    await expect(noClient.result.current("/repo/project")).resolves.toEqual(silent);

    expect(runtime.addProject).not.toHaveBeenCalled();
  });
});

describe("useCloneGithubProject", () => {
  it("clones into the target directory and registers the new project", async () => {
    const { result } = renderHook(() => useCloneGithubProject(SERVER_ID));

    await expect(result.current(" acme/app ", " /code ")).resolves.toEqual({ ok: true, project });

    expect(runtime.cloneGithubProject).toHaveBeenCalledExactlyOnceWith(
      { repo: "acme/app", targetDirectory: "/code" },
      expect.stringMatching(/^github_clone_/),
    );
    expect(runtime.on).not.toHaveBeenCalled();
    expect(runtime.acceptProjectSnapshot).toHaveBeenCalledOnce();
    expect(hydrated()).toBe(true);
  });

  it("forwards progress for its own request and stops listening afterwards", async () => {
    const handlers = new Set<ProgressHandler>();
    runtime.on.mockImplementation((_event: string, handler: ProgressHandler) => {
      handlers.add(handler);
      return () => handlers.delete(handler);
    });
    const finished = Promise.withResolvers<{ project: typeof project; error: null }>();
    runtime.cloneGithubProject.mockReturnValue(finished.promise);
    const onProgress = vi.fn();
    const { result } = renderHook(() => useCloneGithubProject(SERVER_ID));

    const cloning = result.current("acme/app", "/code", "ssh", onProgress);
    await vi.waitFor(() => expect(runtime.cloneGithubProject).toHaveBeenCalledOnce());
    const [options, requestId] = runtime.cloneGithubProject.mock.calls[0] ?? [];
    expect(options).toEqual({
      repo: "acme/app",
      targetDirectory: "/code",
      cloneProtocol: "ssh",
      progress: true,
    });
    expect(runtime.on).toHaveBeenCalledExactlyOnceWith(
      "project.github.clone.progress",
      expect.any(Function),
    );

    const mine = { requestId, stage: "receiving", percent: 40 };
    for (const handler of handlers) {
      handler({ payload: { ...mine, requestId: "someone-else" } } as never);
      handler({ payload: mine } as never);
    }
    expect(onProgress).toHaveBeenCalledExactlyOnceWith(mine);

    finished.resolve({ project, error: null });
    await expect(cloning).resolves.toEqual({ ok: true, project });
    expect(handlers.size).toBe(0);
  });

  it("returns the host's error and registers nothing", async () => {
    runtime.cloneGithubProject.mockResolvedValue({ project: null, error: "repository not found" });
    const { result } = renderHook(() => useCloneGithubProject(SERVER_ID));

    await expect(result.current("acme/missing", "/code")).resolves.toEqual({
      ok: false,
      errorCode: null,
      error: "repository not found",
    });
    expect(runtime.acceptProjectSnapshot).not.toHaveBeenCalled();
  });

  it("does not ask for progress it has no connection to listen on", async () => {
    runtime.hasClient = false;
    const onProgress = vi.fn();
    const { result } = renderHook(() => useCloneGithubProject(SERVER_ID));

    await expect(result.current("acme/app", "/code", undefined, onProgress)).resolves.toEqual({
      ok: false,
      errorCode: null,
      error: null,
    });
    expect(runtime.on).not.toHaveBeenCalled();
    expect(runtime.cloneGithubProject).not.toHaveBeenCalled();
  });
});
