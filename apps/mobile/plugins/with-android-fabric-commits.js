const { withMainApplication } = require("expo/config-plugins");

const marker = "// Ait Android Fabric commit progress";
const anchor = "    loadReactNative(this)\n";
// RN 0.81 installs its stable provider inside loadReactNative. Install the
// delegate once, on the application thread before Expo starts the first runtime.
// Keep the other stable flags, including the configured architecture options.
const setup = `    ${marker}
    if (BuildConfig.IS_NEW_ARCHITECTURE_ENABLED &&
        DefaultNewArchitectureEntryPoint.releaseLevel == ReleaseLevel.STABLE) {
      val stable = com.facebook.react.internal.featureflags.ReactNativeFeatureFlagsOverrides_RNOSS_Stable_Android(
        DefaultNewArchitectureEntryPoint.fabricEnabled,
        DefaultNewArchitectureEntryPoint.bridgelessEnabled,
        DefaultNewArchitectureEntryPoint.turboModulesEnabled
      )
      val flags = object : com.facebook.react.internal.featureflags.ReactNativeFeatureFlagsProvider by stable {
        override fun preventShadowTreeCommitExhaustion(): Boolean = true
      }
      // A competing animation can otherwise starve a Fabric state update indefinitely.
      com.facebook.react.internal.featureflags.ReactNativeFeatureFlags.dangerouslyForceOverride(flags)
        ?.let { android.util.Log.w("AitFabric", "Flags read before runtime startup: " + it) }
    }
`;

function configureFabricCommits(contents) {
  if (contents.includes(marker)) return contents;
  if (
    contents.split(anchor).length !== 2 ||
    contents.indexOf("ApplicationLifecycleDispatcher.onApplicationCreate(this)") <
      contents.indexOf(anchor)
  ) {
    throw new Error("Unexpected Expo startup order for Android Fabric feature flags");
  }
  return contents.replace(anchor, anchor + setup);
}

module.exports = (config) =>
  withMainApplication(config, (mod) => {
    if (mod.modResults.language !== "kt") throw new Error("Expected Kotlin MainApplication");
    mod.modResults.contents = configureFabricCommits(mod.modResults.contents);
    return mod;
  });
module.exports.configureFabricCommits = configureFabricCommits;
