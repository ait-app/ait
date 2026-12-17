/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import type { StatusBarUsageMode } from "@/status-bar/items";
import { AgentUsage } from "./agent-usage";
import { combineUsageHistory, type LedgerRow, type UsageHistory } from "./history-model";
import type { UsageHistoryHost } from "./history-queries";
import type { AgentUsageView, UsageHost } from "./model";
import { DEFAULT_USAGE_PREFERENCES, type UsagePreferences } from "./preferences";
import { UsageSettingsPage } from "./settings-page";
import type { UsageReportEntry, UsageView } from "./types";

type UsageUpdate = (current: { usage: UsagePreferences }) => { usage: UsagePreferences };

const state = vi.hoisted(() => ({
  compact: false,
  statusBarUsageMode: "auto" as StatusBarUsageMode,
  hosts: [] as unknown[],
  view: { kind: "loading" } as unknown,
  agentView: { kind: "none" } as unknown,
  usageHosts: [] as unknown[],
  sidebarHostId: null as string | null,
  historyHosts: [] as unknown[],
  history: undefined as unknown,
  historyArgs: [] as unknown[][],
  usage: undefined as unknown,
  refreshHost: undefined as unknown,
  refreshHistory: undefined as unknown,
  selectHost: undefined as unknown,
  updateSettings: undefined as unknown,
  reportRefreshArgs: [] as unknown[][],
}));

vi.mock("@/constants/platform", () => ({ isNative: false, isWeb: true }));
vi.mock("@/constants/layout", () => ({
  useIsCompactFormFactor: () => state.compact,
  getIsElectronRuntimeMac: () => false,
  WORKSPACE_SECONDARY_HEADER_HEIGHT: 36,
}));
vi.mock("@/components/provider-icons", () => ({ getProviderIcon: () => () => null }));
vi.mock("@/hooks/use-compact-time-ago", () => ({ useCompactTimeAgo: () => "2m" }));
vi.mock("@/runtime/host-runtime", () => ({ useHosts: () => state.hosts }));
vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({
    settings: { usage: state.usage, statusBarUsageMode: state.statusBarUsageMode },
    updateSettings: state.updateSettings,
  }),
}));
vi.mock("./queries", () => ({
  useHostUsage: () => ({ view: state.view, refresh: state.refreshHost }),
  useAgentUsage: () => state.agentView,
  useUsageHosts: () => state.usageHosts,
  useUsageHostReports: () => {
    const view = state.view as { kind: string; reports?: unknown[] };
    return view.kind === "ready" ? view.reports : [];
  },
  useReportRefresh: (...args: unknown[]) => {
    state.reportRefreshArgs.push(args);
    return { refresh: () => {}, refreshState: "idle" };
  },
}));
vi.mock("./hosts", () => ({
  useUsageHostId: () => state.sidebarHostId,
  useSelectUsageHost: () => state.selectHost,
}));
vi.mock("./history-queries", () => ({
  useUsageHistoryHosts: () => state.historyHosts,
  useUsageHistory: (...args: unknown[]) => {
    state.historyArgs.push(args);
    return { history: state.history, refresh: state.refreshHistory };
  },
}));

const NOW = Date.parse("2026-11-11T12:00:00Z");
const refreshHost = vi.fn();
const refreshHistory = vi.fn();
const selectHost = vi.fn();
const updateSettings = vi.fn(async (_update: UsageUpdate) => {});

function report(id: string, usedPct = 25): UsageReportEntry {
  return {
    id,
    sourceId: id,
    sourceLabel: id.toUpperCase(),
    account: {},
    fetchedAt: "2026-11-11T11:58:00Z",
    report: {
      status: "available",
      windows: [{ id: "primary", label: "Session", usedPct, remainingPct: 100 - usedPct }],
    },
  };
}

function setView(view: UsageView) {
  state.view = view;
}

function usageHost(serverId: string, flags: Partial<UsageHost> = {}): UsageHost {
  return { serverId, label: serverId, isConnected: true, supportsUsage: true, ...flags };
}

function historyHost(flags: Partial<UsageHistoryHost> = {}): UsageHistoryHost {
  return { serverId: "laptop", label: "Laptop", isConnected: true, supportsLedger: true, ...flags };
}

const LEDGER_ROW: LedgerRow = {
  key: { provider: "claude", model: "opus" },
  calls: 2,
  failedCalls: 0,
  requests: 3,
  inputTokens: 1_000,
  outputTokens: 500,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  reportedCostUsd: 0,
  costReportedRequests: 0,
  lowerBoundCalls: 0,
  missingCalls: 0,
};

function answeredHistory(extra: Partial<UsageHistory> = {}): UsageHistory {
  const answer = {
    data: { requestId: "r", rows: [LEDGER_ROW], since: 0, from: NOW },
    error: null,
    isFetching: false,
  };
  return {
    ...combineUsageHistory([{ ...historyHost(), byModel: answer, byDay: answer }]),
    ...extra,
  };
}

/** Reports a layout to a react-native-web view, as its resize observer would. */
function fireLayout(node: HTMLElement, width: number) {
  const handler = (node as unknown as Record<string, unknown>).__reactLayoutHandler;
  if (typeof handler !== "function") throw new Error("The node has no layout handler");
  act(() => handler({ nativeEvent: { layout: { x: 0, y: 0, width, height: 100 } } }));
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("React", React);
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  state.compact = false;
  state.statusBarUsageMode = "auto";
  state.hosts = [{ serverId: "laptop", label: "Laptop" }];
  state.usageHosts = [usageHost("laptop")];
  state.sidebarHostId = "laptop";
  state.historyHosts = [historyHost()];
  state.history = answeredHistory();
  state.historyArgs = [];
  state.reportRefreshArgs = [];
  state.usage = { ...DEFAULT_USAGE_PREFERENCES };
  state.refreshHost = refreshHost;
  state.refreshHistory = refreshHistory;
  state.selectHost = selectHost;
  state.updateSettings = updateSettings;
  state.agentView = { kind: "none" };
  setView({ kind: "ready", reports: [report("codex"), report("claude", 60)], isRefreshing: false });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("plan usage section", () => {
  it("shows one card per report with a Force refresh button", () => {
    render(<UsageSettingsPage serverId="laptop" />);

    expect(screen.getByTestId("usage-host-laptop")).toBeTruthy();
    const section = screen.getByTestId("usage-card");
    expect(section.textContent).toContain("Plan usage");
    expect(within(section).getByTestId("usage-report-codex").textContent).toContain("Session25%");
    expect(within(section).getByTestId("usage-report-claude").textContent).toContain("Session60%");
    // Cards on the host page pin windows and refresh the host's own report, not an agent's.
    expect(within(section).getByTestId("usage-pin-codex-primary")).toBeTruthy();
    expect(state.reportRefreshArgs).toContainEqual(["laptop", "codex", undefined]);

    const button = screen.getByTestId("usage-refresh-all");
    expect(button.textContent).toBe("Force refresh");
    fireEvent.click(button);
    expect(refreshHost).toHaveBeenCalledOnce();
  });

  it("stacks cards on a narrow page and sets two to a row on a wide one", () => {
    render(<UsageSettingsPage serverId="laptop" />);
    const list = screen.getByTestId("usage-report-list");
    const widths = () => [...list.children].map((card) => (card as HTMLElement).style.width);
    expect(widths()).toEqual(["100%", "100%"]);

    fireLayout(list, 559);
    expect(widths()).toEqual(["100%", "100%"]);

    fireLayout(list, 812);
    expect(widths()).toEqual(["400px", "400px"]);
  });

  it("keeps a single card at full width however wide the page is", () => {
    setView({ kind: "ready", reports: [report("codex")], isRefreshing: false });
    render(<UsageSettingsPage serverId="laptop" />);
    const list = screen.getByTestId("usage-report-list");

    fireLayout(list, 1_200);

    expect((list.firstElementChild as HTMLElement).style.width).toBe("100%");
  });

  it("marks Force refresh busy while the reports load or refresh", () => {
    setView({ kind: "loading" });
    render(<UsageSettingsPage serverId="laptop" />);

    const button = screen.getByTestId("usage-refresh-all");
    expect(button.textContent).toBe("Refreshing...");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(within(screen.getByTestId("usage-card")).getByText("Loading usage...")).toBeTruthy();
    cleanup();

    setView({ kind: "ready", reports: [report("codex")], isRefreshing: true });
    render(<UsageSettingsPage serverId="laptop" />);
    const refreshing = screen.getByTestId("usage-refresh-all");
    expect(refreshing.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(refreshing);
    expect(refreshHost).not.toHaveBeenCalled();
    expect(screen.getByTestId("usage-report-codex")).toBeTruthy();
  });

  it("says why a host has no usage and offers no refresh for it", () => {
    setView({ kind: "unavailable", message: "Connect to Laptop to see usage" });
    render(<UsageSettingsPage serverId="laptop" />);

    expect(screen.getByText("Connect to Laptop to see usage")).toBeTruthy();
    expect(screen.queryByTestId("usage-refresh-all")).toBeNull();
  });

  it("offers a retry when the reports fail to load", () => {
    setView({ kind: "error", message: "daemon went away" });
    render(<UsageSettingsPage serverId="laptop" />);

    const section = screen.getByTestId("usage-card");
    expect(within(section).getByText("Unable to load usage")).toBeTruthy();
    expect(within(section).getByText("daemon went away")).toBeTruthy();
    fireEvent.click(within(section).getByText("Try again"));
    expect(refreshHost).toHaveBeenCalledOnce();
  });

  it("says when the host has no usage data", () => {
    setView({ kind: "ready", reports: [], isRefreshing: false });
    render(<UsageSettingsPage serverId="laptop" />);

    expect(screen.getByText("No usage data")).toBeTruthy();
    expect(screen.queryByTestId("usage-report-list")).toBeNull();
  });

  it("uses the larger Force refresh button on a compact screen", () => {
    render(<UsageSettingsPage serverId="laptop" />);
    const desktopHeight = screen.getByTestId("usage-refresh-all").style.minHeight;
    cleanup();

    state.compact = true;
    render(<UsageSettingsPage serverId="laptop" />);
    const compactHeight = screen.getByTestId("usage-refresh-all").style.minHeight;

    expect(Number.parseFloat(compactHeight)).toBeGreaterThan(Number.parseFloat(desktopHeight));
  });
});

describe("usage history section", () => {
  it("shows the last seven days first and asks again when another range is chosen", () => {
    render(<UsageSettingsPage serverId="laptop" />);

    const section = screen.getByTestId("usage-history");
    expect(section.textContent).toContain("Usage history");
    expect(within(section).getByTestId("usage-history-totals").textContent).toContain("Tokens1.5K");
    expect(state.historyArgs.at(-1)).toEqual(["laptop", "7d"]);
    expect(screen.getByTestId("usage-history-range-24h").textContent).toBe("24h");
    expect(screen.getByTestId("usage-history-range-7d").getAttribute("aria-selected")).toBe("true");

    fireEvent.click(screen.getByTestId("usage-history-range-30d"));

    expect(state.historyArgs.at(-1)).toEqual(["laptop", "30d"]);
    expect(screen.getByTestId("usage-history-range-30d").getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(screen.getByTestId("usage-history-range-7d").getAttribute("aria-selected")).toBe(
      "false",
    );
  });

  it("refreshes the history from its toolbar, and not while a refresh is running", () => {
    render(<UsageSettingsPage serverId="laptop" />);
    const button = screen.getByTestId("usage-history-refresh");
    expect(button.getAttribute("aria-label")).toBe("Refresh");
    fireEvent.click(button);
    expect(refreshHistory).toHaveBeenCalledOnce();
    cleanup();

    state.history = answeredHistory({ isRefreshing: true });
    render(<UsageSettingsPage serverId="laptop" />);
    const busy = screen.getByTestId("usage-history-refresh");
    expect(busy.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(busy);
    expect(refreshHistory).toHaveBeenCalledOnce();
  });

  it("is hidden while the host is offline, keeps no ledger, or is unknown", () => {
    for (const hosts of [
      [historyHost({ isConnected: false })],
      [historyHost({ supportsLedger: false })],
      [historyHost({ supportsLedger: null })],
      [],
    ]) {
      state.historyHosts = hosts;
      render(<UsageSettingsPage serverId="laptop" />);
      expect(screen.queryByTestId("usage-history")).toBeNull();
      expect(screen.getByTestId("usage-card")).toBeTruthy();
      cleanup();
    }
  });

  it("reads a shared host's history through the profile its group shows", () => {
    const shared = (serverId: string, kind: "node" | "project") => ({
      serverId,
      label: "Shared",
      connections: [
        {
          type: "accountRelay",
          shareId: serverId,
          center: "center",
          hostId: "host-1",
          shareResourceKind: kind,
        },
      ],
    });
    state.hosts = [shared("grant-project", "project"), shared("grant-node", "node")];
    state.historyHosts = [historyHost({ serverId: "grant-node" })];

    render(<UsageSettingsPage serverId="grant-project" />);

    expect(screen.getByTestId("usage-host-grant-node")).toBeTruthy();
    expect(state.historyArgs.at(-1)).toEqual(["grant-node", "7d"]);
    expect(screen.getByTestId("usage-history")).toBeTruthy();
  });
});

describe("display section", () => {
  it("offers all four status bar modes and saves only the selected display mode", async () => {
    await i18n.changeLanguage("zh-CN");
    const { rerender } = render(<UsageSettingsPage serverId="laptop" />);
    const trigger = within(screen.getByTestId("usage-display")).getByRole("button", {
      name: "状态栏额度显示",
    });
    expect(trigger.textContent).toBe("自动");
    fireEvent.click(trigger);
    const meter = await screen.findByText("仅进度条");
    expect(screen.getByText("仅百分比")).toBeTruthy();
    expect(screen.getByText("两者都显示")).toBeTruthy();
    fireEvent.click(meter);
    expect(updateSettings).toHaveBeenCalledExactlyOnceWith({ statusBarUsageMode: "meter" });

    state.statusBarUsageMode = "meter";
    rerender(<UsageSettingsPage serverId="laptop" />);
    expect(trigger.textContent).toBe("仅进度条");
  });

  it("omits the status bar mode on compact layouts that use the sidebar", () => {
    state.compact = true;
    render(<UsageSettingsPage serverId="laptop" />);
    expect(screen.queryByTestId("usage-status-bar-mode")).toBeNull();
    expect(screen.getByTestId("usage-display-as")).toBeTruthy();
  });

  it("saves whether percentages count what is used or what is left", () => {
    render(<UsageSettingsPage serverId="laptop" />);
    expect(screen.getByTestId("usage-display-used").getAttribute("aria-selected")).toBe("true");

    fireEvent.click(screen.getByTestId("usage-display-remaining"));

    expect(updateSettings).toHaveBeenCalledOnce();
    const update = updateSettings.mock.calls[0][0];
    expect(update({ usage: { ...DEFAULT_USAGE_PREFERENCES } }).usage.displayAs).toBe("remaining");
  });

  it("reads the cards as remaining once the preference says so", () => {
    state.usage = { ...DEFAULT_USAGE_PREFERENCES, displayAs: "remaining" };
    render(<UsageSettingsPage serverId="laptop" />);

    expect(screen.getByTestId("usage-report-codex").textContent).toContain("75% left");
    expect(screen.getByTestId("usage-display-remaining").getAttribute("aria-selected")).toBe(
      "true",
    );
  });

  it("saves a pin toggled on a card against the host's reports", () => {
    render(<UsageSettingsPage serverId="laptop" />);

    fireEvent.click(screen.getByTestId("usage-pin-claude-primary"));

    expect(updateSettings).toHaveBeenCalledOnce();
    const update = updateSettings.mock.calls[0][0];
    // Both windows are pinned by default; toggling one leaves the other as the selection.
    expect(update({ usage: { ...DEFAULT_USAGE_PREFERENCES } }).usage.pins).toEqual([
      { sourceId: "codex", windowId: "primary" },
    ]);
  });

  it("does not offer a sidebar host choice while only one host reports usage", () => {
    state.compact = true;
    render(<UsageSettingsPage serverId="laptop" />);

    expect(screen.queryByTestId("usage-sidebar-host")).toBeNull();
    expect(screen.getByTestId("usage-display").textContent).toContain("Percentages");
  });

  it("leaves host selection to the desktop status bar even with multiple reporting hosts", () => {
    state.usageHosts = [usageHost("laptop"), usageHost("server")];
    render(<UsageSettingsPage serverId="laptop" />);

    expect(screen.queryByTestId("usage-sidebar-host")).toBeNull();
  });

  it("marks the host the sidebar already reads when several report usage", () => {
    state.compact = true;
    state.usageHosts = [usageHost("laptop"), usageHost("server")];
    render(<UsageSettingsPage serverId="laptop" />);

    const row = screen.getByTestId("usage-sidebar-host");
    expect(row.textContent).toContain("Sidebar summary host");
    expect(row.textContent).toContain("This host");
    expect(screen.queryByTestId("usage-sidebar-host-use")).toBeNull();
  });

  it("lets another reporting host take over the sidebar summary", () => {
    state.compact = true;
    state.usageHosts = [usageHost("laptop"), usageHost("server")];
    state.sidebarHostId = "server";
    render(<UsageSettingsPage serverId="laptop" />);

    const use = screen.getByTestId("usage-sidebar-host-use");
    expect(use.textContent).toBe("Show this host");
    fireEvent.click(use);
    expect(selectHost).toHaveBeenCalledExactlyOnceWith("laptop");
  });

  it("does not offer the choice on a host that cannot report usage itself", () => {
    state.compact = true;
    state.usageHosts = [
      usageHost("laptop", { supportsUsage: false }),
      usageHost("server"),
      usageHost("desktop"),
    ];
    render(<UsageSettingsPage serverId="laptop" />);

    expect(screen.queryByTestId("usage-sidebar-host")).toBeNull();
  });
});

describe("AgentUsage", () => {
  function renderAgent(view: AgentUsageView, refreshable = true) {
    state.agentView = view;
    return render(<AgentUsage serverId="laptop" agentId="agent-1" refreshable={refreshable} />);
  }

  it("renders nothing for an agent with no usage to report", () => {
    const { container } = renderAgent({ kind: "none" });

    expect(container.innerHTML).toBe("");
  });

  it("says that the usage is loading, or why it could not load", () => {
    expect(renderAgent({ kind: "loading" }).container.textContent).toBe("Loading usage...");
    cleanup();

    expect(
      renderAgent({ kind: "error", message: "Unable to load usage: unknown agent" }).container
        .textContent,
    ).toBe("Unable to load usage: unknown agent");
  });

  it("shows the agent's reports as compact cards that refresh through the agent, without pins", () => {
    renderAgent({ kind: "ready", reports: [report("codex"), report("claude", 60)] });

    expect(screen.getByTestId("usage-report-codex").textContent).toContain("Session25%");
    expect(screen.getByTestId("usage-report-claude").textContent).toContain("Session60%");
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getAllByTestId("usage-refresh")).toHaveLength(2);
    expect(state.reportRefreshArgs).toContainEqual(["laptop", "codex", "agent-1"]);
  });

  it("hides Refresh and prints the freshness on a surface that cannot be pressed", () => {
    renderAgent({ kind: "ready", reports: [report("codex")] }, false);

    expect(screen.queryByTestId("usage-refresh")).toBeNull();
    expect(screen.getByTestId("usage-freshness").textContent).toBe("Updated 2m ago");
  });
});
