/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useProviderSubagentStore } from "./provider-store";
import type { SubagentRow } from "./select";
import { useArchiveFinishedSubagents } from "./use-archive-finished";

const fixture = vi.hoisted(() => ({
  sessions: {} as Record<string, unknown>,
  archiveAgent: vi.fn(),
}));

vi.mock("@/hooks/use-archive-agent", () => ({
  useArchiveAgent: () => ({ archiveAgent: fixture.archiveAgent }),
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: { getState: () => ({ sessions: fixture.sessions }) },
}));

function managedRow(id: string, overrides: Partial<SubagentRow> = {}): SubagentRow {
  return {
    kind: "paseo",
    id,
    serverId: "host",
    provider: "claude",
    title: id,
    description: null,
    subtitle: null,
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    requiresAttention: false,
    createdAt: new Date("2026-04-20T00:00:00.000Z"),
    ...overrides,
  } as SubagentRow;
}

function providerRow(id: string, status: string): SubagentRow {
  return {
    kind: "provider",
    id,
    serverId: "host",
    parentAgentId: "parent",
    provider: "claude",
    title: "Explore",
    description: id,
    subtitle: null,
    status,
    requiresAttention: false,
    createdAt: new Date("2026-04-20T00:00:00.000Z"),
  } as SubagentRow;
}

function managedAgent(id: string, status = "idle") {
  return [id, { id, status, parentAgentId: "parent", archivedAt: null }] as const;
}

beforeEach(() => {
  fixture.sessions = {
    host: { agents: new Map([managedAgent("done"), managedAgent("busy", "running")]) },
  };
  fixture.archiveAgent.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

describe("useArchiveFinishedSubagents", () => {
  it("counts only the finished children that run on the parent's own host", () => {
    const rows = [
      managedRow("done"),
      managedRow("busy", { status: "running" }),
      managedRow("far", { serverId: "remote" }),
      providerRow("task-done", "completed"),
      providerRow("task-busy", "running"),
    ];
    const { result, rerender } = renderHook(
      (props: { rows: SubagentRow[] }) =>
        useArchiveFinishedSubagents({ serverId: "host", parentAgentId: "parent", ...props }),
      { initialProps: { rows } },
    );

    expect(result.current.eligibleCount).toBe(2);
    expect(result.current.status).toEqual({ kind: "idle" });

    rerender({ rows: [managedRow("busy", { status: "running" })] });
    expect(result.current.eligibleCount).toBe(0);
  });

  it("archives finished managed children and hides finished provider children from the track", async () => {
    const hideFromTrack = vi.spyOn(useProviderSubagentStore.getState(), "hideFromTrack");
    const rows = [managedRow("done"), providerRow("task-done", "completed")];
    const { result } = renderHook(() =>
      useArchiveFinishedSubagents({ serverId: "host", parentAgentId: "parent", rows }),
    );

    let outcome: Awaited<ReturnType<typeof result.current.archiveFinished>> | undefined;
    await act(async () => {
      outcome = await result.current.archiveFinished();
    });

    expect(fixture.archiveAgent.mock.calls).toEqual([[{ serverId: "host", agentId: "done" }]]);
    expect(hideFromTrack).toHaveBeenCalledWith("host", "parent", ["task-done"]);
    expect(outcome).toMatchObject({
      archivedPaseoIds: ["done"],
      dismissedProviderIds: ["task-done"],
      failures: [],
    });
    expect(result.current.status).toEqual({ kind: "idle" });
  });

  it("surfaces a failed archive as a retryable status", async () => {
    fixture.archiveAgent.mockRejectedValue(new Error("offline"));
    const rows = [managedRow("done")];
    const { result } = renderHook(() =>
      useArchiveFinishedSubagents({ serverId: "host", parentAgentId: "parent", rows }),
    );

    await act(async () => {
      await result.current.archiveFinished();
    });

    expect(result.current.status).toEqual({ kind: "failed", failedCount: 1, totalCount: 1 });
  });

  it("skips a row whose agent is no longer a finished child of this parent", async () => {
    fixture.sessions = { host: { agents: new Map([managedAgent("done", "running")]) } };
    const rows = [managedRow("done")];
    const { result } = renderHook(() =>
      useArchiveFinishedSubagents({ serverId: "host", parentAgentId: "parent", rows }),
    );

    let outcome: Awaited<ReturnType<typeof result.current.archiveFinished>> | undefined;
    await act(async () => {
      outcome = await result.current.archiveFinished();
    });

    expect(fixture.archiveAgent).not.toHaveBeenCalled();
    expect(outcome?.skippedPaseoIds).toEqual(["done"]);
  });
});
