// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import type { BuiltinSidebarNavId, SidebarNavItem } from "@/sidebar-nav/model";
import { useHubServices } from "@/runtime/hub-service-store";
import { useKeyboardShortcutsStore } from "@/stores/keyboard-shortcuts-store";
import { SidebarNavRows } from "./sidebar-nav-rows";

const state = vi.hoisted(() => ({
  items: [] as { kind: "builtin"; key: string; id: string; visible: boolean }[],
  hasAnyShares: false,
  push: vi.fn(),
  activeWorkspace: null as null | {
    serverId: string;
    workspaceId: string;
    projectKind: string;
    projectRootPath: string;
    projectId: string;
  },
  workspaceMultiplicity: false,
}));

vi.mock("@/sidebar-nav/use-sidebar-nav-items", () => ({
  useSidebarNavItems: () => ({ items: state.items as SidebarNavItem[] }),
}));
vi.mock("@/sharing/share-lists", () => ({ useHasAnyShares: () => state.hasAnyShares }));
vi.mock("expo-router", () => ({ router: { push: state.push }, usePathname: () => "/" }));
vi.mock("@/usage/sidebar-item", () => ({
  useIsUsageSettingsActive: () => false,
  useOpenUsageSettings: () => () => {},
}));
vi.mock("@/hooks/use-shortcut-keys", () => ({ useShortcutKeys: () => null }));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  useActiveWorkspaceSelection: () =>
    state.activeWorkspace
      ? { serverId: state.activeWorkspace.serverId, workspaceId: state.activeWorkspace.workspaceId }
      : null,
}));
vi.mock("@/stores/session-store-hooks", () => ({ useWorkspace: () => state.activeWorkspace }));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: () => state.workspaceMultiplicity,
}));
vi.mock("@/task-board/sidebar-task-counts", () => ({ SidebarTaskCounts: () => null }));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));

const initialHubServices = useHubServices.getState();
type HubSnapshot = NonNullable<ReturnType<typeof useHubServices.getState>["snapshot"]>;

function show(...entries: [BuiltinSidebarNavId, boolean][]) {
  state.items = entries.map(([id, visible]) => ({ kind: "builtin", key: id, id, visible }));
}

beforeEach(async () => {
  state.hasAnyShares = false;
  state.activeWorkspace = null;
  state.workspaceMultiplicity = false;
  await i18n.changeLanguage("en");
});
afterEach(() => {
  cleanup();
  state.push.mockClear();
  useKeyboardShortcutsStore.getState().setCommandCenterOpen(false);
  useHubServices.setState(initialHubServices, true);
});

describe("SidebarNavRows", () => {
  it("leaves the Shared row out while both share lists are empty", () => {
    show(["history", true], ["shared", true]);
    const view = render(<SidebarNavRows />);

    expect(view.getByTestId("sidebar-sessions")).toBeTruthy();
    expect(view.queryByTestId("sidebar-shared-with-me")).toBeNull();
  });

  it("shows the Shared row once either share list has an entry", () => {
    show(["history", true], ["shared", true]);
    state.hasAnyShares = true;
    const view = render(<SidebarNavRows />);

    expect(view.getByTestId("sidebar-shared-with-me")).toBeTruthy();
  });

  it("keeps the Shared row hidden when the user turned it off", () => {
    show(["history", true], ["shared", false]);
    state.hasAnyShares = true;
    const view = render(<SidebarNavRows />);

    expect(view.queryByTestId("sidebar-shared-with-me")).toBeNull();
  });

  it("renders no group when the Shared row was the only one and has nothing to show", () => {
    show(["history", false], ["shared", true]);
    const view = render(<SidebarNavRows />);

    expect(view.container.childElementCount).toBe(0);
  });

  it("keeps New workspace where the user put it, set apart from the rows around it", () => {
    show(["history", true], ["new-workspace", true], ["search", true]);
    const view = render(<SidebarNavRows />);

    const group = view.container.firstElementChild as HTMLElement;
    const order = Array.from(group.children, (child) =>
      child.querySelector("[data-testid]")?.getAttribute("data-testid"),
    );
    expect(order).toEqual(["sidebar-sessions", "sidebar-global-new-workspace", "sidebar-search"]);
    const spacer = group.children[1] as HTMLElement;
    expect(spacer.style.marginTop).not.toBe("");
    expect(spacer.style.marginBottom).not.toBe("");
  });

  it("adds no space against the group's edge when New workspace comes first", () => {
    show(["new-workspace", true], ["history", true]);
    const view = render(<SidebarNavRows />);

    const spacer = (view.container.firstElementChild as HTMLElement).children[0] as HTMLElement;
    expect(spacer.style.marginTop).toBe("");
    expect(spacer.style.marginBottom).not.toBe("");
  });
});

describe("sidebar navigation rows", () => {
  it.each([
    ["history", "sidebar-sessions", "/sessions"],
    ["tasks", "sidebar-tasks", "/tasks"],
    ["schedules", "sidebar-schedules", "/schedules"],
    ["bots", "sidebar-bots", "/bots"],
    ["new-workspace", "sidebar-global-new-workspace", "/new"],
  ] as const)(
    "opens the %s screen, after letting the sidebar close itself",
    (id, testID, route) => {
      show([id, true]);
      const order: string[] = [];
      state.push.mockImplementation(() => order.push("navigate"));
      const view = render(<SidebarNavRows onBeforeNavigate={() => order.push("before")} />);

      fireEvent.click(view.getByTestId(testID));
      expect(order).toEqual(["before", "navigate"]);
      expect(String(state.push.mock.calls[0][0])).toContain(route);
    },
  );

  function newWorkspaceTarget(): URLSearchParams {
    show(["new-workspace", true]);
    const view = render(<SidebarNavRows />);
    fireEvent.click(view.getByTestId("sidebar-global-new-workspace"));
    const [path, query = ""] = String(state.push.mock.calls.at(-1)?.[0]).split("?");
    expect(path).toBe("/new");
    return new URLSearchParams(query);
  }
  const gitWorkspace = {
    serverId: "host",
    workspaceId: "ws",
    projectKind: "git",
    projectRootPath: "/repo",
    projectId: "project-1",
  };

  it("starts a new workspace from the active workspace's project when it can branch from it", () => {
    state.activeWorkspace = gitWorkspace;
    const target = newWorkspaceTarget();
    expect(target.get("serverId")).toBe("host");
    expect(Array.from(target.values())).toEqual(expect.arrayContaining(["/repo", "project-1"]));
  });

  it("keeps only the host when the active project cannot hold a second workspace", () => {
    state.activeWorkspace = { ...gitWorkspace, projectKind: "directory" };
    const target = newWorkspaceTarget();
    expect(Array.from(target.values())).toEqual(["host"]);
    cleanup();

    // A host that allows several workspaces per project lifts that limit.
    state.workspaceMultiplicity = true;
    expect(Array.from(newWorkspaceTarget().values())).toEqual(
      expect.arrayContaining(["host", "/repo", "project-1"]),
    );
  });

  it("opens the command center from Search instead of navigating", () => {
    show(["search", true]);
    const onBeforeNavigate = vi.fn();
    const view = render(<SidebarNavRows onBeforeNavigate={onBeforeNavigate} />);
    expect(useKeyboardShortcutsStore.getState().commandCenterOpen).toBe(false);

    fireEvent.click(view.getByTestId("sidebar-search"));
    expect(onBeforeNavigate).toHaveBeenCalledTimes(1);
    expect(useKeyboardShortcutsStore.getState().commandCenterOpen).toBe(true);
    expect(state.push).not.toHaveBeenCalled();
  });

  it("counts the hosts shared with you, not the individual shares", () => {
    show(["shared", true]);
    state.hasAnyShares = true;
    useHubServices.setState({
      snapshot: {
        shares: [{ hostId: "a" }, { hostId: "a" }, { hostId: "b" }],
      } as unknown as HubSnapshot,
    });
    const view = render(<SidebarNavRows />);
    const row = view.getByTestId("sidebar-shared-with-me");
    expect(row.textContent).toMatch(/2$/);

    fireEvent.click(row);
    expect(state.push).toHaveBeenCalledWith("/shared");
  });

  it("shows no count on Shared while only your own outgoing shares exist", () => {
    show(["shared", true]);
    state.hasAnyShares = true;
    const view = render(<SidebarNavRows />);
    expect(view.getByTestId("sidebar-shared-with-me").textContent).not.toMatch(/\d/);
  });
});
