import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonServerInfo } from "@/stores/session-store";
import type { AudioEngine } from "@/voice/audio-engine-types";
import { THINKING_TONE_NATIVE_PCM_DURATION_MS } from "@/utils/thinking-tone.native-pcm";
import { createVoiceRuntime, type VoiceSessionAdapter } from "@/voice/voice-runtime";

function createAudioEngineMock(): AudioEngine {
  return {
    initialize: vi.fn().mockResolvedValue(undefined),
    destroy: vi.fn().mockResolvedValue(undefined),
    startCapture: vi.fn().mockResolvedValue(undefined),
    stopCapture: vi.fn().mockResolvedValue(undefined),
    toggleMute: vi.fn().mockReturnValue(true),
    isMuted: vi.fn().mockReturnValue(false),
    play: vi.fn().mockResolvedValue(0.1),
    stop: vi.fn(),
    clearQueue: vi.fn(),
    isPlaying: vi.fn().mockReturnValue(false),
  };
}

function createSessionAdapter(serverId = "server-1"): VoiceSessionAdapter {
  return {
    serverId,
    setVoiceMode: vi.fn().mockResolvedValue(undefined),
    sendVoiceAudioChunk: vi.fn().mockResolvedValue(undefined),
    audioPlayed: vi.fn().mockResolvedValue(undefined),
    abortRequest: vi.fn().mockResolvedValue(undefined),
  };
}

function createAudioPayload(args: {
  id: string;
  groupId: string;
  chunkIndex: number;
  isLastChunk: boolean;
  isVoiceMode?: boolean;
}) {
  return {
    id: args.id,
    groupId: args.groupId,
    chunkIndex: args.chunkIndex,
    isLastChunk: args.isLastChunk,
    isVoiceMode: args.isVoiceMode ?? true,
    format: "pcm",
    audio: Buffer.from(`chunk-${args.chunkIndex}`).toString("base64"),
  } as const;
}

function createServerInfo(): DaemonServerInfo {
  return {
    serverId: "server-1",
    hostname: "host",
    version: "1.0.0",
    capabilities: {
      voice: {
        dictation: { enabled: true, reason: "" },
        voice: { enabled: true, reason: "" },
      },
    },
  };
}

function createRuntime(options?: {
  engine?: AudioEngine;
  getServerInfo?: (serverId: string) => DaemonServerInfo | null;
  supportsRealtimeVoice?: (serverId: string, agentId: string) => boolean;
}) {
  const engine = options?.engine ?? createAudioEngineMock();
  const runtime = createVoiceRuntime({
    engine,
    getServerInfo: options?.getServerInfo ?? (() => createServerInfo()),
    supportsRealtimeVoice: options?.supportsRealtimeVoice,
    activateKeepAwake: vi.fn().mockResolvedValue(undefined),
    deactivateKeepAwake: vi.fn().mockResolvedValue(undefined),
  });

  return { runtime, engine };
}

describe("voice runtime", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not initialize audio after stopping during keep-awake activation", async () => {
    const engine = createAudioEngineMock();
    let activate!: () => void;
    const activateKeepAwake = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          activate = resolve;
        }),
    );
    const deactivateKeepAwake = vi.fn(async () => {});
    const runtime = createVoiceRuntime({
      engine,
      getServerInfo: () => createServerInfo(),
      supportsRealtimeVoice: () => true,
      activateKeepAwake,
      deactivateKeepAwake,
    });
    const adapter = createSessionAdapter();
    runtime.registerSession(adapter);
    const starting = runtime.startVoice("server-1", "agent-1");
    expect(activateKeepAwake).toHaveBeenCalledOnce();
    await runtime.stopVoice();
    deactivateKeepAwake.mockClear();
    activate();
    await starting;
    expect(engine.initialize).not.toHaveBeenCalled();
    expect(engine.startCapture).not.toHaveBeenCalled();
    expect(adapter.setVoiceMode).not.toHaveBeenCalledWith(true, "agent-1");
    expect(deactivateKeepAwake).toHaveBeenCalledOnce();
  });

  it("starts voice when adapter is ready", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");

    expect(engine.initialize).toHaveBeenCalled();
    expect(adapter.setVoiceMode).toHaveBeenCalledWith(true, "agent-1");
    expect(engine.startCapture).toHaveBeenCalled();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: "listening",
      isVoiceMode: true,
      activeServerId: "server-1",
      activeAgentId: "agent-1",
    });
  });

  it("preserves the first native audio while microphone permission is slow", async () => {
    const adapter = createSessionAdapter();
    const engine = createAudioEngineMock();
    let finishCapture!: () => void;
    vi.mocked(engine.startCapture).mockReturnValue(
      new Promise<void>((resolve) => {
        finishCapture = resolve;
      }),
    );
    const { runtime } = createRuntime({ engine, supportsRealtimeVoice: () => true });
    runtime.registerSession(adapter);
    vi.mocked(adapter.setVoiceMode).mockImplementation(async (enabled) => {
      if (enabled)
        setTimeout(
          () =>
            runtime.handleAudioOutput(
              "server-1",
              createAudioPayload({
                id: "first-native-audio",
                groupId: "native",
                chunkIndex: 0,
                isLastChunk: true,
              }),
            ),
          0,
        );
    });

    const starting = runtime.startVoice("server-1", "agent-1");
    await vi.waitFor(() => expect(engine.startCapture).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(6500);
    finishCapture();
    await starting;
    await vi.advanceTimersByTimeAsync(0);

    expect(adapter.audioPlayed).toHaveBeenCalledWith("first-native-audio");
    expect(engine.play).toHaveBeenCalledOnce();
    await runtime.destroy();
  });

  it("streams continuous PCM chunks and waits after receiving a transcript", async () => {
    const adapter = createSessionAdapter();
    const { runtime } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.handleCapturePcm(new Uint8Array(32000));
    expect(runtime.getSnapshot().phase).toBe("listening");

    expect(adapter.sendVoiceAudioChunk).toHaveBeenLastCalledWith(
      expect.any(String),
      "audio/pcm;rate=16000;bits=16",
    );

    runtime.onTranscriptionResult("server-1", "hello");
    expect(runtime.getSnapshot().phase).toBe("waiting");
  });

  it("moves from listening to playing on the first assistant audio", async () => {
    const adapter = createSessionAdapter();
    const { runtime } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onAssistantAudioStarted("server-1");

    expect(runtime.getSnapshot().phase).toBe("playing");
  });

  it("starts playback on the first chunk before isLastChunk arrives", async () => {
    const adapter = createSessionAdapter();
    let resolvePlay!: (duration: number) => void;
    const engine = createAudioEngineMock();
    vi.mocked(engine.play).mockImplementation(
      () =>
        new Promise<number>((resolve) => {
          resolvePlay = resolve;
        }),
    );
    const { runtime } = createRuntime({ engine });
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onTurnEvent("server-1", "agent-1", "turn_started");
    vi.mocked(engine.play).mockClear();

    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({
        id: "chunk-0",
        groupId: "group-1",
        chunkIndex: 0,
        isLastChunk: false,
      }),
    );

    await vi.waitFor(() => {
      expect(engine.play).toHaveBeenCalledTimes(1);
      expect(runtime.getSnapshot().phase).toBe("playing");
      expect(adapter.audioPlayed).not.toHaveBeenCalled();
    });

    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({
        id: "chunk-1",
        groupId: "group-1",
        chunkIndex: 1,
        isLastChunk: true,
      }),
    );

    expect(engine.play).toHaveBeenCalledTimes(1);
    resolvePlay(0.1);

    await vi.waitFor(() => {
      expect(adapter.audioPlayed).toHaveBeenCalledWith("chunk-0");
      expect(engine.play).toHaveBeenCalledTimes(2);
    });
  });

  it("acknowledges chunks only after they are consumed and finishes after the final chunk", async () => {
    const adapter = createSessionAdapter();
    const playResolvers: ((duration: number) => void)[] = [];
    const engine = createAudioEngineMock();
    vi.mocked(engine.play).mockImplementation(
      () =>
        new Promise<number>((resolve) => {
          playResolvers.push(resolve);
        }),
    );
    const { runtime } = createRuntime({ engine });
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onTurnEvent("server-1", "agent-1", "turn_started");
    vi.mocked(engine.play).mockClear();
    playResolvers.length = 0;

    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({
        id: "chunk-0",
        groupId: "group-1",
        chunkIndex: 0,
        isLastChunk: false,
      }),
    );
    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({
        id: "chunk-1",
        groupId: "group-1",
        chunkIndex: 1,
        isLastChunk: true,
      }),
    );

    await vi.waitFor(() => {
      expect(engine.play).toHaveBeenCalledTimes(1);
    });
    expect(adapter.audioPlayed).not.toHaveBeenCalled();

    playResolvers.shift()!(0.1);
    await vi.waitFor(() => {
      expect(adapter.audioPlayed).toHaveBeenCalledWith("chunk-0");
      expect(engine.play).toHaveBeenCalledTimes(2);
    });

    playResolvers.shift()!(0.1);
    await vi.waitFor(() => {
      expect(adapter.audioPlayed).toHaveBeenCalledWith("chunk-1");
      expect(runtime.getSnapshot().phase).toBe("waiting");
    });
  });

  it("queues native packets ahead but acknowledges only consumed audio and cancels stale completions", async () => {
    const adapter = createSessionAdapter();
    const engine = createAudioEngineMock();
    const finish: ((duration: number) => void)[] = [];
    vi.mocked(engine.play).mockImplementation(() => new Promise((resolve) => finish.push(resolve)));
    const { runtime } = createRuntime({ engine, supportsRealtimeVoice: () => true });
    runtime.registerSession(adapter);
    await runtime.startVoice("server-1", "agent-1");
    const send = (id: string) =>
      runtime.handleAudioOutput(
        "server-1",
        createAudioPayload({
          id,
          groupId: id,
          chunkIndex: 0,
          isLastChunk: true,
        }),
      );
    send("first");
    send("second");
    send("second");
    expect(engine.play).toHaveBeenCalledTimes(2);
    expect(adapter.audioPlayed).not.toHaveBeenCalled();
    finish[0](0.08);
    await vi.waitFor(() => expect(adapter.audioPlayed).toHaveBeenCalledWith("first"));
    expect(runtime.getSnapshot().phase).toBe("playing");

    runtime.onServerSpeechStateChanged("server-1", true);
    expect(engine.stop).toHaveBeenCalled();
    send("new-response");
    finish[1](0.08);
    await vi.advanceTimersByTimeAsync(0);
    expect(adapter.audioPlayed).not.toHaveBeenCalledWith("second");
    expect(runtime.getSnapshot().phase).toBe("playing");
    finish[2](0.08);
    await vi.waitFor(() => expect(adapter.audioPlayed).toHaveBeenCalledWith("new-response"));
    expect(runtime.getSnapshot().phase).toBe("listening");
    await runtime.destroy();
  });

  it("stops native voice on a playback failure without acknowledging unplayed audio", async () => {
    const adapter = createSessionAdapter();
    const engine = createAudioEngineMock();
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(engine.play).mockRejectedValue(new Error("Playback unavailable"));
    const { runtime } = createRuntime({ engine, supportsRealtimeVoice: () => true });
    runtime.registerSession(adapter);
    try {
      await runtime.startVoice("server-1", "agent-1");
      runtime.handleAudioOutput(
        "server-1",
        createAudioPayload({
          id: "failed",
          groupId: "failed",
          chunkIndex: 0,
          isLastChunk: true,
        }),
      );
      await vi.waitFor(() => expect(runtime.getSnapshot().isVoiceMode).toBe(false));
      expect(adapter.audioPlayed).not.toHaveBeenCalled();
      expect(adapter.setVoiceMode).toHaveBeenCalledWith(false);
      expect(engine.stop).toHaveBeenCalled();
    } finally {
      errors.mockRestore();
      await runtime.destroy();
    }
  });

  it("handles a rejected host stop after a native playback failure", async () => {
    const adapter = createSessionAdapter();
    const engine = createAudioEngineMock();
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const warnings = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.mocked(engine.play).mockRejectedValue(new Error("Playback unavailable"));
    const { runtime } = createRuntime({ engine, supportsRealtimeVoice: () => true });
    runtime.registerSession(adapter);
    try {
      await runtime.startVoice("server-1", "agent-1");
      vi.mocked(adapter.setVoiceMode).mockRejectedValue(new Error("Host disconnected"));
      runtime.handleAudioOutput(
        "server-1",
        createAudioPayload({ id: "failed", groupId: "failed", chunkIndex: 0, isLastChunk: true }),
      );
      await vi.waitFor(() => expect(runtime.getSnapshot().isVoiceMode).toBe(false));
      await vi.waitFor(() =>
        expect(warnings).toHaveBeenCalledWith(
          "[VoiceRuntime] Failed to stop voice after playback failure:",
          expect.any(Error),
        ),
      );
    } finally {
      errors.mockRestore();
      warnings.mockRestore();
      await runtime.destroy();
    }
  });

  it("leaves playback phase unchanged after assistant playback while the turn is still active", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onTurnEvent("server-1", "agent-1", "turn_started");
    runtime.onAssistantAudioStarted("server-1");
    runtime.onAssistantAudioFinished("server-1");

    expect(runtime.getSnapshot().phase).toBe("waiting");
    expect(engine.play).toHaveBeenCalled();
  });

  it("starts the thinking tone when an agent turn begins before playback", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onTurnEvent("server-1", "agent-1", "turn_started");

    expect(runtime.getSnapshot().phase).toBe("waiting");
    expect(engine.play).toHaveBeenCalled();
  });

  it("does not restart the thinking tone from local detection jitter while waiting", async () => {
    const adapter = createSessionAdapter();
    let resolvePlay!: (duration: number) => void;
    const engine = createAudioEngineMock();
    vi.mocked(engine.play).mockImplementation(
      () =>
        new Promise<number>((resolve) => {
          resolvePlay = resolve;
        }),
    );
    const { runtime } = createRuntime({ engine });
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onTurnEvent("server-1", "agent-1", "turn_started");

    expect(runtime.getSnapshot().phase).toBe("waiting");
    expect(engine.play).toHaveBeenCalledTimes(1);
    vi.mocked(engine.stop).mockClear();
    vi.mocked(engine.clearQueue).mockClear();

    runtime.handleCaptureVolume(0.17);
    runtime.handleCaptureVolume(0);

    expect(engine.stop).not.toHaveBeenCalled();
    expect(engine.clearQueue).not.toHaveBeenCalled();
    expect(engine.play).toHaveBeenCalledTimes(1);

    runtime.onServerSpeechStateChanged("server-1", true);

    expect(engine.stop).toHaveBeenCalledTimes(1);
    expect(engine.clearQueue).toHaveBeenCalledTimes(1);

    resolvePlay(0.1);
  });

  it("returns to listening after assistant playback once the turn is complete", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onTurnEvent("server-1", "agent-1", "turn_started");
    runtime.onAssistantAudioStarted("server-1");
    runtime.onTurnEvent("server-1", "agent-1", "turn_completed");
    runtime.onAssistantAudioFinished("server-1");

    expect(runtime.getSnapshot().phase).toBe("listening");
    expect(engine.play).toHaveBeenCalled();
  });

  it("keeps local volume alone non-authoritative for playback interruption", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onTurnEvent("server-1", "agent-1", "turn_started");
    runtime.onAssistantAudioStarted("server-1");
    vi.mocked(engine.stop).mockClear();
    vi.mocked(engine.clearQueue).mockClear();

    runtime.handleCaptureVolume(0.5);
    expect(runtime.getTelemetrySnapshot().isSpeaking).toBe(false);
    expect(adapter.abortRequest).not.toHaveBeenCalled();
    expect(runtime.getSnapshot().phase).toBe("playing");
  });

  it("keeps the meter white state driven by server speech detection", async () => {
    const adapter = createSessionAdapter();
    const { runtime } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.handleCaptureVolume(0.7);

    expect(runtime.getTelemetrySnapshot()).toMatchObject({
      volume: expect.any(Number),
      isSpeaking: false,
    });

    runtime.onServerSpeechStateChanged("server-1", true);
    expect(runtime.getTelemetrySnapshot().isSpeaking).toBe(true);

    runtime.onServerSpeechStateChanged("server-1", false);
    expect(runtime.getTelemetrySnapshot().isSpeaking).toBe(false);
  });

  it("stops assistant playback immediately when server speech starts", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onAssistantAudioStarted("server-1");

    runtime.onServerSpeechStateChanged("server-1", true);

    expect(engine.stop).toHaveBeenCalled();
    expect(engine.clearQueue).toHaveBeenCalled();
    expect(runtime.getTelemetrySnapshot().isSpeaking).toBe(true);
  });

  it("drops queued voice chunks that arrive after server speech interrupts playback", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onTurnEvent("server-1", "agent-1", "turn_started");
    vi.mocked(engine.play).mockClear();

    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({
        id: "chunk-0",
        groupId: "group-1",
        chunkIndex: 0,
        isLastChunk: false,
      }),
    );
    await vi.waitFor(() => {
      expect(engine.play).toHaveBeenCalledTimes(1);
    });

    runtime.onServerSpeechStateChanged("server-1", true);
    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({
        id: "chunk-1",
        groupId: "group-1",
        chunkIndex: 1,
        isLastChunk: true,
      }),
    );

    expect(engine.stop).toHaveBeenCalled();
    expect(engine.clearQueue).toHaveBeenCalled();
    expect(vi.mocked(adapter.audioPlayed).mock.calls.flat()).not.toContain("chunk-1");
  });

  it("authoritatively stops and suppresses later voice audio", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    await runtime.stopVoice();

    expect(adapter.setVoiceMode).toHaveBeenLastCalledWith(false);
    expect(engine.stopCapture).toHaveBeenCalled();
    expect(runtime.getSnapshot().phase).toBe("disabled");
    expect(runtime.shouldPlayVoiceAudio("server-1")).toBe(false);
  });

  it("rolls daemon voice mode back when capture fails after enabling it", async () => {
    const adapter = createSessionAdapter();
    const engine = createAudioEngineMock();
    vi.mocked(engine.startCapture).mockRejectedValue(new Error("audio focus unavailable"));
    const { runtime } = createRuntime({ engine });
    runtime.registerSession(adapter);

    await expect(runtime.startVoice("server-1", "agent-1")).rejects.toThrow(
      "audio focus unavailable",
    );

    expect(adapter.setVoiceMode).toHaveBeenNthCalledWith(1, true, "agent-1");
    expect(adapter.setVoiceMode).toHaveBeenNthCalledWith(2, false);
    expect(runtime.getSnapshot().phase).toBe("disabled");
  });

  it("releases audio and exits voice mode while the host stop request is pending", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime({ supportsRealtimeVoice: () => true });
    runtime.registerSession(adapter);
    await runtime.startVoice("server-1", "agent-1");
    let rejectStop!: (error: Error) => void;
    vi.mocked(adapter.setVoiceMode).mockReturnValue(
      new Promise((_, reject) => {
        rejectStop = reject;
      }),
    );

    const stopping = runtime.stopVoice();
    try {
      expect(engine.stopCapture).toHaveBeenCalledOnce();
      await vi.waitFor(() => {
        expect(runtime.getSnapshot().isVoiceMode).toBe(false);
        expect(runtime.getSnapshot().phase).toBe("disabled");
      });
    } finally {
      rejectStop(new Error("Host disconnected"));
      await expect(stopping).rejects.toThrow("Host disconnected");
    }
    expect(engine.stopCapture).toHaveBeenCalledOnce();
  });

  it("returns an explicit not-ready error when the adapter is missing", async () => {
    const { runtime } = createRuntime();
    await expect(runtime.startVoice("server-1", "agent-1")).rejects.toThrow(
      "Voice runtime is not ready for host server-1",
    );
  });

  it("resyncs voice mode after connection recovers", async () => {
    const adapter = createSessionAdapter();
    const { runtime } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    vi.mocked(adapter.setVoiceMode).mockClear();

    runtime.updateSessionConnection("server-1", false);
    runtime.updateSessionConnection("server-1", true);
    await Promise.resolve();

    expect(adapter.setVoiceMode).toHaveBeenCalledWith(true, "agent-1");
  });

  it("leaves voice mode when the host rejects the resync after reconnecting", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime();
    runtime.registerSession(adapter);
    await runtime.startVoice("server-1", "agent-1");

    vi.mocked(adapter.setVoiceMode).mockRejectedValueOnce(new Error("voice unavailable"));
    runtime.updateSessionConnection("server-1", false);
    runtime.updateSessionConnection("server-1", true);

    await vi.waitFor(() => expect(runtime.getSnapshot().isVoiceMode).toBe(false));
    expect(runtime.getSnapshot().phase).toBe("disabled");
    expect(engine.stopCapture).toHaveBeenCalled();
  });

  it("keeps voice mode for the next reconnect when the connection drops during resync", async () => {
    const adapter = createSessionAdapter();
    const { runtime } = createRuntime();
    runtime.registerSession(adapter);
    await runtime.startVoice("server-1", "agent-1");

    let rejectResync!: (error: Error) => void;
    vi.mocked(adapter.setVoiceMode).mockReturnValueOnce(
      new Promise<void>((_resolve, reject) => {
        rejectResync = reject;
      }),
    );
    runtime.updateSessionConnection("server-1", false);
    runtime.updateSessionConnection("server-1", true);
    runtime.updateSessionConnection("server-1", false);
    rejectResync(new Error("connection lost"));
    await vi.advanceTimersByTimeAsync(0);

    expect(runtime.getSnapshot().isVoiceMode).toBe(true);
  });

  it("does not stop a voice session started while a failed resync was pending", async () => {
    const adapter = createSessionAdapter();
    const { runtime } = createRuntime();
    runtime.registerSession(adapter);
    await runtime.startVoice("server-1", "agent-1");

    let rejectResync!: (error: Error) => void;
    vi.mocked(adapter.setVoiceMode).mockReturnValueOnce(
      new Promise<void>((_resolve, reject) => {
        rejectResync = reject;
      }),
    );
    runtime.updateSessionConnection("server-1", false);
    runtime.updateSessionConnection("server-1", true);
    await runtime.stopVoice();
    await runtime.startVoice("server-1", "agent-1");

    rejectResync(new Error("voice unavailable"));
    await vi.advanceTimersByTimeAsync(0);

    expect(runtime.getSnapshot().isVoiceMode).toBe(true);
  });

  it("does not emit when the snapshot is unchanged", async () => {
    const adapter = createSessionAdapter();
    const { runtime } = createRuntime();
    runtime.registerSession(adapter);
    await runtime.startVoice("server-1", "agent-1");

    const listener = vi.fn();
    const unsubscribe = runtime.subscribe(listener);

    runtime.handleCaptureVolume(0);
    runtime.handleCaptureVolume(0);

    expect(listener).not.toHaveBeenCalled();
    unsubscribe();
  });
});

describe("provider-native voice", () => {
  it("does not open the provider when microphone permission fails", async () => {
    const engine = createAudioEngineMock();
    vi.mocked(engine.startCapture).mockRejectedValue(new Error("microphone denied"));
    const { runtime } = createRuntime({ engine, supportsRealtimeVoice: () => true });
    const adapter = createSessionAdapter();
    runtime.registerSession(adapter);
    await expect(runtime.startVoice("server-1", "agent-1")).rejects.toThrow("microphone denied");
    expect(adapter.setVoiceMode).not.toHaveBeenCalled();
    expect(engine.stopCapture).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(runtime.getSnapshot().phase).toBe("disabled"));
  });

  it("cancels a pending microphone start when the daemon disconnects", async () => {
    const engine = createAudioEngineMock();
    let finishCapture!: () => void;
    vi.mocked(engine.startCapture).mockReturnValue(
      new Promise<void>((resolve) => {
        finishCapture = resolve;
      }),
    );
    const { runtime } = createRuntime({ engine, supportsRealtimeVoice: () => true });
    const adapter = createSessionAdapter();
    runtime.registerSession(adapter);
    const starting = runtime.startVoice("server-1", "agent-1");
    await vi.waitFor(() => expect(engine.startCapture).toHaveBeenCalledOnce());
    runtime.updateSessionConnection("server-1", false);
    finishCapture();
    await starting;
    expect(adapter.setVoiceMode).not.toHaveBeenCalled();
    expect(engine.stopCapture).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(runtime.getSnapshot().phase).toBe("disabled"));
  });

  it("starts without generic speech readiness only for a capable Agent", async () => {
    const info = createServerInfo();
    info.capabilities!.voice!.voice = { enabled: false, reason: "Offline speech unavailable" };
    const { runtime, engine } = createRuntime({
      getServerInfo: () => info,
      supportsRealtimeVoice: (_, id) => id === "codex-agent",
    });
    const adapter = createSessionAdapter();
    runtime.registerSession(adapter);
    await expect(runtime.startVoice("server-1", "other-agent")).rejects.toThrow(
      "Offline speech unavailable",
    );
    await runtime.startVoice("server-1", "codex-agent");
    expect(engine.startCapture).toHaveBeenCalledTimes(1);
    runtime.onTranscriptionResult("server-1", "native transcript");
    expect(runtime.getSnapshot().phase).toBe("listening");
    expect(engine.play).not.toHaveBeenCalled();
    runtime.onSessionClosed("other-server");
    expect(runtime.getSnapshot().isVoiceMode).toBe(true);
    runtime.onSessionClosed("server-1");
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(engine.stopCapture).toHaveBeenCalled();
    expect(runtime.getSnapshot().isVoiceMode).toBe(false);
    expect(adapter.setVoiceMode).toHaveBeenCalledTimes(1);
  });
});

it("uses daemon PCM transport for native voice and closes capture on disconnect", async () => {
  const engine = createAudioEngineMock();
  const { runtime } = createRuntime({ engine, supportsRealtimeVoice: () => true });
  const adapter = createSessionAdapter();
  runtime.registerSession(adapter);
  await runtime.startVoice("server-1", "agent-1");
  expect(adapter.setVoiceMode).toHaveBeenCalledWith(true, "agent-1");
  expect(engine.startCapture).toHaveBeenCalledOnce();
  runtime.handleCapturePcm(new Uint8Array(6400));
  await vi.waitFor(() => expect(adapter.sendVoiceAudioChunk).toHaveBeenCalled());
  runtime.updateSessionConnection("server-1", false);
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  expect(engine.stopCapture).toHaveBeenCalled();
  expect(runtime.getSnapshot().isVoiceMode).toBe(false);
});

it("releases native capture before switching to generic speech", async () => {
  const engine = createAudioEngineMock();
  const { runtime } = createRuntime({ engine, supportsRealtimeVoice: (_, id) => id === "codex" });
  const adapter = createSessionAdapter();
  runtime.registerSession(adapter);
  await runtime.startVoice("server-1", "codex");
  await runtime.startVoice("server-1", "codex");
  expect(engine.startCapture).toHaveBeenCalledTimes(1);
  await runtime.startVoice("server-1", "other");
  expect(engine.stopCapture).toHaveBeenCalledTimes(1);
  expect(engine.startCapture).toHaveBeenCalledTimes(2);
  expect(adapter.setVoiceMode).toHaveBeenLastCalledWith(true, "other");
  await runtime.stopVoice();
});

it("does not resume capture when Codex closes during daemon startup", async () => {
  const engine = createAudioEngineMock();
  let finishAnswer!: () => void;
  const adapter = createSessionAdapter();
  vi.mocked(adapter.setVoiceMode).mockReturnValue(
    new Promise<void>((resolve) => {
      finishAnswer = resolve;
    }),
  );
  const { runtime } = createRuntime({ engine, supportsRealtimeVoice: () => true });
  runtime.registerSession(adapter);
  const starting = runtime.startVoice("server-1", "agent-1");
  await vi.waitFor(() => expect(adapter.setVoiceMode).toHaveBeenCalled());

  runtime.onSessionClosed("server-1");
  expect(engine.stopCapture).toHaveBeenCalledOnce();
  finishAnswer();
  await starting;
  await vi.waitFor(() => expect(runtime.getSnapshot().phase).toBe("disabled"));
  expect(engine.startCapture).toHaveBeenCalledOnce();
  expect(runtime.getSnapshot().isVoiceMode).toBe(false);
});

describe("voice runtime edge cases", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  async function startedRuntime(options?: Parameters<typeof createRuntime>[0]) {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime(options);
    runtime.registerSession(adapter);
    await runtime.startVoice("server-1", "agent-1");
    return { runtime, engine, adapter };
  }

  it("notifies snapshot and telemetry subscribers until they unsubscribe", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime();
    runtime.registerSession(adapter);
    const listener = vi.fn();
    const telemetryListener = vi.fn();
    const unsubscribe = runtime.subscribe(listener);
    const unsubscribeTelemetry = runtime.subscribeTelemetry(telemetryListener);

    await runtime.startVoice("server-1", "agent-1");
    expect(listener).toHaveBeenCalled();
    runtime.handleCaptureVolume(1);
    expect(telemetryListener).toHaveBeenCalled();
    expect(runtime.getTelemetrySnapshot().volume).toBeGreaterThan(0);

    runtime.toggleMute();
    expect(runtime.getSnapshot().isMuted).toBe(true);
    expect(runtime.getTelemetrySnapshot().volume).toBe(0);

    unsubscribe();
    unsubscribeTelemetry();
    listener.mockClear();
    telemetryListener.mockClear();
    vi.mocked(engine.toggleMute).mockReturnValue(false);
    runtime.toggleMute();
    expect(runtime.getSnapshot().isMuted).toBe(false);
    expect(listener).not.toHaveBeenCalled();
    expect(telemetryListener).not.toHaveBeenCalled();
  });

  it("drops microphone audio while muted, empty, or outside voice mode", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime();
    runtime.registerSession(adapter);

    runtime.handleCapturePcm(new Uint8Array(64));
    await runtime.startVoice("server-1", "agent-1");
    runtime.handleCapturePcm(new Uint8Array(0));
    vi.mocked(engine.toggleMute).mockReturnValue(true);
    runtime.toggleMute();
    runtime.handleCapturePcm(new Uint8Array(64));

    expect(adapter.sendVoiceAudioChunk).not.toHaveBeenCalled();
  });

  it("logs a failed microphone chunk upload", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { runtime, adapter } = await startedRuntime();
    vi.mocked(adapter.sendVoiceAudioChunk).mockRejectedValue(new Error("socket closed"));

    runtime.handleCapturePcm(new Uint8Array([1, 2, 3, 4]));

    await vi.waitFor(() =>
      expect(errors).toHaveBeenCalledWith(
        expect.stringContaining("Failed to send audio chunk"),
        expect.any(Error),
      ),
    );
    expect(adapter.sendVoiceAudioChunk).toHaveBeenCalledWith(
      Buffer.from([1, 2, 3, 4]).toString("base64"),
      "audio/pcm;rate=16000;bits=16",
    );
  });

  it("plays queued groups in arrival order with a MIME type for each audio format", async () => {
    const played: { type: string; text: string }[] = [];
    const engine = createAudioEngineMock();
    vi.mocked(engine.play).mockImplementation(async (source) => {
      const bytes = new Uint8Array(await source.arrayBuffer());
      played.push({ type: source.type, text: Buffer.from(bytes).toString() });
      return 0.1;
    });
    const { runtime, adapter } = await startedRuntime({ engine });
    const formats = ["audio/wav", "pcm", "mp3", "ogg"];

    for (const [index, format] of formats.entries()) {
      runtime.handleAudioOutput("server-1", {
        id: `chunk-${format}`,
        groupId: `group-${index}`,
        chunkIndex: 0,
        isLastChunk: true,
        isVoiceMode: true,
        format,
        audio: Buffer.from(`audio-${index}`).toString("base64"),
      });
    }

    await vi.waitFor(() => expect(adapter.audioPlayed).toHaveBeenCalledTimes(4));
    expect(played).toEqual([
      { type: "audio/wav", text: "audio-0" },
      { type: "audio/pcm;rate=24000;bits=16", text: "audio-1" },
      { type: "audio/mpeg", text: "audio-2" },
      { type: "audio/ogg", text: "audio-3" },
    ]);
    expect(runtime.getSnapshot().phase).toBe("listening");
  });

  it("ignores audio output for another host or a non-voice response", async () => {
    const { runtime, engine } = await startedRuntime();
    vi.mocked(engine.play).mockClear();

    runtime.handleAudioOutput(
      "server-2",
      createAudioPayload({ id: "a", groupId: "g", chunkIndex: 0, isLastChunk: true }),
    );
    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({
        id: "b",
        groupId: "g",
        chunkIndex: 0,
        isLastChunk: true,
        isVoiceMode: false,
      }),
    );
    await vi.advanceTimersByTimeAsync(0);

    expect(engine.play).not.toHaveBeenCalled();
  });

  it("keeps acknowledging a chunk whose playback failed and logs failed acknowledgments", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const warnings = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const engine = createAudioEngineMock();
    vi.mocked(engine.play).mockRejectedValue(new Error("decoder failed"));
    const { runtime, adapter } = await startedRuntime({ engine });
    vi.mocked(adapter.audioPlayed).mockRejectedValue(new Error("ack lost"));

    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({ id: "chunk-0", groupId: "g", chunkIndex: 0, isLastChunk: true }),
    );

    await vi.waitFor(() =>
      expect(warnings).toHaveBeenCalledWith(
        "[VoiceRuntime] Failed to confirm audio playback:",
        expect.any(Error),
      ),
    );
    expect(errors).toHaveBeenCalledWith("[VoiceRuntime] play error chunk=0:", expect.any(Error));
    expect(adapter.audioPlayed).toHaveBeenCalledWith("chunk-0");
  });

  it("does not acknowledge a streamed chunk whose playback ends after voice stops", async () => {
    const engine = createAudioEngineMock();
    const finish: { resolve: (value: number) => void; reject: (error: Error) => void }[] = [];
    vi.mocked(engine.play).mockImplementation(
      () => new Promise<number>((resolve, reject) => finish.push({ resolve, reject })),
    );
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { runtime, adapter } = await startedRuntime({ engine });

    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({ id: "first", groupId: "g1", chunkIndex: 0, isLastChunk: true }),
    );
    await vi.waitFor(() => expect(finish).toHaveLength(1));
    await runtime.stopVoice();
    finish[0].resolve(0.1);
    await vi.advanceTimersByTimeAsync(0);

    await runtime.startVoice("server-1", "agent-1");
    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({ id: "second", groupId: "g2", chunkIndex: 0, isLastChunk: true }),
    );
    await vi.waitFor(() => expect(finish).toHaveLength(2));
    await runtime.stopVoice();
    finish[1].reject(new Error("interrupted"));
    await vi.advanceTimersByTimeAsync(0);

    expect(adapter.audioPlayed).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
  });

  it("logs a failed native acknowledgment and ignores native failures after stopping", async () => {
    const warnings = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const engine = createAudioEngineMock();
    const finish: { resolve: (value: number) => void; reject: (error: Error) => void }[] = [];
    vi.mocked(engine.play).mockImplementation(
      () => new Promise<number>((resolve, reject) => finish.push({ resolve, reject })),
    );
    const { runtime, adapter } = await startedRuntime({
      engine,
      supportsRealtimeVoice: () => true,
    });
    vi.mocked(adapter.audioPlayed).mockRejectedValue(new Error("ack lost"));

    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({ id: "native-1", groupId: "n", chunkIndex: 0, isLastChunk: false }),
    );
    finish[0].resolve(0.1);
    await vi.waitFor(() =>
      expect(warnings).toHaveBeenCalledWith(
        "[VoiceRuntime] Failed to confirm audio playback:",
        expect.any(Error),
      ),
    );

    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({ id: "native-2", groupId: "n", chunkIndex: 1, isLastChunk: true }),
    );
    await runtime.stopVoice();
    finish[1].reject(new Error("device lost"));
    await vi.advanceTimersByTimeAsync(0);

    expect(errors).not.toHaveBeenCalled();
    expect(runtime.getSnapshot().phase).toBe("disabled");
  });

  it("repeats the thinking tone while waiting and stops it when the turn ends", async () => {
    const decoded: number[] = [];
    const engine = createAudioEngineMock();
    vi.mocked(engine.play).mockImplementation(async (source) => {
      decoded.push((await source.arrayBuffer()).byteLength);
      return 0.1;
    });
    const { runtime } = await startedRuntime({ engine });

    runtime.onTurnEvent("server-1", "agent-1", "turn_started");
    await vi.advanceTimersByTimeAsync(0);
    expect(decoded).toHaveLength(1);
    expect(decoded[0]).toBeGreaterThan(0);

    await vi.advanceTimersByTimeAsync(THINKING_TONE_NATIVE_PCM_DURATION_MS + 350);
    expect(decoded).toHaveLength(2);

    vi.mocked(engine.stop).mockClear();
    runtime.onTurnEvent("server-1", "agent-1", "turn_failed");
    expect(runtime.getSnapshot().phase).toBe("listening");
    expect(engine.stop).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync((THINKING_TONE_NATIVE_PCM_DURATION_MS + 350) * 2);
    expect(decoded).toHaveLength(2);
  });

  it("warns about a failed thinking tone only while it is still current", async () => {
    const warnings = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const engine = createAudioEngineMock();
    const rejects: ((error: Error) => void)[] = [];
    vi.mocked(engine.play).mockImplementation(
      () => new Promise<number>((_resolve, reject) => rejects.push(reject)),
    );
    const { runtime } = await startedRuntime({ engine });

    runtime.onTurnEvent("server-1", "agent-1", "turn_started");
    rejects[0](new Error("tone failed"));
    await vi.advanceTimersByTimeAsync(0);
    expect(warnings).toHaveBeenCalledWith(
      expect.stringContaining("Cue playback failed"),
      expect.any(Error),
    );

    warnings.mockClear();
    await vi.advanceTimersByTimeAsync(THINKING_TONE_NATIVE_PCM_DURATION_MS + 350);
    expect(rejects).toHaveLength(2);
    runtime.onTurnEvent("server-1", "agent-1", "turn_completed");
    rejects[1](new Error("stale tone failed"));
    await vi.advanceTimersByTimeAsync(0);
    expect(warnings).not.toHaveBeenCalled();
  });

  it("tracks how long the server has detected speech", async () => {
    const { runtime } = await startedRuntime();

    runtime.onServerSpeechStateChanged("server-1", true);
    runtime.handleCaptureVolume(0.4);
    await vi.advanceTimersByTimeAsync(300);
    expect(runtime.getTelemetrySnapshot().segmentDuration).toBeGreaterThanOrEqual(300);
    expect(runtime.getTelemetrySnapshot().isSpeaking).toBe(true);

    runtime.onServerSpeechStateChanged("server-1", false);
    expect(runtime.getTelemetrySnapshot().segmentDuration).toBe(0);
    await vi.advanceTimersByTimeAsync(300);
    expect(runtime.getTelemetrySnapshot().segmentDuration).toBe(0);
  });

  it("clears speaking telemetry while muted", async () => {
    const { runtime, engine } = await startedRuntime();
    runtime.onServerSpeechStateChanged("server-1", true);
    expect(runtime.getTelemetrySnapshot().isSpeaking).toBe(true);

    vi.mocked(engine.toggleMute).mockReturnValue(true);
    runtime.toggleMute();
    runtime.handleCaptureVolume(0.9);

    expect(runtime.getTelemetrySnapshot()).toEqual({
      volume: 0,
      isSpeaking: false,
      segmentDuration: 0,
    });
  });

  it("ignores lifecycle callbacks for other hosts, agents, or outside voice mode", async () => {
    const adapter = createSessionAdapter();
    const { runtime } = createRuntime();
    runtime.registerSession(adapter);

    runtime.onAssistantAudioFinished("server-1");
    runtime.onTranscriptionResult("server-1", "hello");
    runtime.onServerSpeechStateChanged("server-1", true);
    runtime.onTurnEvent("server-1", "agent-1", "turn_started");
    expect(runtime.getSnapshot().phase).toBe("disabled");
    expect(runtime.getTelemetrySnapshot().isSpeaking).toBe(false);

    await runtime.startVoice("server-1", "agent-1");
    expect(runtime.isVoiceModeForAgent("server-1", "agent-1")).toBe(true);
    expect(runtime.isVoiceModeForAgent("server-1", "agent-2")).toBe(false);
    expect(runtime.isVoiceModeForAgent("server-2", "agent-1")).toBe(false);

    runtime.onAssistantAudioStarted("server-2");
    runtime.onAssistantAudioFinished("server-2");
    runtime.onTranscriptionResult("server-2", "hello");
    runtime.onServerSpeechStateChanged("server-2", true);
    runtime.onTurnEvent("server-1", "agent-2", "turn_started");
    runtime.updateSessionConnection("server-2", false);

    expect(runtime.getSnapshot().phase).toBe("listening");
    expect(runtime.getTelemetrySnapshot().isSpeaking).toBe(false);
  });

  it("ignores connection changes for a registered host that is not active", async () => {
    const { runtime } = await startedRuntime();
    const other = createSessionAdapter("server-2");
    runtime.registerSession(other);

    runtime.updateSessionConnection("server-2", false);
    runtime.updateSessionConnection("server-2", true);
    await vi.advanceTimersByTimeAsync(0);

    expect(other.setVoiceMode).not.toHaveBeenCalled();
    expect(runtime.getSnapshot().isVoiceMode).toBe(true);
  });

  it("refuses to start on a disconnected host", async () => {
    const adapter = createSessionAdapter();
    const { runtime } = createRuntime();
    runtime.registerSession(adapter);
    runtime.updateSessionConnection("server-1", false);

    await expect(runtime.startVoice("server-1", "agent-1")).rejects.toThrow(
      "Host server-1 is not connected",
    );
    expect(adapter.setVoiceMode).not.toHaveBeenCalled();
  });

  it("stops voice when the active host is unregistered but not for other hosts", async () => {
    const adapter = createSessionAdapter();
    const other = createSessionAdapter("server-2");
    const { runtime, engine } = createRuntime();
    const unregister = runtime.registerSession(adapter);
    const unregisterOther = runtime.registerSession(other);
    await runtime.startVoice("server-1", "agent-1");

    unregisterOther();
    expect(runtime.getSnapshot().isVoiceMode).toBe(true);

    unregister();
    await vi.waitFor(() => expect(runtime.getSnapshot().phase).toBe("disabled"));
    expect(engine.stopCapture).toHaveBeenCalled();
  });

  it("keeps starting when keep-awake fails and finishes stopping when cleanup rejects", async () => {
    const warnings = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const engine = createAudioEngineMock();
    const deactivateKeepAwake = vi.fn().mockRejectedValue(new Error("no keep-awake"));
    const runtime = createVoiceRuntime({
      engine,
      getServerInfo: () => createServerInfo(),
      activateKeepAwake: vi.fn().mockRejectedValue(new Error("no keep-awake")),
      deactivateKeepAwake,
    });
    runtime.registerSession(createSessionAdapter());

    await runtime.startVoice("server-1", "agent-1");
    expect(warnings).toHaveBeenCalledWith(
      "[VoiceRuntime] Failed to activate keep-awake:",
      expect.any(Error),
    );
    expect(runtime.getSnapshot().phase).toBe("listening");

    vi.mocked(engine.stopCapture).mockRejectedValue(new Error("capture busy"));
    await runtime.stopVoice();
    expect(deactivateKeepAwake).toHaveBeenCalled();
    expect(runtime.getSnapshot().phase).toBe("disabled");
  });

  it("releases keep-awake even when the cancelled start cannot deactivate it", async () => {
    const engine = createAudioEngineMock();
    let activate!: () => void;
    const deactivateKeepAwake = vi.fn().mockRejectedValue(new Error("no keep-awake"));
    const runtime = createVoiceRuntime({
      engine,
      getServerInfo: () => createServerInfo(),
      activateKeepAwake: () =>
        new Promise<void>((resolve) => {
          activate = resolve;
        }),
      deactivateKeepAwake,
    });
    runtime.registerSession(createSessionAdapter());

    const starting = runtime.startVoice("server-1", "agent-1");
    await runtime.stopVoice();
    activate();

    await expect(starting).resolves.toBeUndefined();
    expect(deactivateKeepAwake).toHaveBeenCalledTimes(2);
    expect(engine.initialize).not.toHaveBeenCalled();
  });

  it("does not enter listening when voice stops while capture is starting", async () => {
    const engine = createAudioEngineMock();
    let finishCapture!: () => void;
    vi.mocked(engine.startCapture).mockReturnValue(
      new Promise<void>((resolve) => {
        finishCapture = resolve;
      }),
    );
    const adapter = createSessionAdapter();
    const { runtime } = createRuntime({ engine });
    runtime.registerSession(adapter);

    const starting = runtime.startVoice("server-1", "agent-1");
    await vi.waitFor(() => expect(engine.startCapture).toHaveBeenCalledOnce());
    await runtime.stopVoice();
    finishCapture();
    await starting;

    expect(runtime.getSnapshot()).toMatchObject({ phase: "disabled", isVoiceMode: false });
  });

  it("surfaces the capture error when rolling back the host also fails", async () => {
    const engine = createAudioEngineMock();
    vi.mocked(engine.startCapture).mockRejectedValue(new Error("audio focus unavailable"));
    const adapter = createSessionAdapter();
    vi.mocked(adapter.setVoiceMode).mockImplementation(async (enabled) => {
      if (!enabled) throw new Error("host gone");
    });
    const { runtime } = createRuntime({ engine });
    runtime.registerSession(adapter);

    await expect(runtime.startVoice("server-1", "agent-1")).rejects.toThrow(
      "audio focus unavailable",
    );
    expect(runtime.getSnapshot().phase).toBe("disabled");
  });

  it("destroys the engine even when the host rejects the stop", async () => {
    const { runtime, engine, adapter } = await startedRuntime();
    vi.mocked(adapter.setVoiceMode).mockRejectedValue(new Error("host gone"));
    const listener = vi.fn();
    runtime.subscribe(listener);

    await runtime.destroy();

    expect(engine.destroy).toHaveBeenCalledOnce();
    expect(runtime.getSnapshot().phase).toBe("disabled");
    await expect(runtime.startVoice("server-1", "agent-1")).rejects.toThrow(
      "Voice runtime is not ready for host server-1",
    );
  });
});
