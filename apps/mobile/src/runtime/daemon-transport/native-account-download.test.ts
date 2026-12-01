import { afterEach, describe, expect, it, vi } from "vitest";
import type { HubSession } from "@ait/client/internal/hub";
import { CENTER, HOST, hubFixture } from "../../../../../packages/client/test/hub";
import { streamNativeAccountDownload } from "./native-account-download";
import { nativeDownloadHarness } from "./native-download-test-harness";

describe("native download streams", () => {
  it("streams binary to disk in order and acknowledges the exact byte count", async () => {
    const h = nativeDownloadHarness();
    const write = vi.fn();
    const progress = vi.fn();
    const finished = streamNativeAccountDownload(
      {
        hostId: "host",
        center: "https://example.test/api",
        token: "download-once",
        write,
        progress,
      },
      h.deps,
    );
    await h.flush();
    expect(h.account.openHubDownload).toHaveBeenCalledWith(
      "host",
      "download-once",
      "https://example.test/api",
    );
    h.message({ type: "download.headers", status: 200, content_length: 3 });
    const chunk = new Uint8Array([1, 2, 3]);
    h.message(chunk, true);
    h.message({ type: "download.end", bytes: 3 });
    h.close("done");
    await finished;
    expect(write).toHaveBeenCalledExactlyOnceWith(chunk);
    expect(h.session.consumed).toHaveBeenCalledExactlyOnceWith(3);
    expect(h.session.send).toHaveBeenCalledWith('{"type":"download.complete"}');
    expect(progress).toHaveBeenLastCalledWith(3, 3);
    expect(h.session.end).toHaveBeenCalledExactlyOnceWith("closed");
  });

  it.each(["truncated", "cancelled", "disconnected"])(
    "rejects %s downloads and ends the session",
    async (mode) => {
      const h = nativeDownloadHarness();
      const finished = streamNativeAccountDownload(
        {
          hostId: "host",
          center: "https://example.test/api",
          token: "once",
          write: vi.fn(),
          progress: vi.fn(),
        },
        h.deps,
      );
      const failed = expect(finished).rejects.toBeInstanceOf(Error);
      await h.flush();
      if (mode === "truncated") {
        h.message({ type: "download.headers", status: 200, content_length: 5 });
        h.message({ type: "download.end", bytes: 0 });
      }
      if (mode === "cancelled") h.cancel();
      if (mode === "disconnected") h.close();
      await failed;
      expect(h.session.end).toHaveBeenCalledExactlyOnceWith("cancelled");
      expect(h.session.send).not.toHaveBeenCalled();
    },
  );

  it.each(["abort", "size"])("bounds export streams and ends the session on %s", async (reason) => {
    const h = nativeDownloadHarness();
    const controller = new AbortController();
    const write = vi.fn();
    const finished = streamNativeAccountDownload(
      {
        hostId: "host",
        center: "https://example.test/api",
        token: "once",
        signal: controller.signal,
        maxBytes: 3,
        write,
        progress: vi.fn(),
      },
      h.deps,
    );
    const failed = expect(finished).rejects.toThrow(reason === "abort" ? "cancelled" : "limit");
    await h.flush();
    h.message({ type: "download.headers", status: 200, content_length: null });
    h.message(new Uint8Array([1, 2]), true);
    if (reason === "abort") controller.abort();
    else h.message(new Uint8Array([3, 4]), true);
    await failed;
    expect(write).toHaveBeenCalledExactlyOnceWith(new Uint8Array([1, 2]));
    expect(h.account.openHubDownload).toHaveBeenCalledOnce();
    expect(h.session.end).toHaveBeenCalledExactlyOnceWith("cancelled");
    expect(h.session.send).not.toHaveBeenCalled();
  });

  it.each(["declared-short", "unknown-short", "oversized"])(
    "rejects a receipt-inconsistent %s stream without acknowledging completion",
    async (mode) => {
      const h = nativeDownloadHarness();
      const finished = streamNativeAccountDownload(
        {
          hostId: "host",
          center: "https://example.test/api",
          token: "once",
          expectedSize: 4,
          maxBytes: 16 * 1024 * 1024,
          write: vi.fn(),
          progress: vi.fn(),
        },
        h.deps,
      );
      const failed = expect(finished).rejects.toThrow(/mismatch|incomplete/);
      await h.flush();
      h.message({
        type: "download.headers",
        status: 200,
        content_length: mode === "declared-short" ? 3 : null,
      });
      const bytes = mode === "oversized" ? 5 : 3;
      h.message(new Uint8Array(bytes), true);
      h.message({ type: "download.end", bytes });
      await failed;
      expect(h.session.send).not.toHaveBeenCalled();
      expect(h.session.end).toHaveBeenCalledExactlyOnceWith("cancelled");
    },
  );

  it("reports why no session could open instead of trying another route", async () => {
    const h = nativeDownloadHarness();
    h.account.openHubDownload.mockRejectedValueOnce(new Error("The host is offline."));
    await expect(
      streamNativeAccountDownload(
        {
          hostId: "host",
          center: "https://example.test/api",
          token: "once",
          write: vi.fn(),
          progress: vi.fn(),
        },
        h.deps,
      ),
    ).rejects.toThrow("The host is offline.");
    expect(h.remove).toHaveBeenCalledOnce();
  });
});

describe("native Hub downloads", () => {
  async function hubDownload() {
    const h = nativeDownloadHarness();
    const hub = hubFixture({ ticket: async () => ({ centerUrl: CENTER, ticket: "a".repeat(64) }) });
    hub.link.start();
    await hub.flush();
    const socket = hub.socket();
    socket.open();
    socket.welcome();
    const account = {
      // The fixture link comes from the SDK sources; the app types use its build.
      openHubDownload: vi.fn(
        async (_host: string, token: string) =>
          hub.link.openDownload(HOST.node_id, token) as unknown as HubSession,
      ),
    };
    const write = vi.fn();
    const finished = streamNativeAccountDownload(
      { hostId: "host", center: CENTER, token: "once", write, progress: vi.fn() },
      { ...h.deps, account: async () => account },
    );
    await vi.advanceTimersByTimeAsync(0);
    const id = socket.frames("open")[0]!.s as string;
    return { h, hub, socket, account, write, finished, id };
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("streams over a Hub session, grants credit after writes and waits for done", async () => {
    const { socket, account, write, finished, id } = await hubDownload();
    expect(account.openHubDownload).toHaveBeenCalledWith("host", "once", CENTER);
    expect(socket.frames("open")[0]).toMatchObject({ k: "download", w: 1024 * 1024 });
    socket.receive({ t: "accept", seq: 1, s: id, w: 1024 * 1024 });
    socket.receive(
      { t: "msg", seq: 2, s: id, pt: "text" },
      JSON.stringify({ type: "download.headers", status: 200, content_length: 600_000 }),
    );
    socket.receive({ t: "msg", seq: 3, s: id, pt: "binary" }, new Uint8Array(600_000));
    expect(write).toHaveBeenCalledOnce();
    expect(socket.frames("credit")).toEqual([{ t: "credit", s: id, c: 600_000 }]);
    socket.receive(
      { t: "msg", seq: 4, s: id, pt: "text" },
      JSON.stringify({ type: "download.end", bytes: 600_000 }),
    );
    expect(new TextDecoder().decode(socket.sent.at(-1)!.payload)).toBe(
      '{"type":"download.complete"}',
    );
    let done = false;
    void finished.then(() => (done = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(false);
    socket.receive({ t: "close", seq: 5, s: id, code: "done" });
    await finished;
    expect(socket.frames("close")).toEqual([]);
  });

  it("cancels the Hub session when the download fails", async () => {
    const { h, socket, finished, id } = await hubDownload();
    const failed = expect(finished).rejects.toThrow("cancelled");
    socket.receive({ t: "accept", seq: 1, s: id, w: 1024 * 1024 });
    h.cancel();
    await failed;
    expect(socket.frames("close")).toEqual([{ t: "close", seq: 2, s: id, code: "cancelled" }]);
  });

  it("fails when the Host answers unsupported", async () => {
    const { socket, finished, id } = await hubDownload();
    const failed = expect(finished).rejects.toThrow("Update the host");
    socket.receive({ t: "close", seq: 1, s: id, code: "unsupported" });
    await failed;
  });
});

describe("native download guards", () => {
  afterEach(() => vi.useRealTimers());

  function start(
    h: ReturnType<typeof nativeDownloadHarness>,
    extra: { signal?: AbortSignal; write?: (bytes: Uint8Array) => void } = {},
  ) {
    return streamNativeAccountDownload(
      {
        hostId: "host",
        center: "https://example.test/api",
        token: "once",
        write: extra.write ?? vi.fn(),
        progress: vi.fn(),
        ...(extra.signal ? { signal: extra.signal } : {}),
      },
      h.deps,
    );
  }

  it("refuses an already cancelled download without opening a session", async () => {
    const h = nativeDownloadHarness();
    const controller = new AbortController();
    controller.abort();
    await expect(start(h, { signal: controller.signal })).rejects.toThrow("Download cancelled.");
    expect(h.account.openHubDownload).not.toHaveBeenCalled();
  });

  it.each([
    [
      "a binary frame before headers",
      (h: ReturnType<typeof nativeDownloadHarness>) => h.message(new Uint8Array([1]), true),
      "Invalid download frame.",
    ],
    [
      "a binary frame that is not bytes",
      (h: ReturnType<typeof nativeDownloadHarness>) => {
        h.message({ type: "download.headers", status: 200, content_length: null });
        h.message("not bytes", true);
      },
      "Invalid download frame.",
    ],
    [
      "an oversized text frame",
      (h: ReturnType<typeof nativeDownloadHarness>) => h.message("x".repeat(20_000)),
      "Invalid download response.",
    ],
    [
      "a negative file size",
      (h: ReturnType<typeof nativeDownloadHarness>) =>
        h.message({ type: "download.headers", status: 200, content_length: -1 }),
      "Invalid file size.",
    ],
    [
      "more bytes than declared",
      (h: ReturnType<typeof nativeDownloadHarness>) => {
        h.message({ type: "download.headers", status: 200, content_length: 1 });
        h.message(new Uint8Array([1, 2]).buffer, true);
      },
      "File size mismatch.",
    ],
    [
      "a failed request status",
      (h: ReturnType<typeof nativeDownloadHarness>) =>
        h.message({ type: "download.headers", status: 404 }),
      "Invalid or incomplete download response.",
    ],
    [
      "a host without Hub downloads",
      (h: ReturnType<typeof nativeDownloadHarness>) => h.close("unsupported"),
      "Update the host to download files through the online service.",
    ],
  ])("rejects %s", async (_label, act, message) => {
    const h = nativeDownloadHarness();
    const finished = start(h);
    const failed = expect(finished).rejects.toThrow(message);
    await h.flush();
    act(h);
    await failed;
    expect(h.session.send).not.toHaveBeenCalled();
  });

  it("accepts ArrayBuffer frames", async () => {
    const h = nativeDownloadHarness();
    const write = vi.fn();
    const finished = start(h, { write });
    await h.flush();
    h.message({ type: "download.headers", status: 200, content_length: 2 });
    h.message(new Uint8Array([7, 8]).buffer, true);
    h.message({ type: "download.end", bytes: 2 });
    h.close("done");
    await finished;
    expect(write).toHaveBeenCalledExactlyOnceWith(new Uint8Array([7, 8]));
  });

  it("times out a connection that never answers and a stream that stalls", async () => {
    vi.useFakeTimers();
    const silent = nativeDownloadHarness();
    const neverAnswered = expect(start(silent)).rejects.toThrow("Download connection timed out.");
    await vi.advanceTimersByTimeAsync(30_000); // virtual time
    await neverAnswered;

    const stalled = nativeDownloadHarness();
    const stalledDownload = expect(start(stalled)).rejects.toThrow("Download stalled.");
    await stalled.flush();
    stalled.message({ type: "download.headers", status: 200, content_length: null });
    await vi.advanceTimersByTimeAsync(30_000); // virtual time
    await stalledDownload;
    expect(stalled.session.end).toHaveBeenCalledWith("cancelled");
  });

  it("finishes a complete file when the host never confirms", async () => {
    vi.useFakeTimers();
    const h = nativeDownloadHarness();
    const finished = start(h);
    await h.flush();
    h.message({ type: "download.headers", status: 200, content_length: 0 });
    h.message({ type: "download.end", bytes: 0 });
    await vi.advanceTimersByTimeAsync(10_000); // virtual time
    await expect(finished).resolves.toBeUndefined();
    expect(h.session.end).toHaveBeenCalledWith("closed");
  });

  it("ends a session that opens after the download was cancelled", async () => {
    const h = nativeDownloadHarness();
    const opened = Promise.withResolvers<HubSession>();
    h.account.openHubDownload.mockReturnValueOnce(opened.promise);
    const finished = start(h);
    await h.flush();
    h.cancel();
    await expect(finished).rejects.toThrow("Download cancelled.");
    opened.resolve(h.session as unknown as HubSession);
    await vi.waitFor(() => expect(h.session.end).toHaveBeenCalledWith("cancelled"));
  });

  it("does not open a session when cancelled while the account loads", async () => {
    const h = nativeDownloadHarness();
    const account = Promise.withResolvers<typeof h.account>();
    const finished = streamNativeAccountDownload(
      { hostId: "host", center: "c", token: "once", write: vi.fn(), progress: vi.fn() },
      { ...h.deps, account: () => account.promise },
    );
    await h.flush();
    h.cancel();
    account.resolve(h.account);
    await expect(finished).rejects.toThrow("Download cancelled.");
    await h.flush();
    expect(h.account.openHubDownload).not.toHaveBeenCalled();
  });
});
