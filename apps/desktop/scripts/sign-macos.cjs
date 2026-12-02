const fs = require("node:fs");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const { signAsync } = require("@electron/osx-sign");

exports.default = async function signMacos(options, packager) {
  const identity = options.identity || "-";
  if (identity === "-" && packager?.forceCodeSigning)
    throw new Error("A signing identity is required when forceCodeSigning is enabled");
  const metadata = path.join(options.app, "Contents", "Resources", "quota-widget");
  const config = JSON.parse(fs.readFileSync(path.join(metadata, "config.json"), "utf8"));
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
  const extensionRoot = path.resolve(extension);
  const bridge = path.resolve(options.app, "Contents", "MacOS", "ait-widget-bridge");
  const ignoreRules = [options.ignore ?? []].flat();
  await signAsync({
    ...options,
    identity,
    // osx-sign 1.3.3 drops an array of ignore rules while validating its options.
    ignore(file) {
      const resolved = path.resolve(file);
      if (resolved === extensionRoot || resolved.startsWith(extensionRoot + path.sep)) return true;
      return ignoreRules.some((rule) =>
        typeof rule === "function" ? rule(file) : file.match(rule),
      );
    },
    optionsForFile(file) {
      const original = originalOptions ? originalOptions(file) : {};
      if (path.resolve(file) === bridge)
        return { ...original, entitlements: path.join(metadata, "bridge.entitlements") };
      return original;
    },
  });
  const signedEntitlements = execFileSync("codesign", [
    "--display",
    "--entitlements",
    "-",
    "--xml",
    extension,
  ]);
  const entitlements = JSON.parse(
    execFileSync("plutil", ["-convert", "json", "-o", "-", "--", "-"], {
      input: signedEntitlements,
      encoding: "utf8",
    }),
  );
  const groups = entitlements["com.apple.security.application-groups"];
  if (
    entitlements["com.apple.security.app-sandbox"] !== true ||
    !Array.isArray(groups) ||
    !groups.includes(config.appGroup)
  ) {
    throw new Error("Signed widget extension is missing its sandbox or App Group entitlement");
  }
};
