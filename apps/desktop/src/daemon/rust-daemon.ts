import {
  DEFAULT_DESKTOP_SERVER_LISTEN,
  ServerListenSchema,
  parseServerListen,
  serverConnectAddress,
} from "@ait/protocol/server-listen";
import { spawn, type ChildProcess } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { hostname, homedir, uptime } from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import { buildHello, parseServerInfo } from "@ait/client/internal/protocol/handshake";

// Lookup order under the user's home: the current default, then the retired Desktop-managed and
// standalone daemon defaults. Existing directories are used in place and never moved.
const DAEMON_HOME_DIRNAMES = [".ait", ".ait-server-desktop", ".ait-server"] as const;

export function resolveDesktopDaemonHome(env: NodeJS.ProcessEnv, userHome = homedir()): string {
  if (env.AIT_SERVER_DATA_DIR) return path.resolve(env.AIT_SERVER_DATA_DIR);
  const candidates = DAEMON_HOME_DIRNAMES.map((name) => path.resolve(userHome, name));
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
}

const DAEMON_LOG_ROTATE_BYTES = 10 * 1024 * 1024;

/** Keep one previous generation so a long-lived install cannot grow daemon.log without bound. */
export function rotateDaemonLog(logPath: string, limitBytes = DAEMON_LOG_ROTATE_BYTES): void {
  try {
    if ((statSync(logPath, { throwIfNoEntry: false })?.size ?? 0) > limitBytes) {
      renameSync(logPath, `${logPath}.1`);
    }
  } catch {
    /* Rotation is best effort; appending continues on the existing file. */
  }
}

const DAEMON_LOG_FILENAME = "daemon.log";
// Connection details a later Desktop session needs to reattach to a daemon kept after quit.
const RETAINED_DAEMON_FILENAME = "desktop-daemon.json";
// Provider launch configuration belongs to the native adapters. Desktop overrides only
// its daemon's address, storage and authentication, rather than discarding these settings.
const PROVIDER_ENVIRONMENT_KEYS: Record<string, true> = {
  AIT_SERVER_CODEX_BIN: true,
  AIT_SERVER_CLAUDE_BIN: true,
  AIT_SERVER_ANTIGRAVITY_BIN: true,
  AIT_SERVER_OPENCODE_BIN: true,
  AIT_SERVER_DEEPSEEK_HARNESS_BIN: true,
  AIT_SERVER_DEEPSEEK_HARNESS_PROFILE: true,
  AIT_SERVER_DEEPSEEK_HARNESS_TRANSPORT: true,
  AIT_SERVER_PI_BIN: true,
  AIT_SERVER_OMP_BIN: true,
  AIT_SERVER_MINIMAX_CODE_BIN: true,
};

/** Daemon that outlives the Desktop session that launched it; the token stays out of renderers. */
interface RetainedDaemon {
  pid: number;
  token: string;
  listen: string;
  configuredListen: string;
  startedAt: string;
  /**
   * Version of the Desktop app whose bundled binary launched the daemon. Absent in records
   * written before Desktop handed daemons across app updates, which marks them as outdated.
   */
  appVersion?: string;
}

/** Outcome of an attempt to move an adopted older daemon onto the bundled binary. */
export type DaemonUpgradeResult = "current" | "busy" | "upgraded";

/**
 * How long one start waits for a daemon: a new child's readiness, or the status that proves a
 * kept daemon's PID. That status waits on Provider discovery inside the daemon, which takes
 * seconds on a live daemon, so it gets this deadline and not a lifecycle request's.
 */
const STARTUP_DEADLINE_MS = 30_000;

/** Log progress belongs to the child, so a retry continues the same startup attempt. */
interface PendingReadiness {
  offset: number;
  tail: string;
  failure: Error | null;
}

function retainedDaemonPath(home: string): string {
  return path.join(home, RETAINED_DAEMON_FILENAME);
}

function readRetainedDaemon(home: string): RetainedDaemon | null {
  try {
    const value = JSON.parse(readFileSync(retainedDaemonPath(home), "utf8")) as Partial<
      Record<keyof RetainedDaemon, unknown>
    >;
    if (
      typeof value.pid === "number" &&
      Number.isInteger(value.pid) &&
      value.pid > 0 &&
      typeof value.token === "string" &&
      /^[!-~]{32,256}$/.test(value.token) &&
      typeof value.listen === "string" &&
      typeof value.configuredListen === "string" &&
      typeof value.startedAt === "string" &&
      (value.appVersion === undefined || typeof value.appVersion === "string")
    ) {
      return value as RetainedDaemon;
    }
  } catch {
    /* Missing or unreadable: there is nothing to reattach. */
  }
  return null;
}

function writeRetainedDaemon(home: string, daemon: RetainedDaemon): void {
  const file = retainedDaemonPath(home);
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(daemon), { mode: 0o600 });
  renameSync(temporary, file);
}

function forgetRetainedDaemon(home: string): void {
  rmSync(retainedDaemonPath(home), { force: true });
}

/** The daemon tolerates a trailing line ending on its saved credential; match it here. */
function readLocalApiToken(home: string): string {
  return readFileSync(path.join(home, "local-api.token"), "utf8").replace(/[\r\n]+$/, "");
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    // ESRCH: gone. EPERM: the PID was reused by another user's process, so it is not ours.
    return false;
  }
}

/** Clock adjustments shortly after boot must not make a live daemon look older than the boot. */
const BOOT_TIME_TOLERANCE_MS = 60_000;

/** A process recorded before the current boot cannot still be running, whatever owns its PID now. */
function startedBeforeBoot(startedAt: string): boolean {
  const started = Date.parse(startedAt);
  const boot = Date.now() - uptime() * 1000;
  return Number.isFinite(started) && started < boot - BOOT_TIME_TOLERANCE_MS;
}

/** Read new bytes appended to the daemon log since `offset`, for readiness detection. */
function readLogFrom(logPath: string, offset: number): { text: string; offset: number } {
  let descriptor: number | null = null;
  try {
    descriptor = openSync(logPath, "r");
    const size = statSync(logPath).size;
    if (size <= offset) return { text: "", offset };
    const buffer = Buffer.alloc(Math.min(size - offset, 64 * 1024));
    const bytesRead = readSync(descriptor, buffer, 0, buffer.length, offset);
    return { text: buffer.toString("utf8", 0, bytesRead), offset: offset + bytesRead };
  } catch {
    return { text: "", offset };
  } finally {
    if (descriptor !== null) closeSync(descriptor);
  }
}

export interface RustDaemonStatus {
  serverId: string;
  instanceId?: string;
  features?: string[];
  status: "starting" | "running" | "stopped" | "errored";
  listen: string | null;
  connectAddress: string | null;
  listenOverride: string | null;
  hostname: string | null;
  pid: number | null;
  home: string;
  version: string | null;
  desktopManaged: boolean;
  /** Process ownership survives readiness errors; only exit or handover clears it. */
  ownedByDesktop: boolean;
  startedAt: string | null;
  error: string | null;
}

/**
 * Owns the daemon it spawned. A daemon kept after quit is reattached only when its saved
 * record authenticates and reports the same PID; any other process using the PID is ignored.
 */
export class RustDaemonManager {
  private child: ChildProcess | null = null;
  private pendingReadiness: PendingReadiness | null = null;
  // Reattached daemon from an earlier session; it is not a child of this process.
  private retained: RetainedDaemon | null = null;
  // A saved handover record whose identity probe failed in this session.
  private unverifiedRecord = false;
  private token: string | null = null;
  private listenAddress: string | null = null;
  private configuredListen: string | null = null;
  // App version whose binary launched the running daemon; null when unknown (older record).
  private launchedBy: string | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private state: RustDaemonStatus;

  constructor(
    private readonly options: {
      binary: string;
      home: string;
      /** Version of the app that bundles `binary`; enables deferred upgrades of adopted daemons. */
      appVersion?: string;
      listen?: string;
      getListen?: () => Promise<string>;
      timeoutMs?: number;
    },
  ) {
    this.state = {
      serverId: "",
      status: "stopped",
      listen: null,
      connectAddress: null,
      listenOverride: options.listen ?? null,
      hostname: null,
      pid: null,
      home: options.home,
      version: null,
      desktopManaged: true,
      ownedByDesktop: false,
      startedAt: null,
      error: null,
    };
  }

  status(): RustDaemonStatus {
    return { ...this.state };
  }

  private get logPath(): string {
    return path.join(this.options.home, DAEMON_LOG_FILENAME);
  }

  /** Restricted local relay API; the renderer never receives the local Bearer token. */
  async relayRequest(method: "GET" | "PUT" | "DELETE", body?: unknown): Promise<unknown> {
    if (this.state.status !== "running" || !this.state.connectAddress || !this.token)
      throw new Error("The local runtime is not ready.");
    if (method === "GET") {
      const info = await fetch(`http://${this.state.connectAddress}/v1/server/info`, {
        headers: { Authorization: `Bearer ${this.token}` },
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      if (!info.ok) throw new Error("The local runtime is temporarily unavailable.");
      const identity = (await info.json()) as {
        server_id: string;
        instance_id: string;
        features: string[];
      };
      if (identity.server_id !== this.state.serverId)
        throw new Error("The local runtime identity has changed.");
      if (identity.instance_id !== this.state.instanceId) {
        this.state = {
          ...this.state,
          instanceId: identity.instance_id,
          features: identity.features,
        };
        throw new Error("The local runtime has restarted. Registering it again.");
      }
    }
    const response = await fetch(`http://${this.state.connectAddress}/api/relay/control`, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(5000),
      headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok)
      throw new Error("The local relay API is unavailable. Check the runtime version.");
    return response.status === 204 || response.status === 202 ? null : response.json();
  }

  /** Restricted local hub serve control; rejections carry the HTTP status (404: older daemon). */
  async hubRequest(method: "GET" | "PUT" | "DELETE", body?: unknown): Promise<unknown> {
    if (this.state.status !== "running" || !this.state.connectAddress || !this.token)
      throw new Error("The local runtime is not ready.");
    const response = await fetch(`http://${this.state.connectAddress}/api/hub/control`, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(5000),
      headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok)
      throw Object.assign(new Error("The local hub API is unavailable."), {
        status: response.status,
      });
    return response.status === 204 || response.status === 202 ? null : response.json();
  }

  authorization(url: string): string | undefined {
    if (this.state.status !== "running" || !this.state.listen) return undefined;
    try {
      const requested = new URL(url);
      const owned = new URL(`ws://${this.state.connectAddress}/v1/ws`);
      return requested.protocol === "ws:" &&
        requested.port === owned.port &&
        (requested.hostname === owned.hostname ||
          (["127.0.0.1", "[::1]"].includes(owned.hostname) &&
            requested.hostname === "localhost")) &&
        requested.pathname === owned.pathname &&
        !requested.search &&
        !requested.hash &&
        !requested.username &&
        !requested.password
        ? (this.token ?? undefined)
        : undefined;
    } catch {
      return undefined;
    }
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work);
    this.queue = next.catch(() => {});
    return next;
  }

  start(): Promise<RustDaemonStatus> {
    return this.serialize(() => this.launch());
  }
  stop(confirmed?: { pid: number; startedAt: string }): Promise<RustDaemonStatus> {
    return this.serialize(async () => {
      if (
        confirmed &&
        (confirmed.pid !== this.state.pid || confirmed.startedAt !== this.state.startedAt)
      ) {
        throw new Error(
          "Server changed since confirmation; inspect the current instance before stopping it.",
        );
      }
      await this.terminate();
      // An explicit stop also abandons a handover record this session could not verify; its PID
      // is never signalled, but keeping the record would block every later start.
      if (this.unverifiedRecord) {
        this.unverifiedRecord = false;
        forgetRetainedDaemon(this.options.home);
      }
      this.state = {
        ...this.state,
        status: "stopped",
        pid: null,
        listen: null,
        connectAddress: null,
        version: null,
        ownedByDesktop: false,
        error: null,
      };
      return this.status();
    });
  }

  /**
   * Hand over an owned live process once its ready log confirms startup completed.
   * A later handshake failure does not prevent an otherwise complete handover.
   */
  retainForNextSession(): Promise<boolean> {
    return this.serialize(async () => {
      if (this.pendingReadiness) return false;
      const pid = this.child?.pid ?? this.retained?.pid;
      if (pid && this.state.ownedByDesktop && !this.token) {
        try {
          this.token = readLocalApiToken(this.options.home);
        } catch {
          return false;
        }
      }
      if (
        !this.state.ownedByDesktop ||
        !pid ||
        !isProcessAlive(pid) ||
        !this.token ||
        !this.listenAddress ||
        !this.configuredListen ||
        !this.state.startedAt
      ) {
        return false;
      }
      writeRetainedDaemon(this.options.home, {
        pid,
        token: this.token,
        listen: this.listenAddress,
        configuredListen: this.configuredListen,
        startedAt: this.state.startedAt,
        ...(this.launchedBy === null ? {} : { appVersion: this.launchedBy }),
      });
      // Release the handle so Electron can exit without waiting for or killing the daemon;
      // this session no longer owns it, so later stops here leave it for the next session.
      this.child?.removeAllListeners();
      this.child?.unref();
      this.child = null;
      this.pendingReadiness = null;
      this.retained = null;
      this.token = null;
      this.state = {
        ...this.state,
        status: "stopped",
        pid: null,
        listen: null,
        connectAddress: null,
        ownedByDesktop: false,
      };
      return true;
    });
  }
  restart(): Promise<RustDaemonStatus> {
    return this.serialize(async () => {
      await this.terminate();
      return this.launch();
    });
  }

  /**
   * Whether a kept daemon's handover record failed its identity check in this session and still
   * waits to be adopted. A later start retries the check; an explicit stop abandons the record.
   */
  adoptionPending(): boolean {
    return this.unverifiedRecord;
  }

  /**
   * Whether the running daemon was adopted from a session of another app version, so it still
   * runs the binary that version bundled. Such a daemon is kept until its work settles.
   */
  upgradePending(): boolean {
    return (
      this.retained !== null &&
      this.state.status === "running" &&
      this.options.appVersion !== undefined &&
      this.launchedBy !== this.options.appVersion
    );
  }

  /**
   * Restart an adopted older daemon on the bundled binary once nothing would be interrupted:
   * no Agent is running or initializing and no terminal reports work in progress. Any failure
   * to prove the daemon idle keeps it running, so agents are never stopped on uncertainty.
   */
  upgradeWhenIdle(): Promise<DaemonUpgradeResult> {
    return this.serialize(async () => {
      if (!this.upgradePending()) return "current";
      const address = this.state.connectAddress;
      const token = this.token;
      if (!address || !token) return "busy";
      const idle = await isRustDaemonIdle(address, token, this.options.timeoutMs ?? 5_000).catch(
        () => false,
      );
      if (!idle || !this.upgradePending()) return this.upgradePending() ? "busy" : "current";
      await this.terminate();
      await this.launch();
      return "upgraded";
    });
  }

  private async terminate(): Promise<void> {
    const retained = this.retained;
    if (retained) {
      this.retained = null;
      await this.terminateRetained(retained);
      forgetRetainedDaemon(this.options.home);
    }
    const child = this.child;
    this.token = null;
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      this.child = null;
      this.pendingReadiness = null;
      return;
    }
    await new Promise<void>((resolve) => {
      // Resolve on exit, not close: a grandchild holding stderr open must not block quit.
      let forceTimer: NodeJS.Timeout | undefined;
      const killTimer = setTimeout(() => {
        child.kill("SIGKILL");
        forceTimer = setTimeout(finish, 5_000);
      }, 15_000);
      function finish(): void {
        clearTimeout(killTimer);
        clearTimeout(forceTimer);
        resolve();
      }
      child.once("exit", finish);
      child.kill("SIGTERM");
    });
    this.child = null;
    this.pendingReadiness = null;
  }

  /** Stop a reattached daemon through its authenticated shutdown RPC, then by signal. */
  private async terminateRetained(retained: RetainedDaemon): Promise<void> {
    this.token = null;
    if (!isProcessAlive(retained.pid)) return;
    const address = serverConnectAddress(retained.listen);
    await requestRustDaemonShutdown(address, retained.token, 5_000).catch(() => undefined);
    if (await waitForProcessExit(retained.pid, 15_000)) return;
    // Only signal a PID that still answers with this token; a reused PID is left alone.
    const still = await probeRustDaemon(address, retained.token, 2_000).catch(() => null);
    if (still?.pid !== retained.pid) return;
    try {
      process.kill(retained.pid, "SIGKILL");
    } catch {
      /* Already exited. */
    }
    await waitForProcessExit(retained.pid, 5_000);
  }

  private async launch(): Promise<RustDaemonStatus> {
    if (this.retained && !isProcessAlive(this.retained.pid)) {
      this.retained = null;
      this.token = null;
      this.state = {
        ...this.state,
        status: "stopped",
        pid: null,
        listen: null,
        connectAddress: null,
        version: null,
        ownedByDesktop: false,
      };
    }
    if ((this.child || this.retained) && this.state.status === "running") return this.status();
    try {
      // A failed probe must reconnect to the same owned child, never spawn a competitor.
      if (this.child) return await this.connectChild();
      mkdirSync(this.options.home, { recursive: true, mode: 0o700 });
      const configuredListen = ServerListenSchema.parse(
        this.options.listen ?? (await this.options.getListen?.()) ?? DEFAULT_DESKTOP_SERVER_LISTEN,
      );
      const reattached = await this.reattach(configuredListen);
      if (reattached) return reattached;
      rotateDaemonLog(this.logPath);
      return await this.spawnDaemon(configuredListen);
    } catch (error) {
      const alive =
        this.child?.pid !== undefined &&
        this.child.exitCode === null &&
        this.child.signalCode === null;
      if (!alive) {
        this.child = null;
        this.pendingReadiness = null;
        this.token = null;
      }
      this.state = {
        ...this.state,
        status: "errored",
        ...(!alive && {
          pid: null,
          listen: null,
          connectAddress: null,
          version: null,
          ownedByDesktop: false,
        }),
        error: error instanceof Error ? error.message : String(error),
      };
      throw error;
    }
  }

  /**
   * Resume a daemon kept after an earlier quit. Failed probes preserve the record for retry;
   * only a dead or positively mismatched PID permits discarding it without taking ownership.
   */
  private async reattach(configuredListen: string): Promise<RustDaemonStatus | null> {
    const retained = readRetainedDaemon(this.options.home);
    if (!retained) return null;
    if (!isProcessAlive(retained.pid) || startedBeforeBoot(retained.startedAt)) {
      forgetRetainedDaemon(this.options.home);
      return null;
    }
    const address = serverConnectAddress(retained.listen);
    this.unverifiedRecord = true;
    const info = await probeRustDaemon(
      address,
      retained.token,
      this.options.timeoutMs ?? STARTUP_DEADLINE_MS,
    );
    this.unverifiedRecord = false;
    if (info.pid !== retained.pid) {
      forgetRetainedDaemon(this.options.home);
      return null;
    }
    if (retained.configuredListen !== configuredListen) {
      // The listen setting changed while Ait was closed: restart under the new address.
      await this.terminateRetained(retained);
      forgetRetainedDaemon(this.options.home);
      return null;
    }
    forgetRetainedDaemon(this.options.home);
    this.retained = retained;
    this.token = retained.token;
    this.listenAddress = retained.listen;
    this.configuredListen = retained.configuredListen;
    this.launchedBy = retained.appVersion ?? null;
    this.state = {
      ...this.state,
      ...withoutPid(info),
      status: "running",
      pid: retained.pid,
      listen: retained.listen,
      connectAddress: address,
      startedAt: retained.startedAt,
      ownedByDesktop: true,
      hostname: hostname(),
      error: null,
    };
    return this.status();
  }

  private async spawnDaemon(configuredListen: string): Promise<RustDaemonStatus> {
    const listenAddress = await resolveListen(
      configuredListen === this.configuredListen
        ? (this.listenAddress ?? configuredListen)
        : configuredListen,
    );
    this.token = process.env.AIT_SERVER_TOKEN ?? null;
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) =>
          key !== "AITD_BIN" &&
          (!key.startsWith("AIT_SERVER_") || PROVIDER_ENVIRONMENT_KEYS[key] === true),
      ),
    );
    // Mobile registrations arrive through the account's separate Hub access link.
    env.AIT_SERVER_HUB_NOTIFICATIONS = process.env.AIT_SERVER_HUB_NOTIFICATIONS ?? "true";
    // The daemon writes its log file directly and runs in its own process group, so it can
    // outlive this Desktop session when the user keeps it running after quit.
    const logOffset = statSync(this.logPath, { throwIfNoEntry: false })?.size ?? 0;
    const log = openSync(this.logPath, "a", 0o600);
    let child: ChildProcess;
    try {
      child = spawn(
        this.options.binary,
        ["--data-dir", this.options.home, "--listen", listenAddress, "--log-level", "info"],
        {
          env: { ...env, ...(this.token === null ? {} : { AIT_SERVER_TOKEN: this.token }) },
          stdio: ["ignore", "ignore", log],
          detached: true,
          windowsHide: true,
        },
      );
    } finally {
      closeSync(log);
    }
    this.child = child;
    this.listenAddress = listenAddress;
    this.configuredListen = configuredListen;
    this.launchedBy = this.options.appVersion ?? null;
    const readiness: PendingReadiness = { offset: logOffset, tail: "", failure: null };
    this.pendingReadiness = readiness;
    this.state = {
      ...this.state,
      status: "starting",
      pid: child.pid ?? null,
      listen: listenAddress,
      connectAddress: serverConnectAddress(listenAddress),
      version: null,
      startedAt: new Date().toISOString(),
      ownedByDesktop: true,
      error: null,
    };
    child.on("error", (error) => {
      readiness.failure = error;
    });
    child.once("exit", () => {
      if (this.child !== child) return;
      this.child = null;
      this.pendingReadiness = null;
      this.token = null;
      this.state = {
        ...this.state,
        status: "errored",
        pid: null,
        listen: null,
        connectAddress: null,
        version: null,
        ownedByDesktop: false,
        error: readiness.failure?.message ?? "Rust daemon exited.",
      };
    });
    return this.connectChild();
  }

  /** Retry readiness without transferring ownership or changing the process lifetime. */
  private async connectChild(): Promise<RustDaemonStatus> {
    const child = this.child;
    if (!child) throw new Error("Rust daemon is not running.");
    this.state = { ...this.state, status: "starting", error: null };
    const deadline = Date.now() + (this.options.timeoutMs ?? STARTUP_DEADLINE_MS);
    const readiness = this.pendingReadiness;
    while (readiness && Date.now() < deadline) {
      if (readiness.failure) throw readiness.failure;
      if (child.exitCode !== null || child.signalCode !== null || this.child !== child)
        throw new Error(readiness.tail || "Rust daemon exited before ready.");
      const read = readLogFrom(this.logPath, readiness.offset);
      readiness.offset = read.offset;
      readiness.tail = (readiness.tail + read.text).slice(-16384);
      const listen = readiness.tail.match(
        /daemon ready\s+listen=((?:\[[0-9a-fA-F:.]+\]|[0-9.]+):\d+)(?=\s)/,
      )?.[1];
      if (listen) {
        this.listenAddress = listen;
        this.state = { ...this.state, listen, connectAddress: serverConnectAddress(listen) };
        this.pendingReadiness = null;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    if (this.child !== child || child.exitCode !== null || child.signalCode !== null)
      throw new Error("Rust daemon exited before ready.");
    if (this.pendingReadiness) throw new Error("Timed out waiting for Rust daemon readiness.");
    // The daemon creates this private credential before reporting readiness.
    this.token ??= readLocalApiToken(this.options.home);
    const { info } = await rustDaemonRequest(
      this.state.connectAddress!,
      this.token,
      Math.max(1, deadline - Date.now()),
    );
    if (this.child !== child || child.exitCode !== null || child.signalCode !== null)
      throw new Error("Rust daemon exited during readiness handshake.");
    this.state = {
      ...this.state,
      ...daemonIdentity(info),
      status: "running",
      hostname: hostname(),
      error: null,
    };
    return this.status();
  }
}

type DaemonProbe = Pick<RustDaemonStatus, "serverId" | "version" | "instanceId" | "features"> & {
  pid: number;
};

function withoutPid(info: DaemonProbe): Omit<DaemonProbe, "pid"> {
  const { pid: _pid, ...rest } = info;
  return rest;
}

/**
 * Authenticate and negotiate a connection; optionally execute one lifecycle/identity request.
 * A new child's readiness needs only the handshake, independent of business RPC admission.
 */
function rustDaemonRequest(
  listen: string,
  token: string,
  timeout: number,
  method?: string,
  params: Record<string, unknown> = {},
): Promise<{ info: Record<string, unknown>; result: unknown }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://${listen}/v1/ws`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const timer = setTimeout(() => finish(new Error("Rust daemon handshake timed out.")), timeout);
    let settled = false;
    let info: Record<string, unknown> | null = null;
    const finish = (error?: Error, result?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ws.close();
      if (error || !info) reject(error ?? new Error("Rust daemon closed before readiness."));
      else resolve({ info, result });
    };
    ws.on("error", (error) => finish(error));
    ws.on("close", () => finish(new Error("Rust daemon closed before readiness handshake.")));
    ws.on("open", () =>
      ws.send(
        buildHello({
          clientId: "desktop-readiness",
          capabilities: method ? [method] : [],
          requiredCapabilities: method ? [method] : [],
        }),
      ),
    );
    ws.on("message", (data) => {
      try {
        const message = JSON.parse(data.toString());
        const serverInfo = parseServerInfo(message);
        if (serverInfo) {
          info = serverInfo;
          if (method) {
            ws.send(JSON.stringify({ type: "request", request_id: "desktop", method, params }));
          } else {
            finish();
          }
        } else if (message.type === "response" && message.request_id === "desktop") {
          finish(undefined, message.result);
        } else if (message.type === "error") {
          finish(new Error(`Rust daemon rejected ${method ?? "readiness handshake"}.`));
        }
      } catch {
        finish(new Error("Invalid Rust daemon readiness response."));
      }
    });
  });
}

/** Verify a saved process identity before adopting or signalling a retained daemon. */
async function probeRustDaemon(
  listen: string,
  token: string,
  timeout: number,
): Promise<DaemonProbe> {
  const { info, result } = await rustDaemonRequest(
    listen,
    token,
    timeout,
    "daemon.get_status.request",
  );
  const pid = (result as { pid?: unknown } | null)?.pid;
  if (typeof pid !== "number") throw new Error("Unexpected Rust daemon readiness response.");
  return { ...daemonIdentity(info), pid };
}

function daemonIdentity(info: Record<string, unknown>): Omit<DaemonProbe, "pid"> {
  return {
    serverId: info.server_id as string,
    version: typeof info.version === "string" ? info.version : null,
    instanceId: typeof info.instance_id === "string" ? info.instance_id : "",
    features: Array.isArray(info.features) ? (info.features as string[]) : [],
  };
}

/** Advertised by a daemon whose terminals run in a terminal host and survive its restart. */
const TERMINAL_HOST_FEATURE = "terminal-host-v1";

/** Agent statuses that mean a provider turn is open or about to start. */
const BUSY_AGENT_STATUSES = ["running", "initializing"];

/**
 * Whether restarting the daemon would interrupt work: an active Agent that is running or
 * initializing (including one waiting on a permission answer), or, on a daemon without a terminal
 * host, a terminal whose hooks report work in progress. Terminals in a terminal host survive the
 * restart (ADR-345); without one, idle shells do not count and end with the restart.
 */
async function isRustDaemonIdle(listen: string, token: string, timeout: number): Promise<boolean> {
  const agents = await rustDaemonRequest(listen, token, timeout, "agent.list.request", {
    scope: "active",
    filter: { statuses: BUSY_AGENT_STATUSES },
    page: { limit: 1 },
  });
  const entries = (agents.result as { entries?: unknown } | null)?.entries;
  if (!Array.isArray(entries) || entries.length > 0) return false;
  if (daemonIdentity(agents.info).features?.includes(TERMINAL_HOST_FEATURE)) return true;
  const terminals = await rustDaemonRequest(listen, token, timeout, "terminal.list.request");
  const list = (terminals.result as { terminals?: unknown } | null)?.terminals;
  if (!Array.isArray(list)) return false;
  return !list.some(
    (terminal) =>
      (terminal as { activity?: { state?: unknown } | null } | null)?.activity?.state === "working",
  );
}

/** Ask a daemon to drain and exit through its authenticated lifecycle RPC. */
async function requestRustDaemonShutdown(
  listen: string,
  token: string,
  timeout: number,
): Promise<void> {
  await rustDaemonRequest(listen, token, timeout, "server.shutdown.request");
}

async function waitForProcessExit(pid: number, timeout: number): Promise<boolean> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return !isProcessAlive(pid);
}

// Reserve an ephemeral port before spawn, then pass a concrete address so a
// server-internal restart rebinds the same endpoint. A bind race fails closed.
async function resolveListen(listen: string): Promise<string> {
  const { host, port } = parseServerListen(listen);
  if (port !== "0") return listen;
  return new Promise((resolve, reject) => {
    const listener = createServer();
    listener.once("error", reject);
    listener.listen(0, host, () => {
      const address = listener.address();
      listener.close((error) => {
        if (error) reject(error);
        else if (!address || typeof address === "string")
          reject(new Error("Could not allocate a server port."));
        else resolve(`${host.includes(":") ? `[${host}]` : host}:${address.port}`);
      });
    });
  });
}
