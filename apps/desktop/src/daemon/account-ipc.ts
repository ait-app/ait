import { displayAppVersion } from "../app-version.js";
import { app, BrowserWindow, safeStorage, type IpcMainInvokeEvent } from "electron";
import { randomUUID } from "node:crypto";
import { desktopDeviceSigner } from "./device-key.js";
import { WebSocket } from "ws";
import { HubLink, formatDiagnosticFields } from "@ait/client/internal/hub";
import log from "electron-log/main";
import {
  readSavedAccountEntry,
  type SavedAccountEntry,
} from "@ait/client/internal/account-session";
import type {
  WebSocketFactory,
  WebSocketLike,
} from "@ait/client/internal/daemon-client-transport-types";
import { readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  AccountSessionManager,
  type AccountSnapshot,
  type SavedAccount,
} from "./account-session.js";
import { AccountTransportManager } from "./account-transport.js";
import { DesktopHubSessions, type DesktopHost } from "../features/remote-desktop/hub.js";
import { AccountHubBridge } from "./account-hub.js";
import { AccountDownloadManager } from "./account-download.js";
import type { RustDaemonManager } from "./rust-daemon.js";
import { desktopBrowserLogin } from "./account-browser-login.js";
import { AccountBrowserProfiles } from "../features/account-browser-profiles.js";
import { openExternalUrl } from "../features/external-url.js";

/**
 * Opens a Hub link socket. It offers permessage-deflate (the `ws` default), so a center that
 * negotiates the extension exchanges compressed frames; `maxPayload` then bounds each inflated
 * frame.
 */
export const createHubWebSocket: WebSocketFactory = (url, options) =>
  new WebSocket(url, options?.protocols, {
    headers: options?.headers,
    maxPayload: 1024 * 1024 + 4098,
  }) as unknown as WebSocketLike;

let account: AccountSessionManager | null = null;
let browserProfiles: AccountBrowserProfiles | null = null;
let accountHub: HubLink | null = null;

export function accountBrowserPartitions(ownerId: number): string[] {
  return browserProfiles?.partitions(ownerId) ?? [];
}

function canRemember(): boolean {
  return (
    safeStorage.isEncryptionAvailable() &&
    (process.platform !== "linux" || safeStorage.getSelectedStorageBackend() !== "basic_text")
  );
}

function credentialPersistenceWarningDetails(
  context: "startup" | "memory-only-save",
): Record<string, unknown> {
  const details: Record<string, unknown> = {
    platform: process.platform,
    context,
  };
  if (process.platform === "linux") {
    try {
      details.storageBackend = safeStorage.getSelectedStorageBackend();
    } catch {
      details.storageBackend = "unavailable";
    }
    details.hint = "Check the system keyring or launch with --password-store=gnome-libsecret.";
  }
  return details;
}

export async function stopAccountForExit(): Promise<void> {
  accountHub?.stop();
  await account?.shutdown();
}

/** Account commands are admitted only from the application's own top-level windows. */
export function createAccountIpc(
  getRuntime: () => RustDaemonManager,
  isAppWindow: (contents: Electron.WebContents) => boolean,
  getDesktopHost: () => DesktopHost | undefined = () => undefined,
) {
  const file = path.join(app.getPath("userData"), "account-node.json");
  let installationId: string = randomUUID();
  let installationKey = false;
  let saved: SavedAccount | null = null;
  // Retain the last ciphertext even after decrypting. The keychain can lock again
  // before a background renewal, and preference writes must preserve the login.
  let encryptedAccount: string | null = null;
  let syncBuiltInDaemon = true;
  let savedEntry: SavedAccountEntry | undefined;
  let warnedUnavailableAtStartup = false;
  let warnedMemoryOnlySave = false;
  const warnCredentialPersistence = (context: "startup" | "memory-only-save") => {
    const warned = context === "startup" ? warnedUnavailableAtStartup : warnedMemoryOnlySave;
    if (warned) return;
    if (context === "startup") warnedUnavailableAtStartup = true;
    else warnedMemoryOnlySave = true;
    log.warn(
      "[account] credential persistence unavailable; login will not survive an app restart",
      credentialPersistenceWarningDetails(context),
    );
  };
  if (!canRemember()) warnCredentialPersistence("startup");
  try {
    const stored = JSON.parse(readFileSync(file, "utf8")) as {
      installationId?: string;
      installationKey?: boolean;
      account?: string;
      syncBuiltInDaemon?: boolean;
      entry?: unknown;
    };
    if (typeof stored.installationId === "string" && /^[0-9a-f-]{36}$/i.test(stored.installationId))
      installationId = stored.installationId;
    installationKey = stored.installationKey === true;
    if (typeof stored.syncBuiltInDaemon === "boolean") syncBuiltInDaemon = stored.syncBuiltInDaemon;
    savedEntry = readSavedAccountEntry(stored.entry);
    encryptedAccount = stored.account ?? null;
    if (stored.account && canRemember()) {
      saved = JSON.parse(
        safeStorage.decryptString(Buffer.from(stored.account, "base64")),
      ) as SavedAccount;
    }
  } catch {
    /* First run, unavailable keychain or invalid stored state: require login. */
  }
  let saveTail = Promise.resolve();
  const persist = (): Promise<void> => {
    const encoded = encryptedAccount;
    const device = { installationId, installationKey };
    const syncPreference = syncBuiltInDaemon;
    const entry = savedEntry;
    const next = saveTail.then(async () => {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(
        `${file}.tmp`,
        JSON.stringify({
          ...device,
          account: encoded,
          syncBuiltInDaemon: syncPreference,
          entry,
        }),
        {
          mode: 0o600,
        },
      );
      await rename(`${file}.tmp`, file);
    });
    saveTail = next.catch(() => undefined);
    return next;
  };
  const save = async (value: SavedAccount | null): Promise<void> => {
    const previous = encryptedAccount;
    const encoded =
      value && canRemember()
        ? safeStorage.encryptString(JSON.stringify(value)).toString("base64")
        : null;
    // A new login can be memory-only, but only sign-out may erase a saved one.
    if (value && previous && !encoded)
      throw new Error("Account credential storage is unavailable.");
    if (value && !encoded) warnCredentialPersistence("memory-only-save");
    encryptedAccount = encoded;
    try {
      await persist();
    } catch (error) {
      if (encryptedAccount === encoded) encryptedAccount = previous;
      throw error;
    }
  };
  let transports: AccountTransportManager;
  let downloads: AccountDownloadManager;
  let hub: HubLink;
  const notify = (snapshot: AccountSnapshot) => {
    if (snapshot.status === "logged_out") hub?.stop();
    else hub?.start();
    for (const window of BrowserWindow.getAllWindows())
      if (isAppWindow(window.webContents))
        window.webContents.send("paseo:event:account-state", {
          ...snapshot,
          syncBuiltInDaemon,
          credentialPersistenceUnavailable: !canRemember(),
        });
  };
  const manager = new AccountSessionManager({
    installationId,
    // Keep the original key path until this installation actually rotates.
    deviceSigner: desktopDeviceSigner(
      path.dirname(file),
      installationKey ? installationId : undefined,
    ),
    replaceDevice: async (id) => {
      const signer = desktopDeviceSigner(path.dirname(file), id);
      if (!signer) throw new Error("Device signing is unavailable.");
      const previous = { installationId, installationKey };
      installationId = id;
      installationKey = true;
      try {
        await persist();
      } catch (error) {
        ({ installationId, installationKey } = previous);
        throw error;
      }
      return signer;
    },
    appVersion: displayAppVersion(),
    browserLogin: desktopBrowserLogin(openExternalUrl),
    openUrl: openExternalUrl,
    save,
    savedEntry,
    saveEntry: async (entry) => {
      const previous = savedEntry;
      savedEntry = entry;
      try {
        await persist();
      } catch (error) {
        savedEntry = previous;
        throw error;
      }
    },
    closeTransports: () => {
      transports?.closeAll();
      downloads?.closeAll();
      browserProfiles?.closeConnections();
    },
    notify,
  });
  const snapshot = () => ({
    ...manager.snapshot(),
    syncBuiltInDaemon,
    credentialPersistenceUnavailable: !canRemember(),
  });
  const setBuiltInHostSync = async (serverId: unknown, enabled: boolean) => {
    if (serverId !== getRuntime().status().serverId || syncBuiltInDaemon === enabled) return;
    const previous = syncBuiltInDaemon;
    syncBuiltInDaemon = enabled;
    try {
      await persist();
    } catch (error) {
      syncBuiltInDaemon = previous;
      throw error;
    }
    notify(manager.snapshot());
  };
  account = manager;
  hub = new HubLink({
    logger: {
      info: (fields, message) => log.info(message, formatDiagnosticFields(fields)),
      warn: (fields, message) => log.warn(message, formatDiagnosticFields(fields)),
    },
    ticket: () => manager.openHubTicket(),
    webSocketFactory: createHubWebSocket,
    authentication: "bearer",
    randomUUID,
  });
  accountHub = hub;
  const desktops = new DesktopHubSessions(hub, getDesktopHost);
  manager.attachHub(hub);
  const broadcast = (channel: string, payload: unknown) => {
    for (const window of BrowserWindow.getAllWindows())
      if (isAppWindow(window.webContents)) window.webContents.send(channel, payload);
  };
  hub.subscribe(() => broadcast("paseo:event:account-hub-state", hub.snapshot()));
  const hubBridge = new AccountHubBridge(hub);
  transports = new AccountTransportManager(manager, hub);
  browserProfiles = new AccountBrowserProfiles(manager, () => getRuntime().status().serverId, hub);
  downloads = new AccountDownloadManager(manager);
  // A failed write is retried by the next save; it must not block every account command.
  const ready = (saved ? manager.restore(saved).catch(() => save(null)) : persist()).catch(
    () => undefined,
  );
  let accountOperation = Promise.resolve<unknown>(undefined);
  return async (
    event: IpcMainInvokeEvent,
    command: string,
    args: Record<string, unknown> = {},
  ): Promise<unknown> => {
    await ready;
    if (event.senderFrame !== event.sender.mainFrame || !isAppWindow(event.sender)) {
      throw new Error("Account access requires an AIT application window");
    }
    const id = typeof args.sessionId === "string" ? args.sessionId : "";
    const operation = async (): Promise<unknown> => {
      switch (command) {
        case "account_desktop_list":
        case "account_desktop_ice":
        case "account_desktop_offer":
        case "account_desktop_close":
          return desktops.invoke(event.sender, command, args);
        case "account_status":
          return snapshot();
        case "account_info":
          return manager.getAccountInfo();
        case "account_devices":
          return manager.listDevices();
        case "account_device_revoke":
          if (typeof args.id !== "string") throw new Error("Invalid device.");
          return manager.revokeDevice(args.id);
        case "account_share_recipient":
          if (typeof args.center !== "string" || typeof args.shareId !== "string")
            throw new Error("Invalid share recipient request.");
          return manager.soleShareRecipient(args.center, args.shareId);
        case "account_share_invite":
          if (
            typeof args.center !== "string" ||
            typeof args.shareId !== "string" ||
            typeof args.recipient !== "string"
          )
            throw new Error("Invalid share invitation request.");
          return manager.createShareInvitation(args.center, args.shareId, args.recipient);
        case "account_hub_status":
          return hub.snapshot();
        case "account_hub_shares":
          if (typeof args.active !== "boolean") throw new Error("Invalid share subscription");
          hubBridge.setShareSubscription(event.sender, args.active);
          return null;
        case "account_hub_call": {
          return hubBridge.call(event.sender, args.method, args.params);
        }
        case "account_hub_presence":
          await hubBridge.reportPresence(event.sender, args.presence);
          return null;
        case "account_change_entry":
          await manager.changeEntry(args.entry);
          return snapshot();
        case "account_login_hosted": {
          if (args.center !== undefined && typeof args.center !== "string")
            throw new Error("Invalid service URL");
          if (typeof args.center === "string") await manager.loginWithBrowser(args.center);
          else await manager.loginWithSelectedEntry();
          const window = BrowserWindow.fromWebContents(event.sender);
          if (window && !window.isDestroyed()) {
            if (window.isMinimized()) window.restore();
            window.show();
            window.focus();
          }
          return snapshot();
        }
        case "account_cancel_login":
          manager.cancelLogin();
          return snapshot();
        case "account_logout":
          await manager.logout();
          hub.stop();
          return snapshot();
        case "account_delete":
          if (await manager.deleteAccount()) hub.stop();
          return snapshot();
        case "account_refresh":
          manager.refresh();
          return snapshot();
        case "account_select":
          await manager.select(typeof args.hostId === "string" ? args.hostId : null);
          return snapshot();
        case "account_host_sync": {
          // A delayed automatic request must never undo a user's manual stop.
          if (
            args.serverId === getRuntime().status().serverId &&
            !syncBuiltInDaemon &&
            args.enableBuiltInDaemon !== true
          )
            return null;
          if (args.enableBuiltInDaemon === true) await setBuiltInHostSync(args.serverId, true);
          const grant =
            args.needsAuthorization === true
              ? await manager.authorizeHost({
                  serverId: args.serverId as string,
                  instanceId: args.instanceId as string,
                  name: args.name as string,
                  platform: args.platform as string,
                })
              : null;
          notify(manager.snapshot());
          return grant;
        }
        case "account_host_disconnect":
          if (typeof args.serverId !== "string") throw new Error("Invalid host identity");
          await setBuiltInHostSync(args.serverId, false);
          notify(manager.snapshot());
          return;
        case "account_transport_open":
          if (typeof args.center !== "string") throw new Error("Invalid service URL");
          return transports.open(
            event.sender,
            id,
            typeof args.hostId === "string" ? args.hostId : "",
            args.center,
            typeof args.shareId === "string" && typeof args.nodeId === "string"
              ? { shareId: args.shareId, nodeId: args.nodeId }
              : undefined,
          );
        case "account_transport_send":
          return transports.send(event.sender, id, {
            ...(typeof args.text === "string" ? { text: args.text } : {}),
            ...(typeof args.binaryBase64 === "string" ? { binaryBase64: args.binaryBase64 } : {}),
          });
        case "account_transport_ack":
          transports.acknowledge(event.sender, id, Number(args.sequence));
          return;
        case "account_transport_close":
          transports.close(event.sender, id);
          return;
        case "account_transport_recover":
          return transports.recover(event.sender, id);
        case "account_browser_profile":
          if (typeof args.serverId !== "string") throw new Error("Invalid browser Host");
          return browserProfiles?.prepare(event.sender, {
            serverId: args.serverId,
            hostId: typeof args.hostId === "string" ? args.hostId : undefined,
            center: typeof args.center === "string" ? args.center : undefined,
            target: args.target,
            bearerToken: typeof args.bearerToken === "string" ? args.bearerToken : undefined,
          });
        case "account_download_prepare": {
          if (
            typeof args.hostId !== "string" ||
            typeof args.center !== "string" ||
            typeof args.fileName !== "string" ||
            typeof args.downloadId !== "string"
          )
            throw new Error("Invalid download request");
          const direct = args.direct as { baseUrl?: unknown; authHeader?: unknown } | undefined;
          if (
            direct &&
            (typeof direct.baseUrl !== "string" ||
              (direct.authHeader !== null && typeof direct.authHeader !== "string"))
          )
            throw new Error("Invalid download target");
          for (const bound of ["maxBytes", "expectedSize"] as const) {
            const value = args[bound];
            if (
              value !== undefined &&
              (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
            )
              throw new Error("Invalid download bound");
          }
          return downloads.prepare(event.sender, {
            hostId: args.hostId,
            center: args.center,
            fileName: args.fileName,
            downloadId: args.downloadId,
            ...(direct
              ? {
                  direct: {
                    baseUrl: direct.baseUrl as string,
                    authHeader: direct.authHeader as string | null,
                  },
                }
              : {}),
            ...(args.maxBytes !== undefined ? { maxBytes: args.maxBytes as number } : {}),
            ...(args.expectedSize !== undefined
              ? { expectedSize: args.expectedSize as number }
              : {}),
          });
        }
        case "account_download": {
          if (typeof args.preparationId !== "string" || typeof args.token !== "string")
            throw new Error("Invalid download request");
          return downloads.download(event.sender, {
            preparationId: args.preparationId,
            token: args.token,
          });
        }
        case "account_download_cancel": {
          if (typeof args.preparationId !== "string") throw new Error("Invalid download request");
          downloads.cancel(event.sender, args.preparationId);
          return;
        }
        default:
          throw new Error("Unknown account command");
      }
    };
    // Serialize account changes; data frames and status reads remain independent.
    if (
      [
        "account_login_hosted",
        "account_change_entry",
        "account_logout",
        "account_delete",
        "account_select",
        "account_host_sync",
        "account_host_disconnect",
      ].includes(command)
    ) {
      const next = accountOperation.then(operation);
      accountOperation = next.catch(() => undefined);
      return next;
    }
    return operation();
  };
}
