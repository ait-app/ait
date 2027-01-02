const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const readAppConfig = require("./read-app-config.cjs");
const withFabricCommits = require("./with-ios-fabric-commits");
const { configureSceneAppDelegate } = require("./with-ios-scene-lifecycle");
const {
  configurePasteInputAppDelegate,
  configurePasteInputBridgingHeader,
} = require("./with-paste-input");
const { configureFabricCommitsAppDelegate, configureFabricCommitsBridgingHeader } =
  withFabricCommits;

const template = execFileSync(
  "tar",
  [
    "-xOzf",
    path.join(path.dirname(require.resolve("expo/package.json")), "template.tgz"),
    "package/ios/HelloWorld/AppDelegate.swift",
  ],
  { encoding: "utf8" },
);

function readProject(file) {
  return fs.readFileSync(path.join(__dirname, "../ios", file), "utf8");
}

function count(contents, text) {
  return contents.split(text).length - 1;
}

function assertCallBoundsTheFirstRuntime(appDelegate) {
  assert.equal(count(appDelegate, "AitBoundFabricCommitRetries"), 1);
  assert.match(
    appDelegate,
    /let factory = ExpoReactNativeFactory\(delegate: delegate\)\n    AitBoundFabricCommitRetries\(\)\n/,
  );
  const call = appDelegate.indexOf("AitBoundFabricCommitRetries()");
  assert.ok(appDelegate.indexOf("factory.startReactNative(") > call);
}

test("the app registers the iOS Fabric commit plugin", () => {
  assert.ok(readAppConfig().plugins.includes(withFabricCommits));
});

test("the retry bound is installed between factory creation and React Native startup", () => {
  const result = configureFabricCommitsAppDelegate(template);
  assertCallBoundsTheFirstRuntime(result);
  assert.equal(configureFabricCommitsAppDelegate(result), result);
});

test("the call composes with the other AppDelegate plugins", () => {
  // Expo runs the mods of one file in reverse registration order; cover both directions.
  const steps = [
    configurePasteInputAppDelegate,
    configureSceneAppDelegate,
    configureFabricCommitsAppDelegate,
  ];
  for (const order of [steps, steps.toReversed()]) {
    const configure = (input) => order.reduce((contents, step) => step(contents), input);
    const result = configure(template);
    assertCallBoundsTheFirstRuntime(result);
    assert.equal(configure(result), result);
  }
});

test("the bridging header declares the function once", () => {
  const result = configureFabricCommitsBridgingHeader(configurePasteInputBridgingHeader("//\n"));
  assert.equal(count(result, "void AitBoundFabricCommitRetries(void);\n"), 1);
  assert.equal(configureFabricCommitsBridgingHeader(result), result);
});

test("an unexpected AppDelegate fails prebuild", () => {
  const creation = "    let factory = ExpoReactNativeFactory(delegate: delegate)\n";
  for (const broken of [
    template.replace(creation, "    let factory = otherFactory()\n"),
    template + creation,
    template.replace("#if os(iOS)", "AitBoundFabricCommitRetries()\n#if os(iOS)"),
  ]) {
    assert.throws(() => configureFabricCommitsAppDelegate(broken), /Unexpected Expo AppDelegate/);
  }
});

test("a non-Swift AppDelegate fails prebuild", async () => {
  const config = withFabricCommits({ name: "Ait", slug: "ait" });
  await assert.rejects(
    async () =>
      config.mods.ios.appDelegate({
        ...config,
        modRequest: { nextMod: (modConfig) => modConfig },
        modResults: { language: "objc", contents: template },
      }),
    /require a Swift AppDelegate/,
  );
});

test("the committed iOS project matches the plugin", () => {
  const appDelegate = readProject("Ait/AppDelegate.swift");
  assertCallBoundsTheFirstRuntime(appDelegate);
  assert.equal(configureFabricCommitsAppDelegate(appDelegate), appDelegate);
  assert.equal(
    readProject("Ait/AitFabricCommits.mm"),
    fs.readFileSync(path.join(__dirname, "ios/AitFabricCommits.mm"), "utf8"),
  );
  assert.equal(
    count(readProject("Ait/Ait-Bridging-Header.h"), "void AitBoundFabricCommitRetries(void);"),
    1,
  );
  const project = readProject("Ait.xcodeproj/project.pbxproj");
  const sources = project.slice(
    project.indexOf("/* Begin PBXSourcesBuildPhase section */"),
    project.indexOf("/* End PBXSourcesBuildPhase section */"),
  );
  assert.equal(count(sources, "/* AitFabricCommits.mm in Sources */"), 1);
  // Without an Objective-C++ file type Xcode does not know to compile the file.
  const reference = project
    .split("\n")
    .filter((line) => line.includes("isa = PBXFileReference;") && line.includes(".mm"));
  assert.equal(reference.length, 1);
  assert.match(reference[0], /path = "?Ait\/AitFabricCommits\.mm"?;/);
  assert.match(reference[0], /lastKnownFileType = sourcecode\.cpp\.objcpp;/);
  assert.doesNotMatch(reference[0], /undefined/);
});
