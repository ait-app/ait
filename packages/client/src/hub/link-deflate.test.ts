import { deflateRawSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CENTER, HOST, hubFixture, type FakeHubSocket } from "../../test/hub.js";
import {
  HUB_BULK_FEATURES,
  HUB_CENTER_FEATURES,
  HUB_DEFLATE,
  HUB_FEATURES,
  HUB_MAX_PAYLOAD,
} from "./frame.js";
import type { HubTicket } from "./link.js";
import type { HubSession } from "./session.js";

const Native = globalThis.DecompressionStream;
const W = 1024 * 1024;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** The joint contract's shared vector (§7). */
const VECTOR_TEXT = `{"type":"response","request_id":"vector","result":{"text":"${"ait hub deflate ".repeat(100)}"}}`;
const VECTOR = Uint8Array.from(
  atob(
    "7cjBDYAgEETRVsicrYBmDMoaSYgguxgNoXeJFVjAnmbeb5AnEywKcU4HE6Zxz0osc/CjX7RKKl/lGgW2QegeCxfE7HUxnrbohIxarVar1X+M3l8=",
  ),
  (c) => c.charCodeAt(0),
);

/** Tickets of a center whose `hub_features` list `features`. */
function tickets(features: readonly string[] = [...HUB_CENTER_FEATURES, HUB_DEFLATE]) {
  let issued = 0;
  return vi.fn(
    async (): Promise<HubTicket> => ({
      centerUrl: CENTER,
      ticket: (++issued).toString(16).padStart(64, "0"),
      features,
    }),
  );
}

/** The hello and open this client sent before `deflate`, byte for byte. */
const PLAIN_HELLO = `{"t":"hello","v":1,"resume":null,"f":["lease","hosts","state","credit","download"]}`;
function plainOpen(session: HubSession): string {
  return `{"t":"open","s":"${session.id}","to":{"node":"${HOST.node_id}"},"w":${W},"seq":1}`;
}

function deflate(data: string | Uint8Array): Uint8Array {
  return new Uint8Array(deflateRawSync(data));
}

/**
 * The runtime's `DecompressionStream`, whose output waits while `hold()` is in force. Lets a test
 * see the link while a payload is still inflating; `settled()` waits until every stream read
 * so far has finished.
 */
class HeldDecompressionStream {
  private static gate: Promise<void> = Promise.resolve();
  static release: () => void = () => undefined;
  private static readonly reads: Promise<unknown>[] = [];
  readonly writable: WritableStream<BufferSource>;
  readonly readable: ReadableStream<Uint8Array>;

  static hold(): void {
    HeldDecompressionStream.gate = new Promise((resolve) => {
      HeldDecompressionStream.release = resolve;
    });
  }

  static async settled(): Promise<void> {
    let count = -1;
    while (count !== HeldDecompressionStream.reads.length) {
      count = HeldDecompressionStream.reads.length;
      await Promise.all(HeldDecompressionStream.reads);
    }
  }

  constructor(format: CompressionFormat) {
    const inner = new Native(format);
    const gate = HeldDecompressionStream.gate;
    const reader = inner.readable.getReader();
    this.writable = inner.writable;
    // No high-water mark: it reads only when the code under test reads.
    this.readable = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          await gate;
          const read = reader.read();
          HeldDecompressionStream.reads.push(read.catch(() => undefined));
          const { done, value } = await read;
          if (done) controller.close();
          else controller.enqueue(value);
        },
        cancel: (reason) => reader.cancel(reason),
      },
      { highWaterMark: 0 },
    );
  }
}

/** What the sessions of a test reported, in order; `until(n)` resolves once there are `n`. */
function recorder() {
  const log: string[] = [];
  let waiting: { count: number; resolve: () => void } | null = null;
  const push = (entry: string) => {
    log.push(entry);
    if (waiting && log.length >= waiting.count) {
      waiting.resolve();
      waiting = null;
    }
  };
  return {
    log,
    watch(name: string, session: HubSession) {
      session.onMessage((data, binary) =>
        push(`${name}:${binary ? `bin(${Array.from(data as Uint8Array).join(",")})` : data}`),
      );
      session.onError((error) => push(`${name}:error(${(error as Error).message})`));
      session.onClose(() => push(`${name}:close`));
    },
    until(count: number): Promise<void> {
      if (log.length >= count) return Promise.resolve();
      return new Promise((resolve) => {
        waiting = { count, resolve };
      });
    },
  };
}

/** An online link; `accept()` opens a session and accepts it with the next sequence number. */
async function deflateFixture() {
  const h = hubFixture({ ticket: tickets() });
  h.link.start();
  await h.flush();
  const socket = h.socket();
  socket.open();
  socket.welcome();
  socket.hosts(1, [HOST]);
  let seq = 1;
  const record = recorder();
  return {
    ...h,
    socket,
    record,
    next: () => ++seq,
    async accept(
      name: string,
      options: { share?: string; kind?: "rpc" | "download"; window?: boolean } = {},
    ) {
      const session = h.link.openSession(HOST.node_id, options);
      record.watch(name, session);
      await h.flush();
      session.send('{"type":"hello"}');
      socket.receive({
        t: "accept",
        seq: ++seq,
        s: session.id,
        ...(options.window === false ? {} : { w: W }),
      });
      return session;
    },
  };
}

function rawHeader(frame: Uint8Array): string {
  const length = (frame[0] << 8) | frame[1];
  return new TextDecoder().decode(frame.subarray(2, 2 + length));
}

/** Record the exact bytes `socket` sends from now on. */
function captureRaw(socket: FakeHubSocket): Uint8Array[] {
  const raw: Uint8Array[] = [];
  const send = socket.send.bind(socket);
  socket.send = (data) => {
    raw.push(new Uint8Array(data as Uint8Array));
    send(data);
  };
  return raw;
}

describe("hub deflate negotiation", () => {
  it("announces deflate when the center lists it and offers za for rpc sessions it echoes", async () => {
    const f = await deflateFixture();
    expect(f.socket.frames("hello")[0].f).toEqual([...HUB_FEATURES, HUB_DEFLATE]);
    const rpc = f.link.openSession(HOST.node_id);
    const guest = f.link.openSession("guest-node", { share: "share-1" });
    const download = f.link.openDownload(HOST.node_id, "token");
    await f.flush();
    rpc.send("hello");
    guest.send("hello");
    expect(f.socket.frames("open")).toEqual([
      { t: "open", seq: 1, s: download.id, to: { node: HOST.node_id }, k: "download", w: W },
      { t: "open", seq: 2, s: rpc.id, to: { node: HOST.node_id }, w: W, za: true },
      {
        t: "open",
        seq: 3,
        s: guest.id,
        to: { node: "guest-node" },
        share: "share-1",
        w: W,
        za: true,
      },
    ]);
    // The peer's za is recorded, and this side still sends uncompressed messages.
    f.socket.receive({ t: "accept", seq: 2, s: rpc.id, w: W, za: true });
    expect(rpc.peerInflates).toBe(true);
    rpc.send("x".repeat(4096));
    expect(f.socket.frames("msg")).toEqual([{ t: "msg", seq: 4, s: rpc.id, pt: "text" }]);
    expect(f.socket.sent.at(-1)!.payload.byteLength).toBe(4096);
    f.link.stop();
  });

  it("keeps bulk links to credit and download", async () => {
    const h = hubFixture({ ticket: tickets() });
    const bulk = h.link.bulkLink(tickets());
    bulk.start();
    await h.flush();
    h.socket().open();
    expect(h.socket().frames("hello")[0].f).toEqual(HUB_BULK_FEATURES);
    bulk.stop();
  });

  it("sends the same bytes as before when the center does not list deflate", async () => {
    const h = hubFixture({ ticket: tickets([...HUB_CENTER_FEATURES]) });
    h.link.start();
    await h.flush();
    const socket = h.socket();
    const raw = captureRaw(socket);
    socket.open();
    expect(rawHeader(raw[0])).toBe(PLAIN_HELLO);
    // A welcome naming it anyway does not enable what the hello did not announce.
    socket.welcome({ f: [...HUB_FEATURES, HUB_DEFLATE] });
    socket.hosts(1, [HOST]);
    const session = h.link.openSession(HOST.node_id);
    await h.flush();
    session.send("hello");
    expect(rawHeader(raw.at(-1)!)).toBe(plainOpen(session));
    h.link.stop();
  });

  it("sends the same sessions as before when the center does not echo deflate", async () => {
    const h = hubFixture({ ticket: tickets() });
    h.link.start();
    await h.flush();
    const socket = h.socket();
    const raw = captureRaw(socket);
    socket.open();
    expect(socket.frames("hello")[0].f).toEqual([...HUB_FEATURES, HUB_DEFLATE]);
    // Optional: a center that leaves it out of welcome.f still gets a working link.
    socket.welcome({ f: [...HUB_FEATURES] });
    socket.hosts(1, [HOST]);
    expect(h.link.ready).toBe(true);
    const session = h.link.openSession(HOST.node_id);
    const events = recorder();
    events.watch("a", session);
    await h.flush();
    session.send("hello");
    expect(rawHeader(raw.at(-1)!)).toBe(plainOpen(session));
    // Without negotiation a compressed message is invalid and ends the session.
    socket.receive({ t: "accept", seq: 2, s: session.id, w: W });
    socket.receive({ t: "msg", seq: 3, s: session.id, pt: "text", z: true }, VECTOR);
    await events.until(2);
    expect(events.log).toEqual(["a:error(Compressed hub message without za.)", "a:close"]);
    expect(socket.frames("close")).toEqual([{ t: "close", seq: 2, s: session.id, code: "failed" }]);
    h.link.stop();
  });

  it("announces nothing new on a runtime without DecompressionStream", async () => {
    vi.stubGlobal("DecompressionStream", undefined);
    const h = hubFixture({ ticket: tickets() });
    h.link.start();
    await h.flush();
    const socket = h.socket();
    const raw = captureRaw(socket);
    socket.open();
    expect(rawHeader(raw[0])).toBe(PLAIN_HELLO);
    socket.welcome({ f: [...HUB_FEATURES, HUB_DEFLATE] });
    socket.hosts(1, [HOST]);
    const session = h.link.openSession(HOST.node_id);
    await h.flush();
    session.send("hello");
    expect(rawHeader(raw.at(-1)!)).toBe(plainOpen(session));
    h.link.stop();
  });

  it("offers za on a link to another DP once that link is welcomed", async () => {
    const h = hubFixture({ ticket: tickets([...HUB_CENTER_FEATURES, "redirect", HUB_DEFLATE]) });
    h.link.start();
    await h.flush();
    const home = h.socket();
    home.open();
    expect(home.frames("hello")[0].f).toEqual([...HUB_FEATURES, "redirect", HUB_DEFLATE]);
    home.welcome();
    const jp = { center: "https://hub.jp.test/api", hub_url: "wss://hub.jp.test/api/v1/hub" };
    home.hosts(1, [HOST, { ...HOST, host_id: "jp-host", node_id: "jp-node", dp: "jp", ...jp }]);
    // The open waits for the other DP's first welcome, which decides whether it carries za.
    const session = h.link.openSession("jp-node");
    session.send("hello");
    await h.flush();
    const remote = h.socket();
    expect(remote.url).toBe(jp.hub_url);
    remote.open();
    expect(remote.frames("hello")[0].f).toEqual([...HUB_FEATURES, "redirect", HUB_DEFLATE]);
    remote.welcome({ link: "jp-link" });
    expect(remote.frames("open")).toEqual([
      { t: "open", seq: 1, s: session.id, to: { node: "jp-node" }, w: W, za: true },
    ]);
    const messages: unknown[] = [];
    const delivered = new Promise<void>((resolve) =>
      session.onMessage((data) => {
        messages.push(data);
        resolve();
      }),
    );
    remote.receive({ t: "accept", seq: 1, s: session.id, w: W, z: true }, VECTOR);
    await delivered;
    expect(messages).toEqual([VECTOR_TEXT]);
    h.link.stop();
  });
});

describe("hub deflate inflation", () => {
  it("delivers compressed accepts and messages inflated, including the shared vector", async () => {
    const f = await deflateFixture();
    const session = f.link.openSession(HOST.node_id);
    f.record.watch("a", session);
    await f.flush();
    session.send("hello");
    const info = JSON.stringify({ type: "server_info", padding: "p".repeat(2048) });
    f.socket.receive({ t: "accept", seq: 2, s: session.id, w: W, z: true }, deflate(info));
    f.socket.receive({ t: "msg", seq: 3, s: session.id, pt: "text", z: true }, VECTOR);
    const binary = new Uint8Array(3000).map((_, i) => i % 7);
    f.socket.receive({ t: "msg", seq: 4, s: session.id, pt: "binary", z: true }, deflate(binary));
    await f.record.until(3);
    expect(f.record.log).toEqual([
      `a:${info}`,
      `a:${VECTOR_TEXT}`,
      `a:bin(${Array.from(binary).join(",")})`,
    ]);
    f.link.stop();
  });

  it("delivers in arrival order across compressed and plain frames and sessions", async () => {
    vi.stubGlobal("DecompressionStream", HeldDecompressionStream);
    const f = await deflateFixture();
    const a = await f.accept("a");
    const b = await f.accept("b");
    HeldDecompressionStream.hold();
    f.socket.receive({ t: "msg", seq: f.next(), s: a.id, pt: "text", z: true }, deflate("a1"));
    f.socket.receive({ t: "msg", seq: f.next(), s: a.id, pt: "text" }, "a2");
    f.socket.receive({ t: "msg", seq: f.next(), s: b.id, pt: "text" }, "b1");
    f.socket.receive({ t: "msg", seq: f.next(), s: b.id, pt: "binary", z: true }, deflate("b2"));
    f.socket.receive({ t: "close", seq: f.next(), s: a.id, code: "peer_gone" });
    f.socket.receive({ t: "msg", seq: f.next(), s: b.id, pt: "text" }, "b3");
    await f.flush();
    // Nothing overtakes the payload that is still inflating, not even the close.
    expect(f.record.log).toEqual([]);
    expect(a.closed).toBe(false);
    HeldDecompressionStream.release();
    await f.record.until(7);
    expect(f.record.log).toEqual([
      "a:a1",
      "a:a2",
      "b:b1",
      "b:bin(98,50)",
      "a:error(Hub session closed (peer_gone).)",
      "a:close",
      "b:b3",
    ]);
    // Plain frames are synchronous again once nothing is pending.
    f.socket.receive({ t: "msg", seq: f.next(), s: b.id, pt: "text" }, "b4");
    expect(f.record.log.at(-1)).toBe("b:b4");
    f.link.stop();
  });

  it("grants credit for the compressed bytes received", async () => {
    const f = await deflateFixture();
    const session = await f.accept("a");
    const payload = deflate("y".repeat(50_000));
    f.socket.receive({ t: "msg", seq: f.next(), s: session.id, pt: "text", z: true }, payload);
    await f.record.until(1);
    expect(f.socket.frames("credit")).toEqual([
      { t: "credit", s: session.id, c: payload.byteLength },
    ]);
    f.link.stop();
  });

  it("ends only the session of an invalid compressed message", async () => {
    const f = await deflateFixture();
    const other = await f.accept("other");
    const cases: [string, Uint8Array][] = [
      ["corrupt", new Uint8Array([0xff, 0xfe, 0xfd])],
      ["trailing", Uint8Array.from([...VECTOR, 0])],
      ["oversize", deflate(new Uint8Array(HUB_MAX_PAYLOAD + 1))],
    ];
    let expected = 0;
    for (const [name, payload] of cases) {
      const session = await f.accept(name);
      f.socket.receive({ t: "msg", seq: f.next(), s: session.id, pt: "text", z: true }, payload);
      f.socket.receive({ t: "msg", seq: f.next(), s: other.id, pt: "text" }, `after-${name}`);
      expected += 3;
      await f.record.until(expected);
      expect(f.record.log.slice(-3)).toEqual([
        expect.stringMatching(new RegExp(`^${name}:error\\(`)),
        `${name}:close`,
        `other:after-${name}`,
      ]);
      expect(f.socket.frames("close").at(-1)).toMatchObject({ s: session.id, code: "failed" });
    }
    // A download session never offers za, so a compressed message on it is invalid too.
    const download = await f.accept("download", { kind: "download" });
    f.socket.receive({ t: "msg", seq: f.next(), s: download.id, pt: "binary", z: true }, VECTOR);
    await f.record.until(expected + 2);
    expect(f.record.log.slice(-2)).toEqual([
      "download:error(Compressed hub message without za.)",
      "download:close",
    ]);
    expect(f.link.state).toBe("online");
    expect(other.closed).toBe(false);
    f.link.stop();
  });
});

describe("hub deflate lifecycle", () => {
  it("drops a payload still inflating for a session that has closed", async () => {
    vi.stubGlobal("DecompressionStream", HeldDecompressionStream);
    const f = await deflateFixture();
    const a = await f.accept("a");
    const b = await f.accept("b");
    HeldDecompressionStream.hold();
    f.socket.receive({ t: "msg", seq: f.next(), s: a.id, pt: "text", z: true }, deflate("late"));
    f.socket.receive({ t: "msg", seq: f.next(), s: b.id, pt: "text" }, "b1");
    a.close();
    HeldDecompressionStream.release();
    await f.record.until(1);
    expect(f.record.log).toEqual(["b:b1"]);
    f.link.stop();
  });

  it("keeps inflating across a resume of the link", async () => {
    vi.stubGlobal("DecompressionStream", HeldDecompressionStream);
    const f = await deflateFixture();
    const a = await f.accept("a");
    HeldDecompressionStream.hold();
    f.socket.receive({ t: "msg", seq: f.next(), s: a.id, pt: "text", z: true }, deflate("kept"));
    f.socket.drop();
    await f.flush();
    const resumed = f.sockets.at(-1)!;
    expect(resumed).not.toBe(f.socket);
    resumed.open();
    resumed.welcome({ resumed: true, resume_token: undefined, recv: 1 });
    HeldDecompressionStream.release();
    await f.record.until(1);
    expect(f.record.log).toEqual(["a:kept"]);
    f.link.stop();
  });

  it("keeps a new link's frames in order while the old link's payload still inflates", async () => {
    vi.stubGlobal("DecompressionStream", HeldDecompressionStream);
    const f = await deflateFixture();
    const old = await f.accept("old");
    HeldDecompressionStream.hold();
    f.socket.receive({ t: "msg", seq: f.next(), s: old.id, pt: "text", z: true }, deflate("old"));
    // The center forgot the link: a new one replaces it while that payload still inflates.
    f.socket.receive({ t: "error", code: "resume_expired" });
    await f.flush();
    const fresh = f.sockets.at(-1)!;
    expect(fresh).not.toBe(f.socket);
    fresh.open();
    fresh.welcome({ link: "link-2" });
    fresh.hosts(1, [HOST]);
    const session = f.link.openSession(HOST.node_id);
    f.record.watch("new", session);
    await f.flush();
    session.send("hello");
    fresh.receive({ t: "accept", seq: 2, s: session.id, w: W });
    fresh.receive({ t: "msg", seq: 3, s: session.id, pt: "text", z: true }, deflate("n1"));
    fresh.receive({ t: "msg", seq: 4, s: session.id, pt: "text" }, "n2");
    HeldDecompressionStream.release();
    await f.record.until(4);
    expect(f.record.log).toEqual([
      "old:error(Hub link reset (resume_expired).)",
      "old:close",
      "new:n1",
      "new:n2",
    ]);
    f.link.stop();
  });

  it("discards payloads still inflating when the link stops", async () => {
    vi.stubGlobal("DecompressionStream", HeldDecompressionStream);
    const f = await deflateFixture();
    const a = await f.accept("a");
    // Warm up this runtime's trailing-bytes probe, so only the held stream is left to finish.
    f.socket.receive({ t: "msg", seq: f.next(), s: a.id, pt: "text", z: true }, deflate("first"));
    await f.record.until(1);
    HeldDecompressionStream.hold();
    f.socket.receive({ t: "msg", seq: f.next(), s: a.id, pt: "text", z: true }, deflate("lost"));
    f.socket.receive({ t: "msg", seq: f.next(), s: a.id, pt: "text", z: true }, VECTOR.slice(1));
    f.socket.hosts(f.next(), [HOST]);
    f.link.stop();
    const stopped = ["a:first", "a:error(Hub link reset (stopped).)", "a:close"];
    expect(f.record.log).toEqual(stopped);
    HeldDecompressionStream.release();
    await HeldDecompressionStream.settled();
    await f.flush();
    expect(f.record.log).toEqual(stopped);
    // Frames held behind them belonged to the stopped link and are never applied.
    expect(f.link.hosts).toBeNull();
  });
});
