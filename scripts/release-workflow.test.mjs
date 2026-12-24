import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { parse } from "yaml";

const readWorkflow = (name) =>
  parse(readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8"));
const workflow = readWorkflow("release.yml");
const cosWorkflow = readWorkflow("cos-upload.yml");

test("every release job builds the requested source with validated rebuild input", () => {
  assert.equal(workflow.env.SOURCE_REF, "${{ inputs.source_commit || inputs.tag || github.ref }}");
  assert.equal(workflow.env.RELEASE_TAG, "${{ inputs.tag || github.ref_name }}");
  for (const name of [
    "windows",
    "desktop-ui",
    "linux",
    "macos",
    "web-client",
    "android-play",
    "release",
  ]) {
    const steps = workflow.jobs[name].steps;
    const checkout = steps.find((step) => step.name === "Check out release source");
    assert.equal(checkout.with.ref, "${{ env.SOURCE_REF }}", name);
    if (name === "release") continue;
    const index = steps.findIndex((step) => step.name === "Validate rebuild source");
    assert(index >= 0 && index < steps.indexOf(checkout), name);
    const validate = steps[index];
    assert.equal(validate.if, "env.SOURCE_COMMIT != ''", name);
    for (const [commit, status] of [
      ["a".repeat(40), 0],
      ["main", 1],
      [`${"a".repeat(40)}\nmain`, 1],
    ]) {
      const result = spawnSync("bash", ["-e", "-c", validate.run], {
        env: { SOURCE_COMMIT: commit },
        encoding: "utf8",
      });
      assert.equal(result.status, status, `${name}: ${commit}`);
    }
  }
});

test("release builds check translations before building or publishing artifacts", () => {
  // Desktop packages ship the desktop-ui export, and publication waits for it through Windows.
  for (const [name, buildStep] of [
    ["web-client", "Build and check web client image"],
    ["desktop-ui", "Export desktop UI"],
    ["android-play", "Build shared UI dependencies"],
  ]) {
    const steps = workflow.jobs[name].steps;
    const install = steps.findIndex((step) => step.run === "npm ci");
    const check = steps.findIndex((step) => step.name === "Verify UI translations");
    const build = steps.findIndex((step) => step.name === buildStep);
    assert(install >= 0 && check > install && build > check, name);
    assert.equal(
      steps[check].run,
      "npm run test --workspace=@ait/mobile -- src/i18n/resources.test.ts",
      name,
    );
    assert.equal(steps[check].if, undefined, name);
    assert.equal(steps[check]["continue-on-error"], undefined, name);
  }
});

// GitHub rejects the whole workflow file when workflow or job env reads a context that only
// exists once a runner is assigned.
test("workflow and job env only read contexts available before a runner is assigned", () => {
  const scopes = [workflow, cosWorkflow].flatMap((file) => [
    ["workflow", file.env],
    ...Object.entries(file.jobs).map(([name, job]) => [name, job.env]),
  ]);
  for (const [scope, env] of scopes) {
    for (const [name, value] of Object.entries(env ?? {})) {
      for (const [expression] of String(value).matchAll(/\$\{\{.*?\}\}/g))
        assert.doesNotMatch(expression, /\b(runner|env|job|steps)\./, `${scope}: ${name}`);
    }
  }
});

test("desktop packages share one exported UI", () => {
  const { jobs } = workflow;
  const exporters = Object.keys(jobs).filter((name) =>
    jobs[name].steps.some((step) => step.run?.includes("build:desktop-assets")),
  );
  assert.deepEqual(exporters, ["desktop-ui"]);
  const upload = jobs["desktop-ui"].steps.find((step) =>
    step.uses?.startsWith("actions/upload-artifact@"),
  );
  // The release job publishes every ait-* artifact.
  assert.equal(upload.with.name, "desktop-ui");
  const consume = (job, packageStep) => {
    const { steps } = jobs[job];
    const download = steps.findIndex((step) => step.uses?.startsWith("actions/download-artifact@"));
    const pack = steps.findIndex((step) => step.name === packageStep);
    assert(download >= 0 && download < pack, job);
    assert.deepEqual(steps[download].with, { name: "desktop-ui", path: ".tmp/desktop-ui" }, job);
    return { steps, download, dist: steps[pack].env.AIT_DESKTOP_UI_DIST };
  };
  assert.equal(jobs.windows.needs, "desktop-ui");
  const windows = consume("windows", "Build Windows desktop without daemon");
  assert.equal(windows.steps[windows.download]["continue-on-error"], undefined);
  assert.equal(windows.dist, "${{ github.workspace }}/.tmp/desktop-ui");
  for (const [job, packageStep] of [
    ["linux", "Package Linux desktop"],
    ["macos", "Package, sign, and notarize macOS desktop"],
  ]) {
    // One runner compiles and packages without waiting; a missing UI falls back to a local export.
    assert.equal(jobs[job].needs, undefined, job);
    const { steps, download, dist } = consume(job, packageStep);
    const compile = steps.findIndex((step) => step.name === "Build release daemon only");
    assert(compile >= 0 && compile < download, job);
    assert.equal(steps[download]["continue-on-error"], true, job);
    assert(dist.includes(`steps.${steps[download].id}.outcome == 'success' &&`), job);
    assert(dist.endsWith("|| '' }}"), job);
  }
  for (const job of ["windows", "linux", "macos"]) {
    const { steps } = jobs[job];
    assert(!steps.some((step) => step.run === "npm ci" && !step.if), job);
    const install = steps.find((step) => step.name === "Install desktop packaging dependencies");
    assert.match(install.run, /npm run ci:desktop-packaging/, job);
    // Tags from before the slim install still build every UI dependency while packaging.
    assert.match(install.run, /else\n\s*npm ci\n/, job);
  }
  for (const job of ["linux", "macos"]) {
    const { steps } = jobs[job];
    const download = steps.findIndex((step) => step.id === "desktop-ui");
    const full = steps[download + 1];
    assert.equal(full.run, "npm ci", job);
    assert.equal(full.if, "steps.desktop-ui.outcome != 'success'", job);
  }
  const macRunners = Object.values(jobs).filter((job) => job["runs-on"].startsWith("macos"));
  assert.equal(macRunners.length, 1);
});

test("release publication waits for every desktop build and requires Windows assets", () => {
  assert.deepEqual(workflow.jobs.release.needs, ["linux", "macos", "windows"]);
  for (const name of workflow.jobs.release.needs)
    assert(workflow.jobs.release.if.includes(`needs.${name}.result == 'success'`), name);
  const verify = workflow.jobs.release.steps.find(
    (step) => step.name === "Verify assets and write checksums",
  );
  assert.match(verify.run, /--windows/);
});

test("Windows packaging builds no daemon and smokes the native client", () => {
  assert.equal(workflow.permissions.contents, "read");
  const job = workflow.jobs.windows;
  assert.equal(job["runs-on"], "windows-2025");
  assert.equal(job.permissions, undefined);
  const commands = job.steps.map((step) => step.run ?? "").join("\n");
  assert.match(commands, /npm run build:windows/);
  assert.match(commands, /windows-startup\.e2e\.mjs/);
  assert.match(commands, /release-assets\.mjs collect win/);
  assert.doesNotMatch(commands, /cargo|prepare-daemon|gh release/);
  assert(!job.steps.some((step) => step.uses?.includes("rust-toolchain")));
  assert(!JSON.stringify(job).includes("secrets."));
  assert.equal(
    job.steps.find((step) => step.uses?.startsWith("actions/upload-artifact")).with.name,
    "ait-windows-x64",
  );
});

function runStep(t, name, state, tag = "v0.1.1", builtAssets = []) {
  const step = workflow.jobs.release.steps.find((candidate) => candidate.name === name);
  assert(step, `Missing release step: ${name}`);
  const directory = mkdtempSync(path.join(tmpdir(), "ait-release-workflow-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const stateFile = path.join(directory, "state.json");
  const logFile = path.join(directory, "calls.jsonl");
  writeFileSync(stateFile, JSON.stringify({ tagExists: true, assets: [], ...state }));
  writeFileSync(logFile, "");
  mkdirSync(path.join(directory, "release-assets"));
  writeFileSync(path.join(directory, "release-assets", "artifact.bin"), "installer");
  for (const name of builtAssets)
    writeFileSync(path.join(directory, "release-assets", name), "apk");
  const executable = path.join(directory, "gh");
  writeFileSync(
    executable,
    `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.AIT_RELEASE_TEST_LOG, JSON.stringify(args) + "\\n");
const file = process.env.AIT_RELEASE_TEST_STATE;
const state = JSON.parse(fs.readFileSync(file, "utf8"));
if (args[0] !== "release") process.exit(9);
switch (args[1]) {
  case "view":
    if (!state.release) process.exit(1);
    if (args.includes("--json")) console.log(state.assets.join("\\n"));
    process.exit(0);
  case "create":
    if (state.release) process.exit(2);
    if (args.includes("--verify-tag") && !state.tagExists) process.exit(3);
    state.release = { draft: args.includes("--draft"), prerelease: args.includes("--prerelease") };
    state.assets = ["artifact.bin"];
    break;
  case "edit":
    if (!state.release) process.exit(4);
    if (args.includes("--draft=false")) state.release.draft = false;
    if (args.includes("--draft")) state.release.draft = true;
    break;
  case "upload":
    if (!state.release) process.exit(5);
    state.uploaded = true;
    break;
  case "download":
    if (state.assets.length === 0) process.exit(6);
    break;
  default:
    process.exit(7);
}
fs.writeFileSync(file, JSON.stringify(state));
`,
  );
  chmodSync(executable, 0o755);
  const result = spawnSync("bash", ["-e", "-o", "pipefail", "-c", step.run], {
    cwd: directory,
    encoding: "utf8",
    env: {
      PATH: `${directory}${path.delimiter}${process.env.PATH}`,
      RELEASE_TAG: tag,
      GITHUB_REPOSITORY: "ait-app/ait",
      AIT_RELEASE_TEST_STATE: stateFile,
      AIT_RELEASE_TEST_LOG: logFile,
    },
  });
  return {
    result,
    state: JSON.parse(readFileSync(stateFile, "utf8")),
    calls: readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse),
  };
}

const publishStep = "Create or repair GitHub Release";

test("a new stable release stops as a draft with uploaded installers", (t) => {
  const { result, state } = runStep(t, publishStep, { release: null });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(state.release, { draft: true, prerelease: false });
  assert.deepEqual(state.assets, ["artifact.bin"]);
});

test("a new beta remains a draft and cannot become the latest stable release", (t) => {
  const { result, state, calls } = runStep(t, publishStep, { release: null }, "v0.1.1-beta.1");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(state.release, { draft: true, prerelease: true });
  assert(calls.find((args) => args[1] === "create").includes("--latest=false"));
});

test("rerunning asset upload keeps an existing release draft awaiting review", (t) => {
  const { result, state, calls } = runStep(t, publishStep, { release: { draft: true } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(state.release.draft, true);
  assert.equal(state.uploaded, true);
  assert(!calls.some((args) => args[1] === "create"));
});

test("repairing an existing published release preserves its publication state", (t) => {
  const { result, state } = runStep(t, publishStep, { release: { draft: false } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(state.release.draft, false);
  assert.equal(state.uploaded, true);
});

test("release creation fails before uploading when the verified tag is absent", (t) => {
  const { result, state } = runStep(t, publishStep, { release: null, tagExists: false });
  assert.notEqual(result.status, 0);
  assert.equal(state.release, null);
});

test("an empty draft can be retried without attempting to download missing assets", (t) => {
  const { result, calls } = runStep(t, "Preserve previously published Android APK", {
    release: { draft: true },
  });
  assert.equal(result.status, 0, result.stderr);
  assert(!calls.some((args) => args[1] === "download"));
});

test("a freshly built APK is published instead of the previous one", (t) => {
  const apk = "Ait-0.1.1-android.apk";
  const { result, calls } = runStep(
    t,
    "Preserve previously published Android APK",
    { release: { draft: false }, assets: [apk, "SHA256SUMS"] },
    "v0.1.1",
    [apk],
  );
  assert.equal(result.status, 0, result.stderr);
  assert(!calls.some((args) => args[1] === "download"));
});

const cos = cosWorkflow.jobs["cos-beta"];
const cosStep = (name) => cos.steps.find((step) => step.name === name);

test("the last stable-tag job starts the COS upload workflow and cannot fail the run", (t) => {
  const start = workflow.jobs["cos-upload"];
  assert.deepEqual(start.needs, ["release", "android-apk"]);
  for (const [name, job] of Object.entries(workflow.jobs))
    assert(![job.needs ?? []].flat().includes("cos-upload"), name);
  // android-apk is skipped or fails without blocking; only a verified Release is required.
  assert.equal(
    start.if,
    "${{ !cancelled() && needs.release.result == 'success' && !contains(inputs.tag || github.ref_name, '-') }}",
  );
  assert.equal(start["continue-on-error"], true);
  assert.deepEqual(start.permissions, { actions: "write" });
  // The COS key and its tooling live only in the upload workflow.
  assert(!JSON.stringify(workflow).includes("COS_SECRET"));
  assert(!JSON.stringify(start).includes("secrets."));
  assert.equal(start.steps.length, 1);

  const directory = mkdtempSync(path.join(tmpdir(), "ait-release-workflow-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const log = path.join(directory, "gh.json");
  writeFileSync(
    path.join(directory, "gh"),
    `#!/usr/bin/env node\nrequire("node:fs").writeFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)));\n`,
  );
  chmodSync(path.join(directory, "gh"), 0o755);
  const result = spawnSync("bash", ["-e", "-c", start.steps[0].run], {
    encoding: "utf8",
    env: {
      PATH: `${directory}${path.delimiter}${process.env.PATH}`,
      RELEASE_TAG: "v0.1.1",
      GITHUB_REPOSITORY: "ait-app/ait",
      GITHUB_REF: "refs/tags/v0.1.1",
    },
  });
  assert.equal(result.status, 0, result.stderr);
  // The run's own ref, so a rerun from a fix branch also takes that branch's COS tooling.
  assert.deepEqual(JSON.parse(readFileSync(log, "utf8")), [
    "workflow",
    "run",
    "cos-upload.yml",
    "--repo",
    "ait-app/ait",
    "--ref",
    "refs/tags/v0.1.1",
    "-f",
    "tag=v0.1.1",
  ]);
});

test("the COS upload workflow only starts on request for one stable tag", () => {
  assert.deepEqual(Object.keys(cosWorkflow.on), ["workflow_dispatch"]);
  assert.equal(cosWorkflow.on.workflow_dispatch.inputs.tag.required, true);
  assert.equal(cosWorkflow.env.RELEASE_TAG, "${{ inputs.tag }}");
  assert.equal(cosWorkflow.permissions.contents, "read");
  assert.deepEqual(Object.keys(cosWorkflow.jobs), ["cos-beta"]);
  // A failed delivery fails its own run instead of hiding behind a successful release run.
  assert.equal(cos["continue-on-error"], undefined);
  assert.equal(cos.if, undefined);
  assert.deepEqual(cos.concurrency, {
    group: "release-cos-manifest",
    "cancel-in-progress": false,
    queue: "max",
  });
  const validate = cos.steps[0];
  assert.equal(validate.name, "Validate release tag");
  for (const [tag, status] of [
    ["v0.1.1", 0],
    ["v0.1.1-beta.1", 1],
    ["0.1.1", 1],
    ["main", 1],
    ["v0.1.1\nv0.1.2", 1],
  ]) {
    const result = spawnSync("bash", ["-e", "-c", validate.run], {
      env: { PATH: process.env.PATH, RELEASE_TAG: tag },
      encoding: "utf8",
    });
    assert.equal(result.status, status, tag);
  }
});

test("COS beta delivery runs workflow-commit tooling and keeps the key to the upload step", () => {
  const checkouts = cos.steps.filter((step) => step.uses?.startsWith("actions/checkout"));
  assert.deepEqual(
    checkouts.map((step) => step.with),
    [{ ref: "${{ github.workflow_sha }}", "persist-credentials": false }],
  );
  assert(cos.steps.some((step) => step.run === "npm ci --ignore-scripts"));
  assert(!cos.steps.some((step) => step.run === "npm ci"));
  const upload = cosStep("Upload to COS and publish beta channel");
  assert.deepEqual(
    cos.steps.filter((step) => JSON.stringify(step).includes("secrets.")),
    [upload],
  );
  assert.match(upload.run, /node scripts\/cos-release\.mjs "\$\{RELEASE_TAG#v\}" cos-assets/);
  for (const [id, key] of [
    ["", "key"],
    ["id", ""],
  ]) {
    const result = spawnSync("bash", ["-e", "-c", upload.run.replace(/^node .*$/m, "exit 7")], {
      env: {
        PATH: process.env.PATH,
        COS_SECRET_ID: id,
        COS_SECRET_KEY: key,
        RELEASE_TAG: "v0.1.1",
      },
      encoding: "utf8",
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /::error::COS_SECRET_ID and COS_SECRET_KEY are required/);
  }
});

test("COS beta delivery downloads the mirrored files from the Release itself", (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), "ait-release-workflow-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const log = path.join(directory, "gh.json");
  writeFileSync(
    path.join(directory, "gh"),
    `#!/usr/bin/env node\nrequire("node:fs").writeFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)));\n`,
  );
  chmodSync(path.join(directory, "gh"), 0o755);
  const result = spawnSync("bash", ["-e", "-c", cosStep("Download Release files").run], {
    cwd: directory,
    encoding: "utf8",
    env: {
      PATH: `${directory}${path.delimiter}${process.env.PATH}`,
      RELEASE_TAG: "v0.1.1",
      GITHUB_REPOSITORY: "ait-app/ait",
    },
  });
  assert.equal(result.status, 0, result.stderr);
  const args = JSON.parse(readFileSync(log, "utf8"));
  assert.deepEqual(args.slice(0, 7), [
    "release",
    "download",
    "v0.1.1",
    "--repo",
    "ait-app/ait",
    "--dir",
    "cos-assets",
  ]);
  assert.deepEqual(
    args.slice(7).filter((arg) => arg !== "--pattern"),
    [
      "SHA256SUMS",
      "latest-mac.yml",
      "Ait-0.1.1-macos-arm64.*",
      "Ait-0.1.1-daemon-*.tar.gz",
      "Ait-0.1.1-android.apk",
    ],
  );
  assert.equal(cos.permissions.contents, "write");
});
