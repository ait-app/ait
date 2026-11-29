/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedSessionHosts } from "@/test/seed-session";
import type { Agent } from "@/stores/session-store";
import { useSessionStore } from "@/stores/session-store";
import { agentHistoryQueryKey, allAgentHistoryQueryKey } from "./agent-history-query-key";
import {
  useArchiveAgent,
  usePendingArchiveAgentIds,
  usePendingArchiveAgents,
} from "./use-archive-agent";

// The host runtime initialises i18next on import, so the rest of the module stays real.
vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));

const SERVER_ID = "server-a";
const AGENT_ID = "agent-1";
const SIDEBAR_KEY = ["sidebarAgentsList", SERVER_ID];
const ALL_AGENTS_KEY = ["allAgents", SERVER_ID];
const HISTORY_KEY = agentHistoryQueryKey(SERVER_ID);
const ALL_HISTORY_KEY = allAgentHistoryQueryKey([SERVER_ID]);

function makeAgent(): Agent {
  return {
    serverId: SERVER_ID,
    id: AGENT_ID,
    provider: "codex",
    status: "running",
    createdAt: new Date("2026-04-01T03:00:00.000Z"),
    updatedAt: new Date("2026-04-01T03:00:00.000Z"),
    lastUserMessageAt: null,
    lastActivityAt: new Date("2026-04-01T03:00:00.000Z"),
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: "Agent 1",
    cwd: "/repo",
    model: null,
    parentAgentId: null,
    labels: {},
    archivedAt: null,
    turn: { phase: "idle", cancellationRequestId: null },
  };
}

const archiveAgent = vi.fn<(agentId: string) => Promise<{ archivedAt: string }>>();

const sidebarList = { entries: [{ agent: { id: AGENT_ID } }, { agent: { id: "agent-2" } }] };
const history = { pages: [{ agents: [{ id: AGENT_ID, archivedAt: null }] }], pageParams: [null] };
const allHistory = {
  pages: [{ agents: [{ id: AGENT_ID, serverId: SERVER_ID, archivedAt: null }] }],
  pageParams: [null],
};

function mount() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  queryClient.setQueryData(SIDEBAR_KEY, sidebarList);
  queryClient.setQueryData(HISTORY_KEY, history);
  queryClient.setQueryData(ALL_HISTORY_KEY, allHistory);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const view = renderHook(
    () => ({
      ...useArchiveAgent(),
      pendingIds: usePendingArchiveAgentIds(SERVER_ID),
      pendingElsewhere: usePendingArchiveAgentIds("server-b"),
      pendingAll: usePendingArchiveAgents(),
    }),
    { wrapper },
  );
  return { view, queryClient };
}

function storedAgent(): Agent | undefined {
  return useSessionStore.getState().sessions[SERVER_ID]?.agents.get(AGENT_ID);
}

beforeEach(() => {
  archiveAgent.mockReset();
  useSessionStore.setState((state) => ({ ...state, sessions: {} }));
  seedSessionHosts([SERVER_ID]);
  const client = { archiveAgent } as unknown as DaemonClient;
  useSessionStore.getState().initializeSession(SERVER_ID, client);
  // Seeding the host may already have opened a client-less session for it.
  useSessionStore.getState().updateSessionClient(SERVER_ID, client);
  useSessionStore.getState().setAgents(SERVER_ID, new Map([[AGENT_ID, makeAgent()]]));
});

afterEach(() => {
  cleanup();
  seedSessionHosts([]);
  useSessionStore.setState((state) => ({ ...state, sessions: {} }));
});

describe("useArchiveAgent", () => {
  it("hides the agent at once, marks it pending, and settles on the host's timestamp", async () => {
    const settled = Promise.withResolvers<{ archivedAt: string }>();
    archiveAgent.mockReturnValue(settled.promise);
    const { view, queryClient } = mount();
    const input = { serverId: SERVER_ID, agentId: AGENT_ID };
    expect(view.result.current.isArchivingAgent(input)).toBe(false);
    expect(view.result.current.pendingIds.size).toBe(0);

    let pending = Promise.resolve();
    act(() => {
      pending = view.result.current.archiveAgent(input);
    });
    await waitFor(() => expect(archiveAgent).toHaveBeenCalledWith(AGENT_ID));

    expect(view.result.current.isArchivingAgent(input)).toBe(true);
    expect(view.result.current.isArchivingAgent({ serverId: SERVER_ID, agentId: "agent-2" })).toBe(
      false,
    );
    expect(Array.from(view.result.current.pendingIds)).toEqual([AGENT_ID]);
    expect(view.result.current.pendingElsewhere.size).toBe(0);
    expect(view.result.current.pendingAll).toEqual({ [`${SERVER_ID}:${AGENT_ID}`]: true });
    expect(queryClient.getQueryData(SIDEBAR_KEY)).toEqual({
      entries: [{ agent: { id: "agent-2" } }],
    });
    expect(storedAgent()?.archivedAt).toBeInstanceOf(Date);

    settled.resolve({ archivedAt: "2026-04-01T04:00:00.000Z" });
    await act(async () => {
      await pending;
    });

    expect(storedAgent()?.archivedAt?.toISOString()).toBe("2026-04-01T04:00:00.000Z");
    await waitFor(() => expect(view.result.current.isArchivingAgent(input)).toBe(false));
    expect(view.result.current.pendingAll).toEqual({});
    expect(queryClient.getQueryState(SIDEBAR_KEY)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(HISTORY_KEY)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(ALL_HISTORY_KEY)?.isInvalidated).toBe(true);
  });

  it("puts the agent and every cached list back when the host refuses", async () => {
    archiveAgent.mockRejectedValue(new Error("agent is busy"));
    const { view, queryClient } = mount();
    const input = { serverId: SERVER_ID, agentId: AGENT_ID };

    await act(async () => {
      await expect(view.result.current.archiveAgent(input)).rejects.toThrow("agent is busy");
    });

    expect(storedAgent()?.archivedAt).toBeNull();
    expect(queryClient.getQueryData(SIDEBAR_KEY)).toEqual(sidebarList);
    expect(queryClient.getQueryData(HISTORY_KEY)).toEqual(history);
    expect(queryClient.getQueryData(ALL_HISTORY_KEY)).toEqual(allHistory);
    // A list that was never loaded must not be left behind as an empty cache entry.
    expect(queryClient.getQueryState(ALL_AGENTS_KEY)).toBeUndefined();
    await waitFor(() => expect(view.result.current.isArchivingAgent(input)).toBe(false));
  });

  it("fails without a connected host and leaves the agent visible", async () => {
    useSessionStore.getState().updateSessionClient(SERVER_ID, null as unknown as DaemonClient);
    const { view, queryClient } = mount();

    await act(async () => {
      await expect(
        view.result.current.archiveAgent({ serverId: SERVER_ID, agentId: AGENT_ID }),
      ).rejects.toThrow("common.errors.daemonClientUnavailable");
    });
    expect(storedAgent()?.archivedAt).toBeNull();

    expect(archiveAgent).not.toHaveBeenCalled();
    expect(queryClient.getQueryData(SIDEBAR_KEY)).toEqual(sidebarList);
  });

  it("never reports an unidentified agent as archiving", () => {
    const { view } = mount();

    expect(view.result.current.isArchivingAgent({ serverId: " ", agentId: AGENT_ID })).toBe(false);
    expect(view.result.current.isArchivingAgent({ serverId: SERVER_ID, agentId: "" })).toBe(false);
  });
});
