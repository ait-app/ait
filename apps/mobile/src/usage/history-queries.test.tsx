/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HistoryRange, LedgerRow } from "./history-model";
import { useUsageHistory, useUsageHistoryHosts } from "./history-queries";

const runtime = vi.hoisted(() => ({
  hosts: [] as { serverId: string; label: string }[],
  online: new Set<string>(),
  /** Hosts that have said whether they keep a ledger; absent means not yet known. */
  ledger: new Map<string, boolean>(),
  clients: new Map<string, unknown>(),
  retryConnection: vi.fn(),
}));

vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getClient: (serverId: string) => runtime.clients.get(serverId) ?? null,
    retryConnection: runtime.retryConnection,
  }),
  useHosts: () => runtime.hosts,
  useHostRuntimeConnectionStatuses: (serverIds: readonly string[]) =>
    new Map(serverIds.map((id) => [id, runtime.online.has(id) ? "online" : "offline"])),
}));

vi.mock("@/runtime/host-features", () => ({
  useHostFeatureAvailabilityMap: (serverIds: readonly string[]) =>
    new Map(serverIds.map((id) => [id, runtime.ledger.get(id) ?? null])),
}));

const NOW = Date.parse("2026-11-11T12:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;

function row(key: LedgerRow["key"], figures: Partial<LedgerRow> = {}): LedgerRow {
  return {
    key,
    calls: 1,
    failedCalls: 0,
    requests: 1,
    inputTokens: 100,
    outputTokens: 50,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reportedCostUsd: 0,
    costReportedRequests: 0,
    lowerBoundCalls: 0,
    missingCalls: 0,
    ...figures,
  };
}

interface LedgerRequest {
  from: number;
  to: number;
  groupBy: string[];
}

function ledgerClient(answer: (request: LedgerRequest) => Promise<LedgerRow[]>) {
  const listUsageLedger = vi.fn(async (request: LedgerRequest) => ({
    requestId: "r",
    rows: await answer(request),
    since: request.from - 1,
  }));
  return { listUsageLedger };
}

/** Model rows for the provider-and-model summary, day rows for the per-day one. */
function answering(modelRows: LedgerRow[], dayRows: LedgerRow[]) {
  return ledgerClient(async (request) => (request.groupBy.includes("day") ? dayRows : modelRows));
}

let queryClient: QueryClient;

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  // No retry delay: a retried request is sent as soon as the failed one settles.
  queryClient = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  runtime.clients = new Map();
  runtime.hosts = [{ serverId: "laptop", label: "Laptop" }];
  runtime.online = new Set(["laptop"]);
  runtime.ledger = new Map([["laptop", true]]);
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("useUsageHistoryHosts", () => {
  it("lists every host with its connection and what it has said about its ledger", () => {
    runtime.hosts = [
      { serverId: "laptop", label: "Laptop" },
      { serverId: "old", label: "Old daemon" },
      { serverId: "away", label: "Away" },
    ];
    runtime.online = new Set(["laptop", "old"]);
    runtime.ledger = new Map([
      ["laptop", true],
      ["old", false],
    ]);

    const { result } = renderHook(() => useUsageHistoryHosts(), { wrapper });

    expect(result.current).toEqual([
      { serverId: "laptop", label: "Laptop", isConnected: true, supportsLedger: true },
      { serverId: "old", label: "Old daemon", isConnected: true, supportsLedger: false },
      { serverId: "away", label: "Away", isConnected: false, supportsLedger: null },
    ]);
  });
});

describe("useUsageHistory", () => {
  it("asks the host for both summaries of the range ending now and combines them", async () => {
    const client = answering(
      [
        row({ provider: "claude", model: "opus" }),
        row({ provider: "claude", model: "sonnet" }, { inputTokens: 1_000 }),
      ],
      [row({ day: "2026-11-10" })],
    );
    runtime.clients.set("laptop", client);

    const { result } = renderHook(() => useUsageHistory("laptop", "7d"), { wrapper });
    expect(result.current.history.loading).toBe(1);

    await waitFor(() => expect(result.current.history.answered).toBe(1));
    expect(client.listUsageLedger).toHaveBeenCalledTimes(2);
    expect(client.listUsageLedger).toHaveBeenCalledWith({
      from: NOW - 7 * DAY_MS,
      to: NOW,
      groupBy: ["provider", "model"],
    });
    expect(client.listUsageLedger).toHaveBeenCalledWith({
      from: NOW - 7 * DAY_MS,
      to: NOW,
      groupBy: ["day"],
    });
    const { history } = result.current;
    expect(history.byModel.map((entry) => entry.key.model)).toEqual(["sonnet", "opus"]);
    expect(history.byProvider).toHaveLength(1);
    expect(history.byProvider[0]).toMatchObject({ key: { provider: "claude" }, calls: 2 });
    expect(history.byDay.map((entry) => entry.key.day)).toEqual(["2026-11-10"]);
    expect(history.totals.inputTokens).toBe(1_100);
    // The ledger started before the range, so nothing in the range is missing.
    expect(history.recordedSince).toBeNull();
  });

  it("asks again for another range rather than showing the previous range's figures", async () => {
    const client = ledgerClient(async (request) =>
      request.groupBy.includes("day")
        ? []
        : [
            row(
              { provider: "codex", model: "gpt" },
              { calls: (request.to - request.from) / DAY_MS },
            ),
          ],
    );
    runtime.clients.set("laptop", client);

    const { result, rerender } = renderHook(
      ({ range }: { range: HistoryRange }) => useUsageHistory("laptop", range),
      { wrapper, initialProps: { range: "24h" } },
    );
    await waitFor(() => expect(result.current.history.answered).toBe(1));
    expect(result.current.history.totals.calls).toBe(1);

    rerender({ range: "30d" });
    expect(result.current.history.answered).toBe(0);
    expect(result.current.history.loading).toBe(1);
    await waitFor(() => expect(result.current.history.answered).toBe(1));
    expect(result.current.history.totals.calls).toBe(30);
  });

  it("does not ask an offline host, lists it as unreachable, and reconnects it on refresh", () => {
    const client = answering([], []);
    runtime.clients.set("laptop", client);
    runtime.online = new Set();

    const { result } = renderHook(() => useUsageHistory("laptop", "7d"), { wrapper });

    expect(result.current.history.unreachable).toEqual(["Laptop"]);
    expect(result.current.history.loading).toBe(0);
    expect(client.listUsageLedger).not.toHaveBeenCalled();

    act(() => result.current.refresh());
    expect(runtime.retryConnection).toHaveBeenCalledExactlyOnceWith("laptop");
    expect(client.listUsageLedger).not.toHaveBeenCalled();
  });

  it("does not ask a host that has not said it keeps a ledger", () => {
    const client = answering([], []);
    runtime.clients.set("laptop", client);
    runtime.ledger = new Map();

    const { result } = renderHook(() => useUsageHistory("laptop", "7d"), { wrapper });

    expect(result.current.history).toMatchObject({ answered: 0, loading: 0, unreachable: [] });
    expect(client.listUsageLedger).not.toHaveBeenCalled();
  });

  it("has an empty history for a host that is not in the list", () => {
    const { result } = renderHook(() => useUsageHistory("unknown", "7d"), { wrapper });

    expect(result.current.history).toMatchObject({
      answered: 0,
      loading: 0,
      unreachable: [],
      failed: [],
      notRecorded: [],
    });
    act(() => result.current.refresh());
    expect(runtime.retryConnection).not.toHaveBeenCalled();
  });

  it("refetches both summaries of a connected host on refresh", async () => {
    let calls = 1;
    const client = ledgerClient(async (request) =>
      request.groupBy.includes("day") ? [] : [row({ provider: "codex", model: "gpt" }, { calls })],
    );
    runtime.clients.set("laptop", client);

    const { result } = renderHook(() => useUsageHistory("laptop", "7d"), { wrapper });
    await waitFor(() => expect(result.current.history.answered).toBe(1));
    expect(result.current.history.totals.calls).toBe(1);

    calls = 5;
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.history.totals.calls).toBe(5));
    expect(client.listUsageLedger).toHaveBeenCalledTimes(4);
    expect(runtime.retryConnection).not.toHaveBeenCalled();
  });

  it("retries a failed summary twice before reporting the host as failed", async () => {
    const client = ledgerClient(async () => {
      throw new Error("disk full");
    });
    runtime.clients.set("laptop", client);

    const { result } = renderHook(() => useUsageHistory("laptop", "7d"), { wrapper });

    await waitFor(() =>
      expect(result.current.history.failed).toEqual([{ label: "Laptop", message: "disk full" }]),
    );
    // Two summaries, each sent once and retried twice.
    expect(client.listUsageLedger).toHaveBeenCalledTimes(6);
  });

  it("does not retry a host that answers that it keeps no ledger", async () => {
    const client = ledgerClient(async () => {
      throw Object.assign(new Error("no ledger"), { code: "unsupported_capability" });
    });
    runtime.clients.set("laptop", client);

    const { result } = renderHook(() => useUsageHistory("laptop", "7d"), { wrapper });

    await waitFor(() => expect(result.current.history.notRecorded).toEqual(["Laptop"]));
    expect(result.current.history.failed).toEqual([]);
    expect(client.listUsageLedger).toHaveBeenCalledTimes(2);
  });

  it("fails with the client-unavailable message when the host has no client", async () => {
    const { result } = renderHook(() => useUsageHistory("laptop", "7d"), { wrapper });

    await waitFor(() =>
      expect(result.current.history.failed).toEqual([
        { label: "Laptop", message: "Host connection is not ready" },
      ]),
    );
  });
});
