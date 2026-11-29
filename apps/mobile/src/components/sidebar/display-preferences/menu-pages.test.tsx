// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { SidebarDisplayPreferencesMenuHost, SidebarDisplayPreferencesTrigger } from "./menu";

const sidebar = vi.hoisted(() => {
  const actions = {
    setGrouping: vi.fn(),
    setTitleSource: vi.fn(),
    toggleRowItem: vi.fn(),
    setChecksDisplay: vi.fn(),
    toggleTrailing: vi.fn(),
    toggleHostFilter: vi.fn(),
    clearHostFilters: vi.fn(),
    toggleProjectFilter: vi.fn(),
    clearProjectFilters: vi.fn(),
    toggleLabelFilter: vi.fn(),
    clearLabelFilter: vi.fn(),
  };
  return {
    actions,
    preferences: {} as Record<string, unknown>,
    hosts: [] as { serverId: string; label?: string; memberServerIds: string[] }[],
    projects: [] as { viewKey: string; projectName: string }[],
    resolvedProjectFilters: [] as string[],
    labels: [] as { name: string; color: string }[],
  };
});

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));
// The shared icon stub does not carry the marks this menu's option rows use.
vi.mock("lucide-react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("lucide-react-native")>();
  const Icon = () => null;
  return {
    ...actual,
    Captions: Icon,
    CircleDashed: Icon,
    Clock: Icon,
    Diff: Icon,
    Tag: Icon,
    Type: Icon,
  };
});
vi.mock("./model", () => ({
  useSidebarDisplayPreferences: () => ({ ...sidebar.preferences, ...sidebar.actions }),
}));
vi.mock("@/runtime/host-runtime", () => ({ useHosts: () => sidebar.hosts }));
vi.mock("@/hosts/host-groups", () => ({ groupHosts: <T,>(hosts: T[]) => hosts }));
vi.mock("@/components/sidebar/sidebar-model", () => ({
  useSidebarModel: () => ({
    allProjects: sidebar.projects,
    resolvedProjectFilters: sidebar.resolvedProjectFilters,
  }),
}));
vi.mock("@/workspace-labels", () => ({
  useWorkspaceLabelProjection: () => ({ labels: sidebar.labels }),
}));
vi.mock("@/workspace-labels/manager-modal", () => ({
  WorkspaceLabelManagerModal: ({ visible }: { visible: boolean }) =>
    visible ? <div data-testid="label-manager" /> : null,
}));
vi.mock("@/components/host-status-dot", () => ({ HostStatusDot: () => null }));
vi.mock("@/projects/icons", () => ({ useProjectIcons: () => new Map<string, string>() }));
vi.mock("@/utils/sidebar-project-row-model", () => ({
  resolveSidebarProjectIconTargets: () => [],
}));

beforeEach(async () => {
  await i18n.changeLanguage("en");
  sidebar.preferences = {
    grouping: "project",
    titleSource: "title",
    rowItems: {
      branch: true,
      project: false,
      host: false,
      changeRequest: false,
      services: false,
      labels: false,
    },
    checksDisplay: "icon",
    trailing: "diff",
    hostFilters: [],
    projectFilters: [],
    labelFilter: { labels: [] },
  };
  sidebar.hosts = [];
  sidebar.projects = [];
  sidebar.resolvedProjectFilters = [];
  sidebar.labels = [];
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function openMenu() {
  render(
    <SidebarDisplayPreferencesMenuHost>
      <SidebarDisplayPreferencesTrigger triggerId="row" />
    </SidebarDisplayPreferencesMenuHost>,
  );
  fireEvent.click(screen.getByTestId("sidebar-display-preferences-menu-row"));
  await screen.findByTestId("sidebar-display-preferences-content");
}

async function openPage(triggerTestID: string, firstRowTestID: string) {
  fireEvent.click(screen.getByTestId(triggerTestID));
  return screen.findByTestId(firstRowTestID);
}

function checked(testID: string): string | null {
  return screen.getByTestId(testID).getAttribute("aria-checked");
}

describe("sidebar display menu pages", () => {
  it("shows each decision's current value on the root and hides filters with nothing to choose", async () => {
    await openMenu();
    expect(screen.getByTestId("sidebar-display-grouping").textContent).toBe("GroupingProject");
    expect(screen.getByTestId("sidebar-display-title-source").textContent).toBe("TitleTitle");
    expect(screen.queryByTestId("sidebar-display-host-filter")).toBeNull();
    expect(screen.queryByTestId("sidebar-display-project-filter")).toBeNull();
    expect(screen.queryByTestId("sidebar-display-label-filter")).toBeNull();
  });

  it("groups by the chosen mode", async () => {
    await openMenu();
    await openPage("sidebar-display-grouping", "sidebar-grouping-status");
    expect(checked("sidebar-grouping-project")).toBe("true");
    expect(checked("sidebar-grouping-status")).toBe("false");
    fireEvent.click(screen.getByTestId("sidebar-grouping-status"));
    expect(sidebar.actions.setGrouping).toHaveBeenCalledWith("status");
  });

  it("titles rows by the chosen source", async () => {
    await openMenu();
    await openPage("sidebar-display-title-source", "sidebar-workspace-title-source-branch");
    expect(checked("sidebar-workspace-title-source-title")).toBe("true");
    fireEvent.click(screen.getByTestId("sidebar-workspace-title-source-branch"));
    expect(sidebar.actions.setTitleSource).toHaveBeenCalledWith("branch");
  });

  it("toggles what a row shows and what sits beside its title", async () => {
    await openMenu();
    await openPage("sidebar-display-show", "sidebar-row-item-branch");
    expect(checked("sidebar-row-item-branch")).toBe("true");
    expect(checked("sidebar-row-item-host")).toBe("false");
    fireEvent.click(screen.getByTestId("sidebar-row-item-host"));
    expect(sidebar.actions.toggleRowItem).toHaveBeenCalledWith("host");

    expect(checked("sidebar-workspace-trailing-diff")).toBe("true");
    expect(checked("sidebar-workspace-trailing-timestamp")).toBe("false");
    fireEvent.click(screen.getByTestId("sidebar-workspace-trailing-timestamp"));
    expect(sidebar.actions.toggleTrailing).toHaveBeenCalledWith("timestamp");
    // Toggling keeps the page open so several can be changed in one visit.
    expect(screen.getByTestId("sidebar-row-item-branch")).toBeTruthy();
  });

  it("chooses how checks are drawn from the page behind Show", async () => {
    await openMenu();
    await openPage("sidebar-display-show", "sidebar-display-checks");
    await openPage("sidebar-display-checks", "sidebar-checks-display-none");
    expect(checked("sidebar-checks-display-icon")).toBe("true");
    fireEvent.click(screen.getByTestId("sidebar-checks-display-none"));
    expect(sidebar.actions.setChecksDisplay).toHaveBeenCalledWith("none");
  });

  it("filters by host, toggling every member of a grouped host together", async () => {
    sidebar.hosts = [
      { serverId: "laptop", label: " Laptop ", memberServerIds: ["laptop", "laptop-relay"] },
      { serverId: "server", memberServerIds: ["server"] },
    ];
    sidebar.preferences.hostFilters = ["server"];
    await openMenu();
    await openPage("sidebar-display-host-filter", "sidebar-host-filter-all");

    expect(checked("sidebar-host-filter-all")).toBe("false");
    expect(checked("sidebar-host-filter-server")).toBe("true");
    expect(screen.getByTestId("sidebar-host-filter-laptop").textContent).toBe("Laptop");
    // A host with no label falls back to its id.
    expect(screen.getByTestId("sidebar-host-filter-server").textContent).toBe("server");
    expect(screen.getByTestId("sidebar-host-filter-status-laptop")).toBeTruthy();

    fireEvent.click(screen.getByTestId("sidebar-host-filter-laptop"));
    expect(sidebar.actions.toggleHostFilter.mock.calls).toEqual([["laptop"], ["laptop-relay"]]);

    fireEvent.click(screen.getByTestId("sidebar-host-filter-all"));
    expect(sidebar.actions.clearHostFilters).toHaveBeenCalledTimes(1);
  });

  it("brings a half-selected host group back to one state", async () => {
    sidebar.hosts = [
      { serverId: "laptop", label: "Laptop", memberServerIds: ["laptop", "laptop-relay"] },
      { serverId: "server", label: "Server", memberServerIds: ["server"] },
    ];
    sidebar.preferences.hostFilters = ["laptop"];
    await openMenu();
    await openPage("sidebar-display-host-filter", "sidebar-host-filter-all");
    expect(checked("sidebar-host-filter-laptop")).toBe("true");
    // Deselecting the group only has to turn off the member that is on.
    fireEvent.click(screen.getByTestId("sidebar-host-filter-laptop"));
    expect(sidebar.actions.toggleHostFilter.mock.calls).toEqual([["laptop"]]);
  });

  it("filters by project, reading the filters that are actually in effect", async () => {
    sidebar.projects = [
      { viewKey: "ait", projectName: "ait" },
      { viewKey: "docs", projectName: "docs" },
    ];
    sidebar.resolvedProjectFilters = ["docs"];
    await openMenu();
    expect(screen.queryByTestId("sidebar-display-host-filter")).toBeNull();
    await openPage("sidebar-display-project-filter", "sidebar-project-filter-all");

    expect(checked("sidebar-project-filter-all")).toBe("false");
    expect(checked("sidebar-project-filter-docs")).toBe("true");
    expect(checked("sidebar-project-filter-ait")).toBe("false");
    fireEvent.click(screen.getByTestId("sidebar-project-filter-ait"));
    expect(sidebar.actions.toggleProjectFilter).toHaveBeenCalledWith("ait");
    fireEvent.click(screen.getByTestId("sidebar-project-filter-all"));
    expect(sidebar.actions.clearProjectFilters).toHaveBeenCalledTimes(1);
  });

  it("filters by label, including workspaces with none, and offers Clear only when filtering", async () => {
    sidebar.labels = [
      { name: "urgent", color: "red" },
      { name: "Later", color: "blue" },
    ];
    await openMenu();
    await openPage("sidebar-display-label-filter", "sidebar-label-filter-option-urgent");
    expect(checked("sidebar-label-filter-option-urgent")).toBe("false");
    expect(screen.getByTestId("sidebar-label-filter-option-unlabelled").textContent).toBe(
      "Unlabelled",
    );
    expect(screen.queryByTestId("sidebar-label-filter-clear")).toBeNull();

    fireEvent.click(screen.getByTestId("sidebar-label-filter-option-urgent"));
    expect(sidebar.actions.toggleLabelFilter).toHaveBeenLastCalledWith("urgent");
    fireEvent.click(screen.getByTestId("sidebar-label-filter-option-unlabelled"));
    expect(sidebar.actions.toggleLabelFilter).toHaveBeenLastCalledWith("");
  });

  it("keeps the label page reachable while a filter is active even if no label is known", async () => {
    // A host going offline takes its labels out of the catalog but leaves the filter in force.
    sidebar.preferences.labelFilter = { labels: ["urgent", ""] };
    await openMenu();
    await openPage("sidebar-display-label-filter", "sidebar-label-filter-option-unlabelled");
    expect(checked("sidebar-label-filter-option-unlabelled")).toBe("true");
    fireEvent.click(screen.getByTestId("sidebar-label-filter-clear"));
    expect(sidebar.actions.clearLabelFilter).toHaveBeenCalledTimes(1);
  });

  it("opens the label manager from the label page", async () => {
    sidebar.labels = [{ name: "urgent", color: "red" }];
    await openMenu();
    await openPage("sidebar-display-label-filter", "sidebar-label-manage");
    expect(screen.queryByTestId("label-manager")).toBeNull();
    fireEvent.click(screen.getByTestId("sidebar-label-manage"));
    expect(await screen.findByTestId("label-manager")).toBeTruthy();
  });
});
