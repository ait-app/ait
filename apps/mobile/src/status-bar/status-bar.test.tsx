/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { router } from "expo-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostSnapshot } from "@ait/protocol/host-monitor";
import type { MonitorSelection } from "@/host-monitor/use-host-monitor";
import type { UsageReportEntry, UsageWindow } from "@/usage/types";
import { i18n } from "@/i18n/i18next";
import { DEFAULT_STATUS_BAR_ITEMS, type StatusBarItems, type StatusBarUsageMode } from "./items";
import { StatusBar } from "./status-bar";

interface FakeWorkspace {
  projectKind: "git" | "directory";
  workspaceDirectory: string;
  gitRuntime?: { currentBranch?: string; aheadOfOrigin?: number; behindOfOrigin?: number };
  diffStat: { additions: number; deletions: number } | null;
  githubRuntime?: { pullRequest: unknown };
  forge?: string;
}

const h = vi.hoisted(() => ({
  items: {} as StatusBarItems,
  usageMode: "auto" as StatusBarUsageMode,
  updateSettings: vi.fn(async (_update: unknown) => {}),
  monitor: null as Record<string, unknown> | null,
  connection: "online" as string,
  retryConnection: vi.fn(),
  selection: null as { serverId: string; workspaceId: string } | null,
  workspace: null as FakeWorkspace | null,
  sessions: {} as Record<string, unknown>,
  roots: [] as { bucket: string; agent: { title: string } }[],
  reports: new Map<string, UsageReportEntry[]>(),
  openChanges: vi.fn(),
  openPullRequest: vi.fn(),
}));

vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({
    settings: {
      statusBarItems: h.items,
      statusBarUsageMode: h.usageMode,
      usage: { displayAs: "used", pins: null, serverId: "remote" },
    },
    updateSettings: h.updateSettings,
  }),
  useSettings: (select: (settings: Record<string, unknown>) => unknown) =>
    select({ openInSidePane: { diffs: false }, pullRequestOpenLocation: "explorer" }),
}));
vi.mock("@/host-monitor/use-host-monitor", () => ({
  useHostMonitor: (_active: boolean, selection: MonitorSelection) => ({
    ...h.monitor,
    host: selection.host,
    onSelect: selection.select,
  }),
}));
vi.mock("@/host-monitor/view", () => ({
  HostMonitorDetailsMenu: ({
    side,
    align,
    onSelect,
  }: {
    side: string;
    align: string;
    onSelect: (id: string | null) => void;
  }) => (
    <div data-testid="host-monitor-details" data-side={side} data-align={align}>
      <button onClick={() => onSelect("remote")}>Monitor remote</button>
      <button onClick={() => onSelect(null)}>Follow workspace</button>
    </div>
  ),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [
    { serverId: "local", label: "localhost" },
    { serverId: "remote", label: "Remote" },
  ],
  getHostRuntimeStore: () => ({ retryConnection: h.retryConnection }),
  useHostRuntimeConnectionStatus: () => h.connection,
}));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  useLastWorkspaceSelection: () => null,
  useActiveWorkspaceSelection: () => h.selection,
}));
vi.mock("@/stores/session-store-hooks", () => ({
  useWorkspaceFields: (_s: string, _w: string, project: (workspace: FakeWorkspace) => unknown) =>
    h.workspace ? project(h.workspace) : null,
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (select: (state: { sessions: Record<string, unknown> }) => unknown) =>
    select({ sessions: h.sessions }),
}));
vi.mock("@/task-board/use-task-board", () => ({
  useTaskBoardModel: () => ({ roots: h.roots }),
}));
vi.mock("@/usage/queries", () => ({
  useUsageHostReports: (serverId: string | null) =>
    serverId ? (h.reports.get(serverId) ?? []) : [],
}));
vi.mock("@/workspace-tabs/open-supporting-view", () => ({
  openComposerChanges: h.openChanges,
  openWorkspacePullRequest: h.openPullRequest,
}));
// Cards render inline so their words can be read without hovering.
vi.mock("@/components/ui/hover-card", () => ({
  HoverCard: ({ children }: { children: ReactNode }) => <>{children}</>,
  HoverCardTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  HoverCardContent: ({ children, testID }: { children: ReactNode; testID: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
}));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => <>{children}</>,
  DropdownMenuTrigger: ({
    children,
    testID,
    accessibilityLabel,
  }: {
    children: ReactNode;
    testID: string;
    accessibilityLabel: string;
  }) => (
    <button type="button" data-testid={testID} aria-label={accessibilityLabel}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/context-menu", () => ({
  ContextMenu: ({ children }: { children: ReactNode }) => <>{children}</>,
  ContextMenuTrigger: ({ children, testID }: { children: ReactNode; testID: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  ContextMenuContent: ({ children, testID }: { children: ReactNode; testID: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  ContextMenuItem: ({
    children,
    testID,
    selected,
    disabled,
    onSelect,
  }: {
    children: ReactNode;
    testID: string;
    selected: boolean;
    disabled: boolean;
    onSelect: () => void;
  }) => (
    <button
      type="button"
      role="menuitemcheckbox"
      data-testid={testID}
      aria-checked={selected}
      disabled={disabled}
      onClick={onSelect}
    >
      {children}
    </button>
  ),
  ContextMenuSeparator: () => <hr />,
}));
vi.mock("@/components/ui/menu", () => ({
  MenuLabel: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));

function snapshot(patch: Partial<HostSnapshot["current"]> = {}): HostSnapshot {
  return {
    platform: "linux",
    cpuCount: 32,
    uptimeSeconds: 25 * 3600,
    current: {
      at: 1,
      cpuPercent: 4,
      memoryUsedBytes: 46 * 1024 ** 3,
      memoryTotalBytes: 60.5 * 1024 ** 3,
      rxBytesPerSecond: 2048,
      txBytesPerSecond: 1024,
      ...patch,
    },
    history: [],
    disks: [{ mount: "/", totalBytes: 100, availableBytes: 56 }],
  };
}

function monitor(patch: Record<string, unknown> = {}) {
  return {
    host: { serverId: "local", label: "localhost" },
    hosts: [{ serverId: "local", label: "localhost" }],
    picked: null,
    onSelect: vi.fn(),
    open: false,
    onOpenChange: vi.fn(),
    connected: true,
    supported: true,
    restricted: false,
    failed: false,
    snapshot: snapshot(),
    onRetry: vi.fn(),
    ...patch,
  };
}

function report(sourceLabel: string, windows: UsageWindow[]): UsageReportEntry {
  const id = sourceLabel.toLowerCase();
  return {
    id,
    sourceId: id,
    sourceLabel,
    account: {},
    fetchedAt: "2026-11-11T11:58:00Z",
    report: { status: "available", windows },
  };
}

function task(bucket: string, title: string) {
  return { bucket, agent: { title } };
}

const text = (testID: string) => screen.getByTestId(testID).textContent;

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("React", React);
  h.items = { ...DEFAULT_STATUS_BAR_ITEMS };
  h.usageMode = "auto";
  h.monitor = monitor();
  h.connection = "online";
  h.selection = { serverId: "local", workspaceId: "ws-1" };
  h.workspace = {
    projectKind: "git",
    workspaceDirectory: "/repo",
    gitRuntime: { currentBranch: "checkout-rounding", aheadOfOrigin: 2, behindOfOrigin: 0 },
    diffStat: { additions: 12, deletions: 0 },
    githubRuntime: {
      pullRequest: {
        url: "https://github.com/acme/shop/pull/128",
        title: "Rounding",
        state: "open",
        baseRefName: "main",
        headRefName: "checkout-rounding",
        isMerged: false,
        checks: [
          { name: "lint", status: "success", url: null },
          { name: "unit", status: "success", url: null },
        ],
      },
    },
    forge: "github",
  };
  h.sessions = {
    local: {
      focusedAgentId: "agent-1",
      agents: new Map([
        [
          "agent-1",
          {
            lastUsage: {
              contextWindowMaxTokens: 200_000,
              contextWindowUsedTokens: 84_000,
              totalCostUsd: 0.38,
            },
          },
        ],
      ]),
    },
  };
  h.roots = [];
  h.reports.clear();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("StatusBar", () => {
  it("shows the host, the workspace and the session when idle", () => {
    render(<StatusBar />);

    expect(screen.getByTestId("status-bar-scroll")).toBeTruthy();
    expect(text("status-bar-host")).toBe("localhost");
    expect(text("status-bar-cpu")).toBe("4%");
    expect(text("status-bar-memory")).toBe("76%");
    expect(text("status-bar-disk")).toBe("44%");
    expect(text("status-bar-branch")).toBe("checkout-rounding");
    expect(text("status-bar-sync")).toBe("2");
    expect(text("status-bar-diff")).toBe("+12−0");
    expect(text("status-bar-pr")).toBe("#128");
    expect(screen.getByTestId("status-bar-pr-checks-passed")).toBeTruthy();
    expect(text("status-bar-context")).toBe("42%");
    expect(text("status-bar-tasks-idle")).toBe("0");
    expect(screen.queryByTestId("status-bar-tasks-running")).toBeNull();
    // Off by default.
    expect(screen.queryByTestId("status-bar-network")).toBeNull();
    expect(screen.queryByTestId("status-bar-session-cost")).toBeNull();
    expect(screen.queryByTestId("status-bar-generation-speed")).toBeNull();
    expect(screen.queryByTestId("status-bar-app-version")).toBeNull();

    expect(text("status-bar-card-host")).toBe(
      "localhost · Connectedlinux · 32 logical CPUs · up 25 hClick to view host status",
    );
    expect(text("status-bar-card-pr")).toContain("Pull request #128 · Open");
    expect(text("status-bar-card-pr")).toContain("All 2 checks passed");
    expect(text("status-bar-card-pr")).toContain("checkout-rounding → main");
    expect(text("status-bar-card-context")).toContain("84k / 200k tokens · Session cost $0.38");
    expect(text("status-bar-card-tasks-idle")).toContain("No tasks running");
  });

  it("counts running, waiting and failed tasks, and names them in the cards", () => {
    h.roots = [
      task("running", "Checkout flow review"),
      task("running", "Refund rounding"),
      task("needs_input", "Invoice numbers"),
      task("failed", "Import price list"),
      task("done", "Old work"),
    ];
    render(<StatusBar />);

    expect(text("status-bar-tasks-running")).toBe("2");
    expect(text("status-bar-tasks-attention")).toBe("1");
    expect(text("status-bar-tasks-failed")).toBe("1");
    expect(screen.queryByTestId("status-bar-tasks-idle")).toBeNull();
    expect(text("status-bar-card-tasks-running")).toBe(
      "2 tasks runningCheckout flow reviewRefund roundingClick to open Tasks",
    );
    expect(text("status-bar-card-tasks-attention")).toContain("1 task needs you");
    expect(text("status-bar-card-tasks-failed")).toContain("1 task failed");

    fireEvent.click(screen.getByTestId("status-bar-tasks-failed"));
    expect(router.push).toHaveBeenCalledWith("/tasks");
  });

  it("marks the problems that need attention", () => {
    h.monitor = monitor({ snapshot: snapshot({ cpuPercent: 94 }) });
    h.workspace!.githubRuntime = {
      pullRequest: {
        url: "https://github.com/acme/shop/pull/128",
        title: "Rounding",
        state: "open",
        baseRefName: "main",
        headRefName: "checkout-rounding",
        isMerged: false,
        checks: [
          { name: "lint", status: "failure", url: null },
          { name: "web-client-e2e", status: "failure", url: null },
          { name: "unit", status: "success", url: null },
        ],
      },
    };
    render(<StatusBar />);

    expect(text("status-bar-cpu")).toBe("94%");
    expect(text("status-bar-card-cpu")).toContain("At or above 90%");
    expect(text("status-bar-pr-checks-failed")).toBe("2");
    expect(text("status-bar-card-pr")).toContain("2 checks failed: lint, web-client-e2e");
    expect(text("status-bar-card-pr")).toContain("1 passed");
  });

  it("dashes the numbers and offers a reconnect while the host is offline", () => {
    h.monitor = monitor({ connected: false });
    h.connection = "offline";
    render(<StatusBar />);

    expect(text("status-bar-cpu")).toBe("—");
    expect(text("status-bar-memory")).toBe("—");
    expect(text("status-bar-disk")).toBe("—");
    expect(text("status-bar-card-host")).toContain("localhost is offline");
    expect(text("status-bar-card-cpu")).toContain("Host offline");

    fireEvent.click(screen.getByTestId("status-bar-host-reconnect"));
    expect(h.retryConnection).toHaveBeenCalledWith("local");
  });

  it("does not call a host that is still connecting offline", () => {
    h.monitor = monitor({ connected: false });
    h.connection = "connecting";
    render(<StatusBar />);

    expect(screen.queryByTestId("status-bar-host-reconnect")).toBeNull();
    expect(text("status-bar-card-host")).toContain("localhost · Connecting");
  });

  it("has no workspace or session items without an active workspace", () => {
    h.selection = null;
    render(<StatusBar />);

    expect(text("status-bar-host")).toBe("localhost");
    for (const id of ["branch", "sync", "diff", "pr", "context"]) {
      expect(screen.queryByTestId(`status-bar-${id}`)).toBeNull();
    }
    expect(screen.getByTestId("status-bar-tasks-idle")).toBeTruthy();
  });

  it("has no workspace items for a directory that is not a Git checkout", () => {
    h.workspace!.projectKind = "directory";
    render(<StatusBar />);

    expect(screen.queryByTestId("status-bar-branch")).toBeNull();
    expect(screen.queryByTestId("status-bar-pr")).toBeNull();
  });

  it("opens Changes, the pull request and the host details from their items", () => {
    render(<StatusBar />);

    fireEvent.click(screen.getByTestId("status-bar-diff"));
    expect(h.openChanges).toHaveBeenCalledWith(
      expect.objectContaining({ checkout: { serverId: "local", cwd: "/repo", isGit: true } }),
    );
    fireEvent.click(screen.getByTestId("status-bar-pr"));
    expect(h.openPullRequest).toHaveBeenCalledWith(
      expect.objectContaining({ destination: "explorer" }),
    );
    fireEvent.click(screen.getByTestId("status-bar-cpu"));
    expect(h.monitor!.onOpenChange).toHaveBeenCalledWith(true);
    const details = screen.getByTestId("host-monitor-details");
    expect([details.dataset.side, details.dataset.align]).toEqual(["top", "start"]);
  });

  it.each([
    ["auto", "86% 5h", true],
    ["both", "86% 5h", true],
    ["percent", "86% 5h", false],
    ["meter", "5h", true],
  ] as const)("shows pinned usage in %s mode and keeps the full summary", (mode, value, meter) => {
    h.usageMode = mode;
    h.reports.set("local", [
      report("Codex", [{ id: "5h", label: "5-hour", shortLabel: "5h", usedPct: 86 }]),
    ]);
    render(<StatusBar />);

    const usage = screen.getByTestId("status-bar-usage");
    expect(usage.textContent).toBe(value);
    expect([...usage.querySelectorAll("div")].some((node) => node.style.width === "86%")).toBe(
      meter,
    );
    expect(usage.getAttribute("aria-label")).toContain("5-hour 86% used");
    expect(text("status-bar-card-usage")).toBe(
      "Codex plan usage5-hour 86% usedClick to open usage settings",
    );
    fireEvent.click(screen.getByTestId("status-bar-usage"));
    expect(router.push).toHaveBeenCalledExactlyOnceWith("/settings/hosts/local/usage");
  });

  it("reads and opens usage for the monitored host even with a different saved sidebar host", () => {
    const session = { id: "5h", label: "5-hour", shortLabel: "5h" };
    h.reports.set("local", [report("Codex", [{ ...session, usedPct: 12 }])]);
    h.reports.set("remote", [report("Codex", [{ ...session, usedPct: 83 }])]);
    render(<StatusBar />);
    expect(text("status-bar-usage")).toBe("12% 5h");

    fireEvent.click(screen.getByText("Monitor remote"));
    expect(text("status-bar-host")).toBe("Remote");
    expect(text("status-bar-usage")).toBe("83% 5h");
    fireEvent.click(screen.getByTestId("status-bar-usage"));
    expect(router.push).toHaveBeenCalledExactlyOnceWith("/settings/hosts/remote/usage");

    fireEvent.click(screen.getByText("Follow workspace"));
    expect(text("status-bar-host")).toBe("localhost");
    expect(text("status-bar-usage")).toBe("12% 5h");
  });

  it("pairs each pinned percentage with its period and keeps full names in the card", () => {
    h.reports.set("local", [
      report("Antigravity", [
        {
          id: "gemini-weekly",
          label: "Gemini Models · Weekly",
          shortLabel: "wk",
          usedPct: 31,
          summary: true,
        },
        {
          id: "gemini-5h",
          label: "Gemini Models · 5 hours",
          shortLabel: "5h",
          usedPct: 0,
          summary: true,
        },
      ]),
    ]);
    render(<StatusBar />);

    expect(
      screen.getAllByTestId("status-bar-usage-window").map((node) => node.textContent),
    ).toEqual(["31% 1w", "0% 5h"]);
    expect(text("status-bar-card-usage")).toContain("Gemini Models · Weekly 31% used");
    expect(text("status-bar-card-usage")).toContain("Gemini Models · 5 hours 0% used");
  });

  it("lists every item in its right-click menu and keeps the host on", () => {
    h.items = { ...DEFAULT_STATUS_BAR_ITEMS, network: true };
    render(<StatusBar />);
    const menu = within(screen.getByTestId("status-bar-menu"));

    expect(menu.getByText("Current workspace")).toBeTruthy();
    expect(menu.getByTestId("status-bar-menu-host").hasAttribute("disabled")).toBe(true);
    expect(menu.getByTestId("status-bar-menu-network").getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("status-bar-network")).toBeTruthy();

    fireEvent.click(menu.getByTestId("status-bar-menu-disk"));
    expect(h.updateSettings).toHaveBeenCalledWith({
      statusBarItems: expect.objectContaining({ disk: false, network: true }),
    });
  });
});
