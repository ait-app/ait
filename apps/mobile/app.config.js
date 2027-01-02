const fs = require("node:fs");
const path = require("node:path");
const pkg = require("./package.json");
const { sourceVersion } = require("../../scripts/source-version.cjs");
const { releasedChangelog } = require("./released-changelog.cjs");
const easProjectIdentity = require("./eas.json").build.ait.env;
const { colors: brandColors } = require("../../assets/brand/ait-mark.json");
const withAndroidAsyncStorageSize = require("./plugins/with-android-async-storage-size");
const withAndroidHermesO0 = require("./plugins/with-android-hermes-o0");
const withAndroidFabricCommits = require("./plugins/with-android-fabric-commits");
const withAndroidFoldableConfig = require("./plugins/with-android-foldable-config");
const withAndroidOptionalPortrait = require("./plugins/with-android-optional-portrait");
const withAndroidProfileable = require("./plugins/with-android-profileable");
const withAndroidReleaseOptimization = require("./plugins/with-android-release-optimization");
const withAccountRelayWebSocket = require("./plugins/with-account-relay-websocket");
const withFdroidAutolinking = require("./plugins/with-fdroid-autolinking");
const withPasteInput = require("./plugins/with-paste-input");
const withIosSceneLifecycle = require("./plugins/with-ios-scene-lifecycle");
const withIosFabricCommits = require("./plugins/with-ios-fabric-commits");
const withIosPodDeploymentTarget = require("./plugins/with-ios-pod-deployment-target");
const withAndroidScroll = require("./modules/paseo-scroll/app.plugin");
const { getNativeReleaseVersion } = require("./native-release-version");
const appVariant = process.env.APP_VARIANT ?? "production";
const isFdroidBuild = process.env.PASEO_FDROID_BUILD === "1";
const isProfileBuild = process.env.PASEO_PROFILE_BUILD === "1";

const buildProfile = isFdroidBuild
  ? {
      androidPermissions: [
        "RECORD_AUDIO",
        "android.permission.RECORD_AUDIO",
        "android.permission.MODIFY_AUDIO_SETTINGS",
      ],
      fdroidPlugins: [withFdroidAutolinking],
      notificationPlugins: [],
    }
  : {
      androidPermissions: [
        "RECORD_AUDIO",
        "android.permission.RECORD_AUDIO",
        "android.permission.MODIFY_AUDIO_SETTINGS",
      ],
      fdroidPlugins: [],
      notificationPlugins: [
        [
          "expo-notifications",
          {
            icon: "./assets/images/notification-icon.png",
            color: brandColors.primary,
          },
        ],
      ],
    };

function resolveSecretFile(params) {
  const fromEnv = process.env[params.envKey];
  if (typeof fromEnv === "string" && fromEnv.trim().length > 0) {
    return fromEnv.trim();
  }

  const fallbackAbsolutePath = path.resolve(__dirname, params.fallbackRelativePath);
  if (fs.existsSync(fallbackAbsolutePath)) {
    return params.fallbackRelativePath;
  }

  return undefined;
}

const variants = {
  production: {
    name: "Ait",
    packageId: "dev.ait.mobile",
    googleServicesFile: resolveSecretFile({
      envKey: "GOOGLE_SERVICES_FILE_PROD",
      fallbackRelativePath: "./.secrets/google-services.prod.json",
    }),
    googleServiceInfoPlist: resolveSecretFile({
      envKey: "GOOGLE_SERVICE_INFO_PLIST_PROD",
      fallbackRelativePath: "./.secrets/GoogleService-Info.prod.plist",
    }),
  },
  development: {
    name: "Ait Debug",
    packageId: "dev.ait.mobile.debug",
    googleServicesFile: resolveSecretFile({
      envKey: "GOOGLE_SERVICES_FILE_DEBUG",
      fallbackRelativePath: "./.secrets/google-services.debug.json",
    }),
    googleServiceInfoPlist: resolveSecretFile({
      envKey: "GOOGLE_SERVICE_INFO_PLIST_DEBUG",
      fallbackRelativePath: "./.secrets/GoogleService-Info.debug.plist",
    }),
  },
};

const variant = variants[appVariant] ?? variants.production;
const nativeReleaseVersion = getNativeReleaseVersion(pkg.version);

export default {
  expo: {
    name: variant.name,
    slug: process.env.EXPO_SLUG || easProjectIdentity.EXPO_SLUG,
    version: nativeReleaseVersion.appVersion,
    orientation: "portrait",
    icon: "./assets/images/icon.png",
    scheme: "ait",
    userInterfaceStyle: "automatic",
    newArchEnabled: true,
    ios: {
      supportsTablet: true,
      infoPlist: {
        NSMicrophoneUsageDescription: "This app needs access to the microphone for voice commands.",
        ITSAppUsesNonExemptEncryption: false,
      },
      bundleIdentifier: process.env.IOS_BUNDLE_IDENTIFIER || variant.packageId,
      ...(process.env.APPLE_TEAM_ID ? { appleTeamId: process.env.APPLE_TEAM_ID } : {}),
      ...(variant.googleServiceInfoPlist
        ? { googleServicesFile: variant.googleServiceInfoPlist }
        : {}),
      buildNumber: nativeReleaseVersion.iosBuildNumber,
    },
    android: {
      adaptiveIcon: {
        backgroundColor: brandColors.canvas,
        foregroundImage: "./assets/images/android-icon-foreground.png",
      },
      edgeToEdgeEnabled: true,
      predictiveBackGestureEnabled: true,
      softwareKeyboardLayoutMode: "resize",
      // Allow HTTP connections for local network hosts (required for release builds)
      usesCleartextTraffic: true,
      permissions: buildProfile.androidPermissions,
      package: variant.packageId,
      versionCode: nativeReleaseVersion.androidVersionCode,
      ...(variant.googleServicesFile ? { googleServicesFile: variant.googleServicesFile } : {}),
    },
    web: {
      output: "single",
      favicon: "./assets/images/favicon.png",
    },
    autolinking: {
      searchPaths: ["../../node_modules", "./node_modules"],
    },
    plugins: [
      "expo-router",
      withAndroidReleaseOptimization,
      withAndroidFabricCommits,
      withAndroidFoldableConfig,
      withAndroidOptionalPortrait,
      withPasteInput,
      withIosSceneLifecycle,
      withIosFabricCommits,
      withIosPodDeploymentTarget,
      withAndroidScroll,
      withAccountRelayWebSocket,
      "expo-secure-store",
      "expo-web-browser",
      [withAndroidAsyncStorageSize, 64],
      ...(process.env.AIT_ANDROID_HERMES_O0 === "1" ? [withAndroidHermesO0] : []),
      [
        "expo-splash-screen",
        {
          image: "./assets/images/splash-icon.png",
          imageWidth: 200,
          resizeMode: "contain",
          backgroundColor: brandColors.canvas,
          dark: {
            image: "./assets/images/splash-icon-dark.png",
            backgroundColor: "#000000",
          },
        },
      ],
      ...buildProfile.notificationPlugins,
      [
        "expo-image-picker",
        {
          cameraPermission: "Allow $(PRODUCT_NAME) to take photos to attach to your messages.",
          photosPermission:
            "Allow $(PRODUCT_NAME) to access your photos to attach to your messages.",
        },
      ],
      "expo-audio",
      [
        "expo-gradle-jvmargs",
        {
          xmx: "4096m",
          maxMetaspace: "1024m",
        },
      ],
      [
        "expo-build-properties",
        {
          ios: {
            // The bundled Skia binaries require iOS 16 or newer.
            deploymentTarget: "16.0",
          },
          android: {
            minSdkVersion: 29,
            kotlinVersion: "2.1.20",
            enableMinifyInReleaseBuilds: true,
            enableShrinkResourcesInReleaseBuilds: true,
            // SDK 54 needs this upstream fix for reflected options (SecureStore, FileSystem, etc.).
            // https://github.com/expo/expo/pull/51206
            extraProguardRules: "-keep @interface expo.modules.kotlin.records.Field { *; }",
            // Allow HTTP connections for local network hosts in release builds
            usesCleartextTraffic: true,
          },
        },
      ],
      ...buildProfile.fdroidPlugins,
      ...(isProfileBuild ? [withAndroidProfileable] : []),
    ],
    experiments: {
      typedRoutes: true,
      ...(process.env.AIT_WEB_BASE_PATH ? { baseUrl: process.env.AIT_WEB_BASE_PATH } : {}),
      reactCompiler: true,
      autolinkingModuleResolution: true,
    },
    extra: {
      buildVersion:
        process.env.AIT_WEB_PLATFORM === "electron" || process.env.AIT_BUILD_VERSION
          ? sourceVersion(pkg.version, __dirname)
          : undefined,
      changelog: releasedChangelog(
        fs.readFileSync(path.resolve(__dirname, "../../CHANGELOG.md"), "utf8"),
      ),
      fdroidBuild: isFdroidBuild,
      profileBuild: isProfileBuild,
      router: {},
      eas: { projectId: process.env.EAS_PROJECT_ID || easProjectIdentity.EAS_PROJECT_ID },
    },
    owner: process.env.EXPO_OWNER || easProjectIdentity.EXPO_OWNER,
  },
};
