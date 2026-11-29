/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Agent } from "@/stores/session-store";
import {
  useAgentScreenStateMachine,
  type AgentScreenMachineInput,
} from "./use-agent-screen-state-machine";

function createAgent(id: string): Agent {
  const now = new Date("2026-02-19T00:00:00.000Z");
  return {
    serverId: "server-1",
    id,
    provider: "claude",
    status: "running",
    turn: { phase: "open", turnId: "turn-1", startedAt: now, cancellationRequestId: null },
    createdAt: now,
    updatedAt: now,
    lastUserMessageAt: now,
    lastActivityAt: now,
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
    runtimeInfo: { provider: "claude", sessionId: "session-1", model: null, modeId: null },
    title: "Agent",
    cwd: "/repo",
    model: null,
    parentAgentId: null,
    labels: {},
  };
}

function input(overrides: Partial<AgentScreenMachineInput> = {}): AgentScreenMachineInput {
  return {
    agent: null,
    isArchived: false,
    continuity: { kind: "none" },
    missingAgentState: { kind: "idle" },
    isConnected: true,
    isArchivingCurrentAgent: false,
    isHistorySyncing: false,
    needsAuthoritativeSync: false,
    visibilityCatchUpStatus: "ready",
    visibilityCatchUpError: null,
    hasHydratedHistoryBefore: false,
    ...overrides,
  };
}

interface Props {
  routeKey: string;
  input: AgentScreenMachineInput;
}

function mount(initial: Props) {
  return renderHook((props: Props) => useAgentScreenStateMachine(props), {
    initialProps: initial,
  });
}

afterEach(cleanup);

describe("useAgentScreenStateMachine", () => {
  it("keeps showing the last agent when it briefly disappears from the same route", () => {
    const view = mount({ routeKey: "server-1:agent-1", input: input() });
    expect(view.result.current).toMatchObject({ tag: "boot", reason: "loading" });

    view.rerender({
      routeKey: "server-1:agent-1",
      input: input({ agent: createAgent("agent-1") }),
    });
    expect(view.result.current).toMatchObject({
      tag: "ready",
      source: "authoritative",
      agent: { id: "agent-1" },
    });

    view.rerender({ routeKey: "server-1:agent-1", input: input() });
    expect(view.result.current).toMatchObject({
      tag: "ready",
      source: "stale",
      agent: { id: "agent-1" },
    });
  });

  it("starts from scratch when the route moves to another agent", () => {
    const view = mount({
      routeKey: "server-1:agent-1",
      input: input({ agent: createAgent("agent-1") }),
    });
    expect(view.result.current.tag).toBe("ready");

    // The previous agent must not be shown as stale content for the new route.
    view.rerender({ routeKey: "server-1:agent-2", input: input() });
    expect(view.result.current).toMatchObject({ tag: "boot", reason: "loading", source: "none" });

    view.rerender({
      routeKey: "server-1:agent-2",
      input: input({ agent: createAgent("agent-2") }),
    });
    expect(view.result.current).toMatchObject({ tag: "ready", agent: { id: "agent-2" } });
  });
});
