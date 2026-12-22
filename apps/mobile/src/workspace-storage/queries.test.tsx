// @vitest-environment jsdom
import React, { type ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useWorkspaceStorage } from "./queries";

const state = vi.hoisted(() => ({
  connected: true,
  supported: true,
  hosts: [] as unknown[],
  client: {
    getWorkspaceStorage: vi.fn(),
    scanWorkspaceStorage: vi.fn(),
  } as null | { getWorkspaceStorage: () => unknown; scanWorkspaceStorage: () => unknown },
}));
vi.mock("@/hooks/use-app-visible", () => ({ useAppVisible: () => true }));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => state.supported }));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeIsConnected: () => state.connected,
  useHosts: () => state.hosts,
  getHostRuntimeStore: () => ({ getClient: () => state.client }),
}));

const get = vi.fn();
const scan = vi.fn();
const IDLE = { requestId: "r", state: "idle", startedAt: null, completedAt: null, entries: [] };
const ENTRY = {
  workspaceId: "wks_1",
  path: "/worktrees/blue-fox",
  reclaimPath: "/worktrees/blue-fox",
  status: "pending",
  bytes: null,
  truncated: false,
};
const SCANNING = {
  ...IDLE,
  state: "scanning",
  startedAt: "2026-12-22T10:00:00Z",
  entries: [ENTRY],
};
const COMPLETE = {
  ...SCANNING,
  state: "complete",
  completedAt: "2026-12-22T10:00:09Z",
  entries: [{ ...ENTRY, status: "measured", bytes: 4096 }],
};

let queryClient: QueryClient;
function renderStorage() {
  return renderHook(() => useWorkspaceStorage("host"), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.useFakeTimers();
  state.connected = true;
  state.supported = true;
  state.hosts = [{ serverId: "host", connections: [{ type: "directTcp" }] }];
  state.client = { getWorkspaceStorage: get, scanWorkspaceStorage: scan };
  get.mockReset().mockResolvedValue(IDLE);
  scan.mockReset().mockResolvedValue(SCANNING);
  queryClient = new QueryClient();
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("reads the last scan once and measures nothing until asked", async () => {
  const { result } = renderStorage();
  expect(result.current.loading).toBe(true);
  await act(() => vi.advanceTimersByTimeAsync(1)); // virtual time
  expect(result.current).toMatchObject({ loading: false, scanning: false, error: null });
  expect(result.current.storage).toEqual({
    state: "idle",
    startedAt: null,
    completedAt: null,
    entries: [],
  });
  await act(() => vi.advanceTimersByTimeAsync(10_000)); // virtual time
  expect(get).toHaveBeenCalledOnce();
  expect(scan).not.toHaveBeenCalled();
});

it("polls a scan it started until the host reports it complete", async () => {
  const { result } = renderStorage();
  await act(() => vi.advanceTimersByTimeAsync(1)); // virtual time
  get.mockResolvedValue(SCANNING);
  await act(() => result.current.scan());
  expect(scan).toHaveBeenCalledOnce();
  expect(result.current.scanning).toBe(true);
  expect(result.current.storage?.entries).toEqual([ENTRY]);

  await act(() => vi.advanceTimersByTimeAsync(2_000)); // virtual time
  expect(get.mock.calls.length).toBeGreaterThanOrEqual(3);
  expect(result.current.scanning).toBe(true);

  get.mockResolvedValue(COMPLETE);
  await act(() => vi.advanceTimersByTimeAsync(1_500)); // virtual time
  expect(result.current.scanning).toBe(false);
  expect(result.current.storage).toMatchObject({
    state: "complete",
    entries: [{ workspaceId: "wks_1", status: "measured", bytes: 4096 }],
  });
  const reads = get.mock.calls.length;
  await act(() => vi.advanceTimersByTimeAsync(10_000)); // virtual time
  expect(get).toHaveBeenCalledTimes(reads);
});

it("follows a scan another client started", async () => {
  get.mockResolvedValue(SCANNING);
  const { result } = renderStorage();
  await act(() => vi.advanceTimersByTimeAsync(1)); // virtual time
  expect(result.current.scanning).toBe(true);
  get.mockResolvedValue(COMPLETE);
  await act(() => vi.advanceTimersByTimeAsync(1_500)); // virtual time
  expect(result.current.storage?.state).toBe("complete");
  expect(scan).not.toHaveBeenCalled();
});

it("reports a scan the host refused and keeps the last result", async () => {
  get.mockResolvedValue(COMPLETE);
  const { result } = renderStorage();
  await act(() => vi.advanceTimersByTimeAsync(1)); // virtual time
  scan.mockRejectedValue(new Error("Server is draining"));
  await act(() => result.current.scan());
  expect(result.current).toMatchObject({ scanning: false, error: "Server is draining" });
  expect(result.current.storage?.state).toBe("complete");
  scan.mockResolvedValue(SCANNING);
  await act(() => result.current.scan());
  expect(result.current.error).toBeNull();
});

it.each([
  ["an offline host", { connected: false, supported: true }],
  ["a host without the methods", { connected: true, supported: false }],
])("asks nothing of %s", async (_name, host) => {
  Object.assign(state, host);
  const { result } = renderStorage();
  await act(() => vi.advanceTimersByTimeAsync(5_000)); // virtual time
  expect(get).not.toHaveBeenCalled();
  expect(result.current).toMatchObject({ ...host, storage: null, loading: false });
});

it.each([
  ["the whole host", "node", false],
  ["one project", "project", true],
  ["one workspace", "workspace", true],
])(
  "tells a guest of %s apart from a host to update",
  async (_name, shareResourceKind, restricted) => {
    // The host offers storage to whole-host operators only, so a scoped guest has no such feature.
    state.supported = !restricted;
    state.hosts = [
      {
        serverId: "host",
        connections: [{ type: "accountRelay", shareId: "share_1", shareResourceKind }],
      },
    ];
    const { result } = renderStorage();
    await act(() => vi.advanceTimersByTimeAsync(1)); // virtual time
    expect(result.current.restricted).toBe(restricted);
    expect(get).toHaveBeenCalledTimes(restricted ? 0 : 1);
  },
);

it("does not call its own host restricted", async () => {
  const { result } = renderStorage();
  await act(() => vi.advanceTimersByTimeAsync(1)); // virtual time
  expect(result.current.restricted).toBe(false);
});

it("does nothing when the connection is gone by the time a scan is asked for", async () => {
  const { result } = renderStorage();
  await act(() => vi.advanceTimersByTimeAsync(1)); // virtual time
  state.client = null;
  await act(() => result.current.scan());
  expect(scan).not.toHaveBeenCalled();
  expect(result.current.scanning).toBe(false);
});
