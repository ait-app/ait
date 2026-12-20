import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ipcMain } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_DESKTOP_SETTINGS } from "../settings/desktop-settings";
import {
  createDaemonCommandHandlers,
  registerDaemonManager,
  registerDesktopHost,
  retryPendingDaemonAdoption,
  upgradeAdoptedDaemonWhenIdle,
} from "./daemon-manager";

const mocks = vi.hoisted(() => ({
  paseoHome: "",
  start: vi.fn(),
  stop: vi.fn(),
  restart: vi.fn(),
  retainForNextSession: vi.fn(),
  adoptionPending: vi.fn(() => false),
  upgradePending: vi.fn(() => false),
  upgradeWhenIdle: vi.fn(),
  stopAccountForExit: vi.fn(),
  downloadAndInstallUpdate: vi.fn(),
  status: vi.fn(() => ({ listen: "127.0.0.1:43210", ownedByDesktop: true })),
  authorization: vi.fn(),
  openTransport: vi.fn(),
  settings: {
    releaseChannel: "stable",
    daemon: {
      manageBuiltInDaemon: true,
      keepRunningAfterQuit: true,
    },
  },
  spawnProcess: vi.fn(),
  logInfo: vi.fn(),
  logError: vi.fn(),
  appLogPath: "",
  getElectronLogFile: vi.fn(),
  accountCommand: vi.fn(),
  storePatch: vi.fn(),
  windows: [] as { isDestroyed: () => boolean; webContents: { send: ReturnType<typeof vi.fn> } }[],
  desktopHost: { isSharing: vi.fn(), setUnattendedAccess: vi.fn(), close: vi.fn() },
}));

vi.mock("electron", () => ({
  app: {
    once: vi.fn(),
    getPath: vi.fn(() => mocks.paseoHome),
    getVersion: vi.fn(() => "1.2.3"),
    isPackaged: false,
  },
  BrowserWindow: { getAllWindows: () => mocks.windows },
  ipcMain: { handle: vi.fn() },
  powerMonitor: { getSystemIdleTime: vi.fn(() => 0) },
}));

vi.mock("electron-log/main", () => ({
  default: {
    info: mocks.logInfo,
    warn: vi.fn(),
    error: mocks.logError,
    transports: {
      file: {
        getFile: mocks.getElectronLogFile,
      },
    },
  },
}));

vi.mock("./rust-daemon.js", () => ({
  resolveDesktopDaemonHome: () => mocks.paseoHome,
  RustDaemonManager: class {
    start = mocks.start;
    stop = mocks.stop;
    restart = mocks.restart;
    retainForNextSession = mocks.retainForNextSession;
    adoptionPending = mocks.adoptionPending;
    upgradePending = mocks.upgradePending;
    upgradeWhenIdle = mocks.upgradeWhenIdle;
    status = mocks.status;
    authorization = mocks.authorization;
  },
}));
vi.mock("./local-transport.js", () => ({
  openLocalTransportSession: mocks.openTransport,
  sendLocalTransportMessage: vi.fn(),
  closeLocalTransportSession: vi.fn(),
}));

vi.mock("./account-ipc.js", () => ({
  createAccountIpc: () => mocks.accountCommand,
  stopAccountForExit: mocks.stopAccountForExit,
}));

vi.mock("../features/auto-updater.js", () => ({
  checkForAppUpdate: vi.fn(),
  downloadAndInstallUpdate: mocks.downloadAndInstallUpdate,
}));

vi.mock("../features/remote-desktop/host.js", () => ({
  startDesktopHost: () => mocks.desktopHost,
}));

vi.mock("../settings/desktop-settings-electron.js", () => ({
  getDesktopSettingsStore: () => ({
    get: async () => mocks.settings,
    patch: mocks.storePatch,
  }),
}));

describe("daemon-manager commands", () => {
  let fixtureRoot: string;

  beforeEach(() => {
    fixtureRoot = mkdtempSync(path.join(tmpdir(), "ait daemon manager "));
    mocks.paseoHome = path.join(fixtureRoot, "home");
    mocks.appLogPath = path.join(fixtureRoot, "main.log");
    mocks.settings = DEFAULT_DESKTOP_SETTINGS;
    mocks.spawnProcess.mockReset();
    mocks.logInfo.mockReset();
    mocks.logError.mockReset();
    mocks.getElectronLogFile.mockReset();
    mocks.getElectronLogFile.mockReturnValue({ path: mocks.appLogPath });
    mocks.accountCommand.mockReset();
    vi.mocked(ipcMain.handle).mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    rmSync(fixtureRoot, { recursive: true, force: true });
  });

  it("routes host synchronization from the Ait bridge to the account authority", async () => {
    registerDaemonManager(() => true);
    const registration = vi
      .mocked(ipcMain.handle)
      .mock.calls.find(([channel]) => channel === "ait:invoke");
    expect(registration).toBeDefined();
    const event = {} as Electron.IpcMainInvokeEvent;
    const args = { serverId: "host", instanceId: "instance" };
    mocks.accountCommand.mockResolvedValue({ node_session_id: "lease" });
    await expect(registration![1](event, "account_host_sync", args)).resolves.toEqual({
      node_session_id: "lease",
    });
    expect(mocks.accountCommand).toHaveBeenCalledExactlyOnceWith(event, "account_host_sync", args);
  });

  it("only lets the main frame of a local Ait app window change unattended access", async () => {
    const sender = { mainFrame: {} } as Electron.WebContents;
    const isLocal = vi.fn(() => false);
    registerDaemonManager(isLocal);
    const invoke = vi
      .mocked(ipcMain.handle)
      .mock.calls.find(([channel]) => channel === "ait:invoke")![1];
    const args = { remoteDesktop: { unattendedAccess: true } };
    const event = { sender, senderFrame: sender.mainFrame } as Electron.IpcMainInvokeEvent;
    await expect(invoke(event, "patch_desktop_settings", args)).rejects.toThrow(
      "local Ait settings",
    );
    isLocal.mockReturnValue(true);
    await expect(
      invoke({ ...event, senderFrame: null }, "patch_desktop_settings", args),
    ).rejects.toThrow("local Ait settings");
    await expect(invoke(event, "patch_desktop_settings", args)).rejects.toThrow(
      "Remote desktop host is not ready",
    );
  });

  it.skipIf(process.platform !== "darwin" && process.platform !== "linux")(
    "rejects enabling unattended access in a local window while a remote desktop session is active",
    async () => {
      await registerDesktopHost();
      mocks.desktopHost.isSharing.mockReturnValue(true);
      const patch = createDaemonCommandHandlers().patch_desktop_settings;
      await expect(patch({ remoteDesktop: { unattendedAccess: true } })).rejects.toThrow(
        "desktop_session_active",
      );
      expect(mocks.desktopHost.setUnattendedAccess).not.toHaveBeenCalled();
    },
  );

  it.skipIf(process.platform !== "darwin" && process.platform !== "linux")(
    "keeps unattended access revoked and tells windows when disabling cannot be persisted",
    async () => {
      await registerDesktopHost();
      const send = vi.fn();
      mocks.windows = [{ isDestroyed: () => false, webContents: { send } }];
      mocks.desktopHost.isSharing.mockReturnValue(false);
      mocks.desktopHost.setUnattendedAccess.mockReset();
      mocks.storePatch.mockRejectedValue(new Error("disk full"));
      const patch = createDaemonCommandHandlers().patch_desktop_settings;
      await expect(patch({ remoteDesktop: { unattendedAccess: false } })).rejects.toThrow(
        "disk full",
      );
      expect(mocks.desktopHost.setUnattendedAccess).toHaveBeenCalledExactlyOnceWith(false);
      expect(send).toHaveBeenCalledWith("paseo:event:desktop-settings-changed", {});
      send.mockClear();
      await expect(patch({ remoteDesktop: { unattendedAccess: true } })).rejects.toThrow(
        "disk full",
      );
      expect(mocks.desktopHost.setUnattendedAccess).toHaveBeenCalledExactlyOnceWith(false);
      expect(send).not.toHaveBeenCalled();
    },
  );

  it("binds local transport sessions to the requesting window", async () => {
    registerDaemonManager(() => true);
    const registration = vi
      .mocked(ipcMain.handle)
      .mock.calls.find(([channel]) => channel === "ait:invoke");
    const sender = {} as Electron.WebContents;
    const args = {
      sessionId: "owned",
      target: { transportType: "socket", transportPath: "/tmp/ait.sock" },
    };
    await registration![1](
      { sender } as Electron.IpcMainInvokeEvent,
      "open_local_daemon_transport",
      args,
    );
    expect(mocks.openTransport).toHaveBeenLastCalledWith(args, sender);
  });

  it("binds attachment creation and collection to the requesting window", async () => {
    const handlers = createDaemonCommandHandlers();
    const first = {
      sender: { once: vi.fn(), isDestroyed: () => false },
    } as unknown as Electron.IpcMainInvokeEvent;
    const second = {
      sender: { once: vi.fn(), isDestroyed: () => false },
    } as unknown as Electron.IpcMainInvokeEvent;
    const attachment = (await handlers.write_attachment_bytes(
      { attachmentId: "owned", bytes: [7] },
      first,
    )) as { path: string };
    expect(await handlers.garbage_collect_attachment_files({ referencedIds: [] }, second)).toBe(0);
    expect(readFileSync(attachment.path)).toEqual(Buffer.from([7]));
    expect(await handlers.garbage_collect_attachment_files({ referencedIds: [] }, first)).toBe(1);
  });

  it("starts the Rust owner and injects managed credentials only in the main process", async () => {
    const handlers = createDaemonCommandHandlers();
    mocks.start.mockResolvedValue({ status: "running" });
    await expect(handlers.start_desktop_daemon()).resolves.toEqual({ status: "running" });
    mocks.authorization.mockReturnValue("private-token");
    await handlers.open_local_daemon_transport({
      sessionId: "test",
      target: { transportType: "rustTcp", url: "ws://localhost:43210/v1/ws" },
    });
    expect(mocks.openTransport).toHaveBeenLastCalledWith({
      sessionId: "test",
      bearerToken: "private-token",
      target: { transportType: "rustTcp", url: "ws://127.0.0.1:43210/v1/ws" },
    });
    mocks.authorization.mockReturnValue(undefined);
    const external = {
      sessionId: "external",
      target: { transportType: "rustTcp", url: "ws://localhost:43211/v1/ws" },
      bearerToken: "external-token",
    };
    await handlers.open_local_daemon_transport(external);
    expect(mocks.openTransport).toHaveBeenLastCalledWith(external);
  });

  it("honors the built-in management switch", async () => {
    mocks.settings = {
      ...DEFAULT_DESKTOP_SETTINGS,
      daemon: { manageBuiltInDaemon: false, keepRunningAfterQuit: false },
    };
    await expect(createDaemonCommandHandlers().start_desktop_daemon()).rejects.toThrow("disabled");
  });

  it("rejects starting or restarting a built-in daemon on Windows even with old settings", async () => {
    vi.stubGlobal("process", { ...process, platform: "win32" });
    mocks.start.mockClear();
    mocks.restart.mockClear();
    const handlers = createDaemonCommandHandlers();
    await expect(handlers.start_desktop_daemon()).rejects.toThrow("does not include");
    await expect(handlers.restart_desktop_daemon()).rejects.toThrow("does not include");
    expect(mocks.start).not.toHaveBeenCalled();
    expect(mocks.restart).not.toHaveBeenCalled();
  });

  it("hands the running daemon to the updated app instead of stopping its agents", async () => {
    const handlers = createDaemonCommandHandlers();
    mocks.start.mockResolvedValue({ status: "running" });
    await handlers.start_desktop_daemon();
    mocks.stop.mockClear();
    mocks.retainForNextSession.mockResolvedValue(true);
    mocks.downloadAndInstallUpdate.mockImplementation(
      async (_request: unknown, onBeforeQuit: () => Promise<void>) => {
        await onBeforeQuit();
        return { installed: true, version: "1.2.4", message: "" };
      },
    );

    await expect(handlers.install_app_update({})).resolves.toMatchObject({ installed: true });
    expect(mocks.retainForNextSession).toHaveBeenCalledOnce();
    expect(mocks.stop).not.toHaveBeenCalled();
  });

  it("stops the daemon for an update only when it cannot be handed over", async () => {
    const handlers = createDaemonCommandHandlers();
    mocks.start.mockResolvedValue({ status: "running" });
    await handlers.start_desktop_daemon();
    mocks.stop.mockClear();
    mocks.retainForNextSession.mockResolvedValue(false);

    await handlers.install_app_update({});
    expect(mocks.stop).toHaveBeenCalledOnce();
  });

  it("upgrades an adopted older daemon only while built-in management is on", async () => {
    const handlers = createDaemonCommandHandlers();
    mocks.start.mockResolvedValue({ status: "running" });
    await handlers.start_desktop_daemon();
    mocks.upgradeWhenIdle.mockReset();
    mocks.upgradeWhenIdle.mockResolvedValue("busy");

    mocks.upgradePending.mockReturnValue(false);
    await upgradeAdoptedDaemonWhenIdle();
    expect(mocks.upgradeWhenIdle).not.toHaveBeenCalled();

    mocks.upgradePending.mockReturnValue(true);
    mocks.settings = {
      ...DEFAULT_DESKTOP_SETTINGS,
      daemon: { ...DEFAULT_DESKTOP_SETTINGS.daemon, manageBuiltInDaemon: false },
    };
    await upgradeAdoptedDaemonWhenIdle();
    expect(mocks.upgradeWhenIdle).not.toHaveBeenCalled();

    mocks.settings = DEFAULT_DESKTOP_SETTINGS;
    await upgradeAdoptedDaemonWhenIdle();
    expect(mocks.upgradeWhenIdle).toHaveBeenCalledOnce();
    mocks.upgradePending.mockReturnValue(false);
  });

  it("tells windows when it replaced or adopted the daemon by itself", async () => {
    const handlers = createDaemonCommandHandlers();
    mocks.start.mockResolvedValue({ status: "running" });
    await handlers.start_desktop_daemon();
    const send = vi.fn();
    mocks.windows = [
      { isDestroyed: () => false, webContents: { send } },
      { isDestroyed: () => true, webContents: { send: vi.fn() } },
    ];
    const changed = ["paseo:event:desktop-daemon-status-changed", {}];
    mocks.settings = DEFAULT_DESKTOP_SETTINGS;

    mocks.upgradePending.mockReturnValue(true);
    mocks.upgradeWhenIdle.mockReset();
    mocks.upgradeWhenIdle.mockResolvedValueOnce("busy");
    await upgradeAdoptedDaemonWhenIdle();
    expect(send).not.toHaveBeenCalled();

    mocks.upgradeWhenIdle.mockResolvedValueOnce("upgraded");
    await upgradeAdoptedDaemonWhenIdle();
    expect(send.mock.calls).toEqual([changed]);

    // A failed restart may have stopped the old daemon already.
    mocks.upgradeWhenIdle.mockRejectedValueOnce(new Error("Rust daemon exited before ready."));
    await upgradeAdoptedDaemonWhenIdle();
    expect(send.mock.calls).toEqual([changed, changed]);
    mocks.upgradePending.mockReturnValue(false);

    // A retry that verified the kept daemon may have stopped it before failing.
    mocks.adoptionPending.mockReturnValue(true);
    mocks.start.mockRejectedValueOnce(new Error("Address already in use"));
    await retryPendingDaemonAdoption();
    expect(send.mock.calls).toEqual([changed, changed, changed]);

    mocks.start.mockResolvedValue({ status: "running" });
    await retryPendingDaemonAdoption();
    expect(send.mock.calls).toEqual([changed, changed, changed, changed]);
    expect(mocks.windows[1]!.webContents.send).not.toHaveBeenCalled();
    mocks.adoptionPending.mockReturnValue(false);
    mocks.windows = [];
  });

  it("retries a kept daemon whose adoption failed only while built-in management is on", async () => {
    const handlers = createDaemonCommandHandlers();
    mocks.start.mockReset();
    mocks.start.mockRejectedValueOnce(new Error("Rust daemon handshake timed out."));
    await expect(handlers.start_desktop_daemon()).rejects.toThrow();
    mocks.start.mockClear();

    await retryPendingDaemonAdoption();
    expect(mocks.start).not.toHaveBeenCalled();

    mocks.adoptionPending.mockReturnValue(true);
    mocks.settings = {
      ...DEFAULT_DESKTOP_SETTINGS,
      daemon: { ...DEFAULT_DESKTOP_SETTINGS.daemon, manageBuiltInDaemon: false },
    };
    await retryPendingDaemonAdoption();
    expect(mocks.start).not.toHaveBeenCalled();

    mocks.settings = DEFAULT_DESKTOP_SETTINGS;
    mocks.start.mockRejectedValueOnce(new Error("Rust daemon handshake timed out."));
    await expect(retryPendingDaemonAdoption()).resolves.toBeUndefined();
    mocks.start.mockResolvedValue({ status: "running" });
    await retryPendingDaemonAdoption();
    expect(mocks.start).toHaveBeenCalledTimes(2);
    mocks.adoptionPending.mockReturnValue(false);
  });

  it("returns the Electron main-process log tail from electron-log", () => {
    writeFileSync(
      mocks.appLogPath,
      Array.from({ length: 105 }, (_value, index) => `main log line ${index + 1}`).join("\n"),
    );
    const handlers = createDaemonCommandHandlers();

    expect(handlers.desktop_app_logs()).toEqual({
      logPath: mocks.appLogPath,
      contents: Array.from({ length: 100 }, (_value, index) => `main log line ${index + 6}`).join(
        "\n",
      ),
    });
  });

  it("exposes updater diagnostics through the desktop command boundary", () => {
    const diagnostics = createDaemonCommandHandlers().desktop_update_diagnostics();

    expect(diagnostics).toMatchObject({
      platform: process.platform,
      currentVersion: "1.2.3",
    });
  });
});
