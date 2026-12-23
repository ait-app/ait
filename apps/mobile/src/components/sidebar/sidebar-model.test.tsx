// @vitest-environment jsdom
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  SidebarProjectEntry,
  SidebarWorkspaceEntry,
} from "@/hooks/use-sidebar-workspaces-list";
import { useSidebarViewStore } from "@/stores/sidebar-view-store";
import { SidebarModelProvider, useSidebarModel } from "./sidebar-model";

const source = vi.hoisted(() => ({
  projects: [] as SidebarProjectEntry[],
  entries: new Map<string, SidebarWorkspaceEntry>(),
  hosts: [] as { serverId: string }[],
  labelHosts: [] as {
    serverId: string;
    status: string;
    error: string | null;
    labels: { name: string }[];
  }[],
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));
// The list and entry hooks read live host sessions; here they answer with fixed projects.
vi.mock("@/hooks/use-sidebar-workspaces-list", () => ({
  useSidebarWorkspacesList: () => ({
    workspacePlacements: [],
    projects: source.projects,
    projectNamesByViewKey: new Map(),
    isLoading: false,
    isInitialLoad: false,
    refreshAll: async () => {},
  }),
}));
vi.mock("@/hooks/use-sidebar-workspace-entries", () => ({
  useSidebarWorkspaceEntries: () => source.entries,
}));
vi.mock("@/runtime/host-runtime", () => ({ useHosts: () => source.hosts }));
vi.mock("@/workspace-labels", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/workspace-labels")>()),
  useWorkspaceLabelProjection: () => ({ hosts: source.labelHosts }),
}));

function workspace(key: string, projectViewKey: string, labels: string[] = []) {
  return {
    workspaceKey: key,
    serverId: "host",
    workspaceId: key,
    projectViewKey,
    projectName: projectViewKey,
    projectKind: "git",
    workspaceKind: "worktree",
    name: key,
    workspaceDirectory: `/${key}`,
    workspaceDirectoryLabel: key,
    title: null,
    currentBranch: null,
    statusBucket: "done",
    statusEnteredAt: null,
    archivingAt: null,
    diffStat: null,
    prHint: null,
    archiveHasUncommittedChanges: null,
    archiveUnpushedCommitCount: null,
    scripts: [],
    hasRunningScripts: false,
    labels,
  } as SidebarWorkspaceEntry;
}

function project(viewKey: string, workspaces: SidebarWorkspaceEntry[]): SidebarProjectEntry {
  return {
    viewKey,
    projectName: viewKey,
    projectKind: "git",
    iconWorkingDir: `/${viewKey}`,
    hosts: [],
    workspaces,
  } as unknown as SidebarProjectEntry;
}

let model: ReturnType<typeof useSidebarModel> | null = null;

function Probe() {
  model = useSidebarModel();
  return null;
}

function renderModel() {
  render(
    <SidebarModelProvider>
      <Probe />
    </SidebarModelProvider>,
  );
  if (!model) throw new Error("The sidebar model never rendered");
  return model;
}

const alpha = [workspace("a-1", "alpha", ["bug"]), workspace("a-2", "alpha")];
const beta = [workspace("b-1", "beta")];

beforeEach(() => {
  vi.stubGlobal("React", React);
  model = null;
  source.projects = [project("alpha", alpha), project("beta", beta)];
  source.entries = new Map([...alpha, ...beta].map((entry) => [entry.workspaceKey, entry]));
  source.hosts = [{ serverId: "host" }];
  source.labelHosts = [];
  useSidebarViewStore.setState({
    groupMode: "project",
    projectFilters: [],
    labelFilter: { labels: [] },
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SidebarModelProvider", () => {
  it("passes every project through when nothing is filtered", () => {
    const sidebar = renderModel();

    expect(sidebar.projects.map((entry) => entry.viewKey)).toEqual(["alpha", "beta"]);
    expect(sidebar.allProjects).toHaveLength(2);
    expect(sidebar.hasProjectsBeforeFilter).toBe(true);
  });

  it("keeps only the projects the project filter names", () => {
    useSidebarViewStore.setState({ projectFilters: ["beta"] });

    const sidebar = renderModel();

    expect(sidebar.projects.map((entry) => entry.viewKey)).toEqual(["beta"]);
    expect(sidebar.allProjects).toHaveLength(2);
    expect(sidebar.resolvedProjectFilters).toEqual(["beta"]);
  });

  it("narrows projects to labelled workspaces, dropping projects left empty", () => {
    useSidebarViewStore.setState({ labelFilter: { labels: ["bug"] } });

    const sidebar = renderModel();

    expect(sidebar.projects.map((entry) => entry.viewKey)).toEqual(["alpha"]);
    expect(sidebar.projects[0]?.workspaces.map((entry) => entry.workspaceKey)).toEqual(["a-1"]);
    expect([...sidebar.workspaceEntriesByKey.keys()]).toEqual(["a-1"]);
  });

  it("drops labels the hosts no longer define once their catalogs are known", () => {
    useSidebarViewStore.setState({ labelFilter: { labels: ["bug", "gone"] } });
    source.labelHosts = [
      { serverId: "host", status: "online", error: null, labels: [{ name: "bug" }] },
    ];

    renderModel();

    expect(useSidebarViewStore.getState().labelFilter.labels).toEqual(["bug"]);
  });

  it("keeps the label filter while any host's catalog is still unknown", () => {
    useSidebarViewStore.setState({ labelFilter: { labels: ["gone"] } });
    source.labelHosts = [{ serverId: "host", status: "connecting", error: null, labels: [] }];

    renderModel();

    expect(useSidebarViewStore.getState().labelFilter.labels).toEqual(["gone"]);
  });

  it("keeps a label only a slow or offline host may define until that host has answered", () => {
    useSidebarViewStore.setState({ labelFilter: { labels: ["bug", "elsewhere"] } });
    source.hosts = [{ serverId: "host" }, { serverId: "slow" }, { serverId: "away" }];
    const loaded = { serverId: "host", status: "online", error: null, labels: [{ name: "bug" }] };
    const away = { serverId: "away", status: "offline", error: null, labels: [] };
    source.labelHosts = [loaded, away];

    const first = render(
      <SidebarModelProvider>
        <Probe />
      </SidebarModelProvider>,
    );
    expect(useSidebarViewStore.getState().labelFilter.labels).toEqual(["bug", "elsewhere"]);

    const slow = { serverId: "slow", status: "online", error: null, labels: [] };
    source.labelHosts = [loaded, slow, away];
    first.rerender(
      <SidebarModelProvider>
        <Probe />
      </SidebarModelProvider>,
    );
    expect(useSidebarViewStore.getState().labelFilter.labels).toEqual(["bug", "elsewhere"]);

    source.labelHosts = [loaded, slow, { ...away, status: "online" }];
    first.rerender(
      <SidebarModelProvider>
        <Probe />
      </SidebarModelProvider>,
    );
    expect(useSidebarViewStore.getState().labelFilter.labels).toEqual(["bug"]);
  });
});

describe("useSidebarModel", () => {
  it("insists on its provider", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    expect(() => render(<Probe />)).toThrow("SidebarModelProvider is required");
  });
});
