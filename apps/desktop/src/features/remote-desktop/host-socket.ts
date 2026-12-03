import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, unlink } from "node:fs/promises";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import path from "node:path";

export interface DesktopOffer {
  type: "offer";
  sessionId: string;
  offer: string;
  control: boolean;
  iceServers?: RTCIceServer[];
}

export interface HostHooks {
  config: (published: RTCIceServer[]) => { control: boolean; iceServers: RTCIceServer[] };
  offer: (offer: DesktopOffer, socket: Socket) => void;
}

// Stable across GUI restarts so a retained embedded daemon can reconnect.
// /tmp keeps the AF_UNIX path within the macOS limit even for long profile paths.
export function desktopSocketPath(daemonHome: string): string {
  const key = createHash("sha256").update(daemonHome).digest("hex").slice(0, 20);
  return path.join("/tmp", `ait-desktop-${process.getuid!()}-${key}`, "host.sock");
}

const MAX_REQUEST_BYTES = 160 * 1024;
export function validDescription(value: unknown): value is string {
  return (
    typeof value === "string" &&
    Buffer.byteLength(value) <= 128 * 1024 &&
    /^v=0(?:\r?\n|$)/.test(value) &&
    !value.includes("\0")
  );
}

function readHostRequest(socket: Socket, hooks: HostHooks): void {
  let bytes = 0;
  const chunks: Buffer[] = [];
  const timeout = setTimeout(() => socket.destroy(), 5_000);
  socket.on("error", () => socket.destroy());
  socket.once("close", () => clearTimeout(timeout));
  function receive(chunk: Buffer): void {
    bytes += chunk.length;
    if (bytes > MAX_REQUEST_BYTES) {
      socket.destroy();
      return;
    }
    chunks.push(chunk);
    const end = chunk.indexOf(10);
    if (end === -1) return;
    clearTimeout(timeout);
    socket.off("data", receive);
    socket.on("data", () => socket.destroy());
    try {
      if (end !== chunk.length - 1) throw new Error("Unexpected data after request");
      const request = JSON.parse(Buffer.concat(chunks, bytes).toString("utf8"));
      chunks.length = 0;
      if (request.iceServers !== undefined && !Array.isArray(request.iceServers)) {
        socket.destroy();
        return;
      }
      if (request.type === "config") {
        const config = hooks.config(request.iceServers ?? []);
        if (!socket.destroyed) socket.end(JSON.stringify({ type: "config", ...config }) + "\n");
      } else if (
        request.type === "offer" &&
        typeof request.control === "boolean" &&
        typeof request.sessionId === "string" &&
        /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(request.sessionId) &&
        validDescription(request.offer)
      ) {
        hooks.offer(request, socket);
      } else {
        socket.destroy();
      }
    } catch {
      socket.destroy();
    }
  }
  socket.on("data", receive);
}

function listen(server: Server, endpoint: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const failed = (error: Error) => reject(error);
    server.once("error", failed);
    server.listen(endpoint, () => {
      server.off("error", failed);
      resolve();
    });
  });
}

async function isStaleSocket(endpoint: string): Promise<boolean> {
  const info = await lstat(endpoint);
  if (!info.isSocket() || info.uid !== process.getuid!()) return false;
  return new Promise((resolve) => {
    const probe = createConnection(endpoint);
    probe.setTimeout(1_000, () => {
      probe.destroy();
      resolve(false);
    });
    probe.once("connect", () => {
      probe.destroy();
      resolve(false);
    });
    probe.once("error", (error: NodeJS.ErrnoException) => resolve(error.code === "ECONNREFUSED"));
  });
}

export async function listenDesktopHost(endpoint: string, hooks: HostHooks): Promise<Server> {
  const dir = path.dirname(endpoint);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const info = await lstat(dir);
  if (!info.isDirectory() || info.uid !== process.getuid!() || (info.mode & 0o077) !== 0) {
    throw new Error("Remote desktop requires a private local socket directory");
  }
  const server = createServer((socket) => readHostRequest(socket, hooks));
  try {
    await listen(server, endpoint);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE" || !(await isStaleSocket(endpoint)))
      throw error;
    await unlink(endpoint);
    await listen(server, endpoint);
  }
  try {
    await chmod(endpoint, 0o600);
  } catch (error) {
    server.close();
    throw error;
  }
  return server;
}
