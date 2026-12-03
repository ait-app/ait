import { createHmac, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, chmod, stat, rm } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { desktopSocketPath, listenDesktopHost, validDescription } from "./host-socket";
import { desktopIceServers } from "./ice";
import { screenArea } from "./input";

const dirs: string[] = [];
const cleanup: (() => void)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) close();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
async function endpoint() {
  const dir = await mkdtemp(path.join(tmpdir(), "ait-share-test-"));
  dirs.push(dir);
  return path.join(dir, "host.sock");
}
const config = () => ({ control: true, iceServers: [] });
const unixTest = it.skipIf(process.platform === "win32");

unixTest("uses a stable short private endpoint per daemon across app restarts", () => {
  const name = "a".repeat(256);
  expect(desktopSocketPath(name)).toBe(desktopSocketPath(name));
  expect(desktopSocketPath(name).length).toBeLessThan(100);
  expect(desktopSocketPath("b")).not.toBe(desktopSocketPath(name));
});
unixTest("gates host requests on a private directory", async () => {
  const file = await endpoint();
  await chmod(path.dirname(file), 0o755);
  await expect(listenDesktopHost(file, { config, offer: vi.fn() })).rejects.toThrow("private");
});
it("bounds SDP by byte length and leaves negotiation to Chromium", () => {
  expect(validDescription("v=0\r\na=ice-options:trickle\r\n")).toBe(true);
  expect(validDescription("garbage\nv=0\n")).toBe(false);
  expect(validDescription("v=0\n\0")).toBe(false);
  expect(validDescription("v=0\n" + "桌".repeat(44_000))).toBe(false);
});
unixTest("handles fragmented offers and rejects stacked requests on the same stream", async () => {
  const file = await endpoint();
  const offer = vi.fn((_req, sock) => sock.end("accepted\n"));
  const server = await listenDesktopHost(file, { config, offer });
  cleanup.push(() => server.close());
  expect((await stat(file)).mode & 0o777).toBe(0o600);
  const request = { type: "offer", sessionId: randomUUID(), offer: "v=0\r\n", control: false };
  const client = connect(file);
  const response = once(client, "data");
  const line = JSON.stringify(request);
  client.write(line.slice(0, 12));
  client.write(line.slice(12) + "\n");
  expect(String((await response)[0])).toBe("accepted\n");
  expect(offer.mock.calls[0][0]).toEqual(request);
  const stacked = connect(file);
  const closed = once(stacked, "close");
  stacked.write(line + "\n" + line + "\n");
  await closed;
  expect(offer).toHaveBeenCalledTimes(1);
  const probe = connect(file);
  const info = once(probe, "data");
  probe.write('{"type":"config"}\n');
  expect(JSON.parse(String((await info)[0]))).toEqual({
    type: "config",
    control: true,
    iceServers: [],
  });
});
unixTest("preserves an active socket when another desktop tries to claim it", async () => {
  const file = await endpoint();
  const server = await listenDesktopHost(file, { config, offer: vi.fn() });
  cleanup.push(() => server.close());
  await expect(listenDesktopHost(file, { config, offer: vi.fn() })).rejects.toMatchObject({
    code: "EADDRINUSE",
  });
});
it("uses the account center's temporary ICE credentials when no override is configured", () => {
  const servers = [{ urls: ["turn:relay.test"], username: "short-lived", credential: "fixture" }];

  expect(desktopIceServers({}, servers)).toEqual(servers);
  expect(desktopIceServers({ AIT_DESKTOP_STUN_URL: "stun:self.test" }, servers)).toEqual([
    { urls: ["stun:self.test"] },
  ]);
  expect(desktopIceServers({ AIT_DESKTOP_TURN_URLS: "turn:self.test" }, servers)).toEqual([]);
});
it("issues expiring TURN credentials for an explicitly configured self-hosted relay", () => {
  const servers = desktopIceServers({
    AIT_DESKTOP_STUN_URL: "stun:relay.test",
    AIT_DESKTOP_TURN_URLS: "turn:relay.test,turns:relay.test:443?transport=tcp",
    AIT_DESKTOP_TURN_SECRET: "test-fixture",
  });
  expect(servers[0].urls).toEqual(["stun:relay.test"]);
  const relay = servers[1];
  expect(Number(relay.username!.split(":")[0])).toBeGreaterThan(Date.now() / 1000);
  expect(relay.credential).toBe(
    createHmac("sha1", "test-fixture").update(relay.username!).digest("base64"),
  );
  expect(desktopIceServers({ AIT_DESKTOP_TURN_URLS: "turn:relay.test" })).toEqual([]);
});
it("uses the captured monitor's native origin on scaled X11 desktops", () => {
  const display = {
    bounds: { x: 10, y: 25, width: 512, height: 384 },
    nativeOrigin: { x: 20, y: 50 },
    scaleFactor: 2,
  };
  expect(screenArea(display, true)).toEqual({ x: 20, y: 50, width: 1024, height: 768 });
  expect(screenArea(display, false)).toEqual(display.bounds);
});
