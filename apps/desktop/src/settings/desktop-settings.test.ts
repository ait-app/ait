import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  DEFAULT_DESKTOP_SETTINGS,
  type DesktopSettings,
  createDesktopSettingsStore,
} from "./desktop-settings";

async function createTempUserDataDir(): Promise<string> {
  return await mkdtemp(path.join(os.tmpdir(), "paseo-desktop-settings-"));
}

function settingsFilePath(userDataPath: string): string {
  return path.join(userDataPath, "desktop-settings.json");
}

describe("desktop-settings", () => {
  const directories = new Set<string>();

  afterEach(async () => {
    await Promise.all(
      [...directories].map(async (directory) => {
        await rm(directory, { recursive: true, force: true });
      }),
    );
    directories.clear();
  });

  it("keeps the Windows built-in daemon disabled across defaults and writes", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    const store = createDesktopSettingsStore({ userDataPath, platform: "win32" });
    const disabled = { manageBuiltInDaemon: false, keepRunningAfterQuit: false };
    expect((await store.get()).daemon).toMatchObject(disabled);
    expect(
      (await store.patch({ daemon: { manageBuiltInDaemon: true, keepRunningAfterQuit: true } }))
        .daemon,
    ).toMatchObject(disabled);
    const reopened = createDesktopSettingsStore({ userDataPath, platform: "win32" });
    expect((await reopened.get()).daemon).toMatchObject(disabled);
  });

  it("persists listener changes across launches and preserves them during other settings writes", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    const store = createDesktopSettingsStore({ userDataPath });
    await expect(store.patch({ daemon: { listen: "invalid" } })).rejects.toThrow();
    expect(await readdir(userDataPath)).toEqual([]);
    await Promise.all([
      store.patch({ daemon: { listen: "0.0.0.0:7317" } }),
      store.patch({ notifications: { playSound: false } }),
    ]);
    const restarted = await createDesktopSettingsStore({
      userDataPath,
    }).get();
    expect(restarted.daemon.listen).toBe("0.0.0.0:7317");
    expect(restarted.notifications.playSound).toBe(false);
    const contents = await readFile(settingsFilePath(userDataPath), "utf8");
    await expect(store.patch({ daemon: { listen: "127.0.0.1:65536" } })).rejects.toThrow();
    expect(await readFile(settingsFilePath(userDataPath), "utf8")).toBe(contents);
    await store.patch({ daemon: { listen: "[::]:0" } });
    expect((await createDesktopSettingsStore({ userDataPath }).get()).daemon.listen).toBe("[::]:0");
  });

  it("persists default settings for new users", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    const store = createDesktopSettingsStore({ userDataPath });

    const settings = await store.get();
    const persisted = JSON.parse(await readFile(settingsFilePath(userDataPath), "utf8")) as {
      settings: DesktopSettings;
    };

    expect(settings).toEqual(DEFAULT_DESKTOP_SETTINGS);
    expect(persisted.settings).toEqual(DEFAULT_DESKTOP_SETTINGS);
  });

  it("handles concurrent first-launch reads without racing the settings write", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    const store = createDesktopSettingsStore({ userDataPath });

    const settings = await Promise.all(Array.from({ length: 20 }, () => store.get()));
    const persisted = JSON.parse(await readFile(settingsFilePath(userDataPath), "utf8")) as {
      settings: DesktopSettings;
    };
    const files = await readdir(userDataPath);

    expect(settings).toEqual(Array.from({ length: 20 }, () => DEFAULT_DESKTOP_SETTINGS));
    expect(persisted.settings).toEqual(DEFAULT_DESKTOP_SETTINGS);
    expect(files).toEqual(["desktop-settings.json"]);
  });

  it("falls back to defaults when the settings file is corrupted", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    await writeFile(settingsFilePath(userDataPath), "{ not json");
    const store = createDesktopSettingsStore({ userDataPath });

    await expect(store.get()).resolves.toEqual(DEFAULT_DESKTOP_SETTINGS);
    await expect(store.patch({ notifications: { playSound: false } })).resolves.toMatchObject({
      notifications: { playSound: false },
    });
  });

  it("coerces invalid persisted values back to safe defaults", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    await writeFile(
      settingsFilePath(userDataPath),
      JSON.stringify({
        version: 1,
        settings: {
          releaseChannel: "nightly",
          daemon: {
            manageBuiltInDaemon: "sometimes",
            keepRunningAfterQuit: false,
          },
        },
      }),
    );
    const store = createDesktopSettingsStore({ userDataPath });

    const settings = await store.get();

    expect(settings).toEqual({
      releaseChannel: "stable",
      notifications: { enabled: true, playSound: true },
      remoteDesktop: { unattendedAccess: false },
      daemon: {
        manageBuiltInDaemon: true,
        keepRunningAfterQuit: false,
        listen: "127.0.0.1:0",
      },
    });
  });

  it("patches nested settings and leaves no temp files behind", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    const store = createDesktopSettingsStore({ userDataPath });

    await store.get();
    const next = await store.patch({
      releaseChannel: "beta",
      daemon: { keepRunningAfterQuit: false },
    });
    const files = await readdir(userDataPath);

    expect(next).toEqual({
      releaseChannel: "beta",
      notifications: { enabled: true, playSound: true },
      remoteDesktop: { unattendedAccess: false },
      daemon: {
        manageBuiltInDaemon: true,
        keepRunningAfterQuit: false,
        listen: "127.0.0.1:0",
      },
    });
    expect(files).toEqual(["desktop-settings.json"]);
  });

  it("requires an explicit boolean to enable unattended access and persists local revocation", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    const open = () => createDesktopSettingsStore({ userDataPath, platform: "linux" });
    expect(
      (await open().patch({ remoteDesktop: { unattendedAccess: "true" } })).remoteDesktop
        .unattendedAccess,
    ).toBe(false);
    await open().patch({ remoteDesktop: { unattendedAccess: true } });
    expect((await open().get()).remoteDesktop.unattendedAccess).toBe(true);
    expect(
      (await createDesktopSettingsStore({ userDataPath, platform: "win32" }).get()).remoteDesktop
        .unattendedAccess,
    ).toBe(false);
    await open().patch({ remoteDesktop: { unattendedAccess: false } });
    expect((await open().get()).remoteDesktop.unattendedAccess).toBe(false);
  });

  it("defaults notification sounds on for existing settings documents", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    await writeFile(
      settingsFilePath(userDataPath),
      JSON.stringify({
        version: 1,
        settings: {
          releaseChannel: "stable",
          daemon: {
            manageBuiltInDaemon: true,
            keepRunningAfterQuit: false,
          },
        },
        migrations: {
          legacyRendererSettingsImported: true,
          daemonStopOnQuitDefaultApplied: true,
        },
      }),
    );

    const settings = await createDesktopSettingsStore({ userDataPath }).get();

    expect(settings.notifications.playSound).toBe(true);
  });

  it("keeps notifications on for existing settings documents", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    await writeFile(
      settingsFilePath(userDataPath),
      JSON.stringify({
        version: 1,
        settings: {
          releaseChannel: "stable",
          notifications: { playSound: false },
          daemon: {
            manageBuiltInDaemon: true,
            keepRunningAfterQuit: false,
          },
        },
        migrations: {
          legacyRendererSettingsImported: true,
          daemonStopOnQuitDefaultApplied: true,
        },
      }),
    );

    const settings = await createDesktopSettingsStore({ userDataPath }).get();

    expect(settings.notifications).toEqual({ enabled: true, playSound: false });
  });

  it("keeps notifications turned off across restarts", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);

    const patched = await createDesktopSettingsStore({ userDataPath }).patch({
      notifications: { enabled: false },
    });
    const settings = await createDesktopSettingsStore({ userDataPath }).get();

    expect(patched.notifications).toEqual({ enabled: false, playSound: true });
    expect(settings.notifications).toEqual({ enabled: false, playSound: true });
  });

  it("keeps the sound choice when only the notification switch changes", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    const store = createDesktopSettingsStore({ userDataPath });
    await store.patch({ notifications: { playSound: false } });

    const settings = await store.patch({ notifications: { enabled: false } });

    expect(settings.notifications).toEqual({ enabled: false, playSound: false });
  });

  it("ignores a notification switch patch that is not a boolean", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    const store = createDesktopSettingsStore({ userDataPath });

    const settings = await store.patch({ notifications: { enabled: "no" } });

    expect(settings.notifications).toEqual({ enabled: true, playSound: true });
  });

  it("keeps an explicit notification sound choice across restarts", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);

    await createDesktopSettingsStore({ userDataPath }).patch({
      notifications: { playSound: false },
    });

    const settings = await createDesktopSettingsStore({ userDataPath }).get();

    expect(settings.notifications.playSound).toBe(false);
  });

  it("does not rewrite existing settings while reading them", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    const raw = JSON.stringify({
      version: 1,
      settings: {
        releaseChannel: "stable",
        daemon: {
          manageBuiltInDaemon: false,
          keepRunningAfterQuit: true,
        },
      },
      migrations: {
        legacyRendererSettingsImported: false,
      },
    });
    await writeFile(settingsFilePath(userDataPath), raw);
    const store = createDesktopSettingsStore({ userDataPath });

    const settings = await store.get();
    const persisted = await readFile(settingsFilePath(userDataPath), "utf8");

    expect(settings.daemon.manageBuiltInDaemon).toBe(false);
    expect(persisted).toBe(raw);
  });

  it("resets the pre-existing keep-running default so the daemon stops with the app", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    await writeFile(
      settingsFilePath(userDataPath),
      JSON.stringify({
        version: 1,
        settings: {
          releaseChannel: "stable",
          daemon: { manageBuiltInDaemon: true, keepRunningAfterQuit: true },
        },
        migrations: { legacyRendererSettingsImported: true },
      }),
    );
    const store = createDesktopSettingsStore({ userDataPath });

    const settings = await store.get();

    expect(settings.daemon.keepRunningAfterQuit).toBe(false);
  });

  it("keeps an explicit keep-running choice across restarts", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    await writeFile(
      settingsFilePath(userDataPath),
      JSON.stringify({
        version: 1,
        settings: {
          releaseChannel: "stable",
          daemon: { manageBuiltInDaemon: true, keepRunningAfterQuit: true },
        },
        migrations: { legacyRendererSettingsImported: true },
      }),
    );
    await createDesktopSettingsStore({ userDataPath }).patch({
      daemon: { keepRunningAfterQuit: true },
    });

    const settings = await createDesktopSettingsStore({ userDataPath }).get();

    expect(settings.daemon.keepRunningAfterQuit).toBe(true);
  });

  it("keeps keys written by another build across a patch", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    await writeFile(
      settingsFilePath(userDataPath),
      JSON.stringify({
        version: 1,
        futureDocumentKey: "kept",
        settings: {
          releaseChannel: "beta",
          tray: { enabled: true },
          daemon: { manageBuiltInDaemon: true, keepRunningAfterQuit: false, futureFlag: 7 },
        },
        migrations: {
          legacyRendererSettingsImported: true,
          daemonStopOnQuitDefaultApplied: true,
          futureMigrationApplied: true,
        },
      }),
    );
    const store = createDesktopSettingsStore({ userDataPath });

    const next = await store.patch({ notifications: { playSound: false } });
    const persisted = JSON.parse(await readFile(settingsFilePath(userDataPath), "utf8")) as {
      futureDocumentKey: string;
      settings: {
        releaseChannel: string;
        tray: unknown;
        daemon: Record<string, unknown>;
      };
      migrations: Record<string, boolean>;
    };

    expect(persisted.settings.tray).toEqual({ enabled: true });
    expect(persisted.settings.daemon.futureFlag).toBe(7);
    expect(persisted.migrations.futureMigrationApplied).toBe(true);
    expect(persisted.futureDocumentKey).toBe("kept");
    expect(persisted.settings.releaseChannel).toBe("beta");
    expect(next).toEqual({
      releaseChannel: "beta",
      remoteDesktop: { unattendedAccess: false },
      notifications: { enabled: true, playSound: false },
      daemon: {
        manageBuiltInDaemon: true,
        keepRunningAfterQuit: false,
        listen: "127.0.0.1:0",
      },
    });
  });

  it("replaces an unusable modelled value on the write path", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    await writeFile(
      settingsFilePath(userDataPath),
      JSON.stringify({
        version: 1,
        settings: { releaseChannel: "nightly", tray: { enabled: true } },
        migrations: { legacyRendererSettingsImported: true, daemonStopOnQuitDefaultApplied: true },
      }),
    );
    const store = createDesktopSettingsStore({ userDataPath });

    await store.patch({ notifications: { playSound: false } });
    const persisted = JSON.parse(await readFile(settingsFilePath(userDataPath), "utf8")) as {
      settings: { releaseChannel: string; tray: unknown };
    };

    expect(persisted.settings.releaseChannel).toBe("stable");
    expect(persisted.settings.tray).toEqual({ enabled: true });
  });
});
