/** @vitest-environment jsdom */
import type { ReactNode } from "react";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import type { AgentStatistics } from "@ait/protocol/messages";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "@/i18n/i18next";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { ChatStatistics } from "./agent-statistics";
import { SessionSpeed } from "@/status-bar/session-group";

const mock = vi.hoisted(() => ({ supported: true, getAgentStatistics: vi.fn() }));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => mock.supported }));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeSnapshot: () => ({
    client: mock,
    connectionStatus: "online",
    connectionEpoch: 1,
    clientGeneration: 2,
  }),
}));
vi.mock("@/status-bar/parts", () => ({
  StatusBarItem: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  StatusBarValue: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  StatusBarCard: () => null,
}));

const stats: AgentStatistics = {
  requestId: "q",
  turnId: "one",
  running: false,
  calls: 1,
  requests: 2,
  partial: false,
  since: 1,
  inputTokens: 10,
  cacheReadTokens: 70,
  cacheWriteTokens: 20,
  cacheWrite1hTokens: 6,
  childTokens: 91,
  outputTokens: 54,
  reasoningTokens: 12,
  firstTextMs: 5000,
  firstTokenMs: 250,
  durationMs: 99000,
  requestDurationMs: 3000,
  reportedCostUsd: 0.01,
  generation: { tokens: 52, elapsedMs: 2000, contentOnly: false, requests: 2 },
};
function view(children: ReactNode = <ChatStatistics serverId="h" agentId="a" />) {
  return render(<QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>);
}
beforeEach(() => {
  mock.supported = true;
  mock.getAgentStatistics.mockReset().mockResolvedValue(stats);
  useSessionStore.getState().initializeSession("h", { isConnected: true } as DaemonClient);
  useSessionStore.setState((state) => ({
    sessions: {
      ...state.sessions,
      h: {
        ...state.sessions.h!,
        focusedAgentId: "a",
        agents: new Map([["a", { id: "a", lastUsage: { cachedInputTokens: 808 } } as Agent]]),
      },
    },
  }));
});
afterEach(() => {
  cleanup();
  useSessionStore.getState().clearSession("h");
});

it("uses the entire prompt for cache share and only sampled generation time for speed", async () => {
  mock.getAgentStatistics.mockResolvedValueOnce(stats).mockResolvedValueOnce({
    ...stats,
    calls: 4,
    turnId: null,
    firstTextMs: null,
    generation: null,
    requestDurationMs: null,
    cacheReadTokens: 0,
  });
  view();
  expect(await screen.findByText("≈ 26.0 tok/s")).toBeTruthy();
  expect(screen.getByText("100")).toBeTruthy();
  expect(screen.getByText("6")).toBeTruthy();
  expect(screen.getByText("91")).toBeTruthy();
  expect(screen.getByText(/70.*70.0%/)).toBeTruthy();
  expect(screen.getByText("5.00 s")).toBeTruthy();
  expect(screen.getByText("0.25 s")).toBeTruthy();
  expect(screen.getByText("99.00 s")).toBeTruthy();
  expect(screen.getByText("$0.0100")).toBeTruthy();
  fireEvent.click(screen.getByText("Agent · 90 days"));
  expect(await screen.findByText(/0.*0.0%/)).toBeTruthy();
  expect(mock.getAgentStatistics.mock.calls).toEqual([
    [{ agentId: "a", scope: "latest" }],
    [{ agentId: "a", scope: "history" }],
  ]);
  expect(screen.queryByText("First text (host)")).toBeNull();
  expect(screen.queryByText(/tok\/s/)).toBeNull();
  expect(screen.getByText(/Too few timing samples/)).toBeTruthy();
});
it("labels a request average separately and omits unknown cache buckets and incomplete rates", async () => {
  mock.getAgentStatistics.mockResolvedValue({
    ...stats,
    partial: true,
    generation: null,
    cacheWriteTokens: null,
  });
  view();
  expect(await screen.findByText("18.0 tok/s")).toBeTruthy();
  expect(screen.getByText("Request rate incl. wait")).toBeTruthy();
  expect(screen.getByText("≥ 70")).toBeTruthy();
  expect(screen.queryByText(/%/)).toBeNull();
  expect(screen.queryByText("Cache write")).toBeNull();
  expect(screen.queryByText("Generation speed")).toBeNull();
});
it("shares a turn-specific read with the focused status item", async () => {
  useSessionStore.setState((state) => ({
    sessions: {
      ...state.sessions,
      h: {
        ...state.sessions.h!,
        agents: new Map([["a", { id: "a", turn: { phase: "open", turnId: "two" } } as Agent]]),
      },
    },
  }));
  mock.getAgentStatistics.mockResolvedValue({
    ...stats,
    running: true,
    turnId: "two",
    partial: true,
    generation: { ...stats.generation!, contentOnly: true, requests: 1 },
  });
  view(
    <>
      <ChatStatistics serverId="h" agentId="a" />
      <SessionSpeed serverId="h" />
    </>,
  );
  expect(await screen.findByText("Content speed (1/2)")).toBeTruthy();
  expect(screen.getAllByText("≈ 26.0 tok/s")).toHaveLength(2);
  expect(mock.getAgentStatistics.mock.calls).toEqual([
    [{ agentId: "a", scope: "latest", turnId: "two" }],
  ]);
});
it("uses only the provider snapshot on old hosts and never sends a new method", () => {
  mock.supported = false;
  view(
    <>
      <ChatStatistics serverId="h" agentId="a" />
      <SessionSpeed serverId="h" />
    </>,
  );
  expect(screen.getByText("808")).toBeTruthy();
  expect(mock.getAgentStatistics).not.toHaveBeenCalled();
});
it("keeps a snapshot separate when the ledger is unavailable", async () => {
  mock.getAgentStatistics.mockRejectedValue(new Error("unavailable"));
  view();
  expect(await screen.findByText("Statistics unavailable")).toBeTruthy();
  expect(screen.getByText("808")).toBeTruthy();
  fireEvent.click(screen.getByText("Agent · 90 days"));
  expect(await screen.findByText("Statistics unavailable")).toBeTruthy();
  expect(screen.queryByText("808")).toBeNull();
});

it("keeps a tokenless turn separate from the provider snapshot", async () => {
  mock.getAgentStatistics.mockResolvedValue({
    ...stats,
    partial: true,
    requests: null,
    generation: null,
    outputTokens: null,
    inputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    cacheWrite1hTokens: null,
    reasoningTokens: null,
    reportedCostUsd: null,
    childTokens: null,
  });
  view();
  expect(await screen.findByText("Token counts unavailable")).toBeTruthy();
  expect(screen.getByText("Provider snapshot")).toBeTruthy();
  expect(screen.getByText("808")).toBeTruthy();
  expect(screen.getByText("99.00 s")).toBeTruthy();
  expect(screen.queryByText(/tok\/s/)).toBeNull();
});

it("drops the previous Agent's speed immediately when switching chats", async () => {
  const client = new QueryClient();
  const chat = (id: string) => (
    <QueryClientProvider client={client}>
      <ChatStatistics serverId="h" agentId={id} />
    </QueryClientProvider>
  );
  const { rerender } = render(chat("a"));
  expect(await screen.findByText("≈ 26.0 tok/s")).toBeTruthy();
  mock.getAgentStatistics.mockResolvedValue({
    ...stats,
    turnId: "turn-b",
    generation: { ...stats.generation!, tokens: 37 },
  });
  rerender(chat("b"));
  expect(screen.queryByText("≈ 26.0 tok/s")).toBeNull();
  expect(await screen.findByText("≈ 18.5 tok/s")).toBeTruthy();
  expect(mock.getAgentStatistics).toHaveBeenLastCalledWith({ agentId: "b", scope: "latest" });
});
