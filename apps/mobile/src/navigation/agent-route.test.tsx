// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HostAgentReadyRoute from "@/app/h/[serverId]/agent/[agentId]";

const h = vi.hoisted(() => ({
  params: { current: {} as Record<string, unknown> },
  router: {
    replace: vi.fn(),
    push: vi.fn(),
    back: vi.fn(),
    canGoBack: vi.fn(() => false),
  },
  hosts: [{ serverId: "host-a", label: "Studio" }],
  snapshot: { current: null as Record<string, unknown> | null },
  sessions: {} as Record<string, { agents: Map<string, { workspaceId: string | null }> }>,
  prepareAgentRoute: vi.fn(async () => {}),
  retryConnection: vi.fn(),
  navigateToAgent: vi.fn(),
}));

vi.mock("expo-router", () => ({
  useRouter: () => h.router,
  useLocalSearchParams: () => h.params.current,
}));
vi.mock("@/components/host-route-bootstrap-boundary", () => ({
  HostRouteBootstrapBoundary: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => h.hosts,
  useHostRuntimeSnapshot: () => h.snapshot.current,
  getHostRuntimeStore: () => ({
    prepareAgentRoute: h.prepareAgentRoute,
    retryConnection: h.retryConnection,
  }),
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (selector: (state: unknown) => unknown) => selector({ sessions: h.sessions }),
}));
vi.mock("@/navigation/navigate-to-agent", () => ({ navigateToAgent: h.navigateToAgent }));
vi.mock("@/navigation/agent-route-resolution-view", () => ({
  AgentRouteResolutionView: ({
    resolution,
    hostName,
    lastHostError,
    onRetry,
    onManageHost,
    onBack,
  }: {
    resolution: { kind: string; error?: string; connectionStatus?: string };
    hostName: string;
    lastHostError: string | null;
    onRetry: () => void;
    onManageHost: () => void;
    onBack: () => void;
  }) => (
    <div
      data-testid="resolution"
      data-kind={resolution.kind}
      data-error={resolution.error ?? ""}
      data-status={resolution.connectionStatus ?? ""}
      data-host={hostName}
      data-host-error={lastHostError ?? ""}
    >
      <button type="button" onClick={onRetry}>
        retry
      </button>
      <button type="button" onClick={onManageHost}>
        manage
      </button>
      <button type="button" onClick={onBack}>
        back
      </button>
    </div>
  ),
}));

let queryClient: QueryClient;
const fetchAgent = vi.fn();

function online(extra: Record<string, unknown> = {}) {
  return { client: { fetchAgent }, connectionStatus: "online", clientGeneration: 1, ...extra };
}

function renderRoute() {
  return render(
    <QueryClientProvider client={queryClient}>
      <HostAgentReadyRoute />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  queryClient = new QueryClient();
  h.params.current = { serverId: "host-a", agentId: "agent-1" };
  h.snapshot.current = online();
  h.sessions = {};
  h.router.canGoBack.mockReturnValue(false);
  h.prepareAgentRoute.mockResolvedValue(undefined);
  fetchAgent.mockResolvedValue({ agent: { workspaceId: "ws-1" } });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("HostAgentReadyRoute", () => {
  it("opens the agent in its workspace straight away when the workspace is already known", () => {
    h.sessions = { "host-a": { agents: new Map([["agent-1", { workspaceId: "ws-9" }]]) } };
    const view = renderRoute();
    expect(h.navigateToAgent).toHaveBeenCalledWith({
      serverId: "host-a",
      agentId: "agent-1",
      workspaceId: "ws-9",
    });
    expect(fetchAgent).not.toHaveBeenCalled();
    expect(h.prepareAgentRoute).not.toHaveBeenCalled();
    expect(view.queryByTestId("resolution")).toBeNull();
  });

  it("looks the agent up on the host and navigates once, even across re-renders", async () => {
    const view = renderRoute();
    expect(view.getByTestId("resolution").dataset.kind).toBe("fetchingAgent");
    expect(h.prepareAgentRoute).toHaveBeenCalledWith("host-a", "agent-1");
    await waitFor(() =>
      expect(h.navigateToAgent).toHaveBeenCalledWith({
        serverId: "host-a",
        agentId: "agent-1",
        workspaceId: "ws-1",
      }),
    );
    expect(fetchAgent).toHaveBeenCalledWith({ agentId: "agent-1" });
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <HostAgentReadyRoute />
      </QueryClientProvider>,
    );
    expect(h.navigateToAgent).toHaveBeenCalledTimes(1);
  });

  it("returns to the host when the agent no longer exists", async () => {
    fetchAgent.mockResolvedValue({ agent: null });
    renderRoute();
    await waitFor(() => expect(h.router.replace).toHaveBeenCalledWith("/h/host-a"));
    expect(h.navigateToAgent).not.toHaveBeenCalled();
  });

  it("goes home for a link without a host or agent id", () => {
    h.params.current = { serverId: ["host-a"], agentId: "agent-1" };
    const view = renderRoute();
    expect(h.router.replace).toHaveBeenCalledWith("/");
    expect(h.prepareAgentRoute).not.toHaveBeenCalled();
    expect(view.queryByTestId("resolution")).toBeNull();
  });

  it("waits for the host to reconnect, showing its name and last error", () => {
    h.snapshot.current = {
      client: null,
      connectionStatus: "offline",
      lastError: "connection refused",
    };
    const view = renderRoute();
    const resolution = view.getByTestId("resolution");
    expect(resolution.dataset.kind).toBe("waitingForHost");
    expect(resolution.dataset.status).toBe("offline");
    expect(resolution.dataset.host).toBe("Studio");
    expect(resolution.dataset.hostError).toBe("connection refused");
    expect(fetchAgent).not.toHaveBeenCalled();

    fireEvent.click(view.getByRole("button", { name: "retry" }));
    expect(h.retryConnection).toHaveBeenCalledWith("host-a");
    fireEvent.click(view.getByRole("button", { name: "manage" }));
    expect(h.router.push).toHaveBeenCalledWith("/settings/hosts/host-a");
  });

  it("treats a host without a runtime snapshot as still connecting and falls back to its id", () => {
    h.snapshot.current = null;
    h.params.current = { serverId: "unknown-host", agentId: "agent-1" };
    const view = renderRoute();
    const resolution = view.getByTestId("resolution");
    expect(resolution.dataset.status).toBe("connecting");
    expect(resolution.dataset.host).toBe("unknown-host");
    expect(resolution.dataset.hostError).toBe("");
  });

  it("shows a failed lookup and retries the lookup rather than the connection", async () => {
    fetchAgent.mockRejectedValueOnce(new Error("timed out"));
    const view = renderRoute();
    await waitFor(() => expect(view.getByTestId("resolution").dataset.kind).toBe("lookupError"));
    expect(view.getByTestId("resolution").dataset.error).toBe("timed out");
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: "retry" }));
    });
    expect(h.retryConnection).not.toHaveBeenCalled();
    await waitFor(() => expect(h.navigateToAgent).toHaveBeenCalledTimes(1));
    expect(fetchAgent).toHaveBeenCalledTimes(2);
  });

  it("goes back in history when possible and to the host root otherwise", () => {
    h.snapshot.current = { client: null, connectionStatus: "connecting" };
    const view = renderRoute();
    fireEvent.click(view.getByRole("button", { name: "back" }));
    expect(h.router.replace).toHaveBeenCalledWith("/h/host-a");
    expect(h.router.back).not.toHaveBeenCalled();

    h.router.canGoBack.mockReturnValue(true);
    fireEvent.click(view.getByRole("button", { name: "back" }));
    expect(h.router.back).toHaveBeenCalledTimes(1);
  });

  it("keeps waiting when preparing the route fails", async () => {
    h.prepareAgentRoute.mockRejectedValue(new Error("offline"));
    h.snapshot.current = { client: null, connectionStatus: "connecting" };
    const view = renderRoute();
    await act(async () => {});
    expect(view.getByTestId("resolution").dataset.kind).toBe("waitingForHost");
  });
});
