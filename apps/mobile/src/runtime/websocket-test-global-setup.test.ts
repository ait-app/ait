import { request, type IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import setup from "./websocket-test-global-setup";

interface Upgrade {
  response: IncomingMessage;
  socket: Duplex;
}

const teardowns: Array<() => Promise<void>> = [];

async function startServer(): Promise<{ url: URL; teardown: () => Promise<void> }> {
  const provided = new Map<string, string>();
  const teardown = await setup({ provide: (key, value) => provided.set(key, value) });
  teardowns.push(teardown);
  const relayUrl = provided.get("passwordlessRelayUrl");
  if (!relayUrl) throw new Error("the setup provided no relay URL");
  return { url: new URL(relayUrl), teardown };
}

/** Performs the client half of a WebSocket handshake and settles on the server's answer. */
function handshake(url: URL, options: { path?: string; key?: string | null } = {}) {
  return new Promise<Upgrade | "refused">((resolve) => {
    const key = options.key === undefined ? "dGhlIHNhbXBsZSBub25jZQ==" : options.key;
    const upgrade = request({
      host: url.hostname,
      port: url.port,
      path: options.path ?? url.pathname,
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Protocol": "paseo-relay",
        ...(key === null ? {} : { "Sec-WebSocket-Key": key }),
      },
    });
    upgrade.on("upgrade", (response, socket) => resolve({ response, socket }));
    upgrade.on("error", () => resolve("refused"));
    upgrade.end();
  });
}

function closed(socket: Duplex): Promise<void> {
  return new Promise((resolve) => {
    if (socket.destroyed) resolve();
    else socket.once("close", () => resolve());
  });
}

describe("browser WebSocket regression server", () => {
  afterEach(async () => {
    await Promise.all(teardowns.splice(0).map((teardown) => teardown()));
  });

  it("provides a loopback relay URL to the browser project", async () => {
    const { url } = await startServer();

    expect(url.protocol).toBe("ws:");
    expect(url.hostname).toBe("127.0.0.1");
    expect(Number(url.port)).toBeGreaterThan(0);
    expect(url.pathname).toBe("/relay");
  });

  it("accepts a WebSocket handshake without selecting a subprotocol", async () => {
    const { url } = await startServer();

    const result = await handshake(url);

    if (result === "refused") throw new Error("the handshake was refused");
    expect(result.response.statusCode).toBe(101);
    expect(result.response.headers.upgrade).toBe("websocket");
    // RFC 6455 section 1.3: the accept value for the sample nonce.
    expect(result.response.headers["sec-websocket-accept"]).toBe("s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
    // The regression this server exists for: a relay that offers no subprotocol.
    expect(result.response.headers["sec-websocket-protocol"]).toBeUndefined();
    result.socket.destroy();
  });

  it("refuses upgrades for other paths and handshakes without a key", async () => {
    const { url } = await startServer();

    expect(await handshake(url, { path: "/other" })).toBe("refused");
    expect(await handshake(url, { key: null })).toBe("refused");
  });

  it("disconnects connected clients and stops listening on teardown", async () => {
    const { url, teardown } = await startServer();
    const first = await handshake(url);
    const second = await handshake(url);
    if (first === "refused" || second === "refused") throw new Error("the handshake was refused");

    teardowns.length = 0;
    await teardown();

    await Promise.all([closed(first.socket), closed(second.socket)]);
    expect(await handshake(url)).toBe("refused");
  });

  it("forgets clients that disconnect on their own before teardown", async () => {
    const { url, teardown } = await startServer();
    const client = await handshake(url);
    if (client === "refused") throw new Error("the handshake was refused");

    client.socket.destroy();
    await closed(client.socket);
    teardowns.length = 0;

    await expect(teardown()).resolves.toBeUndefined();
  });
});
