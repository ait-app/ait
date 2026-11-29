/** @vitest-environment jsdom */
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAgentAttentionClear } from "./use-agent-attention-clear";

const env = vi.hoisted(() => ({
  web: true,
  appState: "active",
  appStateListeners: new Set<() => void>(),
}));

vi.mock("react-native", () => ({
  AppState: {
    get currentState() {
      return env.appState;
    },
    addEventListener: (_event: string, listener: () => void) => {
      env.appStateListeners.add(listener);
      return { remove: () => env.appStateListeners.delete(listener) };
    },
  },
}));
vi.mock("@/constants/platform", () => ({
  get isWeb() {
    return env.web;
  },
  get isNative() {
    return !env.web;
  },
}));

const clearAgentAttention = vi.fn<(agentId: string) => Promise<void>>();
const client = { clearAgentAttention } as unknown as DaemonClient;

type Params = Parameters<typeof useAgentAttentionClear>[0];

function mount(overrides: Partial<Params> = {}) {
  const base: Params = {
    agentId: "agent-1",
    client,
    isConnected: true,
    requiresAttention: true,
    attentionReason: "finished",
    isScreenFocused: true,
    ...overrides,
  };
  const view = renderHook((props: Params) => useAgentAttentionClear(props), {
    initialProps: base,
  });
  return {
    result: view.result,
    unmount: view.unmount,
    rerender: (next: Partial<Params>) => view.rerender({ ...base, ...next }),
  };
}

let windowFocused = true;

function setWindowFocused(focused: boolean): void {
  windowFocused = focused;
  act(() => {
    window.dispatchEvent(new Event(focused ? "focus" : "blur"));
  });
}

function setDocumentVisible(visible: boolean): void {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: visible ? "visible" : "hidden",
  });
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

beforeEach(() => {
  env.web = true;
  env.appState = "active";
  env.appStateListeners.clear();
  windowFocused = true;
  vi.spyOn(document, "hasFocus").mockImplementation(() => windowFocused);
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  clearAgentAttention.mockReset();
  clearAgentAttention.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("useAgentAttentionClear on entering the agent", () => {
  it("clears attention when the agent screen is opened while the app is in view", () => {
    mount();

    expect(clearAgentAttention).toHaveBeenCalledExactlyOnceWith("agent-1");
  });

  it("clears when a background screen gains focus", () => {
    const view = mount({ isScreenFocused: false });
    expect(clearAgentAttention).not.toHaveBeenCalled();

    view.rerender({ isScreenFocused: true });

    expect(clearAgentAttention).toHaveBeenCalledExactlyOnceWith("agent-1");
  });

  it("waits for the window to come back before clearing", () => {
    windowFocused = false;
    mount();
    expect(clearAgentAttention).not.toHaveBeenCalled();

    setWindowFocused(true);

    expect(clearAgentAttention).toHaveBeenCalledOnce();
  });

  it("clears again when the user returns to a tab that needs attention", () => {
    const view = mount({ requiresAttention: false });
    setDocumentVisible(false);
    view.rerender({ requiresAttention: true });
    expect(clearAgentAttention).not.toHaveBeenCalled();

    setDocumentVisible(true);

    expect(clearAgentAttention).toHaveBeenCalledOnce();
  });

  it("keeps attention that arrives while the user is already watching", () => {
    const view = mount({ requiresAttention: false });

    // The turn finishes in front of the user: leaving and re-entering must not clear the
    // marker before they have acted on it.
    view.rerender({ requiresAttention: true });
    setWindowFocused(false);
    setWindowFocused(true);
    expect(clearAgentAttention).not.toHaveBeenCalled();

    act(() => view.result.current.clearOnInputFocus());
    expect(clearAgentAttention).toHaveBeenCalledOnce();

    // Once acted on, the next entry clears as usual.
    setWindowFocused(false);
    setWindowFocused(true);
    expect(clearAgentAttention).toHaveBeenCalledTimes(2);
  });

  it("forgets the held marker once attention is resolved elsewhere", () => {
    const view = mount({ requiresAttention: false });
    view.rerender({ requiresAttention: true });
    view.rerender({ requiresAttention: false });
    setWindowFocused(false);
    view.rerender({ requiresAttention: true });

    setWindowFocused(true);

    expect(clearAgentAttention).toHaveBeenCalledOnce();
  });
});

describe("useAgentAttentionClear explicit triggers", () => {
  it("clears on input focus, prompt send and leaving the agent", () => {
    const view = mount({ isScreenFocused: false });

    act(() => view.result.current.clearOnInputFocus());
    act(() => view.result.current.clearOnPromptSend());
    act(() => view.result.current.clearOnAgentBlur());

    expect(clearAgentAttention.mock.calls).toEqual([["agent-1"], ["agent-1"], ["agent-1"]]);
  });

  it.each([
    ["nothing needs attention", { requiresAttention: false }],
    ["a permission request is waiting", { attentionReason: "permission" as const }],
    ["the host is disconnected", { isConnected: false }],
    ["there is no client", { client: null }],
    ["there is no agent", { agentId: "  " }],
  ])("does not clear when %s", (_label, overrides) => {
    const view = mount(overrides);

    act(() => view.result.current.clearOnPromptSend());

    expect(clearAgentAttention).not.toHaveBeenCalled();
  });

  it("trims the agent id and survives a failed request", async () => {
    clearAgentAttention.mockRejectedValue(new Error("offline"));
    const view = mount({ agentId: " agent-9 ", isScreenFocused: false });

    act(() => view.result.current.clearOnPromptSend());
    await act(async () => {
      await Promise.resolve();
    });

    expect(clearAgentAttention).toHaveBeenCalledWith("agent-9");
  });
});

describe("useAgentAttentionClear lifecycle", () => {
  it("follows app state on a phone and ignores DOM focus", () => {
    env.web = false;
    env.appState = "background";
    windowFocused = false;
    mount();
    expect(clearAgentAttention).not.toHaveBeenCalled();

    setWindowFocused(true);
    expect(clearAgentAttention).not.toHaveBeenCalled();

    env.appState = "active";
    act(() => {
      for (const listener of env.appStateListeners) listener();
    });
    expect(clearAgentAttention).toHaveBeenCalledOnce();
  });

  it("stops listening once unmounted", () => {
    windowFocused = false;
    const view = mount();
    view.unmount();

    expect(env.appStateListeners.size).toBe(0);
    setWindowFocused(true);
    expect(clearAgentAttention).not.toHaveBeenCalled();
  });
});
