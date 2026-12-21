const { createRequire } = require("node:module");
const path = require("node:path");

// getConfig strips plugin functions. Read the raw config with the app's Expo SDK
// so the prebuild tests can check which plugins the app registers.
const requireFromExpo = createRequire(require.resolve("expo/package.json"));
const { evalConfig } = requireFromExpo("@expo/config/build/evalConfig");

module.exports = function readAppConfig() {
  return evalConfig(path.resolve(__dirname, "../app.config.js"), null).config;
};
