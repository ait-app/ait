#!/usr/bin/env node
// Exports the hosted browser client (ADR-188) for the static image in web-console/.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { availableParallelism, totalmem } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("..", import.meta.url));
const root = path.resolve(app, "../..");
const output = path.join(app, "web-console/dist");
const expo = createRequire(path.join(app, "package.json")).resolve("expo/bin/cli");
const env = {
  ...process.env,
  // Cold transforms of the generated protocol validator exceed Node's default
  // heap, so every Metro worker gets a 4 GiB budget.
  NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --max-old-space-size=4096`.trim(),
  AIT_WEB_PLATFORM: "web",
  EXPO_PUBLIC_AIT_CONSOLE: "1",
  EXPO_NO_DOTENV: "1",
  EXPO_NO_TELEMETRY: "1",
};
// Metro workers each run with the 4 GiB heap above. Give each one about 5 GiB of the machine and
// keep a core for the main process: a 16 GiB, 4-core CI runner gets 3 workers and peaks near
// 6.2 GiB, which exports in about 40% of the single-worker time; a 7 GiB runner keeps one.
// AIT_EXPORT_WORKERS overrides the estimate.
const GIB = 1024 ** 3;
const workers =
  Number.parseInt(process.env.AIT_EXPORT_WORKERS ?? "", 10) ||
  Math.max(1, Math.min(availableParallelism() - 1, Math.floor(totalmem() / (5 * GIB))));
// The client owns the site root; a sub-path build would break deep links and the login return.
delete env.AIT_WEB_BASE_PATH;

function run(command, args, cwd) {
  execFileSync(command, args, { cwd, env, stdio: "inherit" });
}

run("npm", ["run", "build:ui-deps"], root);
rmSync(output, { recursive: true, force: true });
// No --clear: metro.config.cjs keys the transform cache on the inlined EXPO_PUBLIC_* values, so
// desktop exports, which inline a different EXPO_PUBLIC_AIT_CONSOLE, never share entries with this one.
run(
  process.execPath,
  [expo, "export", "--platform", "web", "--output-dir", output, "--max-workers", String(workers)],
  app,
);
if (!existsSync(path.join(output, "index.html")))
  throw new Error("Web client export is missing index.html");

const { version } = JSON.parse(readFileSync(path.join(app, "package.json"), "utf8"));
const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
writeFileSync(
  path.join(output, "client-build.json"),
  `${JSON.stringify({ version, commit }, null, 2)}\n`,
);
console.log(`AIT web client ${version} (${commit}) exported to ${output}`);
