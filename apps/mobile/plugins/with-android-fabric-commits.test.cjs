const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const test = require("node:test");
const readAppConfig = require("./read-app-config.cjs");
const withFabricCommits = require("./with-android-fabric-commits");
const { configureFabricCommits } = withFabricCommits;
const template = execFileSync(
  "tar",
  [
    "-xOzf",
    path.join(path.dirname(require.resolve("expo/package.json")), "template.tgz"),
    "package/android/app/src/main/java/com/helloworld/MainApplication.kt",
  ],
  { encoding: "utf8" },
);

test("Android startup bounds Fabric retries before Expo starts the first runtime", () => {
  assert.ok(readAppConfig().plugins.includes(withFabricCommits));
  const result = configureFabricCommits(template);
  assert.equal(configureFabricCommits(result), result);
  assert.match(
    result,
    /IS_NEW_ARCHITECTURE_ENABLED &&\s+DefaultNewArchitectureEntryPoint.releaseLevel == ReleaseLevel.STABLE/,
  );
  assert.match(result, /ReactNativeFeatureFlagsProvider by stable/);
  assert.match(result, /override fun preventShadowTreeCommitExhaustion\(\): Boolean = true/);
  const override = result.indexOf("dangerouslyForceOverride(flags)");
  assert.ok(result.indexOf("loadReactNative(this)") < override);
  assert.ok(override < result.indexOf("ApplicationLifecycleDispatcher.onApplicationCreate(this)"));
  assert.equal(result.split("dangerouslyForceOverride").length, 2);
});

test("unexpected startup order cannot silently install flags in a live runtime", () => {
  for (const broken of [
    template.replace("loadReactNative(this)", "otherEntryPoint()"),
    template + "\n    loadReactNative(this)\n",
    template.replace("ApplicationLifecycleDispatcher.onApplicationCreate(this)", "startExpo()"),
  ]) {
    assert.throws(() => configureFabricCommits(broken), /Unexpected Expo startup order/);
  }
});
