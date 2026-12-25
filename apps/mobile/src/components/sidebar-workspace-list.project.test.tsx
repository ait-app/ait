// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SUPER_WORKSPACE_PROJECT_KEY } from "@ait/protocol/super-workspace";
import { ToastApiProvider } from "@/contexts/toast-context";
import type { SidebarProjectEntry } from "@/hooks/use-sidebar-workspaces-list";
import { useSidebarProjectPinStore } from "@/stores/sidebar-project-pin-store";
import { SidebarWorkspaceList } from "./sidebar-workspace-list";

const h = vi.hoisted(() => ({
  navigate: vi.fn(),
  confirm: vi.fn(async () => true),
  readiness: vi.fn(),
  remove: vi.fn(),
  electron: false,
  openNew: vi.fn(async () => {}),
}));

vi.mock("expo-router", () => ({
  router: { navigate: h.navigate },
  useLocalSearchParams: () => ({}),
  usePathname: () => "/",
}));
// Menus render their items inline as buttons, so the test exercises what each item does.
vi.mock("@/components/ui/context-menu", () => {
  const Pass = ({ children }: React.PropsWithChildren) => <>{children}</>;
  return {
    ContextMenu: Pass,
    // The context menu repeats the dropdown's items; its rows draw nothing so ids stay unique.
    ContextMenuContent: Pass,
    ContextMenuItem: () => null,
    ContextMenuTrigger: ({
      children,
      enabled = true,
      onPress,
      testID,
    }: React.PropsWithChildren<{ enabled?: boolean; onPress?: () => void; testID?: string }>) => (
      <div data-testid={testID} data-context-menu={enabled} onClick={onPress}>
        {children}
      </div>
    ),
  };
});
vi.mock("@/components/ui/dropdown-menu", () => {
  const Pass = ({ children }: React.PropsWithChildren) => <>{children}</>;
  return {
    DropdownMenu: Pass,
    DropdownMenuTrigger: () => null,
    DropdownMenuContent: Pass,
    DropdownMenuItem: ({
      children,
      onSelect,
      testID,
      status,
    }: React.PropsWithChildren<{ onSelect?: () => void; testID?: string; status?: string }>) => (
      <button
        type="button"
        data-testid={testID}
        data-status={status}
        onClick={(event) => {
          event.stopPropagation();
          onSelect?.();
        }}
      >
        {children}
      </button>
    ),
  };
});
vi.mock("@/components/sharing/share-manager-sheet", () => ({
  ShareManagerSheet: ({
    visible,
    target,
    onClose,
  }: {
    visible: boolean;
    target: { resourceKind: string; resourceKey: string; displayName: string } | null;
    onClose: () => void;
  }) =>
    visible && target ? (
      <div data-testid="share-sheet">
        {`${target.resourceKind}:${target.resourceKey}:${target.displayName}`}
        <button type="button" data-testid="share-sheet-close" onClick={onClose} />
      </div>
    ) : null,
}));
vi.mock("@/hooks/use-keyboard-action-handler", () => ({ useKeyboardActionHandler: () => {} }));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: h.confirm }));
vi.mock("@/projects/project-remove", () => ({
  getCurrentProjectRemoveReadiness: h.readiness,
  removeProjectFromHosts: h.remove,
}));
vi.mock("@/constants/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/platform")>()),
  getIsElectron: () => h.electron,
}));
vi.mock("@/desktop/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/desktop/host")>()),
  getDesktopHost: () => ({ window: { openNew: h.openNew } }),
}));
vi.mock("@/hooks/use-is-local-daemon", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-is-local-daemon")>()),
  useLocalDaemonServerId: () => "host",
}));

const KEY = "project-a";

const project: SidebarProjectEntry = {
  viewKey: KEY,
  projectName: "Alpha",
  projectKind: "git",
  iconWorkingDir: "/code/alpha",
  hosts: [
    {
      serverId: "host",
      projectId: "p-1",
      iconWorkingDir: "/code/alpha",
      worktreeSupport: "supported",
    },
  ],
  workspaces: [],
};

const toastApi = { show: vi.fn(), copied: vi.fn(), error: vi.fn() };

function renderProject(onWorkspacePress = vi.fn(), entry: SidebarProjectEntry = project) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastApiProvider api={toastApi}>
        <SidebarWorkspaceList
          workspaceGroups={[]}
          projectIconTargets={[]}
          pinnedGroups={{ pinnedChats: [], unpinnedProjects: [entry] }}
          projects={[entry]}
          hasProjectsBeforeFilter
          hasActiveProjectFilter={false}
          workspaceEntriesByKey={new Map()}
          collapsedProjectKeys={new Set()}
          onToggleProjectCollapsed={() => {}}
          shortcutIndexByWorkspaceKey={new Map()}
          groupMode="project"
          onWorkspacePress={onWorkspacePress}
        />
      </ToastApiProvider>
    </QueryClientProvider>,
  );
  return { onWorkspacePress };
}

function menuItem(action: string): HTMLElement {
  return screen.getByTestId(`sidebar-project-menu-${action}-${KEY}`);
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  h.electron = false;
  h.confirm.mockResolvedValue(true);
  h.readiness.mockReturnValue({ kind: "ready", targets: [{ serverId: "host", projectId: "p-1" }] });
  h.remove.mockResolvedValue({ kind: "removed", serverIds: ["host"] });
  useSidebarProjectPinStore.setState({ pinnedProjectKeys: [] });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("sidebar project row menu", () => {
  it("pins and unpins the project", () => {
    renderProject();
    expect(screen.queryByTestId(`sidebar-project-pin-indicator-${KEY}`)).toBeNull();
    fireEvent.click(menuItem("pin"));
    expect(useSidebarProjectPinStore.getState().pinnedProjectKeys).toEqual([KEY]);
    expect(screen.getByTestId(`sidebar-project-pin-indicator-${KEY}`)).toBeTruthy();

    fireEvent.click(menuItem("pin"));
    expect(useSidebarProjectPinStore.getState().pinnedProjectKeys).toEqual([]);
  });

  it("opens the settings of the project on its first host", () => {
    renderProject();
    fireEvent.click(menuItem("open-settings"));
    expect(h.navigate).toHaveBeenCalledTimes(1);
    const route = String(h.navigate.mock.calls[0]?.[0]);
    expect(route).toContain("host");
    expect(route).toContain("p-1");
  });

  it("opens the share sheet for the project", () => {
    renderProject();
    expect(screen.queryByTestId("share-sheet")).toBeNull();
    fireEvent.click(menuItem("share"));
    expect(screen.getByTestId("share-sheet").textContent).toBe("project:p-1:Alpha");

    fireEvent.click(screen.getByTestId("share-sheet-close"));
    expect(screen.queryByTestId("share-sheet")).toBeNull();
  });

  it("starts a new workspace from the project header's add button", () => {
    const { onWorkspacePress } = renderProject();
    const add = screen.getByTestId(`sidebar-project-new-worktree-${KEY}`);
    // The button only takes presses once the pointer is over the row.
    const hover = new Event("pointerover", { bubbles: true });
    Object.defineProperty(hover, "pointerType", { value: "mouse" });
    act(() => {
      fireEvent(add, hover);
    });

    fireEvent.click(add);

    expect(onWorkspacePress).toHaveBeenCalledTimes(1);
    expect(decodeURIComponent(String(h.navigate.mock.calls[0]?.[0]))).toContain("/code/alpha");
  });

  it("offers a new window only in the desktop app and opens the project's folder there", async () => {
    renderProject();
    expect(screen.queryByTestId(`sidebar-project-menu-open-new-window-${KEY}`)).toBeNull();
    cleanup();

    h.electron = true;
    renderProject();
    fireEvent.click(menuItem("open-new-window"));
    expect(h.openNew).toHaveBeenCalledWith({ pendingOpenProjectPath: "/code/alpha" });

    h.openNew.mockRejectedValueOnce(new Error("no window"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    fireEvent.click(menuItem("open-new-window"));
    await waitFor(() => expect(toastApi.error).toHaveBeenCalledTimes(1));
    warn.mockRestore();
  });

  it("starts a new workspace from an empty project's placeholder row", () => {
    const { onWorkspacePress } = renderProject();
    fireEvent.click(screen.getByTestId(`sidebar-project-new-workspace-row-${KEY}`));
    expect(onWorkspacePress).toHaveBeenCalledTimes(1);
    const route = String(h.navigate.mock.calls[0]?.[0]);
    expect(route).toContain("host");
    expect(decodeURIComponent(route)).toContain("/code/alpha");
  });
});

describe("the group of super workspaces", () => {
  it("offers a new workspace but none of a project's actions", () => {
    // Pinned before the group stopped being a project; nothing could unpin it now.
    useSidebarProjectPinStore.setState({ pinnedProjectKeys: [KEY] });
    h.electron = true;
    renderProject();
    const row = () => screen.getByTestId(`sidebar-project-row-${KEY}`);
    expect(row().dataset.contextMenu).toBe("true");
    expect(menuItem("remove")).toBeTruthy();
    cleanup();

    const { onWorkspacePress } = renderProject(undefined, {
      ...project,
      projectKey: SUPER_WORKSPACE_PROJECT_KEY,
    });
    expect(row().dataset.contextMenu).toBe("false");
    expect(screen.queryAllByTestId(/^sidebar-project-menu-/)).toEqual([]);
    expect(screen.queryByTestId(`sidebar-project-pin-indicator-${KEY}`)).toBeNull();

    const add = screen.getByTestId(`sidebar-project-new-worktree-${KEY}`);
    const hover = new Event("pointerover", { bubbles: true });
    Object.defineProperty(hover, "pointerType", { value: "mouse" });
    act(() => {
      fireEvent(add, hover);
    });
    fireEvent.click(add);
    expect(onWorkspacePress).toHaveBeenCalledTimes(1);
    expect(String(h.navigate.mock.calls[0]?.[0])).toContain("p-1");
  });
});

describe("removing a project from the sidebar", () => {
  it("removes it from its hosts after confirmation and shows progress meanwhile", async () => {
    let finish: (outcome: { kind: string; serverIds: string[] }) => void = () => {};
    h.remove.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    renderProject();
    fireEvent.click(menuItem("remove"));

    await waitFor(() => expect(h.remove).toHaveBeenCalledTimes(1));
    expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ destructive: true }));
    expect(h.readiness).toHaveBeenCalledWith({ hosts: project.hosts });
    expect(h.remove.mock.calls[0]?.[0].targets).toEqual([{ serverId: "host", projectId: "p-1" }]);
    // The removal reaches each host through the runtime's client, which is absent here.
    expect(h.remove.mock.calls[0]?.[0].getClient("host")).toBeNull();
    expect(menuItem("remove").getAttribute("data-status")).toBe("pending");

    // A second request while one is running is ignored.
    fireEvent.click(menuItem("remove"));
    expect(h.confirm).toHaveBeenCalledTimes(1);

    await act(async () => finish({ kind: "removed", serverIds: ["host"] }));
    await waitFor(() => expect(menuItem("remove").getAttribute("data-status")).toBe("idle"));
    expect(toastApi.error).not.toHaveBeenCalled();
  });

  it("does nothing when the confirmation is declined", async () => {
    h.confirm.mockResolvedValue(false);
    renderProject();
    fireEvent.click(menuItem("remove"));
    await waitFor(() => expect(h.confirm).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(h.readiness).not.toHaveBeenCalled();
    expect(h.remove).not.toHaveBeenCalled();
  });

  it("asks for a host update instead of removing from a host that cannot remove projects", async () => {
    h.readiness.mockReturnValue({ kind: "needs_host_update", serverIds: ["host"] });
    renderProject();
    fireEvent.click(menuItem("remove"));
    await waitFor(() => expect(toastApi.error).toHaveBeenCalledTimes(1));
    expect(h.remove).not.toHaveBeenCalled();
    await waitFor(() => expect(menuItem("remove").getAttribute("data-status")).toBe("idle"));
  });

  it.each([
    [
      "a disconnected host",
      () => h.remove.mockResolvedValue({ kind: "host_disconnected", serverIds: ["host"] }),
      null,
    ],
    [
      "a failed removal",
      () => h.remove.mockResolvedValue({ kind: "failed", serverIds: ["host"] }),
      null,
    ],
    [
      "an unexpected error",
      () => h.remove.mockRejectedValue(new Error("daemon exploded")),
      "daemon exploded",
    ],
  ])("reports %s and lets the user try again", async (_label, arrange, message) => {
    arrange();
    renderProject();
    fireEvent.click(menuItem("remove"));
    await waitFor(() => expect(toastApi.error).toHaveBeenCalledTimes(1));
    if (message) expect(toastApi.error).toHaveBeenCalledWith(message);
    await waitFor(() => expect(menuItem("remove").getAttribute("data-status")).toBe("idle"));
  });
});
