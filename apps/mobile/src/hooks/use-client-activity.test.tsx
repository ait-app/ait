/** @vitest-environment jsdom */
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HeartbeatPayload } from "./client-activity-tracker";
import { useClientActivity } from "./use-client-activity";

const env = vi.hoisted(() => ({
  native: false,
  electron: false,
  appState: "active",
  appStateListeners: new Set<(state: string) => void>(),
  invoke: vi.fn(),
}));

vi.mock("react-native", () => ({
  AppState: {
    get currentState() {
      return env.appState;
    },
    addEventListener: (_event: string, listener: (state: string) => void) => {
      env.appStateListeners.add(listener);
      return { remove: () => env.appStateListeners.delete(listener) };
    },
  },
}));
vi.mock("@/constants/platform", () => ({
  get isWeb() {
    return !env.native;
  },
  get isNative() {
    return env.native;
  },
  getIsElectron: () => env.electron,
}));
vi.mock("@/desktop/electron/invoke", () => ({ invokeDesktopCommand: env.invoke }));

const START = new Date("2026-04-01T10:00:00.000Z").getTime();

interface FakeClient {
  isConnected: boolean;
  heartbeats: HeartbeatPayload[];
  sendHeartbeat(payload: HeartbeatPayload): void;
  subscribeConnectionStatus(listener: (state: { status: string }) => void): () => void;
  setStatus(status: "connected" | "disconnected"): void;
  subscriberCount(): number;
}

function createClient(): FakeClient {
  const listeners = new Set<(state: { status: string }) => void>();
  const fake: FakeClient = {
    isConnected: true,
    heartbeats: [],
    sendHeartbeat(payload) {
      fake.heartbeats.push(payload);
    },
    subscribeConnectionStatus(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setStatus(status) {
      fake.isConnected = status === "connected";
      for (const listener of listeners) listener({ status });
    },
    subscriberCount: () => listeners.size,
  };
  return fake;
}

interface Props {
  client: FakeClient;
  focusedAgentId?: string | null;
  focusedTerminalId?: string | null;
  onAppResumed?: (awayMs: number) => void;
}

function mount(initial: Props) {
  return renderHook(
    (props: Props) =>
      useClientActivity({
        client: props.client as unknown as DaemonClient,
        focusedAgentId: props.focusedAgentId ?? null,
        focusedTerminalId: props.focusedTerminalId ?? null,
        onAppResumed: props.onAppResumed,
      }),
    { initialProps: initial },
  );
}

function setVisibility(value: "visible" | "hidden"): void {
  Object.defineProperty(document, "visibilityState", { configurable: true, value });
  document.dispatchEvent(new Event("visibilitychange"));
}

function emitAppState(state: string): void {
  env.appState = state;
  for (const listener of env.appStateListeners) listener(state);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
  env.native = false;
  env.electron = false;
  env.appState = "active";
  env.appStateListeners.clear();
  env.invoke.mockReset();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
});

describe("useClientActivity heartbeats", () => {
  it("beats on connect and every fifteen seconds until the connection drops", () => {
    const client = createClient();
    const view = mount({ client, focusedAgentId: "agent-1", focusedTerminalId: "term-1" });
    expect(client.heartbeats).toEqual([]);

    act(() => client.setStatus("connected"));
    expect(client.heartbeats).toEqual([
      {
        deviceType: "web",
        focusedAgentId: "agent-1",
        focusedTerminalId: "term-1",
        lastActivityAt: "2026-04-01T10:00:00.000Z",
        appVisible: true,
        appVisibilityChangedAt: "2026-04-01T10:00:00.000Z",
      },
    ]);

    act(() => {
      vi.advanceTimersByTime(30_000); // virtual time
    });
    expect(client.heartbeats).toHaveLength(3);
    // Heartbeats alone are not activity.
    expect(client.heartbeats[2]?.lastActivityAt).toBe("2026-04-01T10:00:00.000Z");

    act(() => client.setStatus("disconnected"));
    act(() => {
      vi.advanceTimersByTime(60_000); // virtual time
    });
    expect(client.heartbeats).toHaveLength(3);

    act(() => client.setStatus("connected"));
    act(() => client.setStatus("connected"));
    act(() => {
      vi.advanceTimersByTime(15_000); // virtual time
    });
    // A repeated "connected" restarts the timer rather than doubling it.
    expect(client.heartbeats).toHaveLength(6);

    view.unmount();
    expect(client.subscriberCount()).toBe(0);
    act(() => {
      vi.advanceTimersByTime(60_000); // virtual time
    });
    expect(client.heartbeats).toHaveLength(6);
  });

  it("reports a change of focused agent or terminal straight away", () => {
    const client = createClient();
    const view = mount({ client, focusedAgentId: "agent-1" });

    vi.setSystemTime(START + 4_000);
    view.rerender({ client, focusedAgentId: "agent-2" });
    expect(client.heartbeats).toHaveLength(1);
    expect(client.heartbeats[0]).toMatchObject({
      focusedAgentId: "agent-2",
      focusedTerminalId: null,
      lastActivityAt: "2026-04-01T10:00:04.000Z",
    });

    view.rerender({ client, focusedAgentId: "agent-2", focusedTerminalId: "term-9" });
    expect(client.heartbeats[1]).toMatchObject({
      focusedAgentId: "agent-2",
      focusedTerminalId: "term-9",
    });

    view.rerender({ client, focusedAgentId: "agent-2", focusedTerminalId: "term-9" });
    expect(client.heartbeats).toHaveLength(2);
  });

  it("follows the client when the connection is replaced", () => {
    const first = createClient();
    const second = createClient();
    const view = mount({ client: first, focusedAgentId: "agent-1" });
    act(() => first.setStatus("connected"));

    view.rerender({ client: second, focusedAgentId: "agent-1" });
    expect(first.subscriberCount()).toBe(0);
    act(() => second.setStatus("connected"));
    act(() => {
      vi.advanceTimersByTime(15_000); // virtual time
    });

    expect(first.heartbeats).toHaveLength(1);
    expect(second.heartbeats).toHaveLength(2);
    expect(second.heartbeats[0]?.focusedAgentId).toBe("agent-1");
  });
});

describe("useClientActivity on the web", () => {
  it("reports user input immediately, at most once every five seconds", () => {
    const client = createClient();
    mount({ client });

    vi.setSystemTime(START + 1_000);
    window.dispatchEvent(new Event("keydown"));
    expect(client.heartbeats).toHaveLength(1);
    expect(client.heartbeats[0]?.lastActivityAt).toBe("2026-04-01T10:00:01.000Z");

    vi.setSystemTime(START + 3_000);
    window.dispatchEvent(new Event("pointerdown"));
    window.dispatchEvent(new Event("wheel"));
    window.dispatchEvent(new Event("touchstart"));
    expect(client.heartbeats).toHaveLength(1);

    vi.setSystemTime(START + 6_000);
    window.dispatchEvent(new Event("focus"));
    expect(client.heartbeats).toHaveLength(2);
    expect(client.heartbeats[1]?.lastActivityAt).toBe("2026-04-01T10:00:06.000Z");
  });

  it("reports the tab going away and how long it was gone when it returns", () => {
    const client = createClient();
    const onAppResumed = vi.fn();
    mount({ client, onAppResumed });

    vi.setSystemTime(START + 10_000);
    setVisibility("hidden");
    expect(client.heartbeats).toEqual([]);
    expect(onAppResumed).not.toHaveBeenCalled();

    vi.setSystemTime(START + 70_000);
    setVisibility("visible");
    expect(onAppResumed).toHaveBeenCalledWith(60_000);
    expect(client.heartbeats).toHaveLength(1);
    expect(client.heartbeats[0]).toMatchObject({
      appVisible: true,
      appVisibilityChangedAt: "2026-04-01T10:01:10.000Z",
      lastActivityAt: "2026-04-01T10:01:10.000Z",
    });

    // A repeated event for the same state is not a change.
    setVisibility("visible");
    expect(client.heartbeats).toHaveLength(1);
    expect(onAppResumed).toHaveBeenCalledOnce();
  });

  it("calls the latest resume callback", () => {
    const client = createClient();
    const stale = vi.fn();
    const current = vi.fn();
    const view = mount({ client, onAppResumed: stale });
    view.rerender({ client, onAppResumed: current });

    setVisibility("hidden");
    vi.setSystemTime(START + 5_000);
    setVisibility("visible");

    expect(stale).not.toHaveBeenCalled();
    expect(current).toHaveBeenCalledWith(5_000);
  });

  it("stops listening for input once unmounted", () => {
    const client = createClient();
    const view = mount({ client });
    view.unmount();

    window.dispatchEvent(new Event("keydown"));
    setVisibility("hidden");
    setVisibility("visible");

    expect(client.heartbeats).toEqual([]);
  });

  it("sends nothing while the socket is down", () => {
    const client = createClient();
    client.isConnected = false;
    mount({ client });

    window.dispatchEvent(new Event("keydown"));

    expect(client.heartbeats).toEqual([]);
  });
});

describe("useClientActivity on a phone", () => {
  it("reports app state changes and ignores DOM input", () => {
    env.native = true;
    env.appState = "background";
    const client = createClient();
    const onAppResumed = vi.fn();
    const view = mount({ client, onAppResumed });

    window.dispatchEvent(new Event("keydown"));
    expect(client.heartbeats).toEqual([]);

    vi.setSystemTime(START + 8_000);
    act(() => emitAppState("active"));
    expect(onAppResumed).toHaveBeenCalledWith(8_000);
    expect(client.heartbeats).toEqual([
      expect.objectContaining({ deviceType: "mobile", appVisible: true }),
    ]);

    act(() => emitAppState("inactive"));
    expect(client.heartbeats[1]).toMatchObject({ appVisible: false });

    view.unmount();
    expect(env.appStateListeners.size).toBe(0);
  });
});

describe("useClientActivity in the desktop app", () => {
  it("counts activity elsewhere on the machine as presence", async () => {
    env.electron = true;
    env.invoke.mockResolvedValue(2_000);
    const client = createClient();
    mount({ client });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000); // virtual time
    });
    expect(env.invoke).toHaveBeenCalledWith("desktop_get_system_idle_time");

    act(() => client.setStatus("connected"));
    // Polled at +5s with the system idle for 2s: the user was last active at +3s.
    expect(client.heartbeats[0]?.lastActivityAt).toBe("2026-04-01T10:00:03.000Z");
  });

  it("keeps the last known activity when the idle time cannot be read", async () => {
    env.electron = true;
    env.invoke.mockRejectedValue(new Error("ipc closed"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const client = createClient();
    mount({ client });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000); // virtual time
    });
    act(() => client.setStatus("connected"));

    expect(warn).toHaveBeenCalled();
    expect(client.heartbeats[0]?.lastActivityAt).toBe("2026-04-01T10:00:00.000Z");
  });

  it("stops polling once unmounted and drops a reading that arrives late", async () => {
    env.electron = true;
    const reading = Promise.withResolvers<number>();
    env.invoke.mockReturnValue(reading.promise);
    const client = createClient();
    const view = mount({ client });

    act(() => {
      vi.advanceTimersByTime(5_000); // virtual time
    });
    expect(env.invoke).toHaveBeenCalledOnce();
    view.unmount();
    reading.resolve(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000); // virtual time
    });

    expect(env.invoke).toHaveBeenCalledOnce();
  });

  it("does not poll outside the desktop app", () => {
    const client = createClient();
    mount({ client });

    act(() => {
      vi.advanceTimersByTime(20_000); // virtual time
    });

    expect(env.invoke).not.toHaveBeenCalled();
  });
});
