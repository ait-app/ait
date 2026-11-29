/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AudioEngineCallbacks } from "@/voice/audio-engine-types";
import type {
  VoiceRuntimeDeps,
  VoiceRuntimeSnapshot,
  VoiceRuntimeTelemetrySnapshot,
} from "@/voice/voice-runtime";
import {
  useVoiceAudioEngineOptional,
  useVoiceOptional,
  useVoiceRuntimeOptional,
  useVoiceTelemetry,
  VoiceProvider,
} from "./voice-context";

const mocks = vi.hoisted(() => ({
  engines: [] as { callbacks: unknown; engine: object }[],
  runtimes: [] as { deps: unknown; runtime: Record<string, unknown> }[],
  createRuntime: undefined as unknown,
  sessions: new Map<string, unknown>(),
  activateKeepAwakeAsync: vi.fn(async (_tag: string) => {}),
  deactivateKeepAwake: vi.fn(async (_tag: string) => {}),
}));

vi.mock("expo-keep-awake", () => ({
  activateKeepAwakeAsync: mocks.activateKeepAwakeAsync,
  deactivateKeepAwake: mocks.deactivateKeepAwake,
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: {
    getState: () => ({ getSession: (serverId: string) => mocks.sessions.get(serverId) }),
  },
}));
vi.mock("@/voice/audio-engine", () => ({
  createAudioEngine: (callbacks: unknown) => {
    const engine = { name: `engine-${mocks.engines.length}` };
    mocks.engines.push({ callbacks, engine });
    return engine;
  },
}));
vi.mock("@/voice/voice-runtime", () => ({
  createVoiceRuntime: (deps: unknown) =>
    (mocks.createRuntime as (deps: unknown) => Record<string, unknown>)(deps),
}));

const IDLE: VoiceRuntimeSnapshot = {
  phase: "disabled",
  isVoiceMode: false,
  isVoiceSwitching: false,
  isMuted: false,
  activeServerId: null,
  activeAgentId: null,
};

/** A runtime that holds a snapshot and telemetry, and tells its subscribers when either changes. */
function createFakeRuntime(deps: unknown) {
  let snapshot = IDLE;
  let telemetry: VoiceRuntimeTelemetrySnapshot = {
    volume: 0,
    isSpeaking: false,
    segmentDuration: 0,
  };
  const listeners = new Set<() => void>();
  const telemetryListeners = new Set<() => void>();
  const runtime = {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => snapshot,
    subscribeTelemetry: (listener: () => void) => {
      telemetryListeners.add(listener);
      return () => telemetryListeners.delete(listener);
    },
    getTelemetrySnapshot: () => telemetry,
    startVoice: vi.fn(async () => {}),
    stopVoice: vi.fn(async () => {}),
    isVoiceModeForAgent: vi.fn(
      (serverId: string, agentId: string) =>
        snapshot.activeServerId === serverId && snapshot.activeAgentId === agentId,
    ),
    toggleMute: vi.fn(),
    handleCapturePcm: vi.fn(),
    handleCaptureVolume: vi.fn(),
    destroy: vi.fn(async () => {}),
    setSnapshot(next: Partial<VoiceRuntimeSnapshot>) {
      snapshot = { ...snapshot, ...next };
      listeners.forEach((listener) => listener());
    },
    setTelemetry(next: Partial<VoiceRuntimeTelemetrySnapshot>) {
      telemetry = { ...telemetry, ...next };
      telemetryListeners.forEach((listener) => listener());
    },
    listenerCount: () => listeners.size + telemetryListeners.size,
  };
  mocks.runtimes.push({ deps, runtime });
  return runtime;
}

type FakeRuntime = ReturnType<typeof createFakeRuntime>;

function wrapper({ children }: { children: ReactNode }) {
  return <VoiceProvider>{children}</VoiceProvider>;
}

function currentRuntime(): FakeRuntime {
  return mocks.runtimes.at(-1)?.runtime as unknown as FakeRuntime;
}

function engineCallbacks(): AudioEngineCallbacks {
  return mocks.engines.at(-1)?.callbacks as AudioEngineCallbacks;
}

function runtimeDeps(): VoiceRuntimeDeps {
  return mocks.runtimes.at(-1)?.deps as VoiceRuntimeDeps;
}

let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  mocks.engines = [];
  mocks.runtimes = [];
  mocks.sessions = new Map();
  mocks.createRuntime = createFakeRuntime;
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("outside VoiceProvider", () => {
  it("has no voice, runtime or audio engine", () => {
    const { result } = renderHook(() => ({
      voice: useVoiceOptional(),
      runtime: useVoiceRuntimeOptional(),
      engine: useVoiceAudioEngineOptional(),
    }));

    expect(result.current).toEqual({ voice: null, runtime: null, engine: null });
  });

  it("refuses to read telemetry", () => {
    expect(() => renderHook(() => useVoiceTelemetry())).toThrow(
      "useVoiceTelemetry must be used within VoiceProvider",
    );
  });
});

describe("VoiceProvider", () => {
  it("exposes the runtime's snapshot with its controls, and follows its changes", () => {
    const { result } = renderHook(() => useVoiceOptional(), { wrapper });
    const runtime = currentRuntime();

    expect(result.current).toMatchObject({ phase: "disabled", isVoiceMode: false });
    expect(result.current?.isVoiceModeForAgent("laptop", "agent-1")).toBe(false);

    act(() =>
      runtime.setSnapshot({
        phase: "listening",
        isVoiceMode: true,
        activeServerId: "laptop",
        activeAgentId: "agent-1",
      }),
    );

    expect(result.current).toMatchObject({
      phase: "listening",
      isVoiceMode: true,
      activeServerId: "laptop",
      activeAgentId: "agent-1",
    });
    expect(result.current?.isVoiceModeForAgent("laptop", "agent-1")).toBe(true);
  });

  it("starts, stops and mutes through the runtime", async () => {
    const { result } = renderHook(() => useVoiceOptional(), { wrapper });
    const runtime = currentRuntime();

    await result.current?.startVoice("laptop", "agent-1");
    await result.current?.stopVoice();
    result.current?.toggleMute();

    expect(runtime.startVoice).toHaveBeenCalledExactlyOnceWith("laptop", "agent-1");
    expect(runtime.stopVoice).toHaveBeenCalledOnce();
    expect(runtime.toggleMute).toHaveBeenCalledOnce();
  });

  it("keeps the same voice value across renders that change nothing", () => {
    const { result, rerender } = renderHook(() => useVoiceOptional(), { wrapper });
    const first = result.current;

    rerender();

    expect(result.current).toBe(first);
    expect(mocks.engines).toHaveLength(1);
    expect(mocks.runtimes).toHaveLength(1);
  });

  it("follows the runtime's telemetry", () => {
    const { result } = renderHook(() => useVoiceTelemetry(), { wrapper });
    expect(result.current).toEqual({ volume: 0, isSpeaking: false, segmentDuration: 0 });

    act(() => currentRuntime().setTelemetry({ volume: 0.6, isSpeaking: true }));

    expect(result.current).toEqual({ volume: 0.6, isSpeaking: true, segmentDuration: 0 });
  });

  it("hands out the runtime and the engine the runtime was built on", () => {
    const { result } = renderHook(
      () => ({ runtime: useVoiceRuntimeOptional(), engine: useVoiceAudioEngineOptional() }),
      { wrapper },
    );

    expect(result.current.runtime).toBe(currentRuntime());
    expect(result.current.engine).toBe(mocks.engines[0].engine);
    expect(runtimeDeps().engine).toBe(mocks.engines[0].engine);
  });

  it("feeds captured audio and its volume to the runtime", () => {
    render(<VoiceProvider>{null}</VoiceProvider>);
    const pcm = new Uint8Array([1, 2, 3]);

    engineCallbacks().onCaptureData(pcm);
    engineCallbacks().onVolumeLevel(0.4);

    expect(currentRuntime().handleCapturePcm).toHaveBeenCalledExactlyOnceWith(pcm);
    expect(currentRuntime().handleCaptureVolume).toHaveBeenCalledExactlyOnceWith(0.4);
  });

  it("stops voice when the audio session is interrupted, and logs a failed stop", async () => {
    render(<VoiceProvider>{null}</VoiceProvider>);
    const runtime = currentRuntime();

    engineCallbacks().onInterruption?.();
    expect(runtime.stopVoice).toHaveBeenCalledOnce();
    expect(consoleError).not.toHaveBeenCalled();

    const failure = new Error("still recording");
    const stopped = Promise.reject(failure);
    runtime.stopVoice.mockReturnValueOnce(stopped);
    engineCallbacks().onInterruption?.();
    await expect(stopped).rejects.toBe(failure);
    await Promise.resolve();

    expect(consoleError).toHaveBeenCalledExactlyOnceWith(
      "[VoiceEngine] Failed to stop after audio interruption:",
      failure,
    );
  });

  it("logs a capture error without stopping voice", () => {
    render(<VoiceProvider>{null}</VoiceProvider>);
    const failure = new Error("microphone unplugged");

    engineCallbacks().onError?.(failure);

    expect(consoleError).toHaveBeenCalledExactlyOnceWith("[VoiceEngine] Capture error:", failure);
    expect(currentRuntime().stopVoice).not.toHaveBeenCalled();
  });

  it("answers the runtime's questions about a host from the session store", () => {
    render(<VoiceProvider>{null}</VoiceProvider>);
    const serverInfo = { serverId: "laptop", version: "1.0.0" };
    mocks.sessions.set("laptop", {
      serverInfo,
      agents: new Map([
        ["realtime", { capabilities: { supportsRealtimeVoice: true } }],
        ["plain", { capabilities: { supportsRealtimeVoice: false } }],
      ]),
    });
    const deps = runtimeDeps();

    expect(deps.getServerInfo("laptop")).toBe(serverInfo);
    expect(deps.getServerInfo("unknown")).toBeNull();
    expect(deps.supportsRealtimeVoice?.("laptop", "realtime")).toBe(true);
    expect(deps.supportsRealtimeVoice?.("laptop", "plain")).toBe(false);
    expect(deps.supportsRealtimeVoice?.("laptop", "missing")).toBe(false);
    expect(deps.supportsRealtimeVoice?.("unknown", "realtime")).toBe(false);
  });

  it("keeps the device awake for the runtime under the tag it names", async () => {
    render(<VoiceProvider>{null}</VoiceProvider>);

    await runtimeDeps().activateKeepAwake("voice");
    expect(mocks.activateKeepAwakeAsync).toHaveBeenCalledExactlyOnceWith("voice");
    expect(mocks.deactivateKeepAwake).not.toHaveBeenCalled();

    await runtimeDeps().deactivateKeepAwake("voice");
    expect(mocks.deactivateKeepAwake).toHaveBeenCalledExactlyOnceWith("voice");
  });

  it("destroys the runtime and drops its subscriptions when it unmounts", () => {
    const { unmount } = renderHook(() => ({ voice: useVoiceOptional(), t: useVoiceTelemetry() }), {
      wrapper,
    });
    const runtime = currentRuntime();
    expect(runtime.listenerCount()).toBe(2);
    expect(runtime.destroy).not.toHaveBeenCalled();

    unmount();

    expect(runtime.destroy).toHaveBeenCalledOnce();
    expect(runtime.listenerCount()).toBe(0);
  });

  it("logs a failed teardown instead of leaving the rejection unhandled", async () => {
    const { unmount } = render(<VoiceProvider>{null}</VoiceProvider>);
    const failure = new Error("engine busy");
    const destroyed = Promise.reject(failure);
    currentRuntime().destroy.mockReturnValueOnce(destroyed);

    unmount();
    await expect(destroyed).rejects.toBe(failure);
    await Promise.resolve();

    expect(consoleError).toHaveBeenCalledExactlyOnceWith(
      "[VoiceProvider] Failed to destroy voice runtime",
      failure,
    );
  });
});
