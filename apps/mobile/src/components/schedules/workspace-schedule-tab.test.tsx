// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StoredSchedule } from "@ait/protocol/schedule/types";
import { i18n } from "@/i18n/i18next";
import { WorkspaceScheduleTab } from "./workspace-schedule-tab";

const mocks = vi.hoisted(() => ({
  run: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
  remove: vi.fn(),
  confirm: vi.fn(),
  agents: [] as { id: string; serverId: string; workspaceId: string; title: string }[],
  list: {
    data: [] as StoredSchedule[],
    isSuccess: true,
    isPending: false,
    isError: false,
    dataUpdatedAt: 0,
    refetch: vi.fn(),
  },
  detail: {
    data: null as StoredSchedule | null,
    dataUpdatedAt: 0,
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  },
}));
vi.mock("@/schedules/use-workspace-schedules", () => ({
  useScheduleDetail: () => mocks.detail,
  useWorkspaceSchedules: () => mocks.list,
}));
vi.mock("@/hooks/use-schedule-mutations", () => ({
  useScheduleMutations: () => ({
    runScheduleNow: mocks.run,
    pauseSchedule: mocks.pause,
    resumeSchedule: mocks.resume,
    deleteSchedule: mocks.remove,
    isRunningNow: false,
  }),
}));
vi.mock("@/hooks/use-aggregated-agents", () => ({
  useAggregatedAgents: () => ({ agents: mocks.agents }),
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: mocks.confirm }));
// The form has its own tests; this one only reports how it was closed.
vi.mock("./schedule-form-sheet", () => ({
  WorkspaceScheduleForm: ({
    schedule,
    onClose,
    onSaved,
  }: {
    schedule?: StoredSchedule;
    onClose: () => void;
    onSaved: (schedule: StoredSchedule) => void;
  }) => (
    <div data-testid="schedule-editor">
      <button type="button" data-testid="editor-close" onClick={onClose} />
      <button
        type="button"
        data-testid="editor-save-paused"
        onClick={() => onSaved({ ...(schedule ?? task), status: "paused" })}
      />
      <button
        type="button"
        data-testid="editor-save-active"
        onClick={() => onSaved({ ...(schedule ?? task), status: "active" })}
      />
    </div>
  ),
}));

const task: StoredSchedule = {
  id: "task-a",
  workspaceId: "workspace-a",
  name: "Review",
  prompt: "Review changes",
  target: { type: "new-agent", config: { provider: "codex" } },
  cadence: { type: "every", everyMs: 3_600_000 },
  status: "active",
  runs: [],
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  nextRunAt: null,
  lastRunAt: null,
  pausedAt: null,
  maxRuns: null,
  expiresAt: null,
};

const handlers = {
  onBrowse: vi.fn(),
  onOpen: vi.fn(),
  onEditTask: vi.fn(),
  onCreate: vi.fn(),
  onOpenAgent: vi.fn(),
};

const clients: QueryClient[] = [];
function open(overrides: Partial<React.ComponentProps<typeof WorkspaceScheduleTab>> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  return render(
    <QueryClientProvider client={client}>
      <WorkspaceScheduleTab
        serverId="host-a"
        workspace={{ id: "workspace-a", cwd: "/repo", name: "Feature" }}
        scheduleId="task-a"
        interactive
        {...handlers}
        {...overrides}
      />
    </QueryClientProvider>,
  );
}

function press(testID: string) {
  fireEvent.click(screen.getByTestId(testID));
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.clearAllMocks();
  vi.stubGlobal("React", React);
  mocks.detail.data = task;
  mocks.detail.dataUpdatedAt = 0;
  mocks.detail.isPending = false;
  mocks.detail.isError = false;
  mocks.list.data = [];
  mocks.list.dataUpdatedAt = 0;
  mocks.list.isSuccess = true;
  mocks.list.isPending = false;
  mocks.list.isError = false;
  mocks.agents = [];
  for (const action of [mocks.run, mocks.pause, mocks.resume, mocks.remove])
    action.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  clients.splice(0).forEach((client) => client.clear());
});

describe("WorkspaceScheduleTab views", () => {
  it("returns from a removed quota continuation only when a fresh list confirms removal", () => {
    mocks.detail.data = { ...task, quotaFailureId: "22222222-2222-4222-8222-222222222222" };
    mocks.detail.dataUpdatedAt = 5;
    mocks.list.dataUpdatedAt = 4;
    open().unmount();
    expect(handlers.onBrowse).not.toHaveBeenCalled();
    mocks.list.dataUpdatedAt = 6;
    mocks.list.isSuccess = false;
    open().unmount();
    expect(handlers.onBrowse).not.toHaveBeenCalled();
    mocks.list.isSuccess = true;
    open();
    expect(handlers.onBrowse).toHaveBeenCalledOnce();
  });

  it("returns to the list when the create form closes, and to upcoming when it saves", () => {
    open({ scheduleId: undefined, view: "create" });
    expect(screen.queryByTestId("workspace-schedules-browse")).toBeNull();

    press("editor-close");
    press("editor-save-active");

    expect(handlers.onBrowse.mock.calls).toEqual([[], ["upcoming"]]);
  });

  it("returns to the filter matching an edited task's new status", () => {
    open({ view: "edit" });

    press("editor-save-paused");
    press("editor-save-active");
    press("editor-close");
    press("workspace-schedules-browse");

    expect(handlers.onBrowse.mock.calls).toEqual([["paused"], ["upcoming"], [], []]);
  });

  it("shows a spinner while the task loads and offers a retry when it fails", () => {
    mocks.detail.isPending = true;
    const loading = open();
    expect(screen.getByRole("progressbar")).toBeTruthy();
    expect(screen.queryByTestId("workspace-schedule-details")).toBeNull();
    loading.unmount();

    mocks.detail.isPending = false;
    mocks.detail.data = null;
    open();
    fireEvent.click(screen.getByText(i18n.t("schedules.retry")));

    expect(mocks.detail.refetch).toHaveBeenCalledOnce();
  });
});

describe("WorkspaceScheduleTab list", () => {
  it("shows a spinner while the list loads, and a retry when it fails", () => {
    // A task the list already holds stays hidden behind the spinner until the load settles.
    mocks.list.data = [{ ...task, nextRunAt: new Date(Date.now() + 3_600_000).toISOString() }];
    mocks.list.isPending = true;
    const loading = open({ scheduleId: undefined });
    expect(screen.getByRole("progressbar")).toBeTruthy();
    expect(screen.queryByTestId("workspace-schedule-task-a")).toBeNull();
    loading.unmount();

    mocks.list.isPending = false;
    mocks.list.isError = true;
    open({ scheduleId: undefined });
    fireEvent.click(screen.getByText(i18n.t("schedules.retry")));

    expect(mocks.list.refetch).toHaveBeenCalledOnce();
  });

  it("switches filters, says when one is empty, and opens a task's history", () => {
    mocks.list.data = [{ ...task, nextRunAt: new Date(Date.now() + 3_600_000).toISOString() }];
    const view = open({ scheduleId: undefined });

    press("workspace-schedule-history-task-a");
    expect(handlers.onOpen).toHaveBeenCalledExactlyOnceWith("task-a");
    press("workspace-schedule-task-a");
    expect(handlers.onEditTask).toHaveBeenCalledExactlyOnceWith("task-a");
    press("workspace-schedules-new");
    expect(handlers.onCreate).toHaveBeenCalledOnce();

    press("workspace-schedules-filter-paused");
    expect(handlers.onBrowse).toHaveBeenCalledWith("paused");

    view.rerender(
      <QueryClientProvider client={clients[0]!}>
        <WorkspaceScheduleTab
          serverId="host-a"
          workspace={{ id: "workspace-a", cwd: "/repo", name: "Feature" }}
          interactive
          filter="paused"
          {...handlers}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByText(i18n.t("schedules.timeline.empty.paused"))).toBeTruthy();
  });

  it("pages forward and back through a long timeline", () => {
    const nextRunAt = new Date(Date.now() + 3_600_000).toISOString();
    mocks.list.data = Array.from({ length: 60 }, (_, index) => ({
      ...task,
      id: `task-${String(index).padStart(2, "0")}`,
      nextRunAt,
    }));
    open({ scheduleId: undefined });
    const status = () => screen.getByTestId("workspace-schedules-page-status").textContent;
    const first = status();

    press("workspace-schedules-page-next");
    expect(status()).not.toBe(first);
    press("workspace-schedules-page-previous");
    expect(status()).toBe(first);
  });
});

describe("WorkspaceScheduleTab details", () => {
  it("edits the task from its details", () => {
    open();

    press("schedule-edit");

    expect(handlers.onEditTask).toHaveBeenCalledExactlyOnceWith("task-a");
  });

  it("resumes a paused task and refreshes it", async () => {
    mocks.detail.data = { ...task, status: "paused" };
    open();

    press("schedule-toggle-status");

    await waitFor(() => expect(mocks.detail.refetch).toHaveBeenCalledOnce());
    expect(mocks.resume).toHaveBeenCalledExactlyOnceWith("task-a");
    expect(mocks.pause).not.toHaveBeenCalled();
  });

  it("deletes the task only once the user confirms", async () => {
    mocks.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    open();

    press("schedule-delete");
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledOnce());
    expect(mocks.remove).not.toHaveBeenCalled();

    press("schedule-delete");
    await waitFor(() => expect(handlers.onBrowse).toHaveBeenCalledOnce());
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith("task-a");
    expect(mocks.confirm.mock.calls[0]?.[0]).toMatchObject({ destructive: true });
  });

  it("names the target agent and opens it when it lives in this workspace", () => {
    const agentId = "11111111-1111-4111-8111-111111111111";
    mocks.agents = [{ id: agentId, serverId: "host-a", workspaceId: "workspace-a", title: "Bot" }];
    mocks.detail.data = { ...task, target: { type: "agent", agentId } };
    open();

    expect(screen.getByTestId("workspace-schedule-details").textContent).toContain("Bot");
    fireEvent.click(screen.getByText(i18n.t("schedules.openAgent")));

    expect(handlers.onOpenAgent).toHaveBeenCalledExactlyOnceWith(agentId);
  });

  it("says when the target agent is gone", () => {
    mocks.detail.data = {
      ...task,
      target: { type: "agent", agentId: "22222222-2222-4222-8222-222222222222" },
    };
    open();

    expect(screen.getByText(new RegExp(i18n.t("schedules.agentUnavailable")))).toBeTruthy();
    expect(screen.queryByText(i18n.t("schedules.openAgent"))).toBeNull();
  });

  it("shows each run's agent, how long it took and when it was due", () => {
    mocks.agents = [
      { id: "agent-1", serverId: "host-a", workspaceId: "workspace-a", title: "Nightly review" },
    ];
    mocks.detail.data = {
      ...task,
      runs: [
        {
          id: "run-1",
          status: "succeeded",
          scheduledFor: "2026-01-02T00:00:00Z",
          startedAt: "2026-01-02T00:05:00Z",
          endedAt: "2026-01-02T00:07:12Z",
          workspaceId: "workspace-a",
          agentId: "agent-1",
          error: null,
          output: null,
        },
      ],
    } as StoredSchedule;
    open();

    const details = screen.getByTestId("schedule-run-details-run-1").textContent ?? "";
    expect(details).toContain("Nightly review");
    expect(details).toContain(i18n.t("schedules.runDetails.duration", { duration: "2m 12s" }));
    expect(details).toContain(
      i18n.t("schedules.runDetails.scheduledFor", {
        time: new Date("2026-01-02T00:00:00Z").toLocaleString(i18n.resolvedLanguage),
      }),
    );
  });

  it("lists runs newest first, expanding one to show its error and agent", () => {
    mocks.detail.data = {
      ...task,
      status: "completed",
      expiresAt: "2026-06-01T00:00:00Z",
      nextRunAt: "2026-05-01T00:00:00Z",
      runs: [
        {
          id: "run-1",
          status: "failed",
          startedAt: "2026-01-02T00:00:00Z",
          workspaceId: "workspace-a",
          agentId: "agent-1",
          error: "Provider crashed",
          output: "Partial output",
        },
        {
          id: "run-2",
          status: "succeeded",
          startedAt: "2026-01-03T00:00:00Z",
          workspaceId: "workspace-b",
          agentId: "agent-2",
        },
      ],
    } as StoredSchedule;
    open();

    const cards = screen.getAllByTestId(/^schedule-run-run-\d$/);
    expect(cards.map((card) => card.getAttribute("data-testid"))).toEqual([
      "schedule-run-run-2",
      "schedule-run-run-1",
    ]);
    expect(screen.getByText("Provider crashed")).toBeTruthy();
    expect(screen.queryByTestId("schedule-run-now")).toBeNull();
    expect(screen.queryByTestId("schedule-run-agent-run-2")).toBeNull();

    press("schedule-run-agent-run-1");
    expect(handlers.onOpenAgent).toHaveBeenCalledExactlyOnceWith("agent-1");

    const toggle = screen.getByTestId("schedule-run-run-1").querySelector('[role="button"]')!;
    expect(screen.queryByTestId("schedule-run-output-run-1")).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByTestId("schedule-run-output-run-1").textContent).toBe("Partial output");
    fireEvent.click(toggle);
    expect(screen.queryByTestId("schedule-run-output-run-1")).toBeNull();
  });
});
