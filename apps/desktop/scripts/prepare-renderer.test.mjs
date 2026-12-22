import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, test, vi } from "vitest";
import { prepareRenderer, stageRenderer } from "./prepare-renderer.mjs";

afterEach(() => vi.unstubAllEnvs());

function fixture(onTestFinished) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ait-renderer-"));
  onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
  const input = { source: path.join(root, "ui"), directory: path.join(root, "dist") };
  for (const directory of Object.values(input)) fs.mkdirSync(directory);
  fs.writeFileSync(path.join(input.directory, "stale.js"), "stale");
  return input;
}

test("staging replaces an earlier export with the prebuilt one", ({ onTestFinished }) => {
  const input = fixture(onTestFinished);
  fs.mkdirSync(path.join(input.source, "_expo"));
  fs.writeFileSync(path.join(input.source, "index.html"), "ui");
  fs.writeFileSync(path.join(input.source, "_expo/index.js"), "bundle");
  stageRenderer(input);
  assert.deepEqual(fs.readdirSync(input.directory).toSorted(), ["_expo", "index.html"]);
  assert.equal(fs.readFileSync(path.join(input.directory, "_expo/index.js"), "utf8"), "bundle");
});

test("an incomplete prebuilt export fails and keeps the earlier one", ({ onTestFinished }) => {
  const input = fixture(onTestFinished);
  assert.throws(() => stageRenderer(input), /No exported desktop UI/);
  assert.deepEqual(fs.readdirSync(input.directory), ["stale.js"]);
});

test("without a prebuilt export the desktop UI is built locally", () => {
  vi.stubEnv("AIT_DESKTOP_UI_DIST", "");
  const scripts = [];
  prepareRenderer((script) => scripts.push(script));
  assert.deepEqual(scripts, ["build:desktop-assets"]);
});

test("a prebuilt export only compiles the workspace packages", ({ onTestFinished }) => {
  vi.stubEnv("AIT_DESKTOP_UI_DIST", fixture(onTestFinished).source);
  const scripts = [];
  // The fixture has no index.html, so this stops before touching apps/mobile/dist.
  assert.throws(() => prepareRenderer((script) => scripts.push(script)), /No exported desktop UI/);
  assert.deepEqual(scripts, ["build:ui-deps"]);
});
