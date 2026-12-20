import { startDesktopHost } from "../features/remote-desktop/host.js";
import { displayAppVersion } from "../app-version.js";
import { app, BrowserWindow, ipcMain, powerMonitor } from "electron";
import { isRecord } from "../is-record.js";
import log from "electron-log/main";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createManagedAttachmentFileCoordinator } from "../features/attachments.js";
import {
  checkForAppUpdate,
  downloadAndInstallUpdate,
  type AppReleaseChannel,
  type AppUpdateCheckIntent,
} from "../features/auto-updater.js";
import { RustDaemonManager, resolveDesktopDaemonHome } from "./rust-daemon.js";
import { createAccountIpc, stopAccountForExit } from "./account-ipc.js";

import {
  closeLocalTransportSession,
  openLocalTransportSession,
  sendLocalTransportMessage,
} from "./local-transport.js";

import { getDesktopAppLogs } from "../diagnostics/app-logs.js";
import { describeSandbox } from "../diagnostics/sandbox.js";
import { tailFile } from "../diagnostics/tail-file.js";
import { getDesktopUpdaterDiagnostics } from "../diagnostics/updater.js";
import {
  deleteLegacySkillSelection,
  readLegacySkillSelection,
} from "../integrations/legacy-skill-selection.js";
import {
  createDesktopSettingsCommandHandlers,
  type DesktopCommandHandler,
} from "../settings/desktop-settings-commands.js";
import { getDesktopSettingsStore } from "../settings/desktop-settings-electron.js";
import type { DesktopSettings } from "../settings/desktop-settings.js";
import { isRunningUnderARM64Translation } from "../system/arm64-translation.js";

const DAEMON_LOG_FILENAME = "daemon.log";
let manager: RustDaemonManager | null = null;
let desktopHost: Awaited<ReturnType<typeof startDesktopHost>> | undefined;
let policyRevision = 0;

function unattendedPatch(patch: unknown) {
  if (
    isRecord(patch) &&
    isRecord(patch.remoteDesktop) &&
    typeof patch.remoteDesktop.unattendedAccess === "boolean"
  )
    return patch.remoteDesktop.unattendedAccess;
  return undefined;
}

async function patchDesktopSettings(patch: unknown) {
  const enabled = unattendedPatch(patch);
  const store = getDesktopSettingsStore();
  if (enabled === undefined) return store.patch(patch);
  if (enabled && !desktopHost) throw new Error("Remote desktop host is not ready");
  if (enabled && desktopHost?.isSharing()) throw new Error("desktop_session_active");
  const revision = ++policyRevision;
  // Revoke immediately, including queued native input. Enabling waits for durable storage.
  if (!enabled) desktopHost?.setUnattendedAccess(false);
  const notify = () => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send("paseo:event:desktop-settings-changed", {});
    }
  };
  let settings;
  try {
    settings = await store.patch(patch);
  } catch (error) {
    // Keep the safe runtime state (revoked) and let every window re-read what is in effect.
    if (!enabled && revision === policyRevision) notify();
    throw error;
  }
  if (revision === policyRevision) {
    desktopHost?.setUnattendedAccess(settings.remoteDesktop.unattendedAccess);
    notify();
  }
  return settings;
}

function daemonBinaryOverride(): string | undefined {
  // COMPAT(daemonBinEnv): AIT_SERVER_BIN renamed to AITD_BIN in v0.2.12; remove after 2027-05-14.
  return process.env.AITD_BIN || process.env.AIT_SERVER_BIN || undefined;
}

function daemonBinary(): string {
  return (
    daemonBinaryOverride() ||
    (app.isPackaged
      ? path.join(process.resourcesPath, "bin", process.platform === "win32" ? "aitd.exe" : "aitd")
      : path.resolve(
          __dirname,
          "../../../../target/debug",
          process.platform === "win32" ? "daemon.exe" : "daemon",
        ))
  );
}

export async function registerDesktopHost(): Promise<void> {
  if (process.platform !== "darwin" && process.platform !== "linux") return;
  const settings = await getDesktopSettingsStore().get();
  desktopHost = startDesktopHost({
    unattendedAccess: settings.remoteDesktop.unattendedAccess,
    disableUnattendedAccess: async () => {
      await patchDesktopSettings({ remoteDesktop: { unattendedAccess: false } });
    },
  });
  app.once("will-quit", desktopHost.close);
}

function getRustDaemon(): RustDaemonManager {
  manager ??= new RustDaemonManager({
    binary: daemonBinary(),
    home: getDaemonHome(),
    // Only the packaged binary is known to match the app version; an override never triggers
    // a deferred upgrade of an adopted daemon.
    ...(app.isPackaged && !daemonBinaryOverride() ? { appVersion: displayAppVersion() } : {}),
    listen: process.env.AIT_SERVER_LISTEN,
    getListen: async () => (await getDesktopSettingsStore().get()).daemon.listen,
  });
  return manager;
}

type DesktopDaemonState = "starting" | "running" | "stopped" | "errored";
const DESKTOP_DAEMON_STOP_REASON_VALUES = [
  "manual_ipc",
  "settings",
  "host_remove",
  "quit",
  "app_update",
  "version_mismatch",
  "restart",
] as const;
export type DesktopDaemonStopReason = (typeof DESKTOP_DAEMON_STOP_REASON_VALUES)[number];

const DESKTOP_DAEMON_STOP_REASONS = new Set<string>(DESKTOP_DAEMON_STOP_REASON_VALUES);
const DEFAULT_DESKTOP_DAEMON_STOP_REASON: DesktopDaemonStopReason = "manual_ipc";

export interface DesktopDaemonStatus {
  serverId: string;
  status: DesktopDaemonState;
  listen: string | null;
  hostname: string | null;
  pid: number | null;
  home: string;
  version: string | null;
  desktopManaged: boolean;
  ownedByDesktop: boolean;
  startedAt: string | null;
  error: string | null;
}

interface DesktopDaemonLogs {
  logPath: string;
  contents: string;
}

function parseReleaseChannel(
  args: Record<string, unknown> | undefined,
): AppReleaseChannel | undefined {
  if (args?.releaseChannel === "beta") {
    return "beta";
  }
  if (args?.releaseChannel === "stable") {
    return "stable";
  }
  return undefined;
}

function parseAppUpdateCheckIntent(
  args: Record<string, unknown> | undefined,
): AppUpdateCheckIntent {
  return args?.intent === "manual" ? "manual" : "automatic";
}

function parseDesktopDaemonStopReason(
  args: Record<string, unknown> | undefined,
): DesktopDaemonStopReason {
  const reason = args?.reason;
  if (typeof reason === "string" && DESKTOP_DAEMON_STOP_REASONS.has(reason)) {
    return reason as DesktopDaemonStopReason;
  }
  return DEFAULT_DESKTOP_DAEMON_STOP_REASON;
}

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

function getDaemonHome(): string {
  return resolveDesktopDaemonHome(process.env);
}

function logFilePath(): string {
  return path.join(getDaemonHome(), DAEMON_LOG_FILENAME);
}

export function isDesktopManagedDaemonRunningSync(): boolean {
  return manager?.status().ownedByDesktop === true;
}

/** Hand the running managed daemon to the next Desktop session instead of stopping it. */
export async function retainDesktopDaemonForNextSession(): Promise<boolean> {
  if (!manager) return false;
  await stopAccountForExit();
  return manager.retainForNextSession();
}

function resolveDesktopAppVersion(): string {
  if (app.isPackaged) {
    return displayAppVersion();
  }

  try {
    const packageJsonPath = path.join(__dirname, "..", "..", "package.json");
    const pkg = JSON.parse(readFileSync(packageJsonPath, "utf-8")) as {
      version?: unknown;
    };
    if (typeof pkg.version === "string" && pkg.version.trim().length > 0) {
      return pkg.version.trim();
    }
  } catch {
    // Fall back to Electron's default version if the package metadata is unavailable.
  }

  return app.getVersion();
}

// ---------------------------------------------------------------------------
// Daemon lifecycle
// ---------------------------------------------------------------------------

async function resolveDesktopDaemonStatus(): Promise<DesktopDaemonStatus> {
  return getRustDaemon().status();
}

function assertBuiltInDaemonManagementEnabled(settings: DesktopSettings): void {
  if (process.platform === "win32") {
    throw new Error(
      "The Windows desktop app does not include a built-in daemon. Connect to a remote host.",
    );
  }
  if (!settings.daemon.manageBuiltInDaemon) {
    throw new Error("Built-in daemon management is disabled.");
  }
}

async function startDaemon(): Promise<DesktopDaemonStatus> {
  assertBuiltInDaemonManagementEnabled(await getDesktopSettingsStore().get());
  return getRustDaemon().start();
}

/**
 * Start the built-in daemon from the main process at launch, so it boots while the renderer
 * loads. The renderer's own start request later joins this one through the serialized
 * manager; failures are left for that request to surface.
 */
export async function prestartDesktopDaemon(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  // Development renderers may target another daemon through this build-time override.
  if (!app.isPackaged && env.EXPO_PUBLIC_LOCAL_DAEMON?.trim()) return;
  const settings = await getDesktopSettingsStore().get();
  if (process.platform === "win32" || !settings.daemon.manageBuiltInDaemon) return;
  try {
    await getRustDaemon().start();
  } catch (error) {
    log.warn("[desktop daemon] early start failed; the renderer will retry", error);
  }
}

export async function stopDesktopDaemon(
  _reason: DesktopDaemonStopReason = DEFAULT_DESKTOP_DAEMON_STOP_REASON,
  confirmedInstance?: { pid: number; startedAt: string },
): Promise<DesktopDaemonStatus> {
  if (_reason === "quit" || _reason === "app_update") await stopAccountForExit();
  return getRustDaemon().stop(confirmedInstance);
}

/**
 * Keep the daemon, and with it every running Agent and terminal, across "restart to update".
 * The relaunched app adopts it and moves it onto the new binary once its work settles; only a
 * daemon that cannot be handed over is stopped, as before.
 */
async function handOverDesktopDaemonForUpdate(): Promise<void> {
  if (isDesktopManagedDaemonRunningSync()) {
    const retained = await retainDesktopDaemonForNextSession().catch((error: unknown) => {
      log.warn("[desktop daemon] could not hand over the daemon for the app update", error);
      return false;
    });
    if (retained) {
      log.info("[desktop daemon] handed over the running daemon to the updated app");
      return;
    }
  }
  await stopDesktopDaemon("app_update");
}

const DAEMON_OWNERSHIP_CHECK_INTERVAL_MS = 30_000;
let daemonOwnershipTimer: NodeJS.Timeout | null = null;
let daemonAdoptionInFlight = false;
let daemonUpgradeInFlight = false;

/** No window asked for this change of the daemon process, so each is told to read the status again. */
function announceDaemonStatusChange(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send("paseo:event:desktop-daemon-status-changed", {});
  }
}

/**
 * One retry of a kept daemon whose identity check failed at start. The renderer asks for a start
 * only once, so without this the daemon would stay unowned until the user acted. Once adopted,
 * the renderer's connection probes reach it with the restored credential.
 */
export async function retryPendingDaemonAdoption(): Promise<void> {
  if (daemonAdoptionInFlight || !manager?.adoptionPending()) return;
  const settings = await getDesktopSettingsStore().get();
  if (!settings.daemon.manageBuiltInDaemon) return;
  daemonAdoptionInFlight = true;
  try {
    await manager.start();
    log.info("[desktop daemon] adopted the kept daemon on a retry");
    announceDaemonStatusChange();
  } catch (error) {
    log.warn("[desktop daemon] the kept daemon still cannot be adopted", error);
    // A retry that verified the daemon may have stopped it for a changed listen address.
    announceDaemonStatusChange();
  } finally {
    daemonAdoptionInFlight = false;
  }
}

/** One deferred-upgrade attempt: restart an adopted older daemon once it has no running work. */
export async function upgradeAdoptedDaemonWhenIdle(): Promise<void> {
  if (daemonUpgradeInFlight || !manager?.upgradePending()) return;
  const settings = await getDesktopSettingsStore().get();
  if (!settings.daemon.manageBuiltInDaemon) return;
  daemonUpgradeInFlight = true;
  try {
    const result = await manager.upgradeWhenIdle();
    if (result === "upgraded") {
      log.info("[desktop daemon] restarted the adopted daemon on the updated binary", {
        version: manager.status().version,
      });
      announceDaemonStatusChange();
    }
  } catch (error) {
    log.warn("[desktop daemon] deferred daemon upgrade failed", error);
    // The old daemon may already be stopped.
    announceDaemonStatusChange();
  } finally {
    daemonUpgradeInFlight = false;
  }
}

function startDaemonOwnershipChecks(): void {
  if (daemonOwnershipTimer) return;
  daemonOwnershipTimer = setInterval(() => {
    void retryPendingDaemonAdoption();
    void upgradeAdoptedDaemonWhenIdle();
  }, DAEMON_OWNERSHIP_CHECK_INTERVAL_MS);
  daemonOwnershipTimer.unref();
  app.once("will-quit", () => {
    if (daemonOwnershipTimer) clearInterval(daemonOwnershipTimer);
    daemonOwnershipTimer = null;
  });
}

async function restartDaemon(): Promise<DesktopDaemonStatus> {
  assertBuiltInDaemonManagementEnabled(await getDesktopSettingsStore().get());
  return getRustDaemon().restart();
}

function getDaemonLogs(): DesktopDaemonLogs {
  const logPath = logFilePath();
  return {
    logPath,
    contents: tailFile(logPath, 100),
  };
}

async function getCliDaemonStatus(): Promise<string> {
  return JSON.stringify(await resolveDesktopDaemonStatus(), null, 2);
}

async function resolveRequestedReleaseChannel(
  args: Record<string, unknown> | undefined,
): Promise<AppReleaseChannel> {
  return parseReleaseChannel(args) ?? (await getDesktopSettingsStore().get()).releaseChannel;
}

// ---------------------------------------------------------------------------
// IPC registration
// ---------------------------------------------------------------------------

export function createDaemonCommandHandlers(): Record<string, DesktopCommandHandler> {
  const attachments = createManagedAttachmentFileCoordinator();
  return {
    ...createDesktopSettingsCommandHandlers({
      settingsStore: {
        get: () => getDesktopSettingsStore().get(),
        patch: patchDesktopSettings,
      },
    }),
    desktop_get_runtime_info: () => ({
      appVersion: resolveDesktopAppVersion(),
      runningUnderARM64Translation: isRunningUnderARM64Translation(),
    }),
    desktop_daemon_status: () => resolveDesktopDaemonStatus(),
    start_desktop_daemon: () => startDaemon(),
    stop_desktop_daemon: (args) =>
      stopDesktopDaemon(
        parseDesktopDaemonStopReason(args),
        typeof args?.pid === "number" && typeof args.startedAt === "string"
          ? { pid: args.pid, startedAt: args.startedAt }
          : undefined,
      ),
    restart_desktop_daemon: () => restartDaemon(),
    desktop_daemon_logs: () => getDaemonLogs(),
    desktop_sandbox_diagnostics: () =>
      describeSandbox({
        disabled: app.commandLine.hasSwitch("no-sandbox"),
        launcherReason: process.env.AIT_DESKTOP_SANDBOX_REASON,
      }),
    desktop_app_logs: () => getDesktopAppLogs(),
    desktop_update_diagnostics: () => getDesktopUpdaterDiagnostics(),
    desktop_get_system_idle_time: () => powerMonitor.getSystemIdleTime() * 1000,
    cli_daemon_status: () => getCliDaemonStatus(),
    write_attachment_base64: (args, event) => attachments.writeBase64(args ?? {}, event?.sender),
    write_attachment_bytes: (args, event) => attachments.writeBytes(args ?? {}, event?.sender),
    copy_attachment_file: (args, event) => attachments.copyFile(args ?? {}, event?.sender),
    read_file_base64: (args, event) => attachments.readBase64(args ?? {}, event?.sender),
    delete_attachment_file: (args, event) => attachments.deleteFile(args ?? {}, event?.sender),
    garbage_collect_attachment_files: (args, event) =>
      attachments.garbageCollect(args ?? {}, event?.sender),
    open_local_daemon_transport: async (args, event) => {
      const target = args?.target as { transportType?: string; url?: string } | undefined;
      const token =
        target?.transportType === "rustTcp" && typeof target.url === "string"
          ? manager?.authorization(target.url)
          : undefined;
      const input = token
        ? {
            ...args,
            bearerToken: token,
            target: {
              transportType: "rustTcp",
              url: `ws://${manager!.status().connectAddress ?? manager!.status().listen}/v1/ws`,
            },
          }
        : args;
      // Sessions belong to the requesting window so a reload or close releases their sockets.
      return event?.sender
        ? openLocalTransportSession(input, event.sender)
        : openLocalTransportSession(input);
    },
    send_local_daemon_transport_message: async (args) => {
      await sendLocalTransportMessage(
        args as { sessionId: string; text?: string; binaryBase64?: string },
      );
    },
    close_local_daemon_transport: (args) => {
      const sessionId =
        typeof args === "object" && args !== null && "sessionId" in args
          ? (args as { sessionId: string }).sessionId
          : "";
      if (sessionId) closeLocalTransportSession(sessionId);
    },
    check_app_update: async (args) => {
      const currentVersion = resolveDesktopAppVersion();
      return checkForAppUpdate({
        currentVersion,
        releaseChannel: await resolveRequestedReleaseChannel(args),
        intent: parseAppUpdateCheckIntent(args),
      });
    },
    install_app_update: async (args) => {
      const currentVersion = resolveDesktopAppVersion();
      return downloadAndInstallUpdate(
        { currentVersion, releaseChannel: await resolveRequestedReleaseChannel(args) },
        handOverDesktopDaemonForUpdate,
      );
    },
    read_legacy_skill_selection: () => readLegacySkillSelection(),
    delete_legacy_skill_selection: () => deleteLegacySkillSelection(),
  };
}

export function registerDaemonManager(
  isAccountAppWindow: (contents: Electron.WebContents) => boolean,
  environmentReady: Promise<void> = Promise.resolve(),
): void {
  const handlers = createDaemonCommandHandlers();
  startDaemonOwnershipChecks();
  const account = createAccountIpc(getRustDaemon, isAccountAppWindow, () => desktopHost);

  ipcMain.handle("ait:invoke", async (_event, command: string, args?: Record<string, unknown>) => {
    // Daemon spawns, transports and data paths depend on the login shell environment.
    await environmentReady;
    if (
      command === "patch_desktop_settings" &&
      unattendedPatch(args) !== undefined &&
      (_event.senderFrame !== _event.sender.mainFrame || !isAccountAppWindow(_event.sender))
    ) {
      throw new Error("Only the local Ait settings window can change unattended access");
    }
    if (command.startsWith("account_")) return account(_event, command, args);
    const handler = Object.hasOwn(handlers, command) ? handlers[command] : undefined;
    if (!handler) {
      throw new Error(`Unknown desktop command: ${command}`);
    }
    return await handler(args, _event);
  });
}
