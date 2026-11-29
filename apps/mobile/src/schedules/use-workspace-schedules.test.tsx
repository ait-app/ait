// @vitest-environment jsdom
import "@/test/window-local-storage";
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { useSessionStore } from "@/stores/session-store";
import { useScheduleDetail, useWorkspaceSchedules } from "./use-workspace-schedules";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async () => null,
    setItem: async () => {},
    removeItem: async () => {},
  },
}));

const client = {
  scheduleList: vi.fn(),
  scheduleInspect: vi.fn(),
};
const initialSessions = useSessionStore.getState().sessions;
let queryClient: QueryClient;

function connect(serverId = "local") {
  act(() => {
    useSessionStore.setState({
      sessions: { [serverId]: { client } },
    } as unknown as Partial<ReturnType<typeof useSessionStore.getState>>);
  });
}

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

/** The interval react-query would use for the detail query in its current state. */
function detailRefetchInterval(scheduleId: string) {
  const query = queryClient.getQueryCache().find({
    queryKey: ["schedule-detail", "local", scheduleId],
  })!;
  const interval = (query.observers[0]!.options as { refetchInterval: unknown }).refetchInterval;
  return typeof interval === "function" ? interval(query) : interval;
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  act(() => {
    useSessionStore.setState({ sessions: initialSessions });
  });
  vi.clearAllMocks();
});

describe("useWorkspaceSchedules", () => {
  it("lists the workspace's schedules from its host", async () => {
    const schedules = [{ id: "s1" }, { id: "s2" }];
    client.scheduleList.mockResolvedValue({ schedules, error: null });
    connect();
    const { result } = renderHook(() => useWorkspaceSchedules("local", "ws-1"), { wrapper });

    await waitFor(() => expect(result.current.data).toEqual(schedules));
    expect(client.scheduleList).toHaveBeenCalledExactlyOnceWith({ workspaceId: "ws-1" });
  });

  it("surfaces the host's error", async () => {
    client.scheduleList.mockResolvedValue({ schedules: [], error: "schedule store locked" });
    connect();
    const { result } = renderHook(() => useWorkspaceSchedules("local", "ws-1"), { wrapper });

    await waitFor(() => expect(result.current.error?.message).toBe("schedule store locked"));
  });

  it("waits for a host client and stays idle while disabled", () => {
    const offline = renderHook(() => useWorkspaceSchedules("local", "ws-1"), { wrapper });
    expect(offline.result.current.fetchStatus).toBe("idle");
    offline.unmount();

    connect();
    const disabled = renderHook(() => useWorkspaceSchedules("local", "ws-1", false), { wrapper });
    expect(disabled.result.current.fetchStatus).toBe("idle");
    expect(client.scheduleList).not.toHaveBeenCalled();
  });

  it("fails a forced refetch when the host client is gone", async () => {
    const { result } = renderHook(() => useWorkspaceSchedules("local", "ws-1"), { wrapper });
    let refetched: Awaited<ReturnType<typeof result.current.refetch>> | undefined;
    await act(async () => {
      refetched = await result.current.refetch();
    });
    expect(refetched!.error?.message).toBe("Daemon client unavailable");
  });
});

describe("useScheduleDetail", () => {
  it("loads one schedule and polls faster while a run is in progress", async () => {
    const schedule = { id: "s1", runs: [{ status: "completed" }] };
    client.scheduleInspect.mockResolvedValue({ schedule, error: null });
    connect();
    const { result } = renderHook(() => useScheduleDetail("local", "s1"), { wrapper });

    await waitFor(() => expect(result.current.data).toEqual(schedule));
    expect(client.scheduleInspect).toHaveBeenCalledExactlyOnceWith({ id: "s1" });
    expect(detailRefetchInterval("s1")).toBe(5_000);

    client.scheduleInspect.mockResolvedValue({
      schedule: { id: "s1", runs: [{ status: "completed" }, { status: "running" }] },
      error: null,
    });
    await act(async () => {
      await result.current.refetch();
    });
    expect(detailRefetchInterval("s1")).toBe(1_000);
  });

  it("does not poll while disabled", () => {
    connect();
    renderHook(() => useScheduleDetail("local", "s1", false), { wrapper });
    expect(detailRefetchInterval("s1")).toBe(false);
    expect(client.scheduleInspect).not.toHaveBeenCalled();
  });

  it("stays idle without a schedule id", () => {
    connect();
    const { result } = renderHook(() => useScheduleDetail("local", undefined), { wrapper });
    expect(result.current.fetchStatus).toBe("idle");
    expect(client.scheduleInspect).not.toHaveBeenCalled();
  });

  it("fails a forced refetch without a schedule id", async () => {
    connect();
    const { result } = renderHook(() => useScheduleDetail("local", undefined), { wrapper });
    let refetched: Awaited<ReturnType<typeof result.current.refetch>> | undefined;
    await act(async () => {
      refetched = await result.current.refetch();
    });
    expect(refetched!.error?.message).toBe("Daemon client unavailable");
  });

  it("surfaces the host's error and a missing schedule", async () => {
    client.scheduleInspect.mockResolvedValue({ schedule: null, error: "inspect failed" });
    connect();
    const failed = renderHook(() => useScheduleDetail("local", "s1"), { wrapper });
    await waitFor(() => expect(failed.result.current.error?.message).toBe("inspect failed"));
    failed.unmount();

    client.scheduleInspect.mockResolvedValue({ schedule: null, error: null });
    const missing = renderHook(() => useScheduleDetail("local", "s2"), { wrapper });
    await waitFor(() =>
      expect(missing.result.current.error?.message).toBe("Unable to load this schedule"),
    );
  });
});
