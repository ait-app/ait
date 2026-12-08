import { DEFAULT_DESKTOP_SERVER_LISTEN, ServerListenSchema } from "@ait/protocol/server-listen";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import type { AppReleaseChannel } from "../features/auto-updater.js";
import { isRecord } from "../is-record.js";

export interface DesktopSettings {
  releaseChannel: AppReleaseChannel;
  remoteDesktop: { unattendedAccess: boolean };
  notifications: {
    enabled: boolean;
    playSound: boolean;
  };
  daemon: {
    manageBuiltInDaemon: boolean;
    keepRunningAfterQuit: boolean;
    listen: string;
  };
}

interface DesktopSettingsPatch {
  releaseChannel?: AppReleaseChannel;
  remoteDesktop?: DesktopSettings["remoteDesktop"];
  notifications?: Partial<DesktopSettings["notifications"]>;
  daemon?: Partial<DesktopSettings["daemon"]>;
}

export interface DesktopSettingsStore {
  get(): Promise<DesktopSettings>;
  patch(patch: unknown): Promise<DesktopSettings>;
}

export const DEFAULT_DESKTOP_SETTINGS: DesktopSettings = {
  releaseChannel: "stable",
  remoteDesktop: { unattendedAccess: false },
  notifications: {
    enabled: true,
    playSound: true,
  },
  daemon: {
    manageBuiltInDaemon: true,
    keepRunningAfterQuit: false,
    listen: DEFAULT_DESKTOP_SERVER_LISTEN,
  },
};

const DESKTOP_SETTINGS_FILENAME = "desktop-settings.json";

const ReleaseChannelSchema = z.enum(["stable", "beta"]);

const NotificationsSchema = z
  .looseObject({
    enabled: z.boolean().catch(DEFAULT_DESKTOP_SETTINGS.notifications.enabled),
    playSound: z.boolean().catch(DEFAULT_DESKTOP_SETTINGS.notifications.playSound),
  })
  .catch(() => ({ ...DEFAULT_DESKTOP_SETTINGS.notifications }));

const DaemonSchema = z
  .looseObject({
    listen: ServerListenSchema.catch(DEFAULT_DESKTOP_SERVER_LISTEN),
    manageBuiltInDaemon: z.boolean().catch(DEFAULT_DESKTOP_SETTINGS.daemon.manageBuiltInDaemon),
    keepRunningAfterQuit: z.boolean().catch(DEFAULT_DESKTOP_SETTINGS.daemon.keepRunningAfterQuit),
  })
  .catch(() => ({ ...DEFAULT_DESKTOP_SETTINGS.daemon }));

const DesktopSettingsSchema = z
  .looseObject({
    releaseChannel: ReleaseChannelSchema.catch(DEFAULT_DESKTOP_SETTINGS.releaseChannel),
    notifications: NotificationsSchema,
    remoteDesktop: z
      .looseObject({ unattendedAccess: z.boolean().catch(false) })
      .catch({ unattendedAccess: false }),
    daemon: DaemonSchema,
  })
  .catch(() => buildDefaultSettings());

const MigrationsSchema = z
  .looseObject({
    daemonStopOnQuitDefaultApplied: z.boolean().catch(false),
  })
  .catch(() => ({
    daemonStopOnQuitDefaultApplied: false,
  }));

const PersistedDocumentSchema = z
  .looseObject({
    version: z.literal(1).catch(1),
    settings: DesktopSettingsSchema,
    migrations: MigrationsSchema,
  })
  .catch(() => buildDefaultDocument());

type StoredDesktopSettings = z.output<typeof DesktopSettingsSchema>;
type PersistedDesktopSettingsDocument = z.output<typeof PersistedDocumentSchema>;

function coerceReleaseChannel(value: unknown): AppReleaseChannel | null {
  const result = ReleaseChannelSchema.safeParse(value);
  return result.success ? result.data : null;
}

function coerceBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error;
}

function buildDefaultSettings(): StoredDesktopSettings {
  return {
    releaseChannel: DEFAULT_DESKTOP_SETTINGS.releaseChannel,
    notifications: { ...DEFAULT_DESKTOP_SETTINGS.notifications },
    remoteDesktop: { ...DEFAULT_DESKTOP_SETTINGS.remoteDesktop },
    daemon: { ...DEFAULT_DESKTOP_SETTINGS.daemon },
  };
}

function buildDefaultDocument(): PersistedDesktopSettingsDocument {
  return {
    version: 1,
    settings: buildDefaultSettings(),
    migrations: {
      daemonStopOnQuitDefaultApplied: true,
    },
  };
}

function toDesktopSettings(
  stored: StoredDesktopSettings,
  platform: NodeJS.Platform,
): DesktopSettings {
  return {
    releaseChannel: stored.releaseChannel,
    remoteDesktop: {
      unattendedAccess:
        (platform === "darwin" || platform === "linux") && stored.remoteDesktop.unattendedAccess,
    },
    notifications: {
      enabled: stored.notifications.enabled,
      playSound: stored.notifications.playSound,
    },
    daemon: {
      listen: stored.daemon.listen,
      manageBuiltInDaemon: platform !== "win32" && stored.daemon.manageBuiltInDaemon,
      keepRunningAfterQuit: platform !== "win32" && stored.daemon.keepRunningAfterQuit,
    },
  };
}

function coerceDesktopSettingsPatch(input: unknown): DesktopSettingsPatch {
  if (!isRecord(input)) {
    return {};
  }

  const patch: DesktopSettingsPatch = {};
  const releaseChannel = coerceReleaseChannel(input.releaseChannel);
  if (releaseChannel) {
    patch.releaseChannel = releaseChannel;
  }

  if (isRecord(input.remoteDesktop) && typeof input.remoteDesktop.unattendedAccess === "boolean") {
    patch.remoteDesktop = { unattendedAccess: input.remoteDesktop.unattendedAccess };
  }

  if (isRecord(input.notifications)) {
    const notificationsPatch: Partial<DesktopSettings["notifications"]> = {};
    const enabled = coerceBoolean(input.notifications.enabled);
    if (enabled !== null) {
      notificationsPatch.enabled = enabled;
    }
    const playSound = coerceBoolean(input.notifications.playSound);
    if (playSound !== null) {
      notificationsPatch.playSound = playSound;
    }
    if (Object.keys(notificationsPatch).length > 0) {
      patch.notifications = notificationsPatch;
    }
  }

  if (isRecord(input.daemon)) {
    const daemonPatch: Partial<DesktopSettings["daemon"]> = {};
    if ("listen" in input.daemon) {
      daemonPatch.listen = ServerListenSchema.parse(input.daemon.listen);
    }
    const manageBuiltInDaemon = coerceBoolean(input.daemon.manageBuiltInDaemon);
    if (manageBuiltInDaemon !== null) {
      daemonPatch.manageBuiltInDaemon = manageBuiltInDaemon;
    }
    const keepRunningAfterQuit = coerceBoolean(input.daemon.keepRunningAfterQuit);
    if (keepRunningAfterQuit !== null) {
      daemonPatch.keepRunningAfterQuit = keepRunningAfterQuit;
    }
    if (Object.keys(daemonPatch).length > 0) {
      patch.daemon = daemonPatch;
    }
  }

  return patch;
}

function mergeDesktopSettings(
  current: StoredDesktopSettings,
  patch: DesktopSettingsPatch,
): StoredDesktopSettings {
  return {
    ...current,
    releaseChannel: patch.releaseChannel ?? current.releaseChannel,
    notifications: { ...current.notifications, ...patch.notifications },
    remoteDesktop: { ...current.remoteDesktop, ...patch.remoteDesktop },
    daemon: { ...current.daemon, ...patch.daemon },
  };
}

function coerceDocument(input: unknown): PersistedDesktopSettingsDocument {
  const document = PersistedDocumentSchema.parse(input);
  if (document.migrations.daemonStopOnQuitDefaultApplied) {
    return document;
  }

  return {
    ...document,
    settings: {
      ...document.settings,
      daemon: {
        ...document.settings.daemon,
        keepRunningAfterQuit: DEFAULT_DESKTOP_SETTINGS.daemon.keepRunningAfterQuit,
      },
    },
    migrations: { ...document.migrations, daemonStopOnQuitDefaultApplied: true },
  };
}

export function createDesktopSettingsStore({
  userDataPath,
  platform = process.platform,
}: {
  userDataPath: string;
  platform?: NodeJS.Platform;
}): DesktopSettingsStore {
  const filePath = path.join(userDataPath, DESKTOP_SETTINGS_FILENAME);
  let cachedDocument: PersistedDesktopSettingsDocument | null = null;
  let operationQueue: Promise<unknown> = Promise.resolve();
  function serialize<T>(operation: () => Promise<T>): Promise<T> {
    const pending = operationQueue.then(operation);
    operationQueue = pending.catch(() => undefined);
    return pending;
  }

  async function persistDocument(document: PersistedDesktopSettingsDocument): Promise<void> {
    await mkdir(userDataPath, { recursive: true });
    const tempFilePath = `${filePath}.tmp.${process.pid}.${randomUUID()}`;
    await writeFile(tempFilePath, `${JSON.stringify(document, null, 2)}\n`, "utf8");
    await rename(tempFilePath, filePath);
    cachedDocument = document;
  }

  async function loadDocument(): Promise<PersistedDesktopSettingsDocument> {
    if (cachedDocument) {
      return cachedDocument;
    }

    let raw: string;
    try {
      raw = await readFile(filePath, "utf8");
    } catch (error) {
      if (!isNodeError(error) || error.code !== "ENOENT") {
        throw error;
      }
      const document = buildDefaultDocument();
      await persistDocument(document);
      return document;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      // A corrupted file shouldn't block launch; the next write replaces it.
      if (!(error instanceof SyntaxError)) {
        throw error;
      }
      parsed = null;
    }
    const document = coerceDocument(parsed);
    cachedDocument = document;
    return document;
  }

  return {
    get: () =>
      serialize(async () => {
        const document = await loadDocument();
        return toDesktopSettings(document.settings, platform);
      }),

    patch: (patch: unknown) =>
      serialize(async () => {
        const coercedPatch = coerceDesktopSettingsPatch(patch);
        const current = await loadDocument();
        const next = mergeDesktopSettings(current.settings, coercedPatch);
        await persistDocument({ ...current, settings: next });
        return toDesktopSettings(next, platform);
      }),
  };
}
