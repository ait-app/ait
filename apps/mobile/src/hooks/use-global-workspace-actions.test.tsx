/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KeyboardActionDefinition } from "@/keyboard/keyboard-action-dispatcher";
import {
  KeyboardActionDispatcherProvider,
  useKeyboardActionDispatcher,
} from "@/keyboard/keyboard-action-dispatcher-context";
import { useGlobalNewWorkspaceAction } from "./use-global-new-workspace-action";
import { useGlobalWorkspacePinAction } from "./use-global-workspace-pin-action";

interface FakeWorkspace {
  id: string;
  projectId: string;
  projectRootPath: string;
  projectKind: string;
  pinnedAt?: string | null;
}

const env = vi.hoisted(() => ({
  navigate: vi.fn(),
  togglePin: vi.fn(),
  hosts: [] as Array<{ serverId: string }>,
  selection: null as { serverId: string; workspaceId: string } | null,
  workspace: null as unknown,
  features: new Set<string>(),
}));

vi.mock("expo-router", () => ({ router: { navigate: env.navigate } }));
vi.mock("@/runtime/host-runtime", () => ({ useHosts: () => env.hosts }));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (serverId: string | null, feature: string) =>
    serverId !== null && env.features.has(feature),
}));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  useActiveWorkspaceSelection: () => env.selection,
}));
vi.mock("@/stores/session-store-hooks", () => ({
  useWorkspace: (serverId: string | null, workspaceId: string | null) =>
    serverId && workspaceId ? env.workspace : null,
  useWorkspaceFields: (
    serverId: string | null,
    workspaceId: string | null,
    select: (workspace: unknown) => unknown,
  ) => (serverId && workspaceId && env.workspace ? select(env.workspace) : null),
}));
vi.mock("@/hooks/use-sidebar-workspace-pin", () => ({
  useSidebarWorkspacePinController: () => env.togglePin,
}));
vi.mock("@/projects/host-projects", () => ({
  canCreateWorktreeForProjectKind: (kind: string) => kind === "git",
}));

const NEW_WORKSPACE: KeyboardActionDefinition = { id: "workspace.new", scope: "sidebar" };
const PIN: KeyboardActionDefinition = { id: "workspace.pin", scope: "sidebar" };

function wrapper({ children }: { children: ReactNode }) {
  return <KeyboardActionDispatcherProvider>{children}</KeyboardActionDispatcherProvider>;
}

function mount() {
  return renderHook(
    () => {
      useGlobalNewWorkspaceAction();
      useGlobalWorkspacePinAction();
      return useKeyboardActionDispatcher();
    },
    { wrapper },
  );
}

function setWorkspace(workspace: FakeWorkspace | null): void {
  env.workspace = workspace;
}

function navigatedRoute(): URL {
  return new URL(env.navigate.mock.calls[0]?.[0] as string, "http://app.test");
}

const gitWorkspace: FakeWorkspace = {
  id: "ws-descriptor",
  projectId: "project-1",
  projectRootPath: "/repo",
  projectKind: "git",
  pinnedAt: null,
};

beforeEach(() => {
  env.navigate.mockReset();
  env.togglePin.mockReset();
  env.hosts = [{ serverId: "server-a" }];
  env.selection = { serverId: "server-a", workspaceId: "ws-route" };
  env.features = new Set(["workspacePinning"]);
  setWorkspace(gitWorkspace);
});

afterEach(cleanup);

describe("useGlobalNewWorkspaceAction", () => {
  it("starts a new workspace from the active workspace's project", () => {
    const { result } = mount();

    expect(result.current.dispatch(NEW_WORKSPACE)).toBe(true);

    const route = navigatedRoute();
    expect(route.pathname).toBe("/new");
    expect(Object.fromEntries(route.searchParams)).toEqual({
      serverId: "server-a",
      dir: "/repo",
      projectId: "project-1",
    });
  });

  it("keeps only the host when the active project cannot take another workspace", () => {
    setWorkspace({ ...gitWorkspace, projectKind: "directory" });
    const { result } = mount();

    result.current.dispatch(NEW_WORKSPACE);

    expect(Object.fromEntries(navigatedRoute().searchParams)).toEqual({ serverId: "server-a" });
  });

  it("uses a plain directory's project on a host that allows several workspaces per project", () => {
    setWorkspace({ ...gitWorkspace, projectKind: "directory" });
    env.features.add("workspaceMultiplicity");
    const { result } = mount();

    result.current.dispatch(NEW_WORKSPACE);

    expect(navigatedRoute().searchParams.get("projectId")).toBe("project-1");
  });

  it("opens the bare new-workspace screen when no workspace is active", () => {
    env.selection = null;
    const { result } = mount();

    expect(result.current.dispatch(NEW_WORKSPACE)).toBe(true);

    expect(env.navigate).toHaveBeenCalledExactlyOnceWith("/new");
  });

  it("is unavailable until a host is configured", () => {
    env.hosts = [];
    const { result } = mount();

    expect(result.current.dispatch(NEW_WORKSPACE)).toBe(false);
    expect(env.navigate).not.toHaveBeenCalled();
  });
});

describe("useGlobalWorkspacePinAction", () => {
  it("toggles the pin of the routed workspace under its descriptor id", () => {
    const { result } = mount();

    expect(result.current.dispatch(PIN)).toBe(true);

    expect(env.togglePin).toHaveBeenCalledExactlyOnceWith({
      serverId: "server-a",
      workspaceId: "ws-descriptor",
      workspaceKey: "server-a:ws-descriptor",
      pinnedAt: null,
    });
  });

  it("passes the current pin time so the controller can unpin", () => {
    setWorkspace({ ...gitWorkspace, pinnedAt: "2026-04-01T00:00:00.000Z" });
    const { result } = mount();

    result.current.dispatch(PIN);

    expect(env.togglePin.mock.calls[0]?.[0].pinnedAt).toBe("2026-04-01T00:00:00.000Z");
  });

  it.each([
    ["no workspace is routed", () => (env.selection = null)],
    ["the routed workspace is gone", () => setWorkspace(null)],
    ["the host cannot pin workspaces", () => env.features.delete("workspacePinning")],
    ["the workspace has no usable id", () => setWorkspace({ ...gitWorkspace, id: "  " })],
  ])("does nothing when %s", (_label, arrange) => {
    arrange();
    const { result } = mount();

    expect(result.current.dispatch(PIN)).toBe(false);
    expect(env.togglePin).not.toHaveBeenCalled();
  });
});
