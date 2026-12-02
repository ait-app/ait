const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { writeWidgetLocalizations } = require("./build-quota-locales.cjs");

function widgetConfiguration({ teamId, bundleId = "dev.ait.desktop" }) {
  if (teamId && !/^[A-Z0-9]{10}$/.test(teamId))
    throw new Error("APPLE_TEAM_ID must be a ten-character Apple team identifier");
  if (!/^[a-zA-Z0-9.-]+$/.test(bundleId)) throw new Error("Invalid widget bundle identifier");
  return {
    appGroup: `${teamId || "UNSIGNED00"}.${bundleId}.quota`,
    bundleId: `${bundleId}.quota-widget`,
    signed: Boolean(teamId),
  };
}

function plist(values) {
  return `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict>${values}</dict></plist>`;
}

function buildWidgets({ appPath, arch, version, bundleId, teamId = process.env.APPLE_TEAM_ID }) {
  if (process.platform !== "darwin") throw new Error("WidgetKit builds require macOS and Xcode");
  const config = widgetConfiguration({ teamId, bundleId });
  const source = path.resolve(__dirname, "../macos");
  const resources = path.join(appPath, "Contents", "Resources");
  const metadata = path.join(resources, "quota-widget");
  const extension = path.join(appPath, "Contents", "PlugIns", "AitQuota.appex", "Contents");
  fs.mkdirSync(path.join(extension, "MacOS"), { recursive: true });
  writeWidgetLocalizations(path.join(extension, "Resources"));
  fs.mkdirSync(path.join(appPath, "Contents", "MacOS"), { recursive: true });
  fs.mkdirSync(metadata, { recursive: true });
  const generated = path.join(metadata, "WidgetConfig.swift");
  fs.writeFileSync(generated, `enum WidgetConfig { static let appGroup = "${config.appGroup}" }\n`);
  const groups = `<key>com.apple.security.application-groups</key><array><string>${config.appGroup}</string></array>`;
  fs.writeFileSync(path.join(metadata, "bridge.entitlements"), plist(groups));
  fs.writeFileSync(
    path.join(metadata, "extension.entitlements"),
    plist(`<key>com.apple.security.app-sandbox</key><true/>${groups}`),
  );
  fs.writeFileSync(
    path.join(metadata, "config.json"),
    JSON.stringify({ ...config, signed: false }),
  );
  const appInfo = path.join(appPath, "Contents", "Info.plist");
  const bundleVersion = (key) => {
    if (fs.existsSync(appInfo)) {
      return execFileSync("plutil", ["-extract", key, "raw", "-o", "-", appInfo], {
        encoding: "utf8",
      }).trim();
    }
    const fallback = /^([0-9]+(?:\.[0-9]+){0,2})(?:-beta\.[0-9]+)?$/.exec(version);
    if (!fallback) throw new Error("Widget version must provide a numeric bundle version");
    return fallback[1];
  };
  const xmlEscape = (value) =>
    value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  fs.writeFileSync(
    path.join(extension, "Info.plist"),
    plist(`
<key>CFBundleIdentifier</key><string>${config.bundleId}</string>
<key>CFBundleName</key><string>Ait</string>
<key>CFBundleDisplayName</key><string>Ait Plan Quota</string>
<key>CFBundleDevelopmentRegion</key><string>en</string>
<key>CFBundleExecutable</key><string>AitQuota</string>
<key>CFBundlePackageType</key><string>XPC!</string>
<key>CFBundleVersion</key><string>${xmlEscape(bundleVersion("CFBundleVersion"))}</string>
<key>CFBundleShortVersionString</key><string>${xmlEscape(bundleVersion("CFBundleShortVersionString"))}</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>NSExtension</key><dict><key>NSExtensionPointIdentifier</key><string>com.apple.widgetkit-extension</string></dict>`),
  );
  const architectures =
    arch === "universal" ? ["arm64", "x86_64"] : [arch === "x64" ? "x86_64" : arch];
  if (architectures.some((value) => !["arm64", "x86_64"].includes(value)))
    throw new Error("Unsupported widget architecture");
  const sdk = execFileSync("xcrun", ["--sdk", "macosx", "--show-sdk-path"], {
    encoding: "utf8",
  }).trim();
  for (const [name, entry, destination, extensionOnly] of [
    ["AitQuota", "QuotaWidget.swift", path.join(extension, "MacOS", "AitQuota"), true],
    [
      "ait-widget-bridge",
      "WidgetBridge.swift",
      path.join(appPath, "Contents", "MacOS", "ait-widget-bridge"),
      false,
    ],
  ]) {
    const outputs = architectures.map((architecture) => {
      const output = path.join(metadata, `${name}-${architecture}`);
      execFileSync(
        "xcrun",
        [
          "swiftc",
          "-parse-as-library",
          "-O",
          "-sdk",
          sdk,
          "-target",
          `${architecture}-apple-macosx14.0`,
          "-module-cache-path",
          path.join(metadata, "module-cache"),
          ...(extensionOnly ? ["-application-extension"] : []),
          path.join(source, "QuotaSnapshot.swift"),
          generated,
          path.join(source, entry),
          "-o",
          output,
        ],
        { stdio: "inherit" },
      );
      return output;
    });
    if (outputs.length === 1) fs.renameSync(outputs[0], destination);
    else {
      execFileSync("xcrun", ["lipo", "-create", ...outputs, "-output", destination]);
      outputs.forEach((output) => fs.unlinkSync(output));
    }
  }
  fs.unlinkSync(generated);
  fs.rmSync(path.join(metadata, "module-cache"), { recursive: true, force: true });
  return config;
}

module.exports = { widgetConfiguration, buildWidgets };

if (require.main === module) {
  const appPath = process.argv[2];
  if (!appPath) throw new Error("Usage: node build-widgets.cjs <Ait.app> [arm64|x64|universal]");
  buildWidgets({
    appPath: path.resolve(appPath),
    arch: process.argv[3] || process.arch,
    version: require("../package.json").version,
  });
}
