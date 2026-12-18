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
  openAddProject: vi.fn(),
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
vi.mock("@/hooks/use-open-add-project", () => ({ useOpenAddProject: () => state.openAddProject }));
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
  await i18n.changeLanguage("en");
});
afterEach(() => {
  cleanup();
  state.push.mockClear();
  state.openAddProject.mockClear();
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

  it("keeps New project where the user put it, set apart from the rows around it", () => {
    show(["history", true], ["new-project", true], ["search", true]);
    const view = render(<SidebarNavRows />);

    const group = view.container.firstElementChild as HTMLElement;
    const order = Array.from(group.children, (child) =>
      child.querySelector("[data-testid]")?.getAttribute("data-testid"),
    );
    expect(order).toEqual(["sidebar-sessions", "sidebar-global-new-project", "sidebar-search"]);
    const spacer = group.children[1] as HTMLElement;
    expect(spacer.style.marginTop).not.toBe("");
    expect(spacer.style.marginBottom).not.toBe("");
  });

  it("adds no space against the group's edge when New project comes first", () => {
    show(["new-project", true], ["history", true]);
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

  it("opens the add-project flow from New project, after letting the sidebar close itself", () => {
    show(["new-project", true]);
    const order: string[] = [];
    state.openAddProject.mockImplementation(() => order.push("open"));
    const view = render(<SidebarNavRows onBeforeNavigate={() => order.push("before")} />);

    fireEvent.click(view.getByTestId("sidebar-global-new-project"));
    expect(order).toEqual(["before", "open"]);
    expect(view.getByTestId("sidebar-global-new-project").textContent).toContain("New project");
    expect(state.push).not.toHaveBeenCalled();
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
