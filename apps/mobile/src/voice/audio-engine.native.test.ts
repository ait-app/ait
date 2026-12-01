import { afterEach, describe, expect, it, vi } from "vitest";
import { createAudioEngine } from "./audio-engine.native";
import { createVoiceRuntime } from "./voice-runtime";

const native = vi.hoisted(() => ({
  initialize: vi.fn(async () => true),
  getMicrophonePermissionsAsync: vi.fn(async () => ({ granted: true })),
  requestMicrophonePermissionsAsync: vi.fn(async () => ({ granted: true })),
  toggleRecording: vi.fn((value: boolean) => value),
  resumePlayback: vi.fn(),
  playPCMData: vi.fn(),
  enqueuePCMData: vi.fn((_data: Uint8Array, _id: string) => true),
  stopPlayback: vi.fn(),
  tearDown: vi.fn(),
  releaseAudioSession: vi.fn(),
  listeners: new Map<string, (event: { id?: string; data?: unknown; error?: string }) => void>(),
  addExpoTwoWayAudioEventListener: vi.fn(
    (name: string, listener: (event: { id?: string; data?: unknown; error?: string }) => void) => {
      native.listeners.set(name, listener);
      return { remove: () => native.listeners.delete(name) };
    },
  ),
}));
vi.mock("@ait/expo-two-way-audio", () => native);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fixture() {
  return createAudioEngine({ onCaptureData: vi.fn(), onVolumeLevel: vi.fn() });
}

function pcm() {
  return {
    size: 3840,
    type: "audio/pcm;rate=24000;bits=16;channels=1",
    arrayBuffer: async () => new ArrayBuffer(3840),
  };
}

afterEach(() => {
  vi.clearAllMocks();
  native.listeners.clear();
});

describe("native microphone cancellation", () => {
  it("releases initialized audio after denied microphone permission", async () => {
    const engine = fixture();
    await engine.initialize();
    native.getMicrophonePermissionsAsync.mockResolvedValueOnce({ granted: false });
    native.requestMicrophonePermissionsAsync.mockResolvedValueOnce({ granted: false });
    await expect(engine.startCapture()).rejects.toThrow("permission");
    expect(native.toggleRecording).not.toHaveBeenCalled();
    expect(native.releaseAudioSession).toHaveBeenCalled();
    await engine.destroy();
  });

  it.each(["permission", "initialization"])(
    "does not open the daemon when interrupted during %s",
    async (stage) => {
      const permission = deferred<{ granted: boolean }>();
      const initialization = deferred<boolean>();
      if (stage === "permission")
        native.getMicrophonePermissionsAsync.mockReturnValueOnce(permission.promise);
      else native.initialize.mockReturnValueOnce(initialization.promise);
      let stopping = Promise.resolve();
      const engine = createAudioEngine({
        onCaptureData: vi.fn(),
        onVolumeLevel: vi.fn(),
        onInterruption: () => {
          stopping = runtime.stopVoice();
        },
      });
      const runtime = createVoiceRuntime({
        engine,
        getServerInfo: () => null,
        supportsRealtimeVoice: () => true,
        activateKeepAwake: async () => {},
        deactivateKeepAwake: async () => {},
      });
      const setVoiceMode = vi.fn(async () => {});
      runtime.registerSession({
        serverId: "server",
        setVoiceMode,
        sendVoiceAudioChunk: async () => {},
        audioPlayed: async () => {},
        abortRequest: async () => {},
      });
      const starting = runtime.startVoice("server", "agent");
      await vi.waitFor(() =>
        expect(
          stage === "permission" ? native.getMicrophonePermissionsAsync : native.initialize,
        ).toHaveBeenCalledOnce(),
      );
      native.listeners.get("onAudioInterruption")!({ data: "began" });
      permission.resolve({ granted: true });
      initialization.resolve(true);
      await starting;
      await stopping;
      expect(setVoiceMode).not.toHaveBeenCalledWith(true, "agent");
      expect(native.toggleRecording).not.toHaveBeenCalledWith(true);
      expect(runtime.getSnapshot().phase).toBe("disabled");
      if (stage === "initialization") expect(native.releaseAudioSession).toHaveBeenCalled();
      await engine.destroy();
    },
  );

  it.each(["stop", "destroy"])(
    "does not record after %s while permission is pending",
    async (action) => {
      const permission = deferred<{ granted: boolean }>();
      native.getMicrophonePermissionsAsync.mockReturnValueOnce(permission.promise);
      const engine = fixture();
      const starting = engine.startCapture();
      if (action === "stop") await engine.stopCapture();
      else await engine.destroy();
      permission.resolve({ granted: true });
      await starting;
      expect(native.toggleRecording).not.toHaveBeenCalledWith(true);
      if (action === "stop") {
        await engine.startCapture();
        expect(native.toggleRecording).toHaveBeenCalledWith(true);
      }
      await engine.destroy();
    },
  );
});

describe("native continuous playback", () => {
  it("rejects unavailable device completion support instead of inventing a played confirmation", async () => {
    const engine = fixture();
    native.enqueuePCMData.mockReturnValueOnce(false);
    await expect(engine.play(pcm())).rejects.toThrow("unavailable");
    expect(engine.isPlaying()).toBe(false);
    expect(native.releaseAudioSession).toHaveBeenCalled();
    await engine.destroy();
  });

  it("queues all PCM ahead and only acknowledges device completion", async () => {
    const engine = fixture();
    const done = vi.fn();
    const playing = [engine.play(pcm()), engine.play(pcm()), engine.play(pcm())];
    for (const result of playing) void result.then(done);
    await vi.waitFor(() => expect(native.enqueuePCMData).toHaveBeenCalledTimes(3));
    expect(done).not.toHaveBeenCalled();
    for (const [, id] of native.enqueuePCMData.mock.calls) {
      native.listeners.get("onPlaybackComplete")!({ id });
    }
    expect(await Promise.all(playing)).toEqual([0.08, 0.08, 0.08]);
    await engine.destroy();
  });

  it("cancels pending decoding and scheduled PCM without acknowledging old callbacks", async () => {
    const engine = fixture();
    const decoding = deferred<ArrayBuffer>();
    const arrayBuffer = vi.fn(() => decoding.promise);
    const first = engine.play({ ...pcm(), arrayBuffer });
    const rejection = expect(first).rejects.toThrow("stopped");
    await vi.waitFor(() => expect(arrayBuffer).toHaveBeenCalledOnce());
    engine.stop();
    engine.clearQueue();
    decoding.resolve(new ArrayBuffer(3840));
    await rejection;
    const second = engine.play(pcm());
    await vi.waitFor(() => expect(native.enqueuePCMData).toHaveBeenCalledTimes(1));
    const id = native.enqueuePCMData.mock.calls[0][1];
    native.listeners.get("onPlaybackComplete")!({ id: "old-generation" });
    expect(engine.isPlaying()).toBe(true);
    native.listeners.get("onPlaybackComplete")!({ id });
    await second;
    await engine.destroy();
  });

  it.each(["play", "capture"])(
    "releases a late initialization after cancelling %s",
    async (action) => {
      const initialization = deferred<boolean>();
      native.initialize.mockReturnValueOnce(initialization.promise);
      const engine = fixture();
      const starting = action === "play" ? engine.play(pcm()) : engine.startCapture();
      const result = action === "play" ? expect(starting).rejects.toThrow("stopped") : starting;
      await vi.waitFor(() => expect(native.initialize).toHaveBeenCalledOnce());
      if (action === "play") engine.stop();
      else await engine.stopCapture();
      initialization.resolve(true);
      await result;
      await vi.waitFor(() => expect(native.releaseAudioSession).toHaveBeenCalled());
      expect(native.toggleRecording).not.toHaveBeenCalledWith(true);
      expect(native.enqueuePCMData).not.toHaveBeenCalled();
      await engine.destroy();
    },
  );

  it("cancels playback and capture on iOS interruption without resuming on ended", async () => {
    const onInterruption = vi.fn();
    const engine = createAudioEngine({
      onCaptureData: vi.fn(),
      onVolumeLevel: vi.fn(),
      onInterruption,
    });
    await engine.startCapture();
    const playing = engine.play(pcm());
    const rejected = expect(playing).rejects.toThrow("stopped");
    await vi.waitFor(() => expect(native.enqueuePCMData).toHaveBeenCalledOnce());
    native.listeners.get("onAudioInterruption")!({ data: "began" });
    await rejected;
    expect(onInterruption).toHaveBeenCalledOnce();
    native.listeners.get("onAudioInterruption")!({ data: "ended" });
    expect(native.toggleRecording).toHaveBeenCalledTimes(1);
    expect(engine.isPlaying()).toBe(false);
    await engine.destroy();
  });

  it("rejects device failure and keeps the queue bounded while callbacks are stalled", async () => {
    const engine = fixture();
    const playing = Array.from({ length: 32 }, () => engine.play(pcm()));
    const results = Promise.allSettled(playing);
    await expect(engine.play(pcm())).rejects.toThrow("unavailable");
    await vi.waitFor(() => expect(native.enqueuePCMData).toHaveBeenCalledTimes(32));
    const id = native.enqueuePCMData.mock.calls[0][1];
    native.listeners.get("onPlaybackComplete")!({ id, error: "device failed" });
    engine.stop();
    expect((await results).every((result) => result.status === "rejected")).toBe(true);
    await engine.destroy();
  });
});

function pcmOf(samples: number[], rate: number) {
  const bytes = new Uint8Array(new Int16Array(samples).buffer);
  return {
    size: bytes.byteLength,
    type: `audio/pcm;rate=${rate};bits=16`,
    arrayBuffer: async () => bytes.slice().buffer,
  };
}

function enqueuedSamples(call = 0): number[] {
  const data = native.enqueuePCMData.mock.calls[call][0];
  return Array.from(new Int16Array(data.buffer, data.byteOffset, data.byteLength / 2));
}

function completeAll() {
  for (const [, id] of native.enqueuePCMData.mock.calls) {
    native.listeners.get("onPlaybackComplete")!({ id });
  }
}

describe("native PCM conversion", () => {
  it("passes 16 kHz PCM through unchanged", async () => {
    const engine = fixture();
    const playing = engine.play(pcmOf([1, -2, 300, -32768], 16000));
    await vi.waitFor(() => expect(native.enqueuePCMData).toHaveBeenCalledOnce());
    expect(enqueuedSamples()).toEqual([1, -2, 300, -32768]);
    completeAll();
    await expect(playing).resolves.toBe(4 / 16000);
    await engine.destroy();
  });

  it("rejects a sample rate the device path does not support", async () => {
    const engine = fixture();
    await expect(engine.play(pcmOf([1, 2], 32000))).rejects.toThrow("Unsupported PCM sample rate");
    expect(native.enqueuePCMData).not.toHaveBeenCalled();
    await engine.destroy();
  });

  it("resamples signed samples down and up to 16 kHz", async () => {
    const engine = fixture();
    const up = engine.play(pcmOf([-1000, 1000], 8000));
    await vi.waitFor(() => expect(native.enqueuePCMData).toHaveBeenCalledOnce());
    expect(enqueuedSamples()).toEqual([-1000, 0, 1000, 1000]);

    const halved = engine.play(pcmOf([-4000, -2000, 0, 2000], 48000));
    await vi.waitFor(() => expect(native.enqueuePCMData).toHaveBeenCalledTimes(2));
    expect(enqueuedSamples(1)).toEqual([-4000]);
    completeAll();
    await Promise.all([up, halved]);
    await engine.destroy();
  });

  it("rejects empty, odd-length, and oversized PCM", async () => {
    const engine = fixture();
    const sized = (byteLength: number) => ({
      size: byteLength,
      type: "audio/pcm;rate=24000",
      arrayBuffer: async () => new ArrayBuffer(byteLength),
    });
    for (const byteLength of [0, 3, 512 * 1024 + 2]) {
      await expect(engine.play(sized(byteLength))).rejects.toThrow("Invalid PCM audio length");
    }
    expect(native.enqueuePCMData).not.toHaveBeenCalled();
    await engine.destroy();
  });
});

describe("native capture lifecycle", () => {
  it("forwards microphone data and volume only while capturing and unmuted", async () => {
    const callbacks = { onCaptureData: vi.fn(), onVolumeLevel: vi.fn() };
    const engine = createAudioEngine(callbacks);
    const mic = native.listeners.get("onMicrophoneData")!;
    const volume = native.listeners.get("onInputVolumeLevelData")!;

    mic({ data: new Uint8Array([1]) });
    volume({ data: 0.5 });
    expect(callbacks.onCaptureData).not.toHaveBeenCalled();
    expect(callbacks.onVolumeLevel).not.toHaveBeenCalled();

    await engine.startCapture();
    await engine.startCapture();
    expect(native.toggleRecording).toHaveBeenCalledOnce();
    mic({ data: new Uint8Array([2]) });
    volume({ data: 0.5 });
    expect(callbacks.onCaptureData).toHaveBeenCalledWith(new Uint8Array([2]));
    expect(callbacks.onVolumeLevel).toHaveBeenLastCalledWith(0.5);

    expect(engine.toggleMute()).toBe(true);
    expect(engine.isMuted()).toBe(true);
    expect(callbacks.onVolumeLevel).toHaveBeenLastCalledWith(0);
    mic({ data: new Uint8Array([3]) });
    volume({ data: 0.7 });
    expect(callbacks.onCaptureData).toHaveBeenCalledOnce();
    expect(callbacks.onVolumeLevel).toHaveBeenLastCalledWith(0);
    expect(engine.toggleMute()).toBe(false);

    await engine.stopCapture();
    expect(native.toggleRecording).toHaveBeenLastCalledWith(false);
    await engine.destroy();
  });

  it("requests permission after a failed check and reports a recorder that will not start", async () => {
    const onError = vi.fn();
    const engine = createAudioEngine({ onCaptureData: vi.fn(), onVolumeLevel: vi.fn(), onError });
    native.getMicrophonePermissionsAsync.mockRejectedValueOnce(new Error("no module"));
    native.toggleRecording.mockReturnValueOnce(false);

    await expect(engine.startCapture()).rejects.toThrow("Microphone capture could not start.");
    expect(native.requestMicrophonePermissionsAsync).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: expect.any(String) }));

    native.getMicrophonePermissionsAsync.mockResolvedValueOnce({ granted: false });
    native.requestMicrophonePermissionsAsync.mockRejectedValueOnce(new Error("no module"));
    await expect(engine.startCapture()).rejects.toThrow("Microphone permission is required");
    await engine.destroy();
  });

  it("abandons a capture start stopped while permission was being requested", async () => {
    const engine = fixture();
    const request = deferred<{ granted: boolean }>();
    native.getMicrophonePermissionsAsync.mockResolvedValueOnce({ granted: false });
    native.requestMicrophonePermissionsAsync.mockReturnValueOnce(request.promise);

    const starting = engine.startCapture();
    await vi.waitFor(() => expect(native.requestMicrophonePermissionsAsync).toHaveBeenCalled());
    await engine.stopCapture();
    request.resolve({ granted: true });

    await expect(starting).resolves.toBeUndefined();
    expect(native.initialize).not.toHaveBeenCalled();
    expect(native.toggleRecording).not.toHaveBeenCalled();
    await engine.destroy();
  });

  it("swallows a capture failure from an attempt that was already stopped", async () => {
    const onError = vi.fn();
    const engine = createAudioEngine({ onCaptureData: vi.fn(), onVolumeLevel: vi.fn(), onError });
    const initialization = deferred<boolean>();
    native.initialize.mockReturnValueOnce(initialization.promise);

    const starting = engine.startCapture();
    await vi.waitFor(() => expect(native.initialize).toHaveBeenCalledOnce());
    await engine.stopCapture();
    initialization.resolve(false);

    await expect(starting).resolves.toBeUndefined();
    expect(onError).not.toHaveBeenCalled();
    await engine.destroy();
  });

  it("fails initialization when the device refuses and after the engine is destroyed", async () => {
    const engine = fixture();
    native.initialize.mockResolvedValueOnce(false);
    await expect(engine.initialize()).rejects.toThrow("Audio engine initialization failed");

    const initialization = deferred<boolean>();
    native.initialize.mockReturnValueOnce(initialization.promise);
    const initializing = engine.initialize();
    await engine.destroy();
    initialization.resolve(true);
    await expect(initializing).rejects.toThrow("Audio engine destroyed");
    expect(native.tearDown).toHaveBeenCalledOnce();

    await expect(engine.initialize()).rejects.toThrow("Audio engine destroyed");
    await expect(engine.play(pcm())).rejects.toThrow("Audio playback unavailable");
    await engine.startCapture();
    expect(native.toggleRecording).not.toHaveBeenCalled();
    await engine.destroy();
  });

  it("drops a queued packet whose playback was stopped before decoding began", async () => {
    const engine = fixture();
    const decoding = deferred<ArrayBuffer>();
    const first = engine.play({ ...pcm(), arrayBuffer: () => decoding.promise });
    const second = engine.play(pcm());
    const stopped = Promise.all([
      expect(first).rejects.toThrow("stopped"),
      expect(second).rejects.toThrow("stopped"),
    ]);
    await vi.waitFor(() => expect(native.initialize).toHaveBeenCalledOnce());
    engine.stop();
    decoding.resolve(new ArrayBuffer(3840));
    await stopped;
    expect(native.enqueuePCMData).not.toHaveBeenCalled();
    await engine.destroy();
  });
});
