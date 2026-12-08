/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n/i18next";
import { useSessionStore, type Agent } from "@/stores/session-store";
import {
  PromptSuggestionHint,
  promptSuggestionGhost,
  readPromptSuggestion,
  usePromptSuggestion,
} from "./prompt-suggestion";

const SERVER = "prompt-suggestion";
const AGENT = "agent-1";

const h = vi.hoisted(() => ({
  config: undefined as
    | {
        promptSuggestions?: boolean;
        providers?: Record<string, { promptSuggestions?: boolean }>;
      }
    | undefined,
}));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({ config: h.config }),
}));

function seed(overrides: Partial<Agent>): void {
  const agent = {
    id: AGENT,
    serverId: SERVER,
    provider: "claude",
    status: "idle",
    ...overrides,
  };
  act(() => {
    useSessionStore.getState().setAgents(SERVER, new Map([[AGENT, agent as unknown as Agent]]));
  });
}

function suggested(text: unknown): Partial<Agent> {
  return {
    runtimeInfo: {
      provider: "claude",
      sessionId: "native-1",
      extra: { promptSuggestion: text },
    },
  };
}

function textStore(initial: string) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => value,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set: (next: string) => {
      value = next;
      for (const listener of listeners) listener();
    },
  };
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  h.config = undefined;
  useSessionStore.getState().initializeSession(SERVER, null as unknown as DaemonClient);
});
afterEach(() => {
  cleanup();
  useSessionStore.getState().clearSession(SERVER);
  vi.unstubAllGlobals();
});

describe("readPromptSuggestion", () => {
  it("accepts only a bounded, non-blank string and trims it", () => {
    expect(readPromptSuggestion("  run the tests\n")).toBe("run the tests");
    expect(readPromptSuggestion("a".repeat(2000))).toHaveLength(2000);
    expect(readPromptSuggestion("a".repeat(2001))).toBeNull();
    // The daemon counts characters, so 1,500 emoji (3,000 code units) are within its bound.
    expect(readPromptSuggestion("🙂".repeat(1500))).toHaveLength(3000);
    expect(readPromptSuggestion("🙂".repeat(2001))).toBeNull();
    expect(readPromptSuggestion(" \n ")).toBeNull();
    expect(readPromptSuggestion({ text: "run the tests" })).toBeNull();
    expect(readPromptSuggestion(undefined)).toBeNull();
  });
});

describe("promptSuggestionGhost", () => {
  it("shows a short single-line suggestion as it is", () => {
    expect(promptSuggestionGhost("run the tests")).toBe("run the tests");
  });

  it("shows only the first line of a longer suggestion and marks the cut", () => {
    expect(promptSuggestionGhost("run the tests\nthen commit")).toBe("run the tests…");
    const ghost = promptSuggestionGhost(`${"word ".repeat(40)}end`);
    expect(ghost.endsWith("…")).toBe(true);
    expect(ghost.length).toBeLessThanOrEqual(161);
    expect(ghost).not.toMatch(/\s…$/u);
  });
});

describe("usePromptSuggestion", () => {
  it("reads the suggestion the daemon keeps with the agent's runtime facts", () => {
    seed(suggested("run the tests"));
    const { result } = renderHook(() => usePromptSuggestion(SERVER, AGENT, true));
    expect(result.current).toBe("run the tests");

    seed({ runtimeInfo: { provider: "claude", sessionId: "native-1" } });
    expect(result.current).toBeNull();
  });

  it("restores the suggestion from an individually fetched agent", () => {
    const agent = {
      id: AGENT,
      serverId: SERVER,
      provider: "claude",
      ...suggested("commit it"),
    };
    act(() => {
      useSessionStore
        .getState()
        .setAgentDetails(SERVER, new Map([[AGENT, agent as unknown as Agent]]));
    });
    const { result } = renderHook(() => usePromptSuggestion(SERVER, AGENT, true));
    expect(result.current).toBe("commit it");
  });

  it("hides the suggestion while a turn runs, for a composer that shows none, and for junk", () => {
    seed({
      ...suggested("run the tests"),
      turn: {
        phase: "open",
        turnId: "turn-1",
        startedAt: null,
        cancellationRequestId: null,
      },
    } as Partial<Agent>);
    expect(renderHook(() => usePromptSuggestion(SERVER, AGENT, true)).result.current).toBeNull();

    seed(suggested("run the tests"));
    expect(renderHook(() => usePromptSuggestion(SERVER, AGENT, false)).result.current).toBeNull();

    seed(suggested(42));
    expect(renderHook(() => usePromptSuggestion(SERVER, AGENT, true)).result.current).toBeNull();
  });

  it("hides the suggestion while a sent message is still in flight", () => {
    seed(suggested("run the tests"));
    const { result } = renderHook(() => usePromptSuggestion(SERVER, AGENT, true));
    expect(result.current).toBe("run the tests");

    act(() => {
      useSessionStore.getState().beginAgentMessageSubmission(SERVER, AGENT, {
        kind: "user_message",
        id: "client-1",
        clientMessageId: "client-1",
        text: "run the tests",
        timestamp: new Date(0),
      });
    });
    expect(result.current).toBeNull();
  });

  it("hides a kept suggestion once the host turns suggestions off", () => {
    seed(suggested("run the tests"));
    h.config = { promptSuggestions: true };
    const { result, rerender } = renderHook(() => usePromptSuggestion(SERVER, AGENT, true));
    expect(result.current).toBe("run the tests");

    h.config = { promptSuggestions: false };
    rerender();
    expect(result.current).toBeNull();

    // A host that predates the setting does not report it and shows what it kept.
    h.config = {};
    rerender();
    expect(result.current).toBe("run the tests");

    // Turning off a single provider hides suggestions only for agents on that provider.
    h.config = {
      promptSuggestions: true,
      providers: { claude: { promptSuggestions: false } },
    };
    rerender();
    expect(result.current).toBeNull();

    h.config = {
      promptSuggestions: true,
      providers: { codex: { promptSuggestions: false } },
    };
    rerender();
    expect(result.current).toBe("run the tests");
  });
});

describe("PromptSuggestionHint", () => {
  it("offers the suggestion only while the draft is empty and accepts it on press", () => {
    const text = textStore("");
    const onAccept = vi.fn();
    render(<PromptSuggestionHint text={text} suggestion="run the tests" onAccept={onAccept} />);

    const hint = screen.getByTestId("composer-prompt-suggestion-hint");
    expect(hint.textContent).toBe("Use suggestion");
    expect(hint.getAttribute("aria-label")).toBe("Use suggestion: run the tests");
    fireEvent.click(hint);
    expect(onAccept).toHaveBeenCalledTimes(1);

    act(() => text.set("h"));
    expect(screen.queryByTestId("composer-prompt-suggestion-hint")).toBeNull();
    act(() => text.set(""));
    expect(screen.getByTestId("composer-prompt-suggestion-hint")).toBeTruthy();
  });
});
