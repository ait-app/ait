/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDictationAudioSource } from "./use-dictation-audio-source.web";

const env = vi.hoisted(() => ({ desktop: false }));

vi.mock("@/desktop/host", () => ({ isElectronRuntime: () => env.desktop }));

interface FakeNode {
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}

function node(): FakeNode {
  return { connect: vi.fn(), disconnect: vi.fn() };
}

type AudioProcess = (event: { inputBuffer: { getChannelData: () => Float32Array } }) => void;

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  static sampleRate = 16000;
  static graphBroken = false;
  static decodeStyle: "promise" | "callback" | "reject" = "promise";
  static decoded = { sampleRate: 16000, samples: new Float32Array(0) };

  sampleRate = FakeAudioContext.sampleRate;
  destination = {};
  source = node();
  processor = { ...node(), onaudioprocess: null as AudioProcess | null };
  gain = { ...node(), gain: { value: 1 } };
  close = vi.fn(async () => undefined);

  constructor() {
    FakeAudioContext.instances.push(this);
  }

  createMediaStreamSource() {
    if (FakeAudioContext.graphBroken) throw new Error("MediaStreamAudioSourceNode unavailable");
    return this.source;
  }
  createScriptProcessor() {
    return this.processor;
  }
  createGain() {
    return this.gain;
  }
  decodeAudioData(
    _buffer: ArrayBuffer,
    resolve?: (buffer: unknown) => void,
  ): Promise<unknown> | undefined {
    const buffer = {
      sampleRate: FakeAudioContext.decoded.sampleRate,
      getChannelData: () => FakeAudioContext.decoded.samples,
    };
    if (FakeAudioContext.decodeStyle === "reject") {
      return Promise.reject(new Error("unsupported codec"));
    }
    if (FakeAudioContext.decodeStyle === "promise") return Promise.resolve(buffer);
    // Safari's legacy signature: no promise, the result arrives through the callback.
    resolve?.(buffer);
    return undefined;
  }
}

/** jsdom's Blob cannot be read back; the recorder path only needs the bytes. */
class FakeBlob {
  private readonly bytes: Uint8Array;
  readonly type: string;
  constructor(parts: Array<Uint8Array | FakeBlob> = [], options: { type?: string } = {}) {
    const chunks = parts.map((part) => (part instanceof FakeBlob ? part.bytes : part));
    this.bytes = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
    let offset = 0;
    for (const chunk of chunks) {
      this.bytes.set(chunk, offset);
      offset += chunk.length;
    }
    this.type = options.type ?? "";
  }
  async arrayBuffer(): Promise<ArrayBuffer> {
    return this.bytes.slice().buffer;
  }
}

class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = [];
  static recorded: Uint8Array[] = [];
  static failConstruct: unknown = null;
  static failStart: unknown = null;

  state: "inactive" | "recording" = "inactive";
  mimeType: string;
  ondataavailable: ((event: { data?: FakeBlob }) => void) | null = null;
  private readonly listeners = new Map<string, Array<(event: unknown) => void>>();

  constructor(
    readonly stream: MediaStream,
    options: { mimeType: string },
  ) {
    if (FakeMediaRecorder.failConstruct) throw FakeMediaRecorder.failConstruct;
    this.mimeType = options.mimeType;
    FakeMediaRecorder.instances.push(this);
  }
  addEventListener(type: string, listener: (event: unknown) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  emit(type: string, event: unknown = {}) {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
  start() {
    if (FakeMediaRecorder.failStart) throw FakeMediaRecorder.failStart;
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    for (const bytes of FakeMediaRecorder.recorded) {
      this.ondataavailable?.({ data: new FakeBlob([bytes]) });
    }
    this.ondataavailable?.({});
    this.emit("stop");
  }
}

function createStream() {
  const track = { stop: vi.fn() };
  return { track, stream: { getTracks: () => [track] } as unknown as MediaStream };
}

function decodeSegment(base64: string): number[] {
  const binary = atob(base64);
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return Array.from(new Int16Array(bytes.buffer));
}

function wav(sampleRate: number, samples: number[]): Uint8Array {
  const data = new Int16Array(samples);
  const buffer = new ArrayBuffer(44 + data.byteLength);
  const view = new DataView(buffer);
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + data.byteLength, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, data.byteLength, true);
  new Int16Array(buffer, 44).set(data);
  return new Uint8Array(buffer);
}

let getUserMedia: ReturnType<typeof vi.fn>;
let capture: ReturnType<typeof createStream>;

function mount() {
  const onPcmSegment = vi.fn<(segment: string) => void>();
  const onError = vi.fn<(error: Error) => void>();
  const view = renderHook(() => useDictationAudioSource({ onPcmSegment, onError }));
  const segments = () => onPcmSegment.mock.calls.map(([segment]) => decodeSegment(segment));
  return { view, onPcmSegment, onError, segments };
}

/** The audio thread delivers one buffer of microphone samples. */
function feed(samples: Float32Array): void {
  const context = FakeAudioContext.instances.at(-1);
  act(() => {
    context?.processor.onaudioprocess?.({ inputBuffer: { getChannelData: () => samples } });
  });
}

async function stop(view: { result: { current: { stop: () => Promise<void> } } }) {
  await act(async () => {
    await view.result.current.stop();
  });
}

beforeEach(() => {
  env.desktop = false;
  FakeAudioContext.instances = [];
  FakeAudioContext.sampleRate = 16000;
  FakeAudioContext.graphBroken = false;
  FakeAudioContext.decodeStyle = "promise";
  FakeAudioContext.decoded = { sampleRate: 16000, samples: new Float32Array(0) };
  FakeMediaRecorder.instances = [];
  FakeMediaRecorder.recorded = [];
  FakeMediaRecorder.failConstruct = null;
  FakeMediaRecorder.failStart = null;
  capture = createStream();
  getUserMedia = vi.fn(async () => capture.stream);
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia },
  });
  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
  vi.stubGlobal("Blob", FakeBlob);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, "mediaDevices");
  Reflect.deleteProperty(window, "isSecureContext");
});

describe("useDictationAudioSource (web) live capture", () => {
  it("asks for a processed mono microphone and wires it to a silent output", async () => {
    const { view } = mount();

    await view.result.current.start();

    expect(getUserMedia).toHaveBeenCalledExactlyOnceWith({
      audio: {
        channelCount: 1,
        noiseSuppression: true,
        echoCancellation: true,
        autoGainControl: true,
      },
    });
    const context = FakeAudioContext.instances[0];
    expect(context?.source.connect).toHaveBeenCalledWith(context?.processor);
    expect(context?.processor.connect).toHaveBeenCalledWith(context?.gain);
    expect(context?.gain.connect).toHaveBeenCalledWith(context?.destination);
    // The graph must run without playing the microphone back to the user.
    expect(context?.gain.gain.value).toBe(0);
  });

  it("emits one-second 16-bit segments and reports the input level", async () => {
    const { view, segments } = mount();
    await view.result.current.start();

    feed(new Float32Array(10_000).fill(0.25));
    expect(segments()).toEqual([]);
    expect(view.result.current.volume).toBe(0.5);

    feed(new Float32Array(10_000).fill(0.25));
    expect(segments()).toHaveLength(1);
    expect(segments()[0]).toHaveLength(16_000);
    expect(new Set(segments()[0])).toEqual(new Set([8192]));

    feed(new Float32Array(100).fill(1));
    expect(view.result.current.volume).toBe(1);
  });

  it("clamps out-of-range samples to the 16-bit limits", async () => {
    const { view, segments } = mount();
    await view.result.current.start();

    feed(Float32Array.from([2, 1, 0, -1, -2, -0.5]));
    await stop(view);

    expect(segments()).toEqual([[32767, 32767, 0, -32768, -32768, -16384]]);
  });

  it("flushes the last partial second and releases everything on stop", async () => {
    const { view, segments } = mount();
    await view.result.current.start();
    feed(new Float32Array(4_000).fill(0.5));
    const context = FakeAudioContext.instances[0];

    await stop(view);

    expect(segments()).toHaveLength(1);
    expect(segments()[0]).toHaveLength(4_000);
    expect(view.result.current.volume).toBe(0);
    expect(context?.processor.onaudioprocess).toBeNull();
    expect(context?.processor.disconnect).toHaveBeenCalledOnce();
    expect(context?.source.disconnect).toHaveBeenCalledOnce();
    expect(context?.gain.disconnect).toHaveBeenCalledOnce();
    expect(capture.track.stop).toHaveBeenCalledOnce();
    expect(context?.close).toHaveBeenCalledOnce();

    // Stopping twice has nothing left to flush or release.
    await stop(view);
    expect(segments()).toHaveLength(1);
    expect(context?.close).toHaveBeenCalledOnce();
  });

  it("resamples the device rate down to sixteen kilohertz", async () => {
    FakeAudioContext.sampleRate = 48_000;
    const { view, segments } = mount();
    await view.result.current.start();

    // A ramp makes the interpolation visible: every third input sample survives.
    feed(Float32Array.from({ length: 12 }, (_value, index) => index / 100));
    await stop(view);

    expect(segments()).toEqual([[0, 983, 1966, 2949]]);
  });

  it("ignores audio that arrives after stop and tolerates nodes that refuse to disconnect", async () => {
    const { view, segments } = mount();
    await view.result.current.start();
    const context = FakeAudioContext.instances[0];
    const process = context?.processor.onaudioprocess;
    context?.source.disconnect.mockImplementation(() => {
      throw new Error("already disconnected");
    });
    capture.track.stop.mockImplementation(() => {
      throw new Error("track ended");
    });
    context?.close.mockRejectedValue(new Error("already closed"));

    await stop(view);
    act(() => process?.({ inputBuffer: { getChannelData: () => new Float32Array(20_000) } }));

    expect(segments()).toEqual([]);
  });

  it("uses the prefixed AudioContext where that is all the browser has", async () => {
    vi.stubGlobal("AudioContext", undefined);
    vi.stubGlobal("webkitAudioContext", FakeAudioContext);
    const { view } = mount();

    await view.result.current.start();

    expect(FakeAudioContext.instances).toHaveLength(1);
  });

  it("stops capturing when unmounted", async () => {
    const { view } = mount();
    await view.result.current.start();

    view.unmount();

    await vi.waitFor(() => expect(FakeAudioContext.instances[0]?.close).toHaveBeenCalledOnce());
    expect(capture.track.stop).toHaveBeenCalledOnce();
  });
});

describe("useDictationAudioSource (web) start refusals", () => {
  it("explains that capture is unsupported without a media devices API", async () => {
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: undefined });
    const { view, onError } = mount();

    await expect(view.result.current.start()).rejects.toThrow(
      "Microphone capture is not supported in this environment",
    );
    expect(onError).toHaveBeenCalledExactlyOnceWith(
      new Error("Microphone capture is not supported in this environment"),
    );
  });

  it("asks for HTTPS on an insecure page, naming the origin", async () => {
    Object.defineProperty(window, "isSecureContext", { configurable: true, value: false });
    const { view } = mount();

    await expect(view.result.current.start()).rejects.toThrow(
      `Microphone access requires HTTPS or localhost. Current origin: ${window.location.origin}`,
    );
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it("tries anyway inside the desktop app, which reports itself insecure", async () => {
    Object.defineProperty(window, "isSecureContext", { configurable: true, value: false });
    env.desktop = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { view } = mount();

    await view.result.current.start();

    expect(getUserMedia).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledOnce();
  });

  it("fails without an AudioContext implementation", async () => {
    vi.stubGlobal("AudioContext", undefined);
    const { view } = mount();

    await expect(view.result.current.start()).rejects.toThrow("AudioContext unavailable");
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it("releases the microphone when the audio context cannot be created", async () => {
    vi.stubGlobal(
      "AudioContext",
      class {
        constructor() {
          throw new Error("too many audio contexts");
        }
      },
    );
    const { view, onError } = mount();

    await expect(view.result.current.start()).rejects.toThrow("too many audio contexts");
    expect(capture.track.stop).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledOnce();
  });

  it("turns a non-error permission rejection into an Error", async () => {
    getUserMedia.mockRejectedValue("NotAllowedError");
    const { view, onError } = mount();

    await expect(view.result.current.start()).rejects.toThrow("NotAllowedError");
    expect(onError).toHaveBeenCalledExactlyOnceWith(new Error("NotAllowedError"));
  });
});

describe("useDictationAudioSource (web) recorder fallback", () => {
  beforeEach(() => {
    FakeAudioContext.graphBroken = true;
  });

  it("records the whole take and converts a WAV recording when stopped", async () => {
    FakeMediaRecorder.recorded = [wav(16_000, [1000, -2000, 3000])];
    const { view, segments, onError } = mount();

    await view.result.current.start();
    const recorder = FakeMediaRecorder.instances[0];
    expect(recorder?.state).toBe("recording");
    expect(recorder?.mimeType).toBe("audio/webm;codecs=opus");
    expect(segments()).toEqual([]);

    await stop(view);

    expect(recorder?.state).toBe("inactive");
    expect(segments()).toEqual([[1000, -2000, 3000]]);
    expect(capture.track.stop).toHaveBeenCalledOnce();
    expect(FakeAudioContext.instances[0]?.close).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
  });

  it("splits a long recording into one-second segments", async () => {
    FakeMediaRecorder.recorded = [
      wav(
        16_000,
        Array.from({ length: 40_000 }, () => 7),
      ),
    ];
    const { view, segments } = mount();
    await view.result.current.start();

    await stop(view);

    expect(segments().map((segment) => segment.length)).toEqual([16_000, 16_000, 8_000]);
  });

  it.each(["promise", "callback"] as const)(
    "decodes a compressed recording through the audio context (%s API)",
    async (style) => {
      FakeAudioContext.decodeStyle = style;
      FakeAudioContext.decoded = { sampleRate: 16_000, samples: Float32Array.from([0.5, -0.5]) };
      FakeMediaRecorder.recorded = [Uint8Array.from([1, 2, 3, 4])];
      const { view, segments } = mount();
      await view.result.current.start();

      await stop(view);

      expect(segments()).toEqual([[16384, -16384]]);
    },
  );

  it("emits nothing for an empty recording", async () => {
    const { view, segments, onError } = mount();
    await view.result.current.start();

    await stop(view);

    expect(segments()).toEqual([]);
    expect(onError).not.toHaveBeenCalled();
  });

  it("reports a recording that cannot be decoded and still releases the microphone", async () => {
    FakeAudioContext.decodeStyle = "reject";
    FakeMediaRecorder.recorded = [Uint8Array.from([1, 2, 3, 4])];
    const { view, segments, onError } = mount();
    await view.result.current.start();

    await stop(view);

    expect(onError).toHaveBeenCalledExactlyOnceWith(new Error("unsupported codec"));
    expect(segments()).toEqual([]);
    expect(capture.track.stop).toHaveBeenCalledOnce();
  });

  it("reports a recorder that errors while recording", async () => {
    const { view, onError } = mount();
    await view.result.current.start();
    const recorder = FakeMediaRecorder.instances[0];
    if (!recorder) throw new Error("No recorder was created");
    recorder.stop = () => {
      recorder.state = "inactive";
      recorder.emit("error", "encoder crashed");
    };

    await stop(view);

    expect(onError).toHaveBeenCalledExactlyOnceWith(new Error("encoder crashed"));
  });

  it("releases the microphone when the recorder cannot be created or started", async () => {
    FakeMediaRecorder.failConstruct = "unsupported mime type";
    const first = mount();
    await expect(first.view.result.current.start()).rejects.toThrow("unsupported mime type");
    expect(capture.track.stop).toHaveBeenCalledOnce();
    expect(FakeAudioContext.instances[0]?.close).toHaveBeenCalledOnce();

    FakeMediaRecorder.failConstruct = null;
    FakeMediaRecorder.failStart = new Error("recorder busy");
    const second = mount();
    await expect(second.view.result.current.start()).rejects.toThrow("recorder busy");
    expect(capture.track.stop).toHaveBeenCalledTimes(2);
    expect(FakeAudioContext.instances[1]?.close).toHaveBeenCalledOnce();
  });
});
