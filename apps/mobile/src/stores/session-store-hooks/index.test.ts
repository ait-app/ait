/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import {
  useSessionStore,
  type ProjectDescriptor,
  type WorkspaceDescriptor,
} from "../session-store";
import {
  useHasHydratedWorkspaces,
  useRecommendedProjectPaths,
  useWorkspace,
  useWorkspaceDirectory,
  useWorkspaceDirectoryServerIds,
  useWorkspaceExists,
  useWorkspaceFields,
  useWorkspaceStatusesForBadges,
  useWorkspaceStructure,
} from "./index";

const SERVER_ID = "hooks-test-server";

function createWorkspace(
  input: Partial<WorkspaceDescriptor> & Pick<WorkspaceDescriptor, "id">,
): WorkspaceDescriptor {
  return {
    projectId: "project-1",
    projectDisplayName: "Project 1",
    projectRootPath: "/repo",
    workspaceDirectory: "/repo",
    projectKind: "git",
    workspaceKind: "local_checkout",
    name: "main",
    status: "done",
    archivingAt: null,
    statusEnteredAt: null,
    diffStat: null,
    scripts: [],
    ...input,
  };
}

function projectFor(workspace: WorkspaceDescriptor): ProjectDescriptor {
  return {
    projectId: workspace.projectId,
    projectKey: workspace.projectId,
    projectDisplayName: workspace.projectDisplayName,
    projectCustomName: null,
    projectCustomIconRevision: null,
    projectRootPath: workspace.projectRootPath,
    projectKind: workspace.projectKind,
  };
}

function seed(workspaces: WorkspaceDescriptor[]): void {
  const store = useSessionStore.getState();
  store.initializeSession(SERVER_ID, null as unknown as DaemonClient);
  store.setWorkspaces(SERVER_ID, new Map(workspaces.map((workspace) => [workspace.id, workspace])));
  store.setProjects(
    SERVER_ID,
    new Map(workspaces.map((workspace) => [workspace.projectId, projectFor(workspace)])).values(),
  );
}

function merge(workspace: WorkspaceDescriptor): void {
  act(() => useSessionStore.getState().mergeWorkspaces(SERVER_ID, [workspace]));
}

afterEach(() => {
  cleanup();
  useSessionStore.getState().clearSession(SERVER_ID);
});

describe("workspace hooks over the session store", () => {
  it("useWorkspace follows the descriptor and ignores updates to other workspaces", () => {
    const main = createWorkspace({ id: "ws-main" });
    const other = createWorkspace({ id: "ws-other", name: "other" });
    seed([main, other]);
    const hook = renderHook(() => useWorkspace(SERVER_ID, "ws-main"));
    const before = hook.result.current;
    expect(before?.name).toBe("main");

    merge({ ...other, status: "running" });
    expect(hook.result.current).toBe(before);

    merge({ ...main, name: "renamed" });
    expect(hook.result.current?.name).toBe("renamed");
  });

  it("useWorkspace is null without a selection or for an unknown workspace", () => {
    seed([createWorkspace({ id: "ws-main" })]);
    expect(renderHook(() => useWorkspace(null, "ws-main")).result.current).toBeNull();
    expect(renderHook(() => useWorkspace(SERVER_ID, null)).result.current).toBeNull();
    expect(renderHook(() => useWorkspace(SERVER_ID, "ws-missing")).result.current).toBeNull();
  });

  it("useWorkspaceFields keeps its projection until a projected field changes", () => {
    const main = createWorkspace({ id: "ws-main" });
    seed([main]);
    const hook = renderHook(() =>
      useWorkspaceFields(SERVER_ID, "ws-main", (workspace) => ({
        name: workspace.name,
        status: workspace.status,
      })),
    );
    const before = hook.result.current;
    expect(before).toEqual({ name: "main", status: "done" });

    merge({ ...main, workspaceDirectory: "/repo/moved" });
    expect(hook.result.current).toBe(before);

    merge({ ...main, workspaceDirectory: "/repo/moved", status: "running" });
    expect(hook.result.current).toEqual({ name: "main", status: "running" });
  });

  it("useWorkspaceFields is null for a workspace that is not there", () => {
    seed([]);
    const hook = renderHook(() =>
      useWorkspaceFields(SERVER_ID, "ws-missing", (workspace) => workspace.name),
    );
    expect(hook.result.current).toBeNull();
  });

  it("useWorkspaceExists flips when the workspace arrives", () => {
    seed([]);
    const hook = renderHook(() => useWorkspaceExists(SERVER_ID, "ws-main"));
    expect(hook.result.current).toBe(false);
    merge(createWorkspace({ id: "ws-main" }));
    expect(hook.result.current).toBe(true);
  });

  it("useWorkspaceDirectory returns the directory, never the workspace id", () => {
    const main = createWorkspace({ id: "ws-main", workspaceDirectory: "/repo/worktrees/main" });
    seed([main]);
    const hook = renderHook(() => useWorkspaceDirectory(SERVER_ID, "ws-main"));
    expect(hook.result.current).toBe("/repo/worktrees/main");

    merge({ ...main, workspaceDirectory: "/repo/worktrees/moved" });
    expect(hook.result.current).toBe("/repo/worktrees/moved");
    expect(renderHook(() => useWorkspaceDirectory(SERVER_ID, "ws-missing")).result.current).toBe(
      null,
    );
  });

  it("useHasHydratedWorkspaces reports hydration per host", () => {
    seed([]);
    const hook = renderHook(() => useHasHydratedWorkspaces(SERVER_ID));
    expect(hook.result.current).toBe(false);
    act(() => useSessionStore.getState().setHasHydratedWorkspaces(SERVER_ID, true));
    expect(hook.result.current).toBe(true);
    expect(renderHook(() => useHasHydratedWorkspaces(null)).result.current).toBe(false);
  });

  it("useWorkspaceDirectoryServerIds lists only hosts whose workspace directory is known", () => {
    seed([]);
    const serverIds = [SERVER_ID, "never-connected"];
    const hook = renderHook(() => useWorkspaceDirectoryServerIds(serverIds));
    expect(hook.result.current).toEqual([]);

    act(() => useSessionStore.getState().setHasHydratedWorkspaces(SERVER_ID, true));
    const hydrated = hook.result.current;
    expect(hydrated).toEqual([SERVER_ID]);

    merge(createWorkspace({ id: "ws-main" }));
    expect(hook.result.current).toBe(hydrated);
  });

  it("useWorkspaceStructure groups workspaces by project and survives status-only updates", () => {
    const main = createWorkspace({ id: "ws-main" });
    seed([main]);
    const serverIds = [SERVER_ID];
    const hook = renderHook(() => useWorkspaceStructure(serverIds));
    const before = hook.result.current;
    expect(before.projects).toHaveLength(1);
    expect(before.projects[0].projectName).toBe("Project 1");

    merge({ ...main, status: "running" });
    expect(hook.result.current).toBe(before);

    const second = createWorkspace({
      id: "ws-second",
      projectId: "project-2",
      projectDisplayName: "Project 2",
      projectRootPath: "/second",
      workspaceDirectory: "/second",
    });
    merge(second);
    act(() =>
      useSessionStore.getState().setProjects(SERVER_ID, [projectFor(main), projectFor(second)]),
    );
    expect(hook.result.current.projects.map((entry) => entry.projectName).sort()).toEqual([
      "Project 1",
      "Project 2",
    ]);
  });

  it("useRecommendedProjectPaths follows project roots", () => {
    const main = createWorkspace({ id: "ws-main", projectRootPath: "/repo/a" });
    seed([main]);
    const hook = renderHook(() => useRecommendedProjectPaths(SERVER_ID));
    const before = hook.result.current;
    expect(before).toEqual(["/repo/a"]);

    merge({ ...main, status: "running" });
    expect(hook.result.current).toBe(before);

    merge({ ...main, projectRootPath: "/repo/b" });
    expect(hook.result.current).toEqual(["/repo/b"]);
    expect(renderHook(() => useRecommendedProjectPaths(null)).result.current).toEqual([]);
  });

  it("useWorkspaceStatusesForBadges follows status changes only", () => {
    const first = createWorkspace({ id: "ws-a", status: "done" });
    const second = createWorkspace({ id: "ws-b", status: "attention" });
    seed([first, second]);
    const hook = renderHook(() => useWorkspaceStatusesForBadges());
    const before = hook.result.current;
    expect(before).toEqual(["done", "attention"]);

    merge({ ...second, name: "renamed" });
    expect(hook.result.current).toBe(before);

    merge({ ...first, status: "failed" });
    expect(hook.result.current).toEqual(["failed", "attention"]);
  });
});
