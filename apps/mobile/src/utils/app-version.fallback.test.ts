import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Constants from "expo-constants";
import { resolveAppVersion } from "./app-version";

const appPackage = vi.hoisted(() => ({ version: "" as unknown }));
vi.mock("../../package.json", () => ({ default: appPackage }));
vi.mock("expo-constants", () => ({ default: { expoConfig: { extra: {} } } }));

type MutableConstants = {
  expoConfig: { extra: Record<string, unknown>; version?: unknown };
  manifest?: { version?: unknown };
};
const constants = Constants as unknown as MutableConstants;

beforeEach(() => {
  vi.stubEnv("EXPO_PUBLIC_AIT_BUILD_VERSION", "");
  appPackage.version = " ";
});

afterEach(() => {
  vi.unstubAllEnvs();
  constants.expoConfig = { extra: {} };
  delete constants.manifest;
});

it("falls back to the Expo config version without a package version", () => {
  constants.expoConfig.version = " 1.4.0 ";
  expect(resolveAppVersion()).toBe("1.4.0");
});

it("falls back to the legacy manifest version after the Expo config", () => {
  appPackage.version = 7;
  constants.manifest = { version: "0.9.1" };
  expect(resolveAppVersion()).toBe("0.9.1");
});

it("has no version when no source provides one", () => {
  constants.manifest = { version: null };
  expect(resolveAppVersion()).toBeNull();
});
