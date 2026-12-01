// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render as renderElement, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AggregatedSchedule, UseSchedulesResult } from "@/hooks/use-schedules";
import { i18n } from "@/i18n/i18next";
import { ALL_HOSTS_OPTION_ID } from "@/components/hosts/host-picker-constants";
import type { ToastApi } from "@/components/toast-host";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import { SchedulesScreen } from "./schedules-screen";

const state = vi.hoisted(() => ({
  result: {
    loadState: { status: "loaded", data: [] },
    hostErrors: [],
    isError: false,
    error: null,
    refetch: vi.fn(),
    isRefetching: false,
  } as UseSchedulesResult,
  hosts: [
    { serverId: "host-a", label: "Host A" },
    { serverId: "host-b", label: "Host B" },
  ],
  focused: true,
  agents: [] as Array<{ serverId: string; id: string; title: string; provider: string }>,
  projects: [],
  workspaces: [] as Array<{ serverId: string; id: string; name: string }>,
  runtime: {
    subscribeAll: () => () => {},
    getVersion: () => 0,
    getSnapshot: () => ({ hasEverLoadedAgentDirectory: true }),
  },
}));

vi.mock("@react-navigation/native", () => ({ useIsFocused: () => state.focused }));
vi.mock("@/hooks/use-schedules", () => ({ useSchedules: () => state.result }));
vi.mock("@/hooks/use-aggregated-agents", () => ({
  useAggregatedAgents: () => ({ agents: state.agents }),
}));
vi.mock("@/hooks/use-projects", () => ({ useProjects: () => ({ projects: state.projects }) }));
vi.mock("@/schedules/use-schedule-workspaces", () => ({
  useScheduleWorkspaces: () => state.workspaces,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => state.hosts,
  getHostRuntimeStore: () => state.runtime,
}));
vi.mock("@/components/headers/menu-header", () => ({ MenuHeader: () => null }));
vi.mock("@/components/schedules/schedule-form-sheet", () => ({
  ScheduleFormSheet: ({
    visible,
    mode,
    serverId,
    onClose,
  }: {
    visible: boolean;
    mode: string;
    serverId?: string;
    onClose: () => void;
  }) =>
    visible ? (
      <div data-testid="schedule-form" data-mode={mode} data-server={serverId ?? ""}>
        <button onClick={onClose}>close form</button>
      </div>
    ) : null,
}));
vi.mock("@/components/provider-icons", () => ({ getProviderIcon: () => () => null }));
vi.mock("@/hooks/use-schedule-mutations", () => ({ useScheduleMutations: () => ({}) }));
vi.mock("@/components/hosts/host-filter", () => ({
  HostFilter: ({
    selectedHost,
    onSelectHost,
  }: {
    selectedHost: string;
    onSelectHost: (serverId: string) => void;
  }) => (
    <select aria-label="Host" value={selectedHost} onChange={(e) => onSelectHost(e.target.value)}>
      <option value={ALL_HOSTS_OPTION_ID}>All hosts</option>
      <option value="host-a">Host A</option>
      <option value="host-b">Host B</option>
    </select>
  ),
}));

function schedule(index: number, overrides: Partial<AggregatedSchedule> = {}): AggregatedSchedule {
  const finishedAt = new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString();
  return {
    id: `ended-${index}`,
    serverId: index % 2 === 0 ? "host-a" : "host-b",
    serverName: index % 2 === 0 ? "Host A" : "Host B",
    workspaceId: "workspace",
    name: `Schedule ${index}`,
    prompt: "Review the project",
    target: { type: "new-agent", config: { provider: "codex", cwd: "/project" } },
    cadence: { type: "every", everyMs: 60_000 },
    status: "completed",
    createdAt: new Date(Date.UTC(2025, 11, 31, 0, 60 - index)).toISOString(),
    updatedAt: finishedAt,
    lastRunAt: finishedAt,
    nextRunAt: null,
    pausedAt: null,
    maxRuns: null,
    expiresAt: null,
    ...overrides,
  };
}

const toast: ToastApi = { show: vi.fn(), copied: vi.fn(), error: vi.fn() };

// Schedule rows report failed actions through the toast the app root provides.
function render(element: React.ReactElement) {
  return renderElement(<ToastApiProvider api={toast}>{element}</ToastApiProvider>);
}

beforeEach(async () => {
  state.focused = true;
  state.agents = [];
  state.workspaces = [];
  state.result.loadState = { status: "loaded", data: [] };
  state.result.hostErrors = [];
  state.result.isError = false;
  await i18n.changeLanguage("en");
});
afterEach(cleanup);

function rowIds(section: HTMLElement): string[] {
  return within(section)
    .queryAllByTestId(/^schedule-row-/)
    .map((row) => row.dataset.testid!);
}

describe("SchedulesScreen sections", () => {
  it("does not offer task creation when every configured Host is shared", () => {
    const previous = [...state.hosts];
    state.hosts.splice(0, state.hosts.length, { serverId: "shared:grant", label: "Shared" });
    try {
      const view = render(<SchedulesScreen />);
      expect(view.queryByTestId("schedules-new")).toBeNull();
      expect(view.queryByTestId("schedules-empty-new")).toBeNull();
      expect(view.getByTestId("schedules-empty")).toBeTruthy();
    } finally {
      state.hosts.splice(0, state.hosts.length, ...previous);
    }
  });

  it("shows all unfinished schedules first and pages ended schedules by completion time", () => {
    state.result.loadState = {
      status: "loaded",
      data: [
        ...Array.from({ length: 12 }, (_, index) =>
          schedule(index, { id: `active-${index}`, status: index === 0 ? "paused" : "active" }),
        ),
        ...Array.from({ length: 23 }, (_, index) => schedule(index)),
      ],
    };
    const view = render(<SchedulesScreen />);
    const active = view.getByTestId("schedules-active-section");
    const ended = view.getByTestId("schedules-ended-section");
    expect(active.compareDocumentPosition(ended) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(rowIds(active)).toHaveLength(12);
    expect(within(active).getByText("Active (12)")).toBeTruthy();
    expect(within(ended).getByText("Ended (23)")).toBeTruthy();
    expect(view.queryByTestId("schedules-status-filter")).toBeNull();
    expect(rowIds(ended)).toEqual(
      Array.from({ length: 10 }, (_, index) => `schedule-row-ended-${22 - index}`),
    );

    fireEvent.click(within(ended).getByRole("button", { name: "Show more" }));
    expect(rowIds(ended)).toHaveLength(20);
    fireEvent.click(within(ended).getByRole("button", { name: "Show more" }));
    expect(rowIds(ended)).toEqual(
      Array.from({ length: 23 }, (_, index) => `schedule-row-ended-${22 - index}`),
    );
    expect(within(ended).queryByRole("button", { name: "Show more" })).toBeNull();
    expect(rowIds(active)).toHaveLength(12);
  });

  it("resets ended pagination on host changes and sorts within the selected host", () => {
    state.result.loadState = {
      status: "loaded",
      data: Array.from({ length: 23 }, (_, index) => schedule(index)),
    };
    const view = render(<SchedulesScreen />);
    fireEvent.click(view.getByRole("button", { name: "Show more" }));
    fireEvent.change(view.getByRole("combobox", { name: "Host" }), { target: { value: "host-a" } });
    const ended = view.getByTestId("schedules-ended-section");
    expect(within(ended).getByText("Ended (12)")).toBeTruthy();
    expect(rowIds(ended)).toEqual(
      Array.from({ length: 10 }, (_, index) => `schedule-row-ended-${22 - index * 2}`),
    );
    fireEvent.change(view.getByRole("combobox", { name: "Host" }), {
      target: { value: ALL_HOSTS_OPTION_ID },
    });
    expect(rowIds(view.getByTestId("schedules-ended-section"))).toHaveLength(10);
  });

  it.each([0, 10])(
    "does not offer more for %i ended schedules and keeps both sections",
    (count) => {
      state.result.loadState = {
        status: "loaded",
        data: Array.from({ length: count }, (_, index) => schedule(index)),
      };
      const view = render(<SchedulesScreen />);
      expect(view.getByTestId("schedules-active-section")).toBeTruthy();
      expect(rowIds(view.getByTestId("schedules-ended-section"))).toHaveLength(count);
      expect(view.queryByRole("button", { name: "Show more" })).toBeNull();
      expect(view.getByTestId("schedules-empty-new")).toBeTruthy();
    },
  );

  it("shows empty sections without a loading error when every host fails", () => {
    state.result.loadState = { status: "loading" };
    state.result.isError = true;
    const view = render(<SchedulesScreen />);
    expect(view.getByTestId("schedules-active-section")).toBeTruthy();
    expect(view.getByTestId("schedules-ended-section")).toBeTruthy();
    expect(view.queryByTestId("schedules-retry")).toBeNull();
    expect(view.queryByText("Unable to load schedules")).toBeNull();
  });

  it("keeps available schedules without a partial-host error banner", () => {
    state.result.loadState = { status: "loaded", data: [schedule(1)] };
    state.result.hostErrors = [{ serverId: "host-a", serverName: "Host A", message: "forbidden" }];
    const view = render(<SchedulesScreen />);
    expect(view.getByTestId("schedule-row-ended-1")).toBeTruthy();
    expect(view.queryByTestId("schedules-host-errors")).toBeNull();
  });
});

describe("SchedulesScreen interactions", () => {
  it("renders only its container while the tab is not focused", () => {
    state.focused = false;
    const view = render(<SchedulesScreen />);
    expect(view.queryByTestId("schedules-list")).toBeNull();
  });

  it("shows a spinner while schedules are still loading without an error", () => {
    state.result.loadState = { status: "loading" };
    const view = render(<SchedulesScreen />);
    expect(view.queryByTestId("schedules-list")).toBeNull();
    expect(view.queryByTestId("schedules-empty")).toBeNull();
  });

  it("opens the create form and closes it again", () => {
    const view = render(<SchedulesScreen />);
    fireEvent.click(view.getByTestId("schedules-empty-new"));
    expect(view.getByTestId("schedule-form").dataset.mode).toBe("create");
    fireEvent.click(view.getByText("close form"));
    expect(view.queryByTestId("schedule-form")).toBeNull();
  });

  it("edits a schedule on its own host", () => {
    state.result.loadState = { status: "loaded", data: [schedule(1)] };
    const view = render(<SchedulesScreen />);
    fireEvent.click(view.getByTestId("schedule-row-ended-1"));
    const form = view.getByTestId("schedule-form");
    expect(form.dataset.mode).toBe("edit");
    expect(form.dataset.server).toBe("host-b");
  });

  it("does not edit a schedule on a host this client cannot manage", () => {
    state.result.loadState = {
      status: "loaded",
      data: [schedule(1, { serverId: "shared:grant", serverName: "Shared" })],
    };
    const view = render(<SchedulesScreen />);
    fireEvent.click(view.getByTestId("schedule-row-ended-1"));
    expect(view.queryByTestId("schedule-form")).toBeNull();
  });

  it("labels agent and workspace targets from the loaded directories", () => {
    state.agents = [
      { serverId: "host-a", id: "agent-1", title: "Nightly reviewer", provider: "codex" },
    ];
    state.workspaces = [{ serverId: "host-a", id: "workspace", name: "Main workspace" }];
    state.result.loadState = {
      status: "loaded",
      data: [
        schedule(2, {
          id: "agent-target",
          status: "active",
          nextRunAt: "2099-01-01T00:00:00.000Z",
          target: { type: "agent", agentId: "agent-1" },
        }),
      ],
    };
    const view = render(<SchedulesScreen />);
    expect(view.getByText("Main workspace · Nightly reviewer")).toBeTruthy();
  });

  it("falls back to all hosts when the selected host disappears", () => {
    const view = render(<SchedulesScreen />);
    const hostFilter = view.getByRole("combobox", { name: "Host" }) as HTMLSelectElement;
    fireEvent.change(hostFilter, { target: { value: "host-b" } });
    expect(hostFilter.value).toBe("host-b");

    const previous = state.hosts;
    state.hosts = [previous[0]!, { serverId: "host-c", label: "Host C" }];
    try {
      view.rerender(
        <ToastApiProvider api={toast}>
          <SchedulesScreen />
        </ToastApiProvider>,
      );
      expect((view.getByRole("combobox", { name: "Host" }) as HTMLSelectElement).value).toBe(
        ALL_HOSTS_OPTION_ID,
      );
    } finally {
      state.hosts = previous;
    }
  });
});
