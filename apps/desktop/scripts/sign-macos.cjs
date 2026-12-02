const fs = require("node:fs");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const { signAsync } = require("@electron/osx-sign");

exports.default = async function signMacos(options) {
  const metadata = path.join(options.app, "Contents", "Resources", "quota-widget");
  const config = JSON.parse(fs.readFileSync(path.join(metadata, "config.json"), "utf8"));
  const identity = options.identity || "-";
  if (identity !== "-" && config.appGroup.startsWith("UNSIGNED00."))
    throw new Error("Set APPLE_TEAM_ID when signing WidgetKit builds");
  const extension = path.join(options.app, "Contents", "PlugIns", "AitQuota.appex");
  execFileSync(
    "codesign",
    [
      "--force",
      "--sign",
      identity,
      "--entitlements",
      path.join(metadata, "extension.entitlements"),
      ...(identity === "-" ? [] : ["--options", "runtime", "--timestamp"]),
      ...(options.keychain ? ["--keychain", options.keychain] : []),
      extension,
    ],
    { stdio: "inherit" },
  );
  if (identity !== "-") {
    const signature = spawnSync("codesign", ["--display", "--verbose=4", extension], {
      encoding: "utf8",
    });
    const team = signature.stderr?.match(/^TeamIdentifier=(.+)$/m)?.[1];
    if (signature.status !== 0 || team !== config.appGroup.split(".")[0])
      throw new Error("Widget signature team does not match APPLE_TEAM_ID");
  }
  fs.writeFileSync(
    path.join(metadata, "config.json"),
    JSON.stringify({ ...config, signed: identity !== "-" }),
  );
  const originalOptions = options.optionsForFile;
  await signAsync({
    ...options,
    optionsForFile(file) {
      const original = originalOptions ? originalOptions(file) : {};
      if (file.endsWith("/MacOS/ait-widget-bridge"))
        return { ...original, entitlements: path.join(metadata, "bridge.entitlements") };
      return original;
    },
  });
};
