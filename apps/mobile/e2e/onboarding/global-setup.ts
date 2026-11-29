import { access } from "node:fs/promises";
import globalSetup from "../support/global-setup";

/**
 * The shared global setup with Metro in console mode. `EXPO_PUBLIC_AIT_CONSOLE=1` is what turns
 * the web bundle into the hosted client (`supportsBrowserAccount()`); the development server
 * injects `EXPO_PUBLIC_*` when it serves a bundle, so a transform cached by an ordinary Metro
 * cannot carry the other value.
 *
 * `E2E_ONBOARDING_METRO_PORT` reuses a console-mode Metro that is already running, for iterating
 * on the spec; it requires `E2E_AITD_BIN`.
 */
export default async function onboardingGlobalSetup() {
  const reused = process.env.E2E_ONBOARDING_METRO_PORT;
  if (reused) {
    const binary = process.env.E2E_AITD_BIN;
    if (!binary) throw new Error("E2E_ONBOARDING_METRO_PORT requires E2E_AITD_BIN");
    await access(binary);
    process.env.E2E_METRO_PORT = reused;
    return undefined;
  }
  process.env.EXPO_PUBLIC_AIT_CONSOLE = "1";
  return globalSetup();
}
