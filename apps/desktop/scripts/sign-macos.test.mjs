import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { test, vi } from "vitest";

const require = createRequire(import.meta.url);

function harness(
  appGroup = "ABCDEFGHIJ.dev.ait.desktop.quota",
  signatureTeam = "ABCDEFGHIJ",
  signedEntitlements = {
    "com.apple.security.app-sandbox": true,
    "com.apple.security.application-groups": [appGroup],
  },
) {
  const calls = [];
  const exports = {};
  const mocks = {
    "node:fs": {
      readFileSync: () => JSON.stringify({ appGroup, signed: false }),
      writeFileSync: (_file, data) => calls.push(["config", JSON.parse(data)]),
    },
    "node:path": path,
    "node:child_process": {
      execFileSync: (command, args, options) => {
        calls.push([command, args, options]);
        if (command === "plutil") return JSON.stringify(signedEntitlements);
        if (args.includes("--display")) return Buffer.from("signed extension entitlements");
      },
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
  assert.ok(calls[0][1].some((argument) => argument.endsWith("extension.entitlements")));
  assert.equal(calls[1][1].signed, true);
  const options = calls[2][1];
  assert.equal(calls[3][0], "codesign");
  assert.ok(calls[3][1].includes("--xml"));
  assert.ok(calls[3][1].at(-1).endsWith("AitQuota.appex"));
  assert.equal(calls[4][2].input.toString(), "signed extension entitlements");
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

test("osx-sign preserves the extension signature and signs its sibling bridge", async ({
  onTestFinished,
}) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ait-osx-sign-"));
  onTestFinished(() => fs.rmSync(temp, { recursive: true, force: true }));
  const app = path.join(temp, "Ait.app");
  const contents = path.join(app, "Contents");
  const metadata = path.join(contents, "Resources", "quota-widget");
  fs.mkdirSync(metadata, { recursive: true });
  const appGroup = "UNSIGNED00.dev.ait.desktop.quota";
  fs.writeFileSync(path.join(metadata, "config.json"), JSON.stringify({ appGroup }));
  const extension = path.join(contents, "PlugIns", "AitQuota.appex");
  const widget = path.join(extension, "Contents", "MacOS", "AitQuota");
  const bridge = path.join(contents, "MacOS", "ait-widget-bridge");
  const driver = path.join(contents, "Library", "Driver.kext");
  const argsByFile = new Map();
  const exec = vi
    .spyOn(childProcess, "execFile")
    .mockImplementation((command, args, _options, callback) => {
      assert.equal(command, "codesign");
      if (args.includes("--force")) argsByFile.set(args.at(-1), args);
      callback(null, "", "");
    });
  onTestFinished(() => exec.mockRestore());
  const sync = vi.spyOn(childProcess, "execFileSync").mockImplementation((command) =>
    command === "plutil"
      ? JSON.stringify({
          "com.apple.security.app-sandbox": true,
          "com.apple.security.application-groups": [appGroup],
        })
      : Buffer.alloc(0),
  );
  onTestFinished(() => sync.mockRestore());
  const { default: sign } = require("./sign-macos.cjs");
  await sign({
    app,
    platform: "darwin",
    identityValidation: false,
    preAutoEntitlements: false,
    preEmbedProvisioningProfile: false,
    binaries: [widget, bridge, driver],
    ignore: (file) => file === driver,
  });
  assert.deepEqual([...argsByFile.keys()].sort(), [app, bridge].sort());
  assert.ok(argsByFile.get(bridge).at(-2).endsWith("bridge.entitlements"));
});

test("preserves ignore rules electron-builder passes in", async () => {
  for (const ignore of [/\.kext$/, "\\.kext$", (file) => file.endsWith(".kext"), [/\.kext$/]]) {
    const { sign, calls } = harness();
    await sign({ app: "/Ait.app", identity: "developer", ignore });
    const options = calls[2][1];
    assert.ok(options.ignore("/Ait.app/Contents/Library/Driver.kext"));
    assert.ok(options.ignore("/Ait.app/Contents/PlugIns/AitQuota.appex/Contents/MacOS/AitQuota"));
    assert.ok(!options.ignore("/Ait.app/Contents/MacOS/Ait"));
    assert.ok(
      !options.ignore("/Ait.app/Contents/PlugIns/AitQuota.appex.backup/Contents/MacOS/AitQuota"),
    );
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
  for (const identity of [undefined, "-"]) {
    const { sign, calls } = harness();
    await sign({ app: "/Ait.app", identity });
    assert.equal(calls[1][1].signed, false);
    assert.equal(calls[2][1].identity, "-");
    await assert.rejects(
      sign({ app: "/Ait.app", identity }, { forceCodeSigning: true }),
      /identity is required/,
    );
  }
});

test("rejects final signatures missing the sandbox or expected App Group", async () => {
  for (const entitlements of [
    {
      "com.apple.security.app-sandbox": true,
      "com.apple.security.application-groups": ["OTHER.group"],
    },
    { "com.apple.security.application-groups": ["ABCDEFGHIJ.dev.ait.desktop.quota"] },
  ]) {
    const { sign } = harness(undefined, undefined, entitlements);
    await assert.rejects(
      sign({ app: "/Ait.app", identity: "developer" }),
      /missing its sandbox or App Group/,
    );
  }
});
