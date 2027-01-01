import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, networkInterfaces, uptime } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import { RustDaemonManager, resolveDesktopDaemonHome, rotateDaemonLog } from "./rust-daemon";

const managers: RustDaemonManager[] = [];
const homes: string[] = [];
function create(
  binary: string,
  home = mkdtempSync(path.join(tmpdir(), "ait-desktop-test-")),
  options: { getListen?: () => Promise<string>; listen?: string } = {},
) {
  homes.push(home);
  const manager = new RustDaemonManager({
    binary,
    home,
    timeoutMs: 15000,
    ...options,
  });
  managers.push(manager);
  return manager;
}
afterEach(async () => {
  for (const manager of managers.splice(0)) await manager.stop();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

it("reports spawn failure and allows stop after a failed start", async () => {
  const manager = create("/missing/ait-server");
  await expect(manager.start()).rejects.toThrow();
  expect(manager.status()).toMatchObject({ status: "errored", ownedByDesktop: false });
  await expect(manager.stop()).resolves.toMatchObject({ status: "stopped" });
});

it("rotates an oversized daemon log and leaves small logs in place", () => {
  const home = mkdtempSync(path.join(tmpdir(), "ait-desktop-log-"));
  homes.push(home);
  const logPath = path.join(home, "daemon.log");
  writeFileSync(logPath, "small");
  rotateDaemonLog(logPath, 16);
  expect(readFileSync(logPath, "utf8")).toBe("small");

  writeFileSync(logPath, "x".repeat(32));
  rotateDaemonLog(logPath, 16);
  expect(existsSync(logPath)).toBe(false);
  expect(readFileSync(`${logPath}.1`, "utf8")).toBe("x".repeat(32));
  expect(() => rotateDaemonLog(path.join(home, "missing.log"), 16)).not.toThrow();
});

describe.skipIf(!process.env.AITD_BIN)("real Rust child lifecycle", () => {
  beforeEach(() => {
    // Offline model extraction in a fresh home can outlive the shutdown deadline.
    vi.stubEnv("AIT_SPEECH_PROVIDER", "disabled");
    vi.stubEnv("AIT_SPEECH_STT_PROVIDER", "disabled");
    vi.stubEnv("AIT_SPEECH_TTS_PROVIDER", "disabled");
    // The handover probe asks for provider availability. Keep it independent of installed CLIs.
    const empty = mkdtempSync(path.join(tmpdir(), "ait-test-providers-"));
    homes.push(empty);
    for (const provider of [
      "CODEX",
      "CLAUDE",
      "OPENCODE",
      "PI",
      "DEEPSEEK_HARNESS",
      "ANTIGRAVITY",
      "MINIMAX_CODE",
      "OMP",
    ]) {
      vi.stubEnv(`AIT_SERVER_${provider}_BIN`, path.join(empty, provider));
    }
  });

  it("reads saved settings on each start, applies fixed ports, and lets the environment override them", async () => {
    let listen = "0.0.0.0:0";
    const manager = create(process.env.AITD_BIN!, undefined, {
      getListen: async () => listen,
    });
    const initial = await manager.start();
    expect(initial.listen).toMatch(/^0\.0\.0\.0:\d+$/);
    expect(initial.connectAddress).toBe(initial.listen!.replace("0.0.0.0", "127.0.0.1"));
    expect(manager.authorization(`ws://${initial.connectAddress}/v1/ws`)).toHaveLength(64);
    expect(manager.authorization(`ws://${initial.listen}/v1/ws`)).toBeUndefined();
    listen = `127.0.0.1:${initial.listen!.split(":").at(-1)}`;
    expect((await manager.start()).listen).toBe(initial.listen);
    const restarted = await manager.restart();
    expect(restarted.listen).toBe(listen);
    expect(restarted.serverId).toBe(initial.serverId);
    await manager.stop();
    const fresh = create(process.env.AITD_BIN!, initial.home, {
      getListen: async () => listen,
    });
    expect((await fresh.start()).listen).toBe(listen);
    await fresh.stop();
    const overridden = create(process.env.AITD_BIN!, initial.home, {
      listen: "[::]:0",
      getListen: async () => listen,
    });
    const status = await overridden.start();
    expect(status.listenOverride).toBe("[::]:0");
    expect(status.connectAddress).toMatch(/^\[::1\]:\d+$/);
  }, 60000);

  it("connects a concrete LAN listener without lending its token to localhost", async ({
    skip,
  }) => {
    const address = Object.values(networkInterfaces())
      .flat()
      .find((item) => item && item.family === "IPv4" && !item.internal)?.address;
    if (!address) return skip();
    const manager = create(process.env.AITD_BIN!, undefined, {
      listen: `${address}:0`,
    });
    const status = await manager.start();
    expect(status.connectAddress).toBe(status.listen);
    expect(manager.authorization(`ws://${status.connectAddress}/v1/ws`)).toHaveLength(64);
    expect(
      manager.authorization(`ws://localhost:${status.listen!.split(":").at(-1)}/v1/ws`),
    ).toBeUndefined();
  }, 30000);

  it("serializes startup, authenticates readiness, restores credentials and cleans up on restart/stop", async () => {
    const manager = create(process.env.AITD_BIN!);
    const [a, b] = await Promise.all([manager.start(), manager.start()]);
    expect(a).toEqual(b);
    expect(a.status).toBe("running");
    expect(a.serverId).not.toBe("");
    // Source builds have a Git version; verify the handshake against the supplied binary.
    const version = execFileSync(process.env.AITD_BIN!, ["--version"], {
      encoding: "utf8",
    }).trim();
    expect(version).toBe(`aitd ${a.version}`);
    const token = manager.authorization(`ws://${a.listen}/v1/ws`)!;
    expect(token).toHaveLength(64);
    expect(manager.authorization(`ws://localhost:${a.listen!.split(":").at(-1)}/v1/ws`)).toBe(
      token,
    );
    expect(manager.authorization(`ws://${a.listen}/v1/ws?token=x`)).toBeUndefined();
    expect(manager.authorization("ws://127.0.0.1:1/v1/ws")).toBeUndefined();
    expect(JSON.stringify(a)).not.toContain(token);
    expect(readFileSync(path.join(a.home, "daemon.log"), "utf8")).not.toContain(token);
    await expect(manager.stop({ pid: a.pid! + 1, startedAt: a.startedAt! })).rejects.toThrow(
      "changed",
    );
    expect(manager.status().status).toBe("running");
    const restarted = await manager.restart();
    expect(restarted.serverId).toBe(a.serverId);
    expect(restarted.version).toBe(a.version);
    expect(restarted.listen).toBe(a.listen);
    expect(restarted.pid).not.toBe(a.pid);
    expect(manager.authorization(`ws://${restarted.listen}/v1/ws`)).toBe(token);
    expect(() => process.kill(a.pid!, 0)).toThrow();
    await manager.stop();
    expect(manager.status()).toMatchObject({ status: "stopped", version: null });
    expect(() => process.kill(restarted.pid!, 0)).toThrow();
    expect(manager.authorization(`ws://${restarted.listen}/v1/ws`)).toBeUndefined();
  }, 40000);

  it("uses a saved API token across Desktop restarts and honors an explicit environment override", async () => {
    vi.stubEnv("AIT_SERVER_TOKEN", undefined);
    const manager = create(process.env.AITD_BIN!);
    const initial = await manager.start();
    const token = readFileSync(path.join(initial.home, "local-api.token"), "utf8");
    expect(manager.authorization(`ws://${initial.connectAddress}/v1/ws`)).toBe(token);
    expect(statSync(path.join(initial.home, "local-api.token")).mode & 0o077).toBe(0);
    const restarted = await manager.restart();
    expect(manager.authorization(`ws://${restarted.connectAddress}/v1/ws`)).toBe(token);
    await manager.stop();
    const override = "explicit-environment-token-at-least-32-characters";
    vi.stubEnv("AIT_SERVER_TOKEN", override);
    const external = await manager.start();
    expect(manager.authorization(`ws://${external.connectAddress}/v1/ws`)).toBe(override);
    expect(readFileSync(path.join(initial.home, "local-api.token"), "utf8")).toBe(token);
    expect(readFileSync(path.join(initial.home, "daemon.log"), "utf8")).not.toContain(override);
  }, 60000);

  it("disconnects the shared server authorization and requires a fresh login after restart", async () => {
    const manager = create(process.env.AITD_BIN!);
    await expect(manager.hubRequest("GET")).rejects.toThrow("The local runtime is not ready.");
    await manager.start();
    await expect(manager.hubRequest("GET")).resolves.toMatchObject({
      online: false,
      connecting: false,
      management: { mode: "managed", autonomous: true },
    });
    await expect(
      manager.hubRequest("PUT", {
        center_url: "http://example.com",
        hub_ticket: "a".repeat(64),
        node_session_id: "00000000-0000-4000-8000-000000000001",
      }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(manager.hubRequest("DELETE")).resolves.toBeNull();
    await expect(manager.hubRequest("GET")).resolves.toMatchObject({
      management: { phase: "disconnected", binding: null },
    });
    await expect(manager.hubRequest("PUT", {})).rejects.toMatchObject({ status: 409 });
    await manager.restart();
    await expect(manager.hubRequest("GET")).resolves.toMatchObject({
      management: { phase: "disconnected", binding: null },
    });
  }, 40000);

  it("does not adopt or stop another process using the same data directory", async () => {
    const first = create(process.env.AITD_BIN!);
    const running = await first.start();
    const second = create(process.env.AITD_BIN!, running.home);
    await expect(second.start()).rejects.toThrow();
    await second.stop();
    expect(() => process.kill(running.pid!, 0)).not.toThrow();
    expect(first.status().status).toBe("running");
  }, 30000);

  it("keeps a retained daemon running for the next session and stops it from there", async () => {
    const first = create(process.env.AITD_BIN!);
    const running = await first.start();
    const token = first.authorization(`ws://${running.connectAddress}/v1/ws`);
    await expect(first.retainForNextSession()).resolves.toBe(true);
    // The handed-over daemon must not be stopped by the session that launched it.
    await first.stop();
    expect(() => process.kill(running.pid!, 0)).not.toThrow();
    const record = readFileSync(path.join(running.home, "desktop-daemon.json"), "utf8");
    expect(statSync(path.join(running.home, "desktop-daemon.json")).mode & 0o077).toBe(0);
    expect(record).toContain(token!);

    const next = create(process.env.AITD_BIN!, running.home);
    const reattached = await next.start();
    expect(reattached).toMatchObject({
      status: "running",
      pid: running.pid,
      serverId: running.serverId,
      listen: running.listen,
      ownedByDesktop: true,
    });
    expect(next.authorization(`ws://${reattached.connectAddress}/v1/ws`)).toBe(token);
    expect(existsSync(path.join(running.home, "desktop-daemon.json"))).toBe(false);

    await next.stop();
    expect(() => process.kill(running.pid!, 0)).toThrow();
    expect(existsSync(path.join(running.home, "desktop-daemon.json"))).toBe(false);
  }, 60000);

  it("moves an idle daemon adopted from an older app version onto the bundled binary", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "ait-desktop-test-"));
    homes.push(home);
    const older = new RustDaemonManager({
      binary: process.env.AITD_BIN!,
      home,
      appVersion: "older",
      timeoutMs: 15000,
    });
    managers.push(older);
    const running = await older.start();
    await expect(older.retainForNextSession()).resolves.toBe(true);

    const current = new RustDaemonManager({
      binary: process.env.AITD_BIN!,
      home,
      appVersion: "current",
      timeoutMs: 15000,
    });
    managers.push(current);
    await expect(current.start()).resolves.toMatchObject({ pid: running.pid });
    expect(current.upgradePending()).toBe(true);
    // A real daemon with no agents or terminals answers both idle queries.
    await expect(current.upgradeWhenIdle()).resolves.toBe("upgraded");
    const upgraded = current.status();
    expect(upgraded).toMatchObject({ status: "running", listen: running.listen });
    expect(upgraded.pid).not.toBe(running.pid);
    expect(() => process.kill(running.pid!, 0)).toThrow();
    expect(current.upgradePending()).toBe(false);
  }, 60000);

  it("restarts a retained daemon whose listen setting changed while Ait was closed", async () => {
    let listen = "127.0.0.1:0";
    const first = create(process.env.AITD_BIN!, undefined, { getListen: async () => listen });
    const running = await first.start();
    await first.retainForNextSession();
    listen = "[::1]:0";

    const next = create(process.env.AITD_BIN!, running.home, {
      getListen: async () => listen,
    });
    const restarted = await next.start();
    expect(restarted.pid).not.toBe(running.pid);
    expect(restarted.connectAddress).toMatch(/^\[::1\]:\d+$/);
    expect(() => process.kill(running.pid!, 0)).toThrow();
  }, 60000);
});

it("preserves an unverified live PID without adopting or signalling it", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "ait-desktop-retained-"));
  homes.push(home);
  const record = path.join(home, "desktop-daemon.json");
  const unrelated = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"]);
  try {
    writeFileSync(
      record,
      JSON.stringify({
        pid: unrelated.pid,
        token: "f".repeat(64),
        listen: "127.0.0.1:1",
        configuredListen: "127.0.0.1:0",
        startedAt: new Date().toISOString(),
      }),
    );
    const manager = create("/missing/ait-server", home);
    // The PID is alive but does not answer with the saved token, so it is never adopted.
    await expect(manager.start()).rejects.toThrow();
    expect(unrelated.exitCode).toBeNull();
    expect(unrelated.signalCode).toBeNull();
    expect(existsSync(record)).toBe(true);
    expect(manager.status().ownedByDesktop).toBe(false);
    // An explicit stop abandons the unverifiable record without signalling its PID.
    await manager.stop();
    expect(existsSync(record)).toBe(false);
    expect(unrelated.exitCode).toBeNull();
    expect(unrelated.signalCode).toBeNull();
  } finally {
    unrelated.kill();
  }
});

it("drops a reattached daemon that has exited and starts a replacement", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "ait-desktop-retained-"));
  homes.push(home);
  const daemon = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"]);
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  server.on("connection", (socket) => {
    socket.on("message", (data) => {
      const message = JSON.parse(data.toString()) as { type: string; method?: string };
      if (message.type === "hello") {
        socket.send(
          JSON.stringify({
            type: "server_info",
            info: { server_id: "retained", version: "1", instance_id: "one", features: [] },
          }),
        );
      } else if (message.method === "daemon.get_status.request") {
        socket.send(
          JSON.stringify({
            type: "response",
            request_id: "desktop",
            result: { pid: daemon.pid },
          }),
        );
      }
    });
  });
  try {
    await once(server, "listening");
    const { port } = server.address() as { port: number };
    writeFileSync(
      path.join(home, "desktop-daemon.json"),
      JSON.stringify({
        pid: daemon.pid,
        token: "f".repeat(64),
        listen: `127.0.0.1:${port}`,
        configuredListen: "127.0.0.1:0",
        startedAt: new Date().toISOString(),
      }),
    );
    const manager = create("/missing/ait-server", home, { listen: "127.0.0.1:0" });
    await expect(manager.start()).resolves.toMatchObject({
      status: "running",
      pid: daemon.pid,
      ownedByDesktop: true,
    });

    daemon.kill("SIGKILL");
    await once(daemon, "exit");

    // With stale state dropped, start proceeds to spawn and fails only on the missing binary.
    await expect(manager.start()).rejects.toThrow(/ENOENT|missing/);
    expect(manager.status()).toMatchObject({ status: "errored", pid: null, ownedByDesktop: false });
  } finally {
    daemon.kill();
    server.close();
  }
});

it("discards a record started before the current boot even when its PID was reused", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "ait-desktop-retained-"));
  homes.push(home);
  const record = path.join(home, "desktop-daemon.json");
  const unrelated = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"]);
  try {
    writeFileSync(
      record,
      JSON.stringify({
        pid: unrelated.pid,
        token: "f".repeat(64),
        listen: "127.0.0.1:1",
        configuredListen: "127.0.0.1:0",
        startedAt: new Date(Date.now() - (uptime() + 3600) * 1000).toISOString(),
      }),
    );
    const manager = create("/missing/ait-server", home);
    // The stale record is dropped, so start proceeds to spawn and fails only on the binary.
    await expect(manager.start()).rejects.toThrow(/ENOENT|missing/);
    expect(existsSync(record)).toBe(false);
    expect(unrelated.exitCode).toBeNull();
    expect(unrelated.signalCode).toBeNull();
  } finally {
    unrelated.kill();
  }
});

it("keeps Rust desktop data separate from the legacy Paseo home", () => {
  expect(resolveDesktopDaemonHome({ PASEO_HOME: "/legacy-paseo" })).not.toBe("/legacy-paseo");
  expect(
    resolveDesktopDaemonHome({ AIT_SERVER_DATA_DIR: "/rust-desktop", PASEO_HOME: "/legacy-paseo" }),
  ).toBe("/rust-desktop");
});

it("reads existing default homes in order and falls back to ~/.ait without moving them", () => {
  const userHome = mkdtempSync(path.join(tmpdir(), "ait-desktop-user-home-"));
  homes.push(userHome);
  const resolve = () => resolveDesktopDaemonHome({}, userHome);
  expect(resolve()).toBe(path.join(userHome, ".ait"));
  expect(existsSync(path.join(userHome, ".ait"))).toBe(false);
  for (const name of [".ait-server", ".ait-server-desktop", ".ait"]) {
    mkdirSync(path.join(userHome, name));
    expect(resolve()).toBe(path.join(userHome, name));
  }
  for (const name of [".ait-server", ".ait-server-desktop"]) {
    expect(statSync(path.join(userHome, name)).isDirectory()).toBe(true);
  }
});

/** A retained-daemon stand-in: a live PID plus a WebSocket server answering as that daemon. */
async function retainedDaemonStub(
  home: string,
  record: { appVersion?: string },
  answers: {
    agents?: unknown[];
    terminals?: unknown[];
    rejectAgents?: boolean;
    features?: string[];
  },
) {
  const daemon = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"]);
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  const requests: { method: string; params: unknown }[] = [];
  server.on("connection", (socket) => {
    socket.on("message", (data) => {
      const message = JSON.parse(data.toString()) as {
        type: string;
        method?: string;
        params?: unknown;
      };
      if (message.type === "hello") {
        socket.send(
          JSON.stringify({
            type: "server_info",
            info: {
              server_id: "retained",
              version: "old",
              instance_id: "one",
              features: answers.features ?? [],
            },
          }),
        );
        return;
      }
      requests.push({ method: message.method!, params: message.params });
      const respond = (result: unknown) =>
        socket.send(JSON.stringify({ type: "response", request_id: "desktop", result }));
      if (message.method === "daemon.get_status.request") respond({ pid: daemon.pid });
      else if (message.method === "agent.list.request" && answers.rejectAgents)
        socket.send(JSON.stringify({ type: "error", request_id: "desktop", code: "busy" }));
      else if (message.method === "agent.list.request")
        respond({ entries: answers.agents ?? [], pageInfo: { hasMore: false } });
      else if (message.method === "terminal.list.request")
        respond({ terminals: answers.terminals ?? [] });
      else if (message.method === "server.shutdown.request") {
        respond({ status: "shutdown_requested" });
        daemon.kill();
      }
    });
  });
  await once(server, "listening");
  const { port } = server.address() as { port: number };
  writeFileSync(
    path.join(home, "desktop-daemon.json"),
    JSON.stringify({
      pid: daemon.pid,
      token: "f".repeat(64),
      listen: `127.0.0.1:${port}`,
      configuredListen: "127.0.0.1:0",
      startedAt: new Date().toISOString(),
      ...record,
    }),
  );
  return {
    daemon,
    requests,
    close() {
      daemon.kill();
      server.close();
    },
  };
}

function adopt(home: string, appVersion = "2.0.0") {
  homes.push(home);
  const manager = new RustDaemonManager({
    binary: "/missing/ait-server",
    home,
    appVersion,
    listen: "127.0.0.1:0",
    timeoutMs: 5000,
  });
  managers.push(manager);
  return manager;
}

describe("deferred upgrade of a daemon adopted across an app update", () => {
  it("keeps a daemon launched by the same app version without querying it", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "ait-desktop-upgrade-"));
    const stub = await retainedDaemonStub(home, { appVersion: "2.0.0" }, {});
    try {
      const manager = adopt(home);
      await manager.start();
      expect(manager.upgradePending()).toBe(false);
      await expect(manager.upgradeWhenIdle()).resolves.toBe("current");
      expect(stub.requests.map(({ method }) => method)).toEqual(["daemon.get_status.request"]);
    } finally {
      stub.close();
    }
  });

  it("keeps an older daemon running while an agent is running", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "ait-desktop-upgrade-"));
    const stub = await retainedDaemonStub(
      home,
      { appVersion: "1.0.0" },
      { agents: [{ agent: { id: "a", status: "running" } }] },
    );
    try {
      const manager = adopt(home);
      await manager.start();
      expect(manager.upgradePending()).toBe(true);
      await expect(manager.upgradeWhenIdle()).resolves.toBe("busy");
      expect(stub.daemon.exitCode).toBeNull();
      expect(stub.requests.at(-1)).toEqual({
        method: "agent.list.request",
        params: {
          scope: "active",
          filter: { statuses: ["running", "initializing"] },
          page: { limit: 1 },
        },
      });
      expect(manager.status()).toMatchObject({ status: "running", pid: stub.daemon.pid });
    } finally {
      stub.close();
    }
  });

  it("keeps an older daemon running while a terminal reports work or the query fails", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "ait-desktop-upgrade-"));
    const stub = await retainedDaemonStub(
      home,
      {},
      { terminals: [{ id: "t", activity: { state: "working" } }] },
    );
    try {
      const manager = adopt(home);
      await manager.start();
      // A record without an app version predates update handover, so it is always older.
      expect(manager.upgradePending()).toBe(true);
      await expect(manager.upgradeWhenIdle()).resolves.toBe("busy");
      expect(stub.daemon.exitCode).toBeNull();
    } finally {
      stub.close();
    }

    const failingHome = mkdtempSync(path.join(tmpdir(), "ait-desktop-upgrade-"));
    const failing = await retainedDaemonStub(failingHome, {}, { rejectAgents: true });
    try {
      const manager = adopt(failingHome);
      await manager.start();
      await expect(manager.upgradeWhenIdle()).resolves.toBe("busy");
      expect(failing.daemon.exitCode).toBeNull();
    } finally {
      failing.close();
    }
  });

  it("restarts an older daemon with busy terminals when its terminal host keeps them", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "ait-desktop-upgrade-"));
    const stub = await retainedDaemonStub(
      home,
      { appVersion: "1.0.0" },
      {
        features: ["terminal-host-v1"],
        terminals: [{ id: "t", activity: { state: "working" } }],
      },
    );
    try {
      const manager = adopt(home);
      await manager.start();
      await expect(manager.upgradeWhenIdle()).rejects.toThrow(/ENOENT|missing/);
      const methods = stub.requests.map(({ method }) => method);
      expect(methods).not.toContain("terminal.list.request");
      expect(methods).toContain("server.shutdown.request");
    } finally {
      stub.close();
    }
  });

  it("stops an idle older daemon and launches the bundled binary in its place", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "ait-desktop-upgrade-"));
    const stub = await retainedDaemonStub(
      home,
      { appVersion: "1.0.0" },
      {
        terminals: [
          { id: "t", activity: { state: "idle" } },
          { id: "u", activity: null },
        ],
      },
    );
    try {
      const manager = adopt(home);
      await manager.start();
      // The replacement fails only on the missing test binary, after the old daemon was stopped.
      await expect(manager.upgradeWhenIdle()).rejects.toThrow(/ENOENT|missing/);
      expect(stub.requests.map(({ method }) => method)).toContain("server.shutdown.request");
      expect(stub.daemon.exitCode ?? stub.daemon.signalCode).not.toBeNull();
      expect(existsSync(path.join(home, "desktop-daemon.json"))).toBe(false);
    } finally {
      stub.close();
    }
  });
});
