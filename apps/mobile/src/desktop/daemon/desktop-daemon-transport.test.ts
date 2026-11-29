import { describe, expect, it, vi } from "vitest";
import {
  buildDesktopDaemonTransportUrl,
  createDesktopDaemonTransportFactory,
} from "./desktop-daemon-transport";
import { createFakeLocalDaemonTransportRpc } from "./test-local-daemon-transport-rpc";

const LOCAL_URL = "ait+desktop://socket?path=%2Ftmp%2Fait.sock";

vi.mock("@/desktop/host", () => ({ isElectronRuntime: () => true }));
vi.mock("./local-daemon-transport-rpc", () => ({ defaultLocalDaemonTransportRpc: {} }));

describe("desktop-daemon-transport", () => {
  it("passes a Rust Bearer token separately from the endpoint", async () => {
    const rpc = createFakeLocalDaemonTransportRpc();
    const factory = createDesktopDaemonTransportFactory(rpc)!;
    const transport = factory({
      url: "ws://127.0.0.1:7316/v1/ws",
      headers: { Authorization: "Bearer private-token" },
    });
    rpc.resolveListen(vi.fn());
    await Promise.resolve();
    expect(rpc.openCalls[0]).toMatchObject({
      target: { transportType: "rustTcp", url: "ws://127.0.0.1:7316/v1/ws" },
      bearerToken: "private-token",
    });
    expect(rpc.openCalls[0].target.url).not.toContain("private-token");
    transport.close();
  });
  it("uses the main-process event as readiness when it races registration", async () => {
    const rpc = createFakeLocalDaemonTransportRpc();
    const cleanup = vi.fn();
    const transportFactory = createDesktopDaemonTransportFactory(rpc);
    expect(transportFactory).not.toBeNull();

    const transport = transportFactory!({ url: LOCAL_URL });

    const onOpen = vi.fn();
    transport.onOpen(onOpen);

    rpc.resolveListen(cleanup);
    await Promise.resolve();

    const sessionId = rpc.openCalls[0]?.sessionId ?? "";
    expect(sessionId).not.toBe("");
    rpc.emitEvent({ sessionId, kind: "open" });
    expect(onOpen).toHaveBeenCalledTimes(1);

    rpc.resolveRegistration();
    await Promise.resolve();

    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("does not start a session when listener setup finishes after close", async () => {
    const rpc = createFakeLocalDaemonTransportRpc();
    const cleanup = vi.fn();

    const transportFactory = createDesktopDaemonTransportFactory(rpc);
    expect(transportFactory).not.toBeNull();

    const transport = transportFactory!({ url: LOCAL_URL });

    transport.close();

    rpc.resolveListen(cleanup);
    await Promise.resolve();
    await Promise.resolve();

    expect(rpc.openCalls).toHaveLength(0);
    expect(rpc.closedSessions).toHaveLength(1);
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it("cancels a registered session while readiness is pending", async () => {
    const rpc = createFakeLocalDaemonTransportRpc();
    const transportFactory = createDesktopDaemonTransportFactory(rpc);
    expect(transportFactory).not.toBeNull();

    const transport = transportFactory!({ url: LOCAL_URL });
    rpc.resolveListen(vi.fn());
    await Promise.resolve();

    const sessionId = rpc.openCalls[0]?.sessionId ?? "";
    expect(sessionId).not.toBe("");

    transport.close();

    expect(rpc.closedSessions).toEqual([sessionId]);
  });

  it("passes Remote SSH parameters to the desktop transport bridge", async () => {
    const rpc = createFakeLocalDaemonTransportRpc();
    const transportFactory = createDesktopDaemonTransportFactory(rpc);
    expect(transportFactory).not.toBeNull();

    const url = buildDesktopDaemonTransportUrl({
      transportType: "ssh",
      host: "deploy@example.com",
      sshPort: 2222,
      daemonPort: 7777,
    });
    const transport = transportFactory!({ url, headers: { Authorization: "Bearer secret-token" } });
    rpc.resolveListen(vi.fn());
    await Promise.resolve();

    expect(rpc.openCalls).toHaveLength(1);
    expect(rpc.openCalls[0].bearerToken).toBe("secret-token");
    expect(url).not.toContain("secret-token");
    transport.close();
    expect(rpc.openCalls[0]?.target).toEqual({
      transportType: "ssh",
      host: "deploy@example.com",
      sshPort: 2222,
      daemonPort: 7777,
    });
  });

  it.each([0, 65536])("rejects an out-of-range Remote SSH port (%s)", (sshPort) => {
    const transportFactory = createDesktopDaemonTransportFactory(
      createFakeLocalDaemonTransportRpc(),
    );
    expect(transportFactory).not.toBeNull();

    const url = buildDesktopDaemonTransportUrl({
      transportType: "ssh",
      host: "deploy@example.com",
      sshPort,
    });

    expect(() => transportFactory!({ url })).toThrow("Invalid SSH transport target");
  });

  async function openTransport() {
    const rpc = createFakeLocalDaemonTransportRpc();
    const cleanup = vi.fn();
    const transport = createDesktopDaemonTransportFactory(rpc)!({ url: LOCAL_URL });
    rpc.resolveListen(cleanup);
    await Promise.resolve();
    const sessionId = rpc.openCalls[0]?.sessionId ?? "";
    return { rpc, cleanup, transport, sessionId };
  }

  it("drops frames until the session is open, then sends text and base64 binary", async () => {
    const { rpc, transport, sessionId } = await openTransport();

    transport.send("too early");
    expect(rpc.recordedSends).toEqual([]);

    rpc.emitEvent({ sessionId, kind: "open" });
    transport.send("hello");
    transport.send(new Uint8Array([1, 2, 3]));
    transport.send(new Uint8Array([255, 0]).buffer);

    expect(rpc.recordedSends).toEqual([
      { sessionId, text: "hello" },
      { sessionId, binaryBase64: "AQID" },
      { sessionId, binaryBase64: "/wA=" },
    ]);
  });

  it("delivers text and decoded binary messages for its own session only", async () => {
    const { rpc, transport, sessionId } = await openTransport();
    const messages: Array<[unknown, boolean]> = [];
    const stopListening = transport.onMessage((data, isBinary) => messages.push([data, isBinary]));

    rpc.emitEvent({ sessionId: "another-session", kind: "message", text: "not mine" });
    rpc.emitEvent({ sessionId, kind: "message", text: "hi" });
    rpc.emitEvent({ sessionId, kind: "message", binaryBase64: "AQID" });
    rpc.emitEvent({ sessionId, kind: "message" });
    stopListening();
    rpc.emitEvent({ sessionId, kind: "message", text: "after unsubscribe" });

    expect(messages).toEqual([
      ["hi", false],
      [new Uint8Array([1, 2, 3]), true],
    ]);
  });

  it("reports close and error events from the main process", async () => {
    const { rpc, transport, sessionId } = await openTransport();
    const onClose = vi.fn();
    const onError = vi.fn();
    transport.onClose(onClose);
    const stopErrors = transport.onError(onError);

    rpc.emitEvent({ sessionId, kind: "close", code: 1006, reason: "gone" });
    rpc.emitEvent({ sessionId, kind: "error", error: "socket hung up" });
    rpc.emitEvent({ sessionId, kind: "error" });

    expect(onClose).toHaveBeenCalledWith({ sessionId, kind: "close", code: 1006, reason: "gone" });
    expect(onError.mock.calls).toEqual([["socket hung up"], ["Local daemon transport error"]]);

    stopErrors();
    rpc.emitEvent({ sessionId, kind: "error", error: "ignored" });
    expect(onError).toHaveBeenCalledTimes(2);
  });

  it("surfaces a session that could not be opened and stops listening on close", async () => {
    const { rpc, cleanup, transport, sessionId } = await openTransport();
    const onError = vi.fn();
    transport.onError(onError);
    const failure = new Error("connection refused");

    rpc.rejectOpen(failure);
    await Promise.resolve();
    await Promise.resolve();
    expect(onError).toHaveBeenCalledWith(failure);

    transport.close();
    transport.close();
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(rpc.closedSessions).toEqual([sessionId]);

    rpc.emitEvent({ sessionId, kind: "error", error: "after close" });
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("builds local transport URLs and passes Rust endpoints through unchanged", () => {
    expect(
      buildDesktopDaemonTransportUrl({ transportType: "socket", transportPath: "/tmp/ait.sock" }),
    ).toBe(LOCAL_URL);
    expect(
      buildDesktopDaemonTransportUrl({ transportType: "pipe", transportPath: "\\\\.\\pipe\\ait" }),
    ).toBe("ait+desktop://pipe?path=%5C%5C.%5Cpipe%5Cait");
    expect(
      buildDesktopDaemonTransportUrl({ transportType: "rustTcp", url: "ws://127.0.0.1:1/v1/ws" }),
    ).toBe("ws://127.0.0.1:1/v1/ws");
    expect(buildDesktopDaemonTransportUrl({ transportType: "ssh", host: "example.com" })).toBe(
      "ait+desktop://ssh?host=example.com",
    );
  });

  it("rejects URLs that do not name a desktop transport", () => {
    const factory = createDesktopDaemonTransportFactory(createFakeLocalDaemonTransportRpc())!;

    expect(() => factory({ url: "https://example.com/" })).toThrow(
      "Unsupported desktop transport URL: https://example.com/",
    );
    expect(() => factory({ url: "ait+desktop://socket" })).toThrow(
      "Invalid desktop transport target: ait+desktop://socket",
    );
    expect(() => factory({ url: "ait+desktop://carrier-pigeon?path=%2Ftmp" })).toThrow(
      "Invalid desktop transport target",
    );
  });
});
