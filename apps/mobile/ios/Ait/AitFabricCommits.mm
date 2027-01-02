// RN's ShadowTree::commit retries without bound while animation commits keep winning the
// race, which can starve a Fabric state update indefinitely. The flag below makes it commit
// under a lock after 3 failed attempts.

#import <Foundation/Foundation.h>

#include <react/featureflags/ReactNativeFeatureFlags.h>
#include <react/featureflags/ReactNativeFeatureFlagsOverridesOSSStable.h>

#include <memory>

namespace {

// Keep the other stable flags that RCTReactNativeFactory installs.
class AitFabricCommitFlags : public facebook::react::ReactNativeFeatureFlagsOverridesOSSStable {
 public:
  bool preventShadowTreeCommitExhaustion() override {
    return true;
  }
};

} // namespace

// AppDelegate calls this after creating the React Native factory, which installs the stable
// flags, and before React Native starts.
extern "C" void AitBoundFabricCommitRetries(void) {
  using facebook::react::ReactNativeFeatureFlags;

  // Canary and experimental builds keep their own flags.
  NSString *releaseLevel =
      [NSBundle.mainBundle objectForInfoDictionaryKey:@"ReactNativeReleaseLevel"];
  if (releaseLevel != nil && [releaseLevel caseInsensitiveCompare:@"stable"] != NSOrderedSame) {
    return;
  }
  // The factory installs the stable flags only for the bridgeless architecture.
  if (!ReactNativeFeatureFlags::enableBridgelessArchitecture()) {
    return;
  }

  // A second override() throws, so replace the installed provider.
  auto readFlags = ReactNativeFeatureFlags::dangerouslyForceOverride(
      std::make_unique<AitFabricCommitFlags>());
  // The check above always shows up here, so it alone is not worth a log line.
  if (readFlags.has_value() && *readFlags != "enableBridgelessArchitecture") {
    NSLog(
        @"[AitFabric] Flags read before the override"
         " (the override itself also reads enableBridgelessArchitecture): %s",
        readFlags->c_str());
  }
}
