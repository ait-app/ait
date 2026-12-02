import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { test } from "vitest";

function harness(appGroup = "ABCDEFGHIJ.dev.ait.desktop.quota", signatureTeam = "ABCDEFGHIJ") {
  const calls = [];
  const exports = {};
  const mocks = {
    "node:fs": {
      readFileSync: () => JSON.stringify({ appGroup, signed: false }),
      writeFileSync: (_file, data) => calls.push(["config", JSON.parse(data)]),
    },
    "node:path": path,
    "node:child_process": {
      execFileSync: (...args) => calls.push(["codesign", ...args]),
      spawnSync: () => ({ status: 0, stderr: `TeamIdentifier=${signatureTeam}\n` }),
    },
    "@electron/osx-sign": { signAsync: async (options) => calls.push(["electron", options]) },
  };
  vm.runInNewContext(fs.readFileSync(new URL("./sign-macos.cjs", import.meta.url), "utf8"), {
    exports,
    require: (name) => mocks[name],
  });
  return { sign: exports.default, calls };
}

test("signs sandboxed extension first and preserves Electron entitlements except for the bridge", async () => {
  const { sign, calls } = harness();
  await sign({
    app: "/Ait.app",
    identity: "developer",
    optionsForFile: () => ({ entitlements: "electron.plist", hardenedRuntime: true }),
  });
  assert.equal(calls[0][0], "codesign");
  assert.ok(calls[0][2].some((argument) => argument.endsWith("extension.entitlements")));
  assert.equal(calls[1][1].signed, true);
  const options = calls[2][1];
  assert.equal(
    options.optionsForFile("/Ait.app/Contents/MacOS/Ait").entitlements,
    "electron.plist",
  );
  assert.ok(
    options
      .optionsForFile("/Ait.app/Contents/MacOS/ait-widget-bridge")
      .entitlements.endsWith("bridge.entitlements"),
  );
});

test("rejects a signature from a different team and disables App Group writes for ad-hoc builds", async () => {
  await assert.rejects(
    harness(undefined, "DIFFERENT0").sign({ app: "/Ait.app", identity: "developer" }),
    /does not match/,
  );
  await assert.rejects(
    harness("UNSIGNED00.dev.ait.desktop.quota").sign({ app: "/Ait.app", identity: "developer" }),
    /APPLE_TEAM_ID/,
  );
  const { sign, calls } = harness();
  await sign({ app: "/Ait.app", identity: "-" });
  assert.equal(calls[1][1].signed, false);
});
