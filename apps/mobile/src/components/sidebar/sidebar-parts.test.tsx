// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import { i18n } from "@/i18n/i18next";
import { useSidebarViewStore } from "@/stores/sidebar-view-store";
import { SidebarFilterEmptyState, SidebarProjectEmptyState } from "./empty-states";
import { SidebarSeparator } from "./sidebar-separator";
import { useSidebarHostPicker } from "./use-sidebar-host-picker";
import {
  hasSidebarWorkspaceTrailing,
  SidebarWorkspaceTrailingContent,
  useSidebarWorkspaceTrailing,
} from "./workspace-trailing";

const app = vi.hoisted(() => ({
  savedHosts: [] as { serverId: string }[],
  availableHosts: [] as { serverId: string }[],
  trailing: "diff" as string,
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getHosts: () => app.savedHosts,
    getAvailableHosts: () => app.availableHosts,
  }),
}));
vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({ settings: { sidebarWorkspaceTrailing: app.trailing } }),
}));
vi.mock("@/hooks/use-compact-time-ago", () => ({
  useCompactTimeAgo: (date: Date) => `since ${date.toISOString()}`,
}));
// The shared icon stub does not carry Import.
vi.mock("lucide-react-native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lucide-react-native")>()),
  Import: () => null,
}));

const workspace = {
  diffStat: { additions: 12, deletions: 3 },
  statusEnteredAt: new Date("2026-11-01T10:00:00Z"),
} as SidebarWorkspaceEntry;
const bare = { diffStat: null, statusEnteredAt: null } as SidebarWorkspaceEntry;

beforeEach(async () => {
  await i18n.changeLanguage("en");
  app.savedHosts = [];
  app.availableHosts = [];
  app.trailing = "diff";
});
afterEach(cleanup);

describe("sidebar empty states", () => {
  it("clears every filter that could have emptied the list", () => {
    const store = useSidebarViewStore.getState();
    store.toggleLabelFilter("urgent");
    store.toggleProjectFilter("ait");
    expect(useSidebarViewStore.getState().labelFilter.labels).toEqual(["urgent"]);
    expect(useSidebarViewStore.getState().projectFilters).toEqual(["ait"]);

    render(<SidebarFilterEmptyState />);
    expect(screen.getByTestId("sidebar-filter-empty-state").textContent).toContain(
      "No workspaces match",
    );
    fireEvent.click(screen.getByText("Clear filters"));
    expect(useSidebarViewStore.getState().labelFilter.labels).toEqual([]);
    expect(useSidebarViewStore.getState().projectFilters).toEqual([]);
  });

  it("offers to add a project or import a session when there are no projects", () => {
    const onAddProject = vi.fn();
    const onImportSession = vi.fn();
    render(
      <SidebarProjectEmptyState onAddProject={onAddProject} onImportSession={onImportSession} />,
    );
    expect(screen.getByTestId("sidebar-project-empty-state")).toBeTruthy();

    fireEvent.click(screen.getByText("Add project"));
    expect(onAddProject).toHaveBeenCalledTimes(1);
    expect(onImportSession).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText(i18n.t("importSession.title")));
    expect(onImportSession).toHaveBeenCalledTimes(1);
  });
});

describe("SidebarSeparator", () => {
  it("draws a single hairline with no content", () => {
    const { container } = render(<SidebarSeparator />);
    const line = container.firstElementChild as HTMLElement;
    expect(container.childElementCount).toBe(1);
    expect(line.childElementCount).toBe(0);
    expect(getComputedStyle(line).borderBottomWidth).toBe("1px");
  });
});

describe("useSidebarHostPicker", () => {
  it("reads the available hosts when the picker opens and lets go of them when it closes", () => {
    const { result } = renderHook(() => useSidebarHostPicker(vi.fn()));
    expect(result.current.hosts).toBeNull();

    app.availableHosts = [{ serverId: "laptop" }];
    act(() => result.current.handleOpenChange(true));
    expect(result.current.hosts).toEqual([{ serverId: "laptop" }]);

    // The list is a snapshot: a host that appears while the picker is open does not reorder it.
    app.availableHosts = [{ serverId: "server" }, { serverId: "laptop" }];
    expect(result.current.hosts).toEqual([{ serverId: "laptop" }]);

    act(() => result.current.handleOpenChange(false));
    expect(result.current.hosts).toBeNull();
  });

  it("opens settings for a saved host and ignores one that has been removed", () => {
    const onOpenHostSettings = vi.fn();
    app.savedHosts = [{ serverId: "laptop" }];
    const { result } = renderHook(() => useSidebarHostPicker(onOpenHostSettings));

    result.current.openHostSettings("removed");
    expect(onOpenHostSettings).not.toHaveBeenCalled();
    result.current.openHostSettings("laptop");
    expect(onOpenHostSettings).toHaveBeenCalledWith("laptop");
  });
});

describe("workspace row trailing slot", () => {
  it("follows the display preference", () => {
    app.trailing = "timestamp";
    expect(renderHook(() => useSidebarWorkspaceTrailing()).result.current).toBe("timestamp");
  });

  it.each([
    ["diff", workspace, true, true],
    ["diff", workspace, false, false],
    ["diff", bare, true, false],
    ["timestamp", workspace, true, true],
    ["timestamp", workspace, false, true],
    ["timestamp", bare, true, false],
    ["none", workspace, true, false],
  ] as const)(
    "with %s chosen, knows whether there is anything to draw",
    (trailing, entry, selected, expected) => {
      expect(hasSidebarWorkspaceTrailing({ workspace: entry, trailing, selected })).toBe(expected);
    },
  );

  it("draws the diff stat", () => {
    const { container } = render(
      <SidebarWorkspaceTrailingContent workspace={workspace} trailing="diff" />,
    );
    expect(container.textContent).toContain("+12");
    expect(container.textContent).toContain("-3");
    expect(screen.queryByTestId("sidebar-workspace-timestamp")).toBeNull();
  });

  it("draws how long the workspace has been in its status", () => {
    render(<SidebarWorkspaceTrailingContent workspace={workspace} trailing="timestamp" />);
    expect(screen.getByTestId("sidebar-workspace-timestamp").textContent).toBe(
      "since 2026-11-01T10:00:00.000Z",
    );
  });

  it.each([
    ["none", workspace],
    ["diff", bare],
    ["timestamp", bare],
  ] as const)("draws nothing for %s without the data behind it", (trailing, entry) => {
    const { container } = render(
      <SidebarWorkspaceTrailingContent workspace={entry} trailing={trailing} />,
    );
    expect(container.childElementCount).toBe(0);
  });
});
