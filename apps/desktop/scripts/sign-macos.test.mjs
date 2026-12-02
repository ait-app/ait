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

function ignored(options, file) {
  return options.ignore.some((ignore) =>
    typeof ignore === "function" ? ignore(file) : file.match(ignore),
  );
}

test("keeps the separately signed extension out of the delegated Electron pass", async () => {
  const { sign, calls } = harness();
  await sign({ app: "/Ait.app", identity: "developer" });
  const options = calls[2][1];
  const extension = "/Ait.app/Contents/PlugIns/AitQuota.appex";
  assert.ok(ignored(options, extension));
  assert.ok(ignored(options, `${extension}/Contents/MacOS/AitQuota`));
  assert.ok(!ignored(options, "/Ait.app/Contents/MacOS/Ait"));
  assert.ok(!ignored(options, "/Ait.app/Contents/MacOS/ait-widget-bridge"));
  assert.ok(!ignored(options, `${extension}.backup/Contents/MacOS/AitQuota`));
  assert.ok(!ignored(options, "/Ait.app"));
});

test("preserves ignore rules electron-builder passes in", async () => {
  for (const ignore of [/\.kext$/, "\\.kext$", (file) => file.endsWith(".kext"), [/\.kext$/]]) {
    const { sign, calls } = harness();
    await sign({ app: "/Ait.app", identity: "developer", ignore });
    const options = calls[2][1];
    assert.ok(ignored(options, "/Ait.app/Contents/Library/Driver.kext"));
    assert.ok(ignored(options, "/Ait.app/Contents/PlugIns/AitQuota.appex/Contents/MacOS/AitQuota"));
    assert.ok(!ignored(options, "/Ait.app/Contents/MacOS/Ait"));
  }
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
