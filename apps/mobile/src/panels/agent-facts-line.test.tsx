/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { useSessionStore, type Agent } from "@/stores/session-store";

const SERVER = "host-a";
const AGENT = "agent-1";

const h = vi.hoisted(() => ({
  entries: undefined as unknown,
  snapshotArgs: null as unknown,
}));

vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: (...args: unknown[]) => {
    h.snapshotArgs = args;
    return { entries: h.entries };
  },
}));

const { useAgentFactsLine } = await import("./agent-facts-line");

const MODELS = [
  {
    provider: "claude",
    id: "sonnet",
    label: "Sonnet",
    isDefault: true,
    thinkingOptions: [
      { id: "low", label: "Low", isDefault: true },
      { id: "high", label: "High" },
    ],
    defaultThinkingOptionId: "low",
  },
  { provider: "claude", id: "opus", label: "Opus" },
];

function agent(overrides: Record<string, unknown> = {}): Agent {
  return {
    id: AGENT,
    serverId: SERVER,
    provider: "claude",
    cwd: "/repo",
    model: "sonnet",
    thinkingOptionId: null,
    runtimeInfo: null,
    availableModes: [],
    currentModeId: null,
    lastUsage: null,
    ...overrides,
  } as unknown as Agent;
}

function seed(value: Agent, map: "agents" | "agentDetails" = "agents"): void {
  act(() => {
    useSessionStore.setState((previous) => ({
      sessions: {
        ...previous.sessions,
        [SERVER]: { ...previous.sessions[SERVER]!, [map]: new Map([[AGENT, value]]) },
      },
    }));
  });
}

function facts(): string | null {
  return renderHook(() => useAgentFactsLine(SERVER, AGENT)).result.current;
}

beforeEach(() => {
  h.entries = [
    { provider: "codex", models: [{ provider: "codex", id: "gpt", label: "GPT" }] },
    { provider: "claude", models: MODELS },
  ];
  h.snapshotArgs = null;
  useSessionStore.getState().initializeSession(SERVER, {} as DaemonClient);
});

afterEach(() => {
  useSessionStore.getState().clearSession(SERVER);
  vi.restoreAllMocks();
});

describe("useAgentFactsLine", () => {
  it("has nothing to say about an agent it does not know", () => {
    expect(facts()).toBeNull();
    expect(h.snapshotArgs).toEqual([SERVER, { cwd: undefined }]);
  });

  it("has nothing to say until the agent has a model", () => {
    seed(agent({ model: "  " }));

    expect(facts()).toBeNull();
  });

  it("names the model and its thinking level as the composer's controls would", () => {
    seed(agent());

    expect(facts()).toBe("Sonnet · Low");
    expect(h.snapshotArgs).toEqual([SERVER, { cwd: "/repo" }]);
  });

  it("uses the model the running agent reports when none was configured", () => {
    seed(agent({ model: null, runtimeInfo: { model: "opus" } }));

    expect(facts()).toBe("Opus");
  });

  it("adds the explicit thinking level, the current mode and the context usage", () => {
    seed(
      agent({
        thinkingOptionId: "high",
        availableModes: [
          { id: "ask", label: "Ask first" },
          { id: "auto", label: "Automatic" },
        ],
        currentModeId: "auto",
        lastUsage: { contextWindowUsedTokens: 50_000, contextWindowMaxTokens: 200_000 },
      }),
    );

    expect(facts()).toBe("Sonnet · High · Automatic · 50k / 200k tokens (25%)");
  });

  it("shows the provider's first mode until the agent reports its own", () => {
    seed(agent({ availableModes: [{ id: "ask", label: "Ask first" }], currentModeId: null }));

    expect(facts()).toBe("Sonnet · Low · Ask first");
  });

  it("caps the context share at the whole window", () => {
    seed(agent({ lastUsage: { contextWindowUsedTokens: 900, contextWindowMaxTokens: 600 } }));

    expect(facts()).toBe("Sonnet · Low · 900 / 600 tokens (100%)");
  });

  it.each([
    ["no usage has been reported", { contextWindowUsedTokens: null, contextWindowMaxTokens: 1000 }],
    ["the window size is unknown", { contextWindowUsedTokens: 10, contextWindowMaxTokens: 0 }],
    ["the usage is negative", { contextWindowUsedTokens: -1, contextWindowMaxTokens: 1000 }],
    [
      "the usage is not a finite number",
      { contextWindowUsedTokens: Number.NaN, contextWindowMaxTokens: 1000 },
    ],
  ])("leaves context usage out when %s", (_name, lastUsage) => {
    seed(agent({ lastUsage }));

    expect(facts()).toBe("Sonnet · Low");
  });

  it("still names the model id while the provider's models are unknown", () => {
    h.entries = undefined;
    seed(agent({ model: "sonnet-4" }), "agentDetails");

    expect(facts()).toBe("sonnet-4");
  });

  it.each([
    [
      "an unavailable observation",
      { health: "unavailable", status: "running" },
      "subagents.observationUnavailable",
    ],
    ["a stale observation", { health: "stale", status: "running" }, "subagents.observationUnknown"],
    ["an unknown status", { health: "ok", status: "unknown" }, "subagents.observationUnknown"],
    ["an observation without detail", { health: "ok", status: "running" }, "subagents.observing"],
    [
      "an observation with its own subtitle",
      { health: "ok", status: "running", subtitle: "Reading files" },
      "Reading files",
    ],
  ])("describes an observed agent by %s", (_name, observation, expected) => {
    seed(agent({ observation }));

    expect(facts()).toBe(expected);
  });

  it("keeps ordinary single-model sessions unaffected when orchestration has role=null and no config", () => {
    seed(
      agent({
        runtimeInfo: {
          provider: "antigravity",
          sessionId: "native-1",
          extra: {
            orchestration: {
              execution: {
                id: "exec-1",
                role: null,
                model: { id: "sonnet" },
                observedAt: "2026-12-01T08:00:00.000Z",
                state: "current",
              },
            },
          },
        },
      }),
    );

    expect(facts()).toBe("Sonnet · Low");
  });

  it("shows verified orchestration phase or unknown state without conflicting with configured alias or leaking raw IDs", () => {
    h.entries = [
      {
        provider: "antigravity",
        models: [
          {
            provider: "antigravity",
            id: "gemini-pro-orchestrator-neon",
            label: "Orchestrator (Neon)",
          },
        ],
      },
    ];
    // Explicitly selected AGY Orchestrator with missing observation must show phaseUnknown.
    seed(
      agent({
        provider: "antigravity",
        model: "gemini-pro-orchestrator-neon",
        runtimeInfo: {
          provider: "antigravity",
          sessionId: "native-1",
          model: "gemini-pro-orchestrator-neon",
        },
      }),
    );
    expect(facts()).toBe("agentControls.orchestration.phaseUnknown");

    // Confirmed executor phase without native label shows only phase (no raw ID, no alias clash).
    seed(
      agent({
        provider: "antigravity",
        model: "gemini-pro-orchestrator-neon",
        runtimeInfo: {
          provider: "antigravity",
          sessionId: "native-1",
          model: "gemini-pro-orchestrator-neon",
          extra: {
            orchestration: {
              execution: {
                id: "exec-1",
                role: "executor",
                model: { id: "RAW_HYDROGEN_ID" },
                observedAt: "2026-12-01T08:00:00.000Z",
                state: "current",
              },
              configuration: {
                planner: { id: "RAW_NEON_ID", label: "Orchestrator (Neon)" },
                executor: { id: "RAW_HYDROGEN_ID" },
                access: "readonly",
              },
            },
          },
        },
      }),
    );
    expect(facts()).toBe("agentControls.orchestration.executionPhase");
    expect(facts()).not.toContain("RAW_HYDROGEN_ID");

    // Unknown state under configured orchestration shows phaseUnknown.
    seed(
      agent({
        provider: "antigravity",
        model: "gemini-pro-orchestrator-neon",
        runtimeInfo: {
          provider: "antigravity",
          sessionId: "native-1",
          model: "gemini-pro-orchestrator-neon",
          extra: {
            orchestration: {
              execution: {
                id: "exec-1",
                role: null,
                observedAt: "2026-12-01T08:01:00.000Z",
                state: "unknown",
              },
              configuration: {
                planner: { id: "RAW_NEON_ID", label: "Orchestrator (Neon)" },
                access: "readonly",
              },
            },
          },
        },
      }),
    );
    expect(facts()).toBe("agentControls.orchestration.phaseUnknown");
  });
});
