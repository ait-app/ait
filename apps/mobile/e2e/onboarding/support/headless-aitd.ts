import { execFile, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { chmod, copyFile, mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { repoRoot, reservedDaemonPorts } from "../../support/helpers/ait-daemon";
import { killProcessTree } from "../../support/helpers/spawn-node";

const run = promisify(execFile);

/** `aitd status --json` (bins/daemon/src/device.rs `status()`); it holds no secrets. */
export interface AitdStatus {
  center: string;
  server_id: string | null;
  credentials_present: boolean;
  runtime_snapshot: { phase: string; binding: { host_id: string } | null } | null;
  runtime_process_alive: boolean | null;
}

/** What `aitd login` prints before it waits for approval, and how it ends. */
export interface AitdLogin {
  /** The line after "Open ": the approval page of the official entry. */
  verificationUrl: string;
  /** The line after "Enter code: ". */
  userCode: string;
  /** Resolves when the process exits, with its exit code and everything it printed. */
  finished: Promise<{ code: number | null; output: string }>;
}

/**
 * The real `aitd` binary run the way docs/operations/headless-daemon.md describes: `aitd login`
 * for the device authorization, then `aitd run`. The test supplies only where the center is
 * (`AIT_CENTER_URL`), a private data directory and a free listen address; credentials are the
 * ones the daemon obtains and stores itself.
 */
export interface HeadlessAitd {
  dataDir: string;
  login(name: string): Promise<AitdLogin>;
  start(): void;
  /** SIGTERM and wait for the process to exit, as a service manager would. */
  stop(): Promise<void>;
  status(): Promise<AitdStatus>;
  dispose(): Promise<void>;
}

async function availablePort(): Promise<number> {
  for (;;) {
    const port = await new Promise<number>((resolve, reject) => {
      const server = net.createServer();
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        server.close(() =>
          address && typeof address !== "string"
            ? resolve(address.port)
            : reject(new Error("Failed to acquire a port for aitd")),
        );
      });
    });
    if (!reservedDaemonPorts.has(port)) return port;
  }
}

export async function createHeadlessAitd(options: { centerUrl: string }): Promise<HeadlessAitd> {
  const binary = process.env.E2E_AITD_BIN;
  if (!binary) throw new Error("E2E_AITD_BIN is required; run Playwright global setup first");
  const dataDir = await mkdtemp(path.join(tmpdir(), "ait-e2e-onboarding-aitd-"));
  const fixtures = await mkdtemp(path.join(tmpdir(), "ait-e2e-onboarding-bin-"));
  // The offline Codex stdio peer of the Rust Provider tests, as in e2e-worker.ts.
  const codex = path.join(fixtures, "codex-offline");
  await copyFile(
    path.join(repoRoot, "crates/provider/codex/tests/fixtures/codex_app_server.py"),
    codex,
  );
  await chmod(codex, 0o755);
  const listen = `127.0.0.1:${await availablePort()}`;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    AIT_CENTER_URL: options.centerUrl,
    AIT_SERVER_CODEX_BIN: codex,
    // Never invoke an installed, authenticated model CLI (isolated-host-daemon.ts).
    AIT_SERVER_CLAUDE_BIN: path.join(dataDir, "unconfigured-claude"),
    AIT_SERVER_OPENCODE_BIN: path.join(dataDir, "unconfigured-opencode"),
    AIT_SERVER_PI_BIN: path.join(dataDir, "unconfigured-pi"),
    AIT_SERVER_DEEPSEEK_HARNESS_BIN: path.join(dataDir, "unconfigured-deepseek-harness"),
    AIT_SERVER_ANTIGRAVITY_BIN: path.join(dataDir, "unconfigured-antigravity"),
    AIT_SERVER_MINIMAX_CODE_BIN: path.join(dataDir, "unconfigured-minimax-code"),
    AIT_SERVER_SKILLS_HOME: path.join(dataDir, "agent-home"),
    AIT_SERVER_SKILLS_BUNDLE: path.join(dataDir, "skills-bundle"),
  };
  // The local API credential is the one `aitd run` generates in <data-dir>/local-api.token.
  delete env.AIT_SERVER_TOKEN;
  const globalArgs = ["--data-dir", dataDir];
  let running: ChildProcess | null = null;
  let unexpectedExit: string | null = null;

  return {
    dataDir,
    async login(name) {
      const child = spawn(binary, [...globalArgs, "login", "--name", name], {
        cwd: dataDir,
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      const finished = once(child, "exit").then(([code]) => ({
        code: code as number | null,
        output,
      }));
      const prompt = Promise.withResolvers<{ verificationUrl: string; userCode: string }>();
      const read = (chunk: Buffer) => {
        output += chunk.toString("utf8");
        // `show_approval()` in bins/daemon/src/device.rs.
        const match = /^Open (\S+)\nEnter code: (\S+)$/m.exec(output);
        if (match) prompt.resolve({ verificationUrl: match[1], userCode: match[2] });
      };
      child.stdout.on("data", read);
      child.stderr.on("data", read);
      child.once("error", prompt.reject);
      void finished.then(({ code }) =>
        prompt.reject(
          new Error(`aitd login exited (${code}) without an approval prompt:\n${output}`),
        ),
      );
      return { ...(await prompt.promise), finished };
    },
    start() {
      if (running) throw new Error("aitd run is already running");
      unexpectedExit = null;
      const log = createWriteStream(path.join(dataDir, "server.log"), { flags: "a" });
      const child = spawn(binary, [...globalArgs, "--listen", listen, "run"], {
        cwd: dataDir,
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      child.stdout.pipe(log, { end: false });
      child.stderr.pipe(log, { end: false });
      child.once("close", () => log.end());
      child.once("exit", (code, signal) => {
        if (running === child) unexpectedExit = `aitd run exited (${signal ?? code})`;
      });
      running = child;
    },
    async stop() {
      const child = running;
      running = null;
      await killProcessTree(child);
    },
    async status() {
      if (unexpectedExit) throw new Error(`${unexpectedExit}; see ${dataDir}/server.log`);
      const { stdout } = await run(binary, [...globalArgs, "status", "--json"], { env });
      return JSON.parse(stdout) as AitdStatus;
    },
    async dispose() {
      const child = running;
      running = null;
      await killProcessTree(child);
      await rm(fixtures, { recursive: true, force: true });
      if (process.env.E2E_KEEP_AIT_DATA !== "1")
        await rm(dataDir, { recursive: true, force: true });
    },
  };
}
