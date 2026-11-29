/** @vitest-environment jsdom */
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DictationAudioSourceConfig } from "./use-dictation-audio-source.types";
import { useDictation, type UseDictationOptions } from "./use-dictation";

const audio = vi.hoisted(() => ({
  config: null as unknown,
  start: vi.fn(),
  stop: vi.fn(),
  volume: 0,
}));

vi.mock("@/hooks/use-dictation-audio-source", () => ({
  useDictationAudioSource: (config: unknown) => {
    audio.config = config;
    return { start: audio.start, stop: audio.stop, volume: audio.volume };
  },
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/i18n/i18next", () => ({ i18n: { t: (key: string) => key } }));

const FORMAT = "audio/pcm;rate=16000;bits=16";

type Listener<T> = (value: T) => void;

/** A host that acknowledges every chunk as it arrives. */
function createClient() {
  const raw = new Set<Listener<unknown>>();
  const partial = new Set<Listener<unknown>>();
  const status = new Set<Listener<{ status: string }>>();
  const fake = {
    isConnected: true,
    startDictationStream: vi.fn(async (_dictationId: string, _format: string) => {}),
    sendDictationStreamChunk: vi.fn(
      (dictationId: string, seq: number, _audio: string, _format: string) => {
        for (const handler of raw) {
          handler({ type: "dictation.stream.ack", payload: { dictationId, ackSeq: seq } });
        }
      },
    ),
    finishDictationStream: vi.fn(async (dictationId: string, _finalSeq: number) => ({
      dictationId,
      text: " hello world ",
    })),
    cancelDictationStream: vi.fn(),
    subscribeRawMessages: (handler: Listener<unknown>) => {
      raw.add(handler);
      return () => raw.delete(handler);
    },
    subscribeConnectionStatus: (handler: Listener<{ status: string }>) => {
      status.add(handler);
      return () => status.delete(handler);
    },
    on: (_event: string, handler: Listener<unknown>) => {
      partial.add(handler);
      return () => partial.delete(handler);
    },
    emitPartial(dictationId: string, text: string | undefined) {
      for (const handler of partial) {
        handler({ type: "dictation.stream.partial", payload: { dictationId, text } });
      }
    },
    emitStatus(next: string) {
      for (const handler of status) handler({ status: next });
    },
    listenerCount: () => raw.size + partial.size + status.size,
    /** The id of the stream most recently opened on the host. */
    streamId: () => fake.startDictationStream.mock.calls.at(-1)?.[0] ?? "",
  };
  return fake;
}

type FakeClient = ReturnType<typeof createClient>;

function mount(client: FakeClient | null, overrides: Partial<UseDictationOptions> = {}) {
  const callbacks = {
    onTranscript: vi.fn(),
    onPartialTranscript: vi.fn(),
    onError: vi.fn(),
    onPermanentFailure: vi.fn(),
  };
  const view = renderHook(
    (props: Partial<UseDictationOptions>) =>
      useDictation({
        client: client as unknown as DaemonClient | null,
        ...callbacks,
        ...overrides,
        ...props,
      }),
    { initialProps: {} },
  );
  return { view, ...callbacks };
}

function audioConfig(): DictationAudioSourceConfig {
  return audio.config as DictationAudioSourceConfig;
}

/** The microphone delivers one PCM segment. */
function speak(segment: string): void {
  act(() => audioConfig().onPcmSegment(segment));
}

async function start(view: { result: { current: { startDictation: () => Promise<void> } } }) {
  await act(async () => {
    await view.result.current.startDictation();
  });
}

async function confirm(view: { result: { current: { confirmDictation: () => Promise<void> } } }) {
  await act(async () => {
    await view.result.current.confirmDictation();
  });
}

let logged: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  audio.config = null;
  audio.volume = 0;
  audio.start.mockReset();
  audio.start.mockResolvedValue(undefined);
  audio.stop.mockReset();
  audio.stop.mockResolvedValue(undefined);
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useDictation recording and transcription", () => {
  it("streams speech to the host and delivers the final transcript", async () => {
    const client = createClient();
    const { view, onTranscript, onPartialTranscript } = mount(client);
    expect(view.result.current).toMatchObject({ status: "idle", isRecording: false, error: null });

    await start(view);
    expect(view.result.current).toMatchObject({ status: "recording", isRecording: true });
    expect(view.result.current.isRecordingActive()).toBe(true);
    expect(client.startDictationStream).toHaveBeenCalledExactlyOnceWith(client.streamId(), FORMAT);

    speak("chunk-a");
    speak("chunk-b");
    expect(client.sendDictationStreamChunk.mock.calls).toEqual([
      [client.streamId(), 0, "chunk-a", FORMAT],
      [client.streamId(), 1, "chunk-b", FORMAT],
    ]);

    client.emitPartial("someone-else", "ignored");
    client.emitPartial(client.streamId(), "hello wor");
    expect(onPartialTranscript).toHaveBeenCalledExactlyOnceWith("hello wor", {
      requestId: expect.any(String),
    });

    await confirm(view);
    expect(audio.stop).toHaveBeenCalledOnce();
    expect(client.finishDictationStream).toHaveBeenCalledExactlyOnceWith(client.streamId(), 1);
    expect(onTranscript).toHaveBeenCalledExactlyOnceWith("hello world", {
      requestId: expect.any(String),
    });
    expect(view.result.current).toMatchObject({
      status: "idle",
      isRecording: false,
      isProcessing: false,
    });
    expect(view.result.current.isRecordingActive()).toBe(false);
  });

  it("shows the upload in progress until the host answers", async () => {
    const client = createClient();
    const answer = Promise.withResolvers<{ dictationId: string; text: string }>();
    client.finishDictationStream.mockReturnValue(answer.promise);
    const { view, onTranscript } = mount(client);
    await start(view);
    speak("chunk-a");

    let confirming = Promise.resolve();
    act(() => {
      confirming = view.result.current.confirmDictation();
    });
    await vi.waitFor(() => expect(client.finishDictationStream).toHaveBeenCalledOnce());
    expect(view.result.current).toMatchObject({
      status: "uploading",
      isProcessing: true,
      isRecording: false,
    });

    // A second confirm while the first is uploading is ignored.
    await confirm(view);
    expect(client.finishDictationStream).toHaveBeenCalledOnce();

    answer.resolve({ dictationId: client.streamId(), text: "done" });
    await act(async () => {
      await confirming;
    });
    expect(onTranscript).toHaveBeenCalledExactlyOnceWith("done", { requestId: expect.any(String) });
  });

  it("falls back to the last partial transcript when the final one is empty", async () => {
    const client = createClient();
    client.finishDictationStream.mockImplementation(async (dictationId) => ({
      dictationId,
      text: "  ",
    }));
    const { view, onTranscript } = mount(client);
    await start(view);
    speak("chunk-a");
    client.emitPartial(client.streamId(), undefined);
    client.emitPartial(client.streamId(), " what I said ");

    await confirm(view);

    expect(onTranscript).toHaveBeenCalledExactlyOnceWith("what I said", {
      requestId: expect.any(String),
    });
  });

  it("delivers nothing when nothing was said", async () => {
    const client = createClient();
    const { view, onTranscript } = mount(client);
    await start(view);

    await confirm(view);

    expect(client.finishDictationStream).not.toHaveBeenCalled();
    expect(onTranscript).not.toHaveBeenCalled();
    expect(view.result.current.status).toBe("idle");
  });

  it("respects the caller's start and confirm gates", async () => {
    const client = createClient();
    let allowStart = false;
    let allowConfirm = false;
    const { view } = mount(client, {
      canStart: () => allowStart,
      canConfirm: () => allowConfirm,
    });

    await start(view);
    expect(audio.start).not.toHaveBeenCalled();
    expect(view.result.current.status).toBe("idle");

    allowStart = true;
    await start(view);
    await start(view);
    expect(audio.start).toHaveBeenCalledOnce();

    await confirm(view);
    expect(audio.stop).not.toHaveBeenCalled();
    expect(view.result.current.isRecording).toBe(true);

    allowConfirm = true;
    await confirm(view);
    expect(view.result.current.isRecording).toBe(false);
  });

  it("ignores confirm when nothing is being recorded", async () => {
    const { view, onTranscript } = mount(createClient());

    await confirm(view);

    expect(audio.stop).not.toHaveBeenCalled();
    expect(onTranscript).not.toHaveBeenCalled();
  });

  it("reports the microphone level from the audio source", () => {
    audio.volume = 0.4;
    const { view } = mount(createClient());

    expect(view.result.current.volume).toBe(0.4);
  });
});

describe("useDictation start failures", () => {
  it("returns to idle and reports why recording could not start", async () => {
    audio.start.mockRejectedValue(new Error("Microphone permission denied"));
    const { view, onError } = mount(createClient());

    await start(view);

    expect(view.result.current).toMatchObject({
      status: "idle",
      isRecording: false,
      error: "Microphone permission denied",
    });
    expect(onError).toHaveBeenCalledExactlyOnceWith(new Error("Microphone permission denied"));
    expect(audio.stop).toHaveBeenCalledOnce();
    expect(logged).toHaveBeenCalledWith(
      "[useDictation] Failed to start dictation",
      expect.any(Error),
    );
  });

  it("clears the previous error on the next attempt", async () => {
    audio.start.mockRejectedValueOnce("mic busy");
    const { view } = mount(createClient());
    await start(view);
    expect(view.result.current.error).toBe("mic busy");

    await start(view);

    expect(view.result.current).toMatchObject({ error: null, status: "recording" });
  });

  it("uses a generic message for a failure that carries none", async () => {
    audio.start.mockRejectedValue(undefined);
    audio.stop.mockRejectedValue(new Error("already stopped"));
    const { view } = mount(createClient());

    await start(view);

    expect(view.result.current.error).toBe("common.errors.unexpectedDictationError");
  });

  it("stays silent when the start was cancelled on purpose", async () => {
    const cancelled = Object.assign(new Error("Attempt cancelled"), {
      name: "AttemptCancelledError",
    });
    audio.start.mockRejectedValue(cancelled);
    const { view, onError } = mount(createClient());

    await start(view);

    expect(view.result.current).toMatchObject({ status: "idle", error: null });
    expect(onError).not.toHaveBeenCalled();
  });

  it("stops recording when the host refuses to open a stream", async () => {
    const client = createClient();
    client.startDictationStream.mockRejectedValue(new Error("dictation disabled"));
    const { view } = mount(client);

    await start(view);

    expect(view.result.current).toMatchObject({
      status: "idle",
      isRecording: false,
      error: "dictation disabled",
    });
    expect(audio.stop).toHaveBeenCalledOnce();
  });

  it("forwards errors raised by the audio source itself", () => {
    const { onError } = mount(createClient());
    const failure = new Error("input device lost");

    act(() => audioConfig().onError?.(failure));

    expect(onError).toHaveBeenCalledExactlyOnceWith(failure);
  });
});

describe("useDictation cancel", () => {
  it("drops the recording and tells the host to discard the stream", async () => {
    const client = createClient();
    const { view, onTranscript } = mount(client);
    await start(view);
    speak("chunk-a");
    const streamId = client.streamId();

    await act(async () => {
      await view.result.current.cancelDictation();
    });

    expect(client.cancelDictationStream).toHaveBeenCalledExactlyOnceWith(streamId);
    expect(audio.stop).toHaveBeenCalledOnce();
    expect(view.result.current).toMatchObject({ status: "idle", isRecording: false, error: null });

    // The cancelled speech is gone: a new recording confirmed empty-handed sends nothing.
    await start(view);
    await confirm(view);
    expect(client.finishDictationStream).not.toHaveBeenCalled();
    expect(onTranscript).not.toHaveBeenCalled();
  });

  it("does nothing when idle", async () => {
    const client = createClient();
    const { view } = mount(client);

    await act(async () => {
      await view.result.current.cancelDictation();
    });

    expect(audio.stop).not.toHaveBeenCalled();
    expect(client.cancelDictationStream).not.toHaveBeenCalled();
  });

  it("abandons a confirm that is still waiting on the microphone", async () => {
    const client = createClient();
    const stopped = Promise.withResolvers<void>();
    audio.stop.mockReturnValueOnce(stopped.promise);
    const { view, onTranscript, onError } = mount(client);
    await start(view);
    speak("chunk-a");

    let confirming = Promise.resolve();
    act(() => {
      confirming = view.result.current.confirmDictation();
    });
    await act(async () => {
      await view.result.current.cancelDictation();
    });
    stopped.resolve();
    await act(async () => {
      await confirming;
    });

    expect(client.finishDictationStream).not.toHaveBeenCalled();
    expect(onTranscript).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(view.result.current).toMatchObject({ status: "idle", isProcessing: false });
  });

  it("still returns to idle when the microphone will not stop cleanly", async () => {
    audio.stop.mockRejectedValue(new Error("stop failed"));
    const { view } = mount(createClient());
    await start(view);

    await act(async () => {
      await view.result.current.cancelDictation();
    });

    expect(view.result.current).toMatchObject({
      status: "idle",
      isRecording: false,
      error: "stop failed",
    });
  });
});

describe("useDictation failed uploads", () => {
  async function failUpload(client: FakeClient) {
    client.finishDictationStream.mockRejectedValueOnce(new Error("transcription timed out"));
    const mounted = mount(client);
    await start(mounted.view);
    speak("chunk-a");
    speak("chunk-b");
    await confirm(mounted.view);
    return mounted;
  }

  it("keeps the recording and reports a failure the user can retry", async () => {
    const client = createClient();
    const { view, onPermanentFailure, onError, onTranscript } = await failUpload(client);

    expect(view.result.current).toMatchObject({
      status: "failed",
      isRecording: false,
      isProcessing: false,
      error: "transcription timed out",
    });
    expect(onPermanentFailure).toHaveBeenCalledExactlyOnceWith(
      new Error("transcription timed out"),
      { requestId: expect.any(String) },
    );
    expect(onError).toHaveBeenCalledOnce();
    expect(onTranscript).not.toHaveBeenCalled();
  });

  it("replays the kept recording on a fresh stream when retried", async () => {
    const client = createClient();
    const { view, onTranscript } = await failUpload(client);
    const firstStream = client.streamId();
    client.sendDictationStreamChunk.mockClear();

    await act(async () => {
      await view.result.current.retryFailedDictation();
    });

    expect(client.streamId()).not.toBe(firstStream);
    expect(
      client.sendDictationStreamChunk.mock.calls.map(([, seq, chunk]) => [seq, chunk]),
    ).toEqual([
      [0, "chunk-a"],
      [1, "chunk-b"],
    ]);
    expect(onTranscript).toHaveBeenCalledExactlyOnceWith("hello world", {
      requestId: expect.any(String),
    });
    expect(view.result.current).toMatchObject({ status: "idle", error: null });
  });

  it("fails the retry straight away while the host is unreachable", async () => {
    const client = createClient();
    const { view, onPermanentFailure } = await failUpload(client);
    client.isConnected = false;

    await act(async () => {
      await view.result.current.retryFailedDictation();
    });

    expect(view.result.current).toMatchObject({
      status: "failed",
      error: "common.errors.daemonClientDisconnected",
    });
    expect(onPermanentFailure).toHaveBeenCalledTimes(2);
    expect(client.finishDictationStream).toHaveBeenCalledOnce();
  });

  it("forgets the recording when the failure is discarded", async () => {
    const client = createClient();
    const { view } = await failUpload(client);

    act(() => view.result.current.discardFailedDictation());
    expect(view.result.current).toMatchObject({ status: "idle", error: null });

    await act(async () => {
      await view.result.current.retryFailedDictation();
    });
    expect(client.finishDictationStream).toHaveBeenCalledOnce();
    expect(view.result.current.status).toBe("idle");
  });

  it("fails with nothing to retry when there is no host at all", async () => {
    const { view, onPermanentFailure } = mount(null);
    await start(view);
    speak("chunk-a");

    await confirm(view);

    expect(view.result.current).toMatchObject({
      status: "failed",
      error: "common.errors.daemonClientUnavailable",
    });
    expect(onPermanentFailure).toHaveBeenCalledOnce();
  });
});

describe("useDictation interruptions and reconnects", () => {
  it("fails the recording when another audio source takes the microphone", async () => {
    const client = createClient();
    const { view, onPermanentFailure } = mount(client);
    await start(view);
    speak("chunk-a");
    const streamId = client.streamId();

    act(() => audioConfig().onInterruption?.());

    expect(client.cancelDictationStream).toHaveBeenCalledExactlyOnceWith(streamId);
    expect(view.result.current).toMatchObject({
      status: "failed",
      isRecording: false,
      error: "Dictation was interrupted by another audio source.",
    });
    expect(onPermanentFailure).toHaveBeenCalledOnce();
  });

  it("returns to idle when interrupted before anything was captured", async () => {
    const client = createClient();
    client.cancelDictationStream.mockImplementation(() => {
      throw new Error("socket closed");
    });
    const { view, onPermanentFailure } = mount(client);
    await start(view);

    act(() => audioConfig().onInterruption?.());

    expect(view.result.current.status).toBe("idle");
    expect(onPermanentFailure).not.toHaveBeenCalled();
  });

  it("re-sends buffered speech on a new stream after a reconnect", async () => {
    const client = createClient();
    const { view } = mount(client);
    await start(view);
    speak("chunk-a");
    const firstStream = client.streamId();
    client.sendDictationStreamChunk.mockClear();

    client.emitStatus("disconnected");
    expect(client.startDictationStream).toHaveBeenCalledOnce();

    await act(async () => {
      client.emitStatus("connected");
      await Promise.resolve();
    });

    expect(client.startDictationStream).toHaveBeenCalledTimes(2);
    expect(client.streamId()).not.toBe(firstStream);
    expect(client.sendDictationStreamChunk).toHaveBeenCalledExactlyOnceWith(
      client.streamId(),
      0,
      "chunk-a",
      FORMAT,
    );
    expect(view.result.current.isRecording).toBe(true);
  });

  it("does not open a stream on reconnect while idle", () => {
    const client = createClient();
    mount(client);

    client.emitStatus("connected");

    expect(client.startDictationStream).not.toHaveBeenCalled();
  });

  it("reports a stream that could not be reopened after a reconnect", async () => {
    const client = createClient();
    const { view, onError } = mount(client);
    await start(view);
    client.startDictationStream.mockRejectedValueOnce(new Error("host restarting"));

    await act(async () => {
      client.emitStatus("connected");
      await Promise.resolve();
    });

    await vi.waitFor(() => expect(view.result.current.error).toBe("host restarting"));
    expect(onError).toHaveBeenCalledExactlyOnceWith(new Error("host restarting"));
    expect(logged).toHaveBeenCalledWith(
      "[useDictation] Failed to restart dictation stream after reconnect",
      expect.any(Error),
    );
  });

  it("records offline and opens the stream once the host is back", async () => {
    const client = createClient();
    client.isConnected = false;
    const { view } = mount(client);

    await start(view);
    speak("chunk-a");
    expect(view.result.current.isRecording).toBe(true);
    expect(client.startDictationStream).not.toHaveBeenCalled();

    client.isConnected = true;
    await act(async () => {
      client.emitStatus("connected");
      await Promise.resolve();
    });
    expect(client.sendDictationStreamChunk).toHaveBeenCalledExactlyOnceWith(
      client.streamId(),
      0,
      "chunk-a",
      FORMAT,
    );
  });
});

describe("useDictation lifecycle", () => {
  it("counts recording seconds only when asked to", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const client = createClient();
    const { view } = mount(client, { enableDuration: true });
    await start(view);

    act(() => {
      vi.advanceTimersByTime(3000); // virtual time
    });
    expect(view.result.current.duration).toBe(3);

    view.rerender({ enableDuration: false });
    expect(view.result.current.duration).toBe(0);
    act(() => {
      vi.advanceTimersByTime(3000); // virtual time
    });
    expect(view.result.current.duration).toBe(0);
  });

  it("stops the clock and resets it once the recording is confirmed", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { view } = mount(createClient(), { enableDuration: true });
    await start(view);
    act(() => {
      vi.advanceTimersByTime(2000); // virtual time
    });
    expect(view.result.current.duration).toBe(2);

    await confirm(view);
    act(() => {
      vi.advanceTimersByTime(5000); // virtual time
    });

    expect(view.result.current.duration).toBe(0);
  });

  it("uses the callbacks from the latest render", async () => {
    const client = createClient();
    const { view, onTranscript } = mount(client);
    const latest = vi.fn();
    view.rerender({ onTranscript: latest });
    await start(view);
    speak("chunk-a");

    await confirm(view);

    expect(latest).toHaveBeenCalledOnce();
    expect(onTranscript).not.toHaveBeenCalled();
  });

  it("releases the microphone and its host subscriptions when unmounted", async () => {
    const client = createClient();
    const { view } = mount(client);
    await start(view);
    expect(client.listenerCount()).toBe(3);

    view.unmount();

    expect(audio.stop).toHaveBeenCalledOnce();
    expect(client.listenerCount()).toBe(0);
  });
});
