import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isElectronRuntime } from "@/desktop/host";
import { i18n } from "@/i18n/i18next";

const mocks = vi.hoisted(() => ({ confirmDialog: vi.fn() }));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: mocks.confirmDialog }));

import {
  closeLocalTransportSession,
  confirmAndStopDesktopDaemon,
  deleteLegacySkillSelection,
  getCliDaemonStatus,
  getDesktopAppLogs,
  getDesktopDaemonLogs,
  getDesktopDaemonStatus,
  getDesktopSandboxDiagnostics,
  getDesktopUpdaterDiagnostics,
  listenToLocalTransportEvents,
  openLocalTransportSession,
  readLegacySkillSelection,
  restartDesktopDaemon,
  sendLocalTransportMessage,
  shouldUseDesktopDaemon,
  startDesktopDaemon,
  stopDesktopDaemon,
} from "./desktop-daemon";

type Invocation = [command: string, args: Record<string, unknown> | undefined];

function installInvoke(respond: (command: string) => unknown): Invocation[] {
  const invocations: Invocation[] = [];
  vi.stubGlobal("window", {
    paseoDesktop: {
      platform: "darwin",
      invoke: async (command: string, args?: Record<string, unknown>) => {
        invocations.push([command, args]);
        return respond(command);
      },
    },
  });
  return invocations;
}

afterEach(() => {
  vi.unstubAllGlobals();
  mocks.confirmDialog.mockReset();
});

describe("built-in desktop daemon availability", () => {
  it.each(["darwin", "linux", "win32"])("selects daemon support on %s", (platform) => {
    vi.stubGlobal("window", { paseoDesktop: { platform } });
    expect(isElectronRuntime()).toBe(true);
    expect(shouldUseDesktopDaemon()).toBe(platform !== "win32");
  });

  it("does not expose a built-in daemon in a browser", () => {
    vi.stubGlobal("window", {});
    expect(shouldUseDesktopDaemon()).toBe(false);
  });
});

describe("desktop daemon status commands", () => {
  it("normalizes a status reported by the main process", async () => {
    const invocations = installInvoke(() => ({
      serverId: "srv-1",
      status: "RUNNING",
      listen: "127.0.0.1:7316",
      connectAddress: "  ",
      listenOverride: "0.0.0.0:9000",
      hostname: "workstation",
      pid: 99,
      home: "/home/dev/.ait",
      version: "1.2.0",
      desktopManaged: true,
      ownedByDesktop: "yes",
      startedAt: "2026-11-20T10:00:00.000Z",
      error: "",
    }));

    await expect(getDesktopDaemonStatus()).resolves.toEqual({
      serverId: "srv-1",
      status: "running",
      listen: "127.0.0.1:7316",
      connectAddress: null,
      listenOverride: "0.0.0.0:9000",
      hostname: "workstation",
      pid: 99,
      home: "/home/dev/.ait",
      version: "1.2.0",
      desktopManaged: true,
      ownedByDesktop: false,
      startedAt: "2026-11-20T10:00:00.000Z",
      error: null,
    });
    expect(invocations).toEqual([["desktop_daemon_status", undefined]]);
  });

  it.each([
    ["starting", "starting"],
    ["errored", "errored"],
    ["error", "errored"],
    ["stopping", "stopped"],
    ["unknown", "stopped"],
    ["something-new", "stopped"],
    [undefined, "stopped"],
  ])("maps the reported state %s to %s", async (reported, expected) => {
    installInvoke(() => ({ status: reported, pid: Number.NaN, startedAt: 5 }));

    await expect(getDesktopDaemonStatus()).resolves.toMatchObject({
      status: expected,
      serverId: "",
      home: "",
      pid: null,
      startedAt: null,
      desktopManaged: false,
    });
  });

  it("rejects a status that is not an object", async () => {
    installInvoke(() => null);

    await expect(getDesktopDaemonStatus()).rejects.toThrow(
      "Unexpected desktop daemon status response.",
    );
  });

  it("starts, restarts and stops the daemon with the reason for stopping", async () => {
    const invocations = installInvoke(() => ({ status: "stopped" }));

    await startDesktopDaemon();
    await restartDesktopDaemon();
    await stopDesktopDaemon();
    await stopDesktopDaemon("app_update");

    expect(invocations).toEqual([
      ["start_desktop_daemon", undefined],
      ["restart_desktop_daemon", undefined],
      ["stop_desktop_daemon", { reason: "manual_ipc" }],
      ["stop_desktop_daemon", { reason: "app_update" }],
    ]);
  });

  it("fails clearly when the desktop bridge cannot invoke commands", async () => {
    vi.stubGlobal("window", { paseoDesktop: { platform: "darwin" } });

    await expect(getDesktopDaemonStatus()).rejects.toThrow(
      "Desktop invoke() is unavailable in this environment.",
    );
  });
});

describe("confirmAndStopDesktopDaemon", () => {
  const liveStatus = {
    status: "running",
    pid: 4242,
    home: "/home/dev/.ait",
    startedAt: "2026-11-20T10:00:00.000Z",
    ownedByDesktop: true,
  };

  beforeEach(() => {
    mocks.confirmDialog.mockResolvedValue(true);
  });

  it("returns the current status without asking when no daemon process is live", async () => {
    const invocations = installInvoke(() => ({ ...liveStatus, status: "stopped", pid: null }));

    await expect(confirmAndStopDesktopDaemon()).resolves.toMatchObject({ status: "stopped" });

    expect(mocks.confirmDialog).not.toHaveBeenCalled();
    expect(invocations.map(([command]) => command)).toEqual(["desktop_daemon_status"]);
  });

  it("stops the confirmed process and names what will be stopped", async () => {
    const invocations = installInvoke((command) =>
      command === "stop_desktop_daemon" ? { ...liveStatus, status: "stopped" } : liveStatus,
    );

    await expect(confirmAndStopDesktopDaemon()).resolves.toMatchObject({ status: "stopped" });

    expect(mocks.confirmDialog).toHaveBeenCalledWith({
      title: i18n.t("desktop.daemon.lifecycle.stopTitle"),
      message: i18n.t("desktop.daemon.lifecycle.stopMessage", {
        ownership: i18n.t("desktop.daemon.lifecycle.ownedMessage"),
        home: "/home/dev/.ait",
        pid: 4242,
      }),
      confirmLabel: i18n.t("desktop.daemon.lifecycle.stop"),
      cancelLabel: i18n.t("common.actions.cancel"),
      destructive: true,
    });
    expect(invocations.at(-1)).toEqual([
      "stop_desktop_daemon",
      { reason: "manual_ipc", pid: 4242, startedAt: "2026-11-20T10:00:00.000Z" },
    ]);
  });

  it("describes an attached daemon differently and stops nothing when declined", async () => {
    mocks.confirmDialog.mockResolvedValue(false);
    const invocations = installInvoke(() => ({ ...liveStatus, ownedByDesktop: false }));

    await expect(confirmAndStopDesktopDaemon()).resolves.toBeNull();

    const [{ message }] = mocks.confirmDialog.mock.calls[0] as [{ message: string }];
    expect(message).toContain(i18n.t("desktop.daemon.lifecycle.attachedMessage"));
    expect(invocations.map(([command]) => command)).toEqual(["desktop_daemon_status"]);
  });
});

describe("desktop diagnostics commands", () => {
  it("reads daemon and app logs, tolerating missing fields", async () => {
    installInvoke((command) =>
      command === "desktop_daemon_logs"
        ? { logPath: "/logs/daemon.log", contents: "line" }
        : { contents: 7 },
    );

    await expect(getDesktopDaemonLogs()).resolves.toEqual({
      logPath: "/logs/daemon.log",
      contents: "line",
    });
    await expect(getDesktopAppLogs()).resolves.toEqual({ logPath: "", contents: "" });
  });

  it("rejects log responses that are not objects", async () => {
    installInvoke(() => "nope");

    await expect(getDesktopDaemonLogs()).rejects.toThrow(
      "Unexpected desktop daemon logs response.",
    );
    await expect(getDesktopAppLogs()).rejects.toThrow("Unexpected desktop app logs response.");
  });

  it("parses updater diagnostics including optional file snapshots", async () => {
    installInvoke(() => ({
      platform: "darwin",
      currentVersion: "1.2.0",
      targetVersion: "1.3.0",
      shipItDirectory: "/Library/Caches/ShipIt",
      state: {
        path: "/state.plist",
        exists: true,
        modifiedAt: "2026-11-20",
        contents: "{}",
        error: null,
      },
      stdout: null,
      stderr: { exists: "true" },
    }));

    await expect(getDesktopUpdaterDiagnostics()).resolves.toEqual({
      platform: "darwin",
      currentVersion: "1.2.0",
      targetVersion: "1.3.0",
      targetVersionError: null,
      shipItDirectory: "/Library/Caches/ShipIt",
      state: {
        path: "/state.plist",
        exists: true,
        modifiedAt: "2026-11-20",
        contents: "{}",
        error: null,
      },
      stdout: null,
      stderr: { path: "", exists: false, modifiedAt: null, contents: "", error: null },
    });
  });

  it("falls back to unknown versions and rejects malformed updater diagnostics", async () => {
    installInvoke(() => ({ state: null, stdout: null, stderr: null }));
    await expect(getDesktopUpdaterDiagnostics()).resolves.toMatchObject({
      platform: "unknown",
      currentVersion: "unknown",
      targetVersion: null,
    });

    installInvoke(() => ({ state: "broken", stdout: null, stderr: null }));
    await expect(getDesktopUpdaterDiagnostics()).rejects.toThrow(
      "Unexpected desktop updater diagnostic file response.",
    );

    installInvoke(() => undefined);
    await expect(getDesktopUpdaterDiagnostics()).rejects.toThrow(
      "Unexpected desktop updater diagnostics response.",
    );
  });

  it("returns the CLI status text and rejects anything else", async () => {
    installInvoke(() => "Daemon: running");
    await expect(getCliDaemonStatus()).resolves.toBe("Daemon: running");

    installInvoke(() => ({ text: "Daemon: running" }));
    await expect(getCliDaemonStatus()).rejects.toThrow("Unexpected CLI daemon status response.");
  });

  it("validates sandbox diagnostics", async () => {
    installInvoke(() => ({ enabled: true, reason: "seatbelt", extra: 1 }));
    await expect(getDesktopSandboxDiagnostics()).resolves.toEqual({
      enabled: true,
      reason: "seatbelt",
    });

    installInvoke(() => ({ enabled: "yes", reason: "seatbelt" }));
    await expect(getDesktopSandboxDiagnostics()).rejects.toThrow(
      "Unexpected desktop sandbox diagnostics response.",
    );
  });

  it("reads and deletes the legacy skill selection", async () => {
    const invocations = installInvoke((command) =>
      command === "read_legacy_skill_selection" ? { mode: "all" } : undefined,
    );

    await expect(readLegacySkillSelection()).resolves.toEqual({ mode: "all" });
    await deleteLegacySkillSelection();

    expect(invocations.map(([command]) => command)).toEqual([
      "read_legacy_skill_selection",
      "delete_legacy_skill_selection",
    ]);
  });
});

describe("local daemon transport commands", () => {
  it("opens, writes to and closes a transport session", async () => {
    const invocations = installInvoke(() => undefined);
    const target = { transportType: "socket" as const, transportPath: "/tmp/ait.sock" };

    await openLocalTransportSession({ sessionId: "s1", target, bearerToken: "secret" });
    await sendLocalTransportMessage({ sessionId: "s1", text: "hello" });
    await sendLocalTransportMessage({ sessionId: "s1", binaryBase64: "AQID" });
    await sendLocalTransportMessage({ sessionId: "s1", text: "" });
    await closeLocalTransportSession("s1");

    expect(invocations).toEqual([
      ["open_local_daemon_transport", { sessionId: "s1", target, bearerToken: "secret" }],
      ["send_local_daemon_transport_message", { sessionId: "s1", text: "hello" }],
      ["send_local_daemon_transport_message", { sessionId: "s1", binaryBase64: "AQID" }],
      ["send_local_daemon_transport_message", { sessionId: "s1" }],
      ["close_local_daemon_transport", { sessionId: "s1" }],
    ]);
  });

  it("delivers normalized transport events until unsubscribed", async () => {
    let emit: ((payload: unknown) => void) | undefined;
    const unlisten = vi.fn();
    vi.stubGlobal("window", {
      paseoDesktop: {
        events: {
          on: async (event: string, handler: (payload: unknown) => void) => {
            expect(event).toBe("local-daemon-transport-event");
            emit = handler;
            return unlisten;
          },
        },
      },
    });
    const received: unknown[] = [];

    const stop = await listenToLocalTransportEvents((event) => received.push(event));
    emit?.("not-an-object");
    emit?.({ sessionId: "s1", kind: "message", text: "hi", code: "1000" });
    emit?.({ kind: "", reason: "gone", code: 1006, error: "boom", binaryBase64: "AQ==" });
    stop();

    expect(received).toEqual([
      {
        sessionId: "s1",
        kind: "message",
        text: "hi",
        binaryBase64: null,
        code: null,
        reason: null,
        error: null,
      },
      {
        sessionId: "",
        kind: "error",
        text: null,
        binaryBase64: "AQ==",
        code: 1006,
        reason: "gone",
        error: "boom",
      },
    ]);
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it("returns a harmless unsubscribe when the bridge gives none back", async () => {
    vi.stubGlobal("window", { paseoDesktop: { events: { on: async () => undefined } } });

    const stop = await listenToLocalTransportEvents(() => undefined);

    expect(stop()).toBeUndefined();
  });

  it("refuses to listen without the desktop events API", async () => {
    vi.stubGlobal("window", { paseoDesktop: {} });

    await expect(listenToLocalTransportEvents(() => undefined)).rejects.toThrow(
      "Desktop events API is unavailable.",
    );
  });
});
