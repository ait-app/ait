/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import type { ScheduleSummary } from "@ait/protocol/schedule/types";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AggregatedSchedule,
  FetchAggregatedSchedulesResult,
} from "@/schedules/aggregated-schedules";
import { schedulesQueryBaseKey } from "@/schedules/aggregated-schedules";
import { useSessionStore } from "@/stores/session-store";
import { useScheduleMutations, type CreateScheduleInput } from "./use-schedule-mutations";

vi.mock("react-i18next", () => ({
  initReactI18next: { type: "3rdParty", init: () => {} },
  useTranslation: () => ({ t: (key: string) => key }),
}));

const SERVER_ID = "host-a";
const LIST_KEY = [...schedulesQueryBaseKey, "all"];
const WORKSPACE_KEY = ["workspace-schedules", SERVER_ID];
const DETAIL_KEY = ["schedule-detail", SERVER_ID, "schedule-1"];

const client = {
  scheduleCreate: vi.fn(),
  scheduleUpdate: vi.fn(),
  schedulePause: vi.fn(),
  scheduleResume: vi.fn(),
  scheduleDelete: vi.fn(),
  scheduleStartRun: vi.fn(),
  scheduleInspect: vi.fn(),
};

function summary(overrides: Partial<ScheduleSummary> = {}): ScheduleSummary {
  return {
    id: "schedule-1",
    name: "Nightly",
    prompt: "Run the task",
    cadence: { type: "every", everyMs: 60_000 },
    target: { type: "new-agent", config: { provider: "codex", cwd: "/tmp/project" } },
    status: "active",
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
    nextRunAt: "2026-07-02T01:00:00.000Z",
    lastRunAt: null,
    pausedAt: null,
    expiresAt: null,
    maxRuns: null,
    ...overrides,
  };
}

function schedule(overrides: Partial<AggregatedSchedule> = {}): AggregatedSchedule {
  return { ...summary(), serverId: SERVER_ID, serverName: "Host A", ...overrides };
}

const sameIdElsewhere = schedule({ serverId: "host-b", serverName: "Host B" });

function loaded(data: AggregatedSchedule[]): FetchAggregatedSchedulesResult {
  return { status: "loaded", data, hostErrors: [] };
}

function mount(initial: AggregatedSchedule[] = [schedule(), sameIdElsewhere]) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  queryClient.setQueryData(LIST_KEY, loaded(initial));
  queryClient.setQueryData(WORKSPACE_KEY, []);
  queryClient.setQueryData(DETAIL_KEY, {});
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const view = renderHook(() => useScheduleMutations({ serverId: SERVER_ID }), { wrapper });
  const listed = () =>
    (queryClient.getQueryData(LIST_KEY) as FetchAggregatedSchedulesResult | undefined)?.data ?? [];
  const isInvalidated = (key: readonly unknown[]) =>
    queryClient.getQueryState(key)?.isInvalidated === true;
  return { view, queryClient, listed, isInvalidated };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-07-05T12:00:00.000Z"));
  for (const mock of Object.values(client)) {
    mock.mockReset();
    mock.mockResolvedValue({ error: null });
  }
  useSessionStore.setState((state) => ({ ...state, sessions: {} }));
  useSessionStore.getState().initializeSession(SERVER_ID, client as unknown as DaemonClient);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useSessionStore.setState((state) => ({ ...state, sessions: {} }));
});

describe("useScheduleMutations pause, resume and delete", () => {
  it("shows a schedule as paused before the host answers, on this host only", async () => {
    const settled = Promise.withResolvers<{ error: null }>();
    client.schedulePause.mockReturnValue(settled.promise);
    const { view, listed, isInvalidated } = mount();

    let pending = Promise.resolve();
    act(() => {
      pending = view.result.current.pauseSchedule("schedule-1");
    });
    await waitFor(() => expect(client.schedulePause).toHaveBeenCalledWith({ id: "schedule-1" }));

    expect(listed()).toEqual([
      schedule({ status: "paused", pausedAt: "2026-07-05T12:00:00.000Z" }),
      sameIdElsewhere,
    ]);
    expect(isInvalidated(LIST_KEY)).toBe(false);

    settled.resolve({ error: null });
    await act(async () => {
      await pending;
    });
    expect(listed()[0]?.status).toBe("paused");
    expect(isInvalidated(LIST_KEY)).toBe(true);
    expect(isInvalidated(WORKSPACE_KEY)).toBe(true);
    expect(isInvalidated(DETAIL_KEY)).toBe(true);
  });

  it("restores the list when a pause is refused", async () => {
    client.schedulePause.mockResolvedValue({ error: "schedule is running" });
    const { view, listed, isInvalidated } = mount();

    await act(async () => {
      await expect(view.result.current.pauseSchedule("schedule-1")).rejects.toThrow(
        "schedule is running",
      );
    });

    expect(listed()).toEqual([schedule(), sameIdElsewhere]);
    expect(isInvalidated(LIST_KEY)).toBe(true);
  });

  it("resumes a paused schedule and clears its pause time", async () => {
    const paused = schedule({ status: "paused", pausedAt: "2026-07-04T00:00:00.000Z" });
    const { view, listed } = mount([paused]);

    await act(async () => {
      await view.result.current.resumeSchedule("schedule-1");
    });

    expect(client.scheduleResume).toHaveBeenCalledWith({ id: "schedule-1" });
    expect(listed()).toEqual([schedule({ status: "active", pausedAt: null })]);
  });

  it("restores a paused schedule when resuming fails", async () => {
    const paused = schedule({ status: "paused", pausedAt: "2026-07-04T00:00:00.000Z" });
    client.scheduleResume.mockRejectedValue(new Error("offline"));
    const { view, listed } = mount([paused]);

    await act(async () => {
      await expect(view.result.current.resumeSchedule("schedule-1")).rejects.toThrow("offline");
    });

    expect(listed()).toEqual([paused]);
  });

  it("removes a deleted schedule at once and brings it back if the host refuses", async () => {
    const { view, listed } = mount();

    await act(async () => {
      await view.result.current.deleteSchedule("schedule-1");
    });
    expect(client.scheduleDelete).toHaveBeenCalledWith({ id: "schedule-1" });
    expect(listed()).toEqual([sameIdElsewhere]);

    const second = mount();
    client.scheduleDelete.mockResolvedValue({ error: "not allowed" });
    await act(async () => {
      await expect(second.view.result.current.deleteSchedule("schedule-1")).rejects.toThrow(
        "not allowed",
      );
    });
    expect(second.listed()).toEqual([schedule(), sameIdElsewhere]);
  });

  it("leaves a list that is still connecting alone", async () => {
    const { view, queryClient } = mount();
    const connectingKey = [...schedulesQueryBaseKey, "connecting"];
    queryClient.setQueryData(connectingKey, { status: "connecting" });

    await act(async () => {
      await view.result.current.deleteSchedule("schedule-1");
    });

    expect(queryClient.getQueryData(connectingKey)).toEqual({ status: "connecting" });
  });
});

describe("useScheduleMutations create, update and run", () => {
  const input: CreateScheduleInput = {
    workspaceId: "ws-1",
    name: "Nightly",
    prompt: "Run the task",
    cadence: { type: "every", everyMs: 60_000 },
    target: { type: "new-agent", config: { provider: "codex", cwd: "/tmp/project" } },
  };

  it("returns the created schedule and reports creation in progress", async () => {
    const settled = Promise.withResolvers<{ error: null; schedule: ScheduleSummary }>();
    client.scheduleCreate.mockReturnValue(settled.promise);
    const { view, isInvalidated } = mount();
    expect(view.result.current.isCreating).toBe(false);

    let pending = Promise.resolve<ScheduleSummary | null>(null);
    act(() => {
      pending = view.result.current.createSchedule(input);
    });
    await waitFor(() => expect(view.result.current.isCreating).toBe(true));
    expect(client.scheduleCreate).toHaveBeenCalledWith(input);

    const created = summary({ id: "schedule-2" });
    settled.resolve({ error: null, schedule: created });
    await act(async () => {
      await expect(pending).resolves.toBe(created);
    });
    await waitFor(() => expect(view.result.current.isCreating).toBe(false));
    expect(isInvalidated(LIST_KEY)).toBe(true);
  });

  it("rejects a create the host refused or answered without a schedule", async () => {
    const { view } = mount();

    client.scheduleCreate.mockResolvedValueOnce({ error: "invalid cadence", schedule: null });
    await act(async () => {
      await expect(view.result.current.createSchedule(input)).rejects.toThrow("invalid cadence");
    });

    client.scheduleCreate.mockResolvedValueOnce({ error: null, schedule: null });
    await act(async () => {
      await expect(view.result.current.createSchedule(input)).rejects.toThrow(
        "schedules.loadError",
      );
    });
  });

  it("updates a schedule and refreshes every schedule view", async () => {
    const { view, isInvalidated } = mount();
    const update = { id: "schedule-1", name: "Weekly" };

    await act(async () => {
      await view.result.current.updateSchedule(update);
    });
    expect(client.scheduleUpdate).toHaveBeenCalledWith(update);
    expect(isInvalidated(DETAIL_KEY)).toBe(true);

    client.scheduleUpdate.mockResolvedValue({ error: "name taken" });
    await act(async () => {
      await expect(view.result.current.updateSchedule(update)).rejects.toThrow("name taken");
    });
  });

  it("runs a schedule immediately", async () => {
    const { view, listed } = mount();

    await act(async () => {
      await view.result.current.runScheduleNow("schedule-1");
    });
    expect(client.scheduleStartRun).toHaveBeenCalledWith({ id: "schedule-1" });
    expect(listed()).toEqual([schedule(), sameIdElsewhere]);

    client.scheduleStartRun.mockResolvedValue({ error: "already running" });
    await act(async () => {
      await expect(view.result.current.runScheduleNow("schedule-1")).rejects.toThrow(
        "already running",
      );
    });
  });

  it("follows a started run and refreshes the lists when it ends", async () => {
    const run = {
      id: "run-1",
      scheduledFor: "2026-07-01T00:00:00.000Z",
      startedAt: "2026-07-01T00:00:00.000Z",
      endedAt: null,
      status: "running" as const,
      agentId: null,
      output: null,
      error: null,
    };
    const running = { ...summary(), runs: [run] };
    const ended = { ...summary(), runs: [{ ...run, status: "succeeded" as const }] };
    const inspected = Promise.withResolvers<{ schedule: typeof ended; error: null }>();
    client.scheduleStartRun.mockResolvedValue({ schedule: running, error: null });
    client.scheduleInspect.mockReturnValue(inspected.promise);
    const { view, queryClient, isInvalidated } = mount();

    await act(async () => {
      await view.result.current.runScheduleNow("schedule-1");
    });
    expect(queryClient.getQueryData(DETAIL_KEY)).toEqual(running);
    expect(view.result.current.isRunningNow).toBe(false);

    queryClient.setQueryData(WORKSPACE_KEY, []);
    expect(isInvalidated(WORKSPACE_KEY)).toBe(false);
    await act(async () => inspected.resolve({ schedule: ended, error: null }));
    await waitFor(() => expect(isInvalidated(WORKSPACE_KEY)).toBe(true));
  });

  it("fails every mutation while the host is disconnected", async () => {
    useSessionStore.setState((state) => ({ ...state, sessions: {} }));
    const { view, listed } = mount();
    const unavailable = "common.errors.daemonClientUnavailable";

    await act(async () => {
      await expect(view.result.current.createSchedule(input)).rejects.toThrow(unavailable);
      await expect(view.result.current.runScheduleNow("schedule-1")).rejects.toThrow(unavailable);
      await expect(view.result.current.deleteSchedule("schedule-1")).rejects.toThrow(unavailable);
    });

    expect(listed()).toEqual([schedule(), sameIdElsewhere]);
  });
});
