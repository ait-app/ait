import { defineConfig } from "@playwright/test";

// The new-user onboarding journey: the web client in console mode, a stand-in online service and
// a headless aitd. It has its own config because it needs a console-mode Metro and must not
// inherit the seeded direct host of the `browser` project. See e2e/README.md.
export default defineConfig({
  testDir: "./e2e/onboarding",
  globalSetup: "./e2e/onboarding/global-setup.ts",
  // Each navigation parses the unminified Metro bundle, and `aitd login` polls every 5 seconds.
  timeout: 120_000,
  expect: {
    timeout: 15_000,
  },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"]],
  projects: [{ name: "onboarding" }],
});
