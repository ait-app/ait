import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { HubCallError, type HubLink } from "@ait/client/internal/hub";
import { DesktopHubSessions } from "./hub.js";
import { readIceGrant, type DesktopHostReply } from "./signaling.js";

const id = "08ebd18c-c5ab-4e2b-b9b5-e91f56385f51";
const sdp = "v=0\r\n";
const offer = {
  nodeId: "666ce5a8-3078-4dad-8513-b8c681316aa2",
  sessionId: id,
  control: true,
  offer: sdp,
};
const grant = { iceServers: [], expiresAt: 0 };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function windowOwner() {
  return Object.assign(new EventEmitter(), {
    send: vi.fn(),
    mainFrame: {},
    isDestroyed: () => false,
  }) as unknown as Electron.WebContents;
}

function fixture() {
  const registration = deferred<unknown>();
  const sent = deferred<unknown>();
  const delivered = deferred<unknown>();
  const call = vi.fn((method: string, args: unknown): Promise<unknown> => {
    if (method === "desktop.register") return registration.promise;
    if (method === "desktop.offer") {
      sent.resolve(args);
      return delivered.promise;
    }
    return Promise.resolve({});
  });
  let online = true;
  let sync!: () => void;
  let receive!: (data: unknown) => void;
  const stop = vi.fn();
  const present = vi.fn((_offer: unknown, _reply: DesktopHostReply) => stop);
  const sessions = new DesktopHubSessions(
    {
      call: call as HubLink["call"],
      snapshot: () => ({
        state: online ? "online" : "reconnecting",
        methods: ["desktop.register"],
        linkId: "link",
        centerUrl: "https://center.test",
      }),
      onDesktopSignal: (listener) => {
        receive = listener;
        return () => {};
      },
      subscribe: (listener) => {
        sync = listener;
        return () => {};
      },
    },
    () => ({ offer: present }),
  );
  const owner = windowOwner();
  return {
    sessions,
    owner,
    call,
    sent,
    delivered,
    registration,
    present,
    stop,
    receive,
    refuse: () => registration.reject(new HubCallError("forbidden", "no")),
    notify: () => sync(),
    registered: () => registration.resolve({ nodeId: "self" }),
    offline: () => {
      online = false;
      sync();
    },
    connect: () => sessions.invoke(owner, "account_desktop_offer", offer),
  };
}

afterEach(() => vi.useRealTimers());

it("registers this access link, accepts early answers and binds the session to its window", async () => {
  const h = fixture();
  expect(h.call).toHaveBeenCalledWith("desktop.register", { enabled: true, canHost: true });
  h.registered();
  const connected = h.connect();
  expect(await h.sent.promise).toEqual(offer);
  h.receive({ type: "answer", sessionId: id, answer: sdp });
  await h.sessions.invoke(windowOwner(), "account_desktop_close", { sessionId: id });
  h.delivered.resolve({ sessionId: id });
  await expect(connected).resolves.toEqual({ sessionId: id, answer: sdp });
  expect(h.call).not.toHaveBeenCalledWith("desktop.close", expect.anything());
  h.owner.emit("did-start-navigation", {}, "about:blank", false, true);
  expect(h.call).toHaveBeenCalledWith("desktop.close", { sessionId: id, code: "closed" });
});

it("cancels while registration is pending without presenting a stale offer", async () => {
  const h = fixture();
  const pending = expect(h.connect()).rejects.toThrow("closed");
  await h.sessions.invoke(h.owner, "account_desktop_close", { sessionId: id });
  h.registered();
  await pending;
  expect(h.call).not.toHaveBeenCalledWith("desktop.offer", expect.anything());
});

it("revokes the receiving host on link loss and discards its late answer", async () => {
  const h = fixture();
  h.registered();
  await h.registration.promise;
  h.receive({ type: "offer", ...offer, ...grant });
  const reply = h.present.mock.calls[0][1];
  h.offline();
  expect(h.stop).toHaveBeenCalledOnce();
  await expect(reply.answer(sdp)).rejects.toThrow("desktop_unavailable");
  expect(h.call).not.toHaveBeenCalledWith("desktop.answer", expect.anything());
});

it("does not register again on the same link after a non-retryable refusal", async () => {
  const h = fixture();
  h.refuse();
  await Promise.resolve();
  await Promise.resolve();
  for (let i = 0; i < 3; i++) h.notify();
  expect(h.call.mock.calls.filter(([method]) => method === "desktop.register")).toHaveLength(1);
});

it("propagates refusal and cleans up an unanswered offer after the approval deadline", async () => {
  vi.useFakeTimers();
  const h = fixture();
  h.registered();
  const first = expect(h.connect()).rejects.toThrow("desktop_denied");
  await h.sent.promise;
  h.receive({ type: "close", sessionId: id, code: "desktop_denied" });
  await first;
  expect(h.owner.send).toHaveBeenCalledWith("paseo:event:desktop-session-ended", {
    sessionId: id,
    code: "desktop_denied",
  });
  const second = expect(h.connect()).rejects.toThrow("desktop_unavailable");
  await vi.advanceTimersByTimeAsync(75_000); // virtual time
  await second;
  expect(h.owner.listenerCount("destroyed")).toBe(0);
});

it("validates both endpoints' center-issued ICE configuration", () => {
  const server = {
    urls: ["turn:[::1]:3478?transport=udp"],
    username: "peer",
    credential: "temporary",
  };
  const expiresAt = Math.floor(Date.now() / 1000) + 60;
  expect(readIceGrant({ expiresAt, iceServers: [server] }).iceServers).toEqual([server]);
  expect(readIceGrant(grant)).toEqual(grant);
  for (const invalid of [
    { expiresAt: 0, iceServers: [server] },
    { expiresAt, iceServers: [{ urls: ["turn:relay.example"] }] },
    { expiresAt, iceServers: [{ urls: ["stun:user@host:1000"] }] },
    { expiresAt, iceServers: [{ urls: ["stun:[ffff::f::2]"] }] },
  ])
    expect(() => readIceGrant(invalid)).toThrow();
});
