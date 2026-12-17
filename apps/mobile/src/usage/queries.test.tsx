/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderUsage } from "@ait/protocol/messages";
import { i18n } from "@/i18n/i18next";
import {
  useAgentUsage,
  useHostReportsUsage,
  useHostUsage,
  useReportRefresh,
  useUsageHostReports,
  useUsageHosts,
} from "./queries";
import type { UsageReportEntry } from "./types";

interface TestHost {
  serverId: string;
  label: string;
}

const runtime = vi.hoisted(() => ({
  hosts: [] as { serverId: string; label: string }[],
  online: new Set<string>(),
  supported: new Set<string>(),
  clients: new Map<string, unknown>(),
}));

vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getClient: (serverId: string) => runtime.clients.get(serverId) ?? null,
  }),
  useHosts: () => runtime.hosts,
  useHostRuntimeIsConnected: (serverId: string) => runtime.online.has(serverId),
  useHostRuntimeConnectionStatuses: (serverIds: readonly string[]) =>
    new Map(serverIds.map((id) => [id, runtime.online.has(id) ? "online" : "offline"])),
}));

vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (serverId: string) => runtime.supported.has(serverId),
  useHostFeatureMap: (serverIds: readonly string[]) =>
    new Map(serverIds.map((id) => [id, runtime.supported.has(id)])),
}));

const FETCHED_AT = "2026-10-10T00:00:00Z";

function provider(providerId: string, extra: Partial<ProviderUsage> = {}): ProviderUsage {
  return {
    providerId,
    displayName: providerId.toUpperCase(),
    status: "available",
    planLabel: null,
    windows: [{ id: "primary", label: "Session", usedPct: 10 }],
    ...extra,
  };
}

interface UsageRequest {
  agentId?: string;
  forceRefresh?: boolean;
  providerId?: string;
}

function usageClient(answer: (request: UsageRequest) => Promise<ProviderUsage[]>) {
  const listProviderUsage = vi.fn(async (request: UsageRequest) => ({
    providers: await answer(request),
    fetchedAt: FETCHED_AT,
  }));
  return { listProviderUsage };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let queryClient: QueryClient;

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

function setHosts(hosts: TestHost[], options: { online?: string[]; supported?: string[] } = {}) {
  runtime.hosts = hosts;
  runtime.online = new Set(options.online ?? hosts.map((host) => host.serverId));
  runtime.supported = new Set(options.supported ?? hosts.map((host) => host.serverId));
}

function reportIds(reports: readonly UsageReportEntry[] | undefined) {
  return reports?.map((report) => report.id);
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  runtime.clients = new Map();
  setHosts([{ serverId: "laptop", label: "Laptop" }]);
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.clearAllMocks();
});

describe("useHostUsage", () => {
  it("loads the host's reports from the daemon cache and hides unavailable sources", async () => {
    const client = usageClient(async () => [
      provider("codex", { accountLabel: "me@example.test" }),
      provider("gone", { status: "unavailable" }),
    ]);
    runtime.clients.set("laptop", client);

    const { result } = renderHook(() => useHostUsage("laptop"), { wrapper });
    expect(result.current.view).toEqual({ kind: "loading" });

    await waitFor(() => expect(result.current.view.kind).toBe("ready"));
    expect(result.current.view).toMatchObject({ kind: "ready", isRefreshing: false });
    const view = result.current.view;
    expect(view.kind === "ready" ? view.reports : []).toEqual([
      expect.objectContaining({
        id: "codex",
        sourceLabel: "CODEX",
        account: { label: "me@example.test" },
        fetchedAt: FETCHED_AT,
      }),
    ]);
    expect(client.listProviderUsage).toHaveBeenCalledExactlyOnceWith({
      agentId: undefined,
      forceRefresh: false,
    });
  });

  it("names the host by its label when it is offline, and does not ask it for usage", () => {
    const client = usageClient(async () => []);
    runtime.clients.set("laptop", client);
    setHosts([{ serverId: "laptop", label: "Laptop" }], { online: [] });

    const { result } = renderHook(() => useHostUsage("laptop"), { wrapper });

    expect(result.current.view.kind).toBe("unavailable");
    expect(result.current.view).toMatchObject({ message: expect.stringContaining("Laptop") });
    expect(client.listProviderUsage).not.toHaveBeenCalled();
  });

  it("falls back to the server ID for an unknown host that cannot report usage", () => {
    setHosts([], { online: ["ghost"], supported: [] });

    const { result } = renderHook(() => useHostUsage("ghost"), { wrapper });

    expect(result.current.view.kind).toBe("unavailable");
    expect(result.current.view).toMatchObject({ message: expect.stringContaining("ghost") });
  });

  it("reports a missing client as a load error", async () => {
    const { result } = renderHook(() => useHostUsage("laptop"), { wrapper });

    await waitFor(() => expect(result.current.view.kind).toBe("error"));
    expect(result.current.view).toEqual({ kind: "error", message: "Host connection is not ready" });
  });

  it("bypasses the daemon cache on refresh and keeps the displayed order", async () => {
    let round = 0;
    const client = usageClient(async () => {
      round += 1;
      return round === 1
        ? [provider("codex"), provider("claude")]
        : [
            provider("claude", { fetchedAt: "2026-10-10T00:05:00Z" }),
            provider("codex", { fetchedAt: "2026-10-10T00:05:00Z" }),
            provider("gemini"),
          ];
    });
    runtime.clients.set("laptop", client);

    const { result } = renderHook(() => useHostUsage("laptop"), { wrapper });
    await waitFor(() => expect(result.current.view.kind).toBe("ready"));

    act(() => result.current.refresh());
    await waitFor(() => expect(client.listProviderUsage).toHaveBeenCalledTimes(2));
    expect(client.listProviderUsage).toHaveBeenLastCalledWith({
      agentId: undefined,
      forceRefresh: true,
    });
    await waitFor(() => {
      const view = result.current.view;
      expect(reportIds(view.kind === "ready" ? view.reports : undefined)).toEqual([
        "codex",
        "claude",
        "gemini",
      ]);
    });
    const view = result.current.view;
    expect(view.kind === "ready" ? view.reports[0].fetchedAt : null).toBe("2026-10-10T00:05:00Z");
  });

  it("keeps the reports on screen when a refresh fails", async () => {
    let round = 0;
    const client = usageClient(async () => {
      round += 1;
      if (round > 1) throw new Error("daemon went away");
      return [provider("codex")];
    });
    runtime.clients.set("laptop", client);

    const { result } = renderHook(() => useHostUsage("laptop"), { wrapper });
    await waitFor(() => expect(result.current.view.kind).toBe("ready"));

    act(() => result.current.refresh());
    await waitFor(() => expect(client.listProviderUsage).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(result.current.view).toMatchObject({ kind: "ready", isRefreshing: false }),
    );
    const view = result.current.view;
    expect(reportIds(view.kind === "ready" ? view.reports : undefined)).toEqual(["codex"]);
  });
});

describe("useUsageHostReports", () => {
  it("has no reports and asks nothing without a host", () => {
    const client = usageClient(async () => [provider("codex")]);
    runtime.clients.set("laptop", client);

    const { result } = renderHook(() => useUsageHostReports(null), { wrapper });

    expect(result.current).toEqual([]);
    expect(client.listProviderUsage).not.toHaveBeenCalled();
  });

  it("clears both views while switching hosts and hides the summary without a host", async () => {
    setHosts([
      { serverId: "laptop", label: "Laptop" },
      { serverId: "server", label: "Server" },
    ]);
    const pending = deferred<ProviderUsage[]>();
    runtime.clients.set(
      "laptop",
      usageClient(async () => [provider("codex")]),
    );
    runtime.clients.set(
      "server",
      usageClient(() => pending.promise),
    );
    const { result, rerender } = renderHook(
      (id: string | null) => ({
        summary: useUsageHostReports(id),
        page: useHostUsage(id ?? "server").view,
      }),
      { wrapper, initialProps: "laptop" as string | null },
    );
    await waitFor(() => expect(reportIds(result.current.summary)).toEqual(["codex"]));

    rerender("server");
    expect(result.current.summary).toEqual([]);
    expect(result.current.page.kind).toBe("loading");
    pending.resolve([provider("claude")]);
    await waitFor(() => expect(reportIds(result.current.summary)).toEqual(["claude"]));

    rerender(null);
    expect(result.current.summary).toEqual([]);
  });

  it.each(["online", "supported"] as const)(
    "hides cached usage when the host is no longer %s",
    async (flag) => {
      const client = usageClient(async () => [provider("codex")]);
      runtime.clients.set("laptop", client);
      const { result, rerender } = renderHook(() => useUsageHostReports("laptop"), { wrapper });
      await waitFor(() => expect(reportIds(result.current)).toEqual(["codex"]));

      runtime[flag].delete("laptop");
      rerender();
      expect(result.current).toEqual([]);
      expect(client.listProviderUsage).toHaveBeenCalledOnce();
    },
  );

  it("returns the host's reports once they load, sharing the host page's cache", async () => {
    const client = usageClient(async () => [provider("codex")]);
    runtime.clients.set("laptop", client);

    const { result } = renderHook(
      () => ({ sidebar: useUsageHostReports("laptop"), page: useHostUsage("laptop") }),
      { wrapper },
    );
    const empty = result.current.sidebar;
    expect(empty).toEqual([]);

    await waitFor(() => expect(reportIds(result.current.sidebar)).toEqual(["codex"]));
    expect(result.current.page.view.kind).toBe("ready");
    expect(client.listProviderUsage).toHaveBeenCalledOnce();
  });
});

describe("useAgentUsage", () => {
  it("shows nothing and sends no request while the host cannot report usage", () => {
    const client = usageClient(async () => [provider("codex")]);
    runtime.clients.set("laptop", client);
    setHosts([{ serverId: "laptop", label: "Laptop" }], { supported: [] });

    const { result } = renderHook(() => useAgentUsage("laptop", "agent-1"), { wrapper });

    expect(result.current).toEqual({ kind: "none" });
    expect(client.listProviderUsage).not.toHaveBeenCalled();
  });

  it("asks for the agent's own account and shows its reports", async () => {
    const client = usageClient(async () => [provider("codex")]);
    runtime.clients.set("laptop", client);

    const { result } = renderHook(() => useAgentUsage("laptop", "agent-1"), { wrapper });
    expect(result.current).toEqual({ kind: "loading" });

    await waitFor(() => expect(result.current.kind).toBe("ready"));
    expect(reportIds(result.current.kind === "ready" ? result.current.reports : [])).toEqual([
      "codex",
    ]);
    expect(client.listProviderUsage).toHaveBeenCalledExactlyOnceWith({
      agentId: "agent-1",
      forceRefresh: false,
    });
  });

  it("shows nothing for an agent with no account to report", async () => {
    const client = usageClient(async () => []);
    runtime.clients.set("laptop", client);

    const { result } = renderHook(() => useAgentUsage("laptop", "agent-1"), { wrapper });

    await waitFor(() => expect(result.current).toEqual({ kind: "none" }));
    expect(client.listProviderUsage).toHaveBeenCalledOnce();
  });

  it("explains a daemon error without retrying it", async () => {
    const client = usageClient(async () => {
      throw new Error("unknown agent");
    });
    runtime.clients.set("laptop", client);

    const { result } = renderHook(() => useAgentUsage("laptop", "agent-1"), { wrapper });

    await waitFor(() => expect(result.current.kind).toBe("error"));
    expect(result.current).toMatchObject({ message: expect.stringContaining("unknown agent") });
    expect(client.listProviderUsage).toHaveBeenCalledOnce();
  });

  it("drops reports that arrive after the details have closed", async () => {
    const answer = deferred<ProviderUsage[]>();
    const client = usageClient(() => answer.promise);
    runtime.clients.set("laptop", client);

    const { unmount } = renderHook(() => useAgentUsage("laptop", "agent-1"), { wrapper });
    await waitFor(() => expect(client.listProviderUsage).toHaveBeenCalledOnce());
    unmount();
    await act(async () => {
      answer.resolve([provider("codex")]);
      await answer.promise;
    });

    expect(queryClient.getQueryData(["usage", "laptop", "agent", "agent-1"])).toBeUndefined();
  });
});

describe("host capability reads", () => {
  it("reports usage only while the host is both connected and supports it", () => {
    setHosts(
      [
        { serverId: "ready", label: "Ready" },
        { serverId: "offline", label: "Offline" },
        { serverId: "old", label: "Old" },
      ],
      { online: ["ready", "old"], supported: ["ready", "offline"] },
    );

    const { result } = renderHook(
      () => ({
        ready: useHostReportsUsage("ready"),
        offline: useHostReportsUsage("offline"),
        old: useHostReportsUsage("old"),
        hosts: useUsageHosts(),
      }),
      { wrapper },
    );

    expect(result.current.ready).toBe(true);
    expect(result.current.offline).toBe(false);
    expect(result.current.old).toBe(false);
    expect(result.current.hosts).toEqual([
      { serverId: "ready", label: "Ready", isConnected: true, supportsUsage: true },
      { serverId: "offline", label: "Offline", isConnected: false, supportsUsage: true },
      { serverId: "old", label: "Old", isConnected: true, supportsUsage: false },
    ]);
  });
});

describe("useReportRefresh", () => {
  it("replaces only the refreshed report in the host list", async () => {
    let round = 0;
    const client = usageClient(async (request) => {
      round += 1;
      if (round === 1) return [provider("codex"), provider("claude")];
      expect(request).toEqual({ agentId: undefined, forceRefresh: true, providerId: "claude" });
      return [
        provider("codex", { planLabel: "must not replace codex" }),
        provider("claude", { planLabel: "Max" }),
      ];
    });
    runtime.clients.set("laptop", client);

    const { result } = renderHook(
      () => ({ host: useHostUsage("laptop"), report: useReportRefresh("laptop", "claude") }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.host.view.kind).toBe("ready"));
    expect(result.current.report.refreshState).toBe("idle");

    act(() => result.current.report.refresh());
    await waitFor(() => expect(client.listProviderUsage).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.report.refreshState).toBe("idle"));

    const view = result.current.host.view;
    const reports = view.kind === "ready" ? view.reports : [];
    expect(reportIds(reports)).toEqual(["codex", "claude"]);
    expect(reports[0].report).not.toHaveProperty("planLabel");
    expect(reports[1].report).toMatchObject({ planLabel: "Max" });
  });

  it("is pending while the request runs and removes a report the daemon no longer knows", async () => {
    const answer = deferred<ProviderUsage[]>();
    let round = 0;
    const client = usageClient(async () => {
      round += 1;
      return round === 1 ? [provider("codex"), provider("claude")] : answer.promise;
    });
    runtime.clients.set("laptop", client);

    const { result } = renderHook(
      () => ({ host: useHostUsage("laptop"), report: useReportRefresh("laptop", "claude") }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.host.view.kind).toBe("ready"));

    act(() => result.current.report.refresh());
    await waitFor(() => expect(result.current.report.refreshState).toBe("pending"));

    await act(async () => {
      answer.resolve([]);
      await answer.promise;
    });
    await waitFor(() => expect(result.current.report.refreshState).toBe("idle"));
    const view = result.current.host.view;
    expect(reportIds(view.kind === "ready" ? view.reports : undefined)).toEqual(["codex"]);
  });

  it("fails without touching the list when the refresh is rejected", async () => {
    let round = 0;
    const client = usageClient(async () => {
      round += 1;
      if (round > 1) throw new Error("rate limited");
      return [provider("codex")];
    });
    runtime.clients.set("laptop", client);

    const { result } = renderHook(
      () => ({ host: useHostUsage("laptop"), report: useReportRefresh("laptop", "codex") }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.host.view.kind).toBe("ready"));

    act(() => result.current.report.refresh());
    await waitFor(() => expect(result.current.report.refreshState).toBe("failed"));

    const view = result.current.host.view;
    expect(reportIds(view.kind === "ready" ? view.reports : undefined)).toEqual(["codex"]);
  });

  it("refreshes an agent's report through the agent's session and updates the agent's list", async () => {
    let round = 0;
    const client = usageClient(async (request) => {
      round += 1;
      if (round === 1) return [provider("codex"), provider("claude")];
      expect(request).toEqual({ agentId: "agent-1", forceRefresh: true });
      return [provider("codex", { planLabel: "Pro" }), provider("claude", { planLabel: "Max" })];
    });
    runtime.clients.set("laptop", client);

    const { result } = renderHook(
      () => ({
        agent: useAgentUsage("laptop", "agent-1"),
        report: useReportRefresh("laptop", "codex", "agent-1"),
      }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.agent.kind).toBe("ready"));

    act(() => result.current.report.refresh());
    await waitFor(() => expect(client.listProviderUsage).toHaveBeenCalledTimes(2));
    await waitFor(() => {
      const agent = result.current.agent;
      expect(agent.kind === "ready" ? agent.reports[0].report : null).toMatchObject({
        planLabel: "Pro",
      });
    });
    const agent = result.current.agent;
    // Only the requested report is replaced, though the session returned every one.
    expect(agent.kind === "ready" ? agent.reports[1].report : null).not.toHaveProperty("planLabel");
    expect(queryClient.getQueryData(["usage", "laptop", "reports"])).toBeUndefined();
  });

  it("leaves an unloaded list unloaded", async () => {
    const client = usageClient(async () => [provider("codex", { planLabel: "Pro" })]);
    runtime.clients.set("laptop", client);

    const { result } = renderHook(() => useReportRefresh("laptop", "codex"), { wrapper });
    act(() => result.current.refresh());
    await waitFor(() => expect(client.listProviderUsage).toHaveBeenCalledOnce());
    await waitFor(() => expect(result.current.refreshState).toBe("idle"));

    expect(queryClient.getQueryData(["usage", "laptop", "reports"])).toBeUndefined();
  });
});
