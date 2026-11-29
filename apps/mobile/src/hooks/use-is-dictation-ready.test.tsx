/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HostRuntimeAgentDirectoryStatus } from "@/runtime/host-runtime";
import type { DaemonServerInfo } from "@/stores/session-store";
import { useSessionStore } from "@/stores/session-store";
import { useIsDictationReady } from "./use-is-dictation-ready";

const SERVER_ID = "server-a";

function setDictationCapability(enabled: boolean | null): void {
  const capabilities =
    enabled === null
      ? undefined
      : {
          voice: {
            dictation: { enabled, reason: enabled ? "" : "No speech model installed" },
            voice: { enabled: false, reason: "" },
          },
        };
  useSessionStore
    .getState()
    .updateSessionServerInfo(SERVER_ID, { serverId: SERVER_ID, capabilities } as DaemonServerInfo);
}

function mount(agentDirectoryStatus: HostRuntimeAgentDirectoryStatus, isConnected = true) {
  return renderHook(() =>
    useIsDictationReady({ serverId: SERVER_ID, isConnected, agentDirectoryStatus }),
  );
}

beforeEach(() => {
  useSessionStore.setState((state) => ({ ...state, sessions: {} }));
  useSessionStore.getState().initializeSession(SERVER_ID, null);
});

afterEach(() => {
  cleanup();
  useSessionStore.setState((state) => ({ ...state, sessions: {} }));
});

describe("useIsDictationReady", () => {
  it("follows the host's dictation capability when it reports one", () => {
    setDictationCapability(false);
    const view = mount("ready");
    expect(view.result.current).toBe(false);

    act(() => setDictationCapability(true));
    expect(view.result.current).toBe(true);
  });

  it("trusts a reported capability even before the agent directory has loaded", () => {
    setDictationCapability(true);

    expect(mount("initial_loading").result.current).toBe(true);
  });

  it.each<[HostRuntimeAgentDirectoryStatus, boolean]>([
    ["ready", true],
    ["revalidating", true],
    ["error_after_ready", true],
    ["initial_loading", false],
    ["idle", false],
  ])("falls back to directory status %s on a host without capabilities", (status, expected) => {
    setDictationCapability(null);

    expect(mount(status).result.current).toBe(expected);
  });

  it("is never ready while disconnected", () => {
    setDictationCapability(true);

    expect(mount("ready", false).result.current).toBe(false);
  });
});
