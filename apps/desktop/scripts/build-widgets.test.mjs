import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { test } from "vitest";
import { widgetConfiguration } from "./build-widgets.cjs";

test("team-scoped App Group matches the extension's containing app", () => {
  assert.deepEqual(widgetConfiguration({ teamId: "ABCDEFGHIJ" }), {
    appGroup: "ABCDEFGHIJ.dev.ait.desktop.quota",
    bundleId: "dev.ait.desktop.quota-widget",
    signed: true,
  });
  assert.equal(widgetConfiguration({}).signed, false);
});
test("rejects identifiers that could corrupt generated code or entitlements", () => {
  assert.throws(() => widgetConfiguration({ teamId: 'bad"' }));
  assert.throws(() => widgetConfiguration({ bundleId: "../../other" }));
});

test("beta widget builds use both version fields from the containing app", ({ onTestFinished }) => {
  const appPath = fs.mkdtempSync(path.join(os.tmpdir(), "ait-widget-build-"));
  onTestFinished(() => fs.rmSync(appPath, { recursive: true, force: true }));
  const contents = path.join(appPath, "Contents");
  fs.mkdirSync(contents);
  const appInfo = path.join(contents, "Info.plist");
  const versions = { CFBundleVersion: "184", CFBundleShortVersionString: "0.3.4-beta.1" };
  fs.writeFileSync(appInfo, JSON.stringify(versions));
  const mocks = {
    "node:fs": fs,
    "node:path": path,
    "./build-quota-locales.cjs": { writeWidgetLocalizations() {} },
    "node:child_process": {
      execFileSync(command, args) {
        if (command === "plutil") {
          assert.equal(args.at(-1), appInfo);
          return JSON.parse(fs.readFileSync(appInfo, "utf8"))[args[1]];
        }
        assert.equal(command, "xcrun");
        if (args.includes("--show-sdk-path")) return "/sdk";
        assert.equal(args[0], "swiftc");
        fs.writeFileSync(args.at(-1), "");
      },
    },
  };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(new URL("./build-widgets.cjs", import.meta.url), "utf8"), {
    module,
    __dirname: import.meta.dirname,
    process: { platform: "darwin", env: {} },
    require: (name) => mocks[name],
  });
  const build = () =>
    module.exports.buildWidgets({ appPath, arch: "arm64", version: "0.3.4-beta.1" });
  const widgetInfo = path.join(contents, "PlugIns", "AitQuota.appex", "Contents", "Info.plist");
  build();
  const plist = fs.readFileSync(widgetInfo, "utf8");
  for (const [key, value] of Object.entries(versions)) {
    assert.ok(plist.includes(`<key>${key}</key><string>${value}</string>`));
  }
  fs.unlinkSync(appInfo);
  build();
  assert.ok(
    fs
      .readFileSync(widgetInfo, "utf8")
      .includes("<key>CFBundleVersion</key><string>0.3.4</string>"),
  );
});
