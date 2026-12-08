import { beforeEach, describe, expect, it, vi } from "vitest";

interface ShownNotification {
  title: string;
  body?: string;
  silent?: boolean;
}

type SendHandler = (event: { sender: unknown }, input?: unknown) => Promise<boolean>;

const harness = vi.hoisted(() => ({
  handlers: new Map<string, SendHandler>(),
  shown: [] as ShownNotification[],
  notificationsEnabled: true,
  playSound: true,
}));

vi.mock("node:fs", () => ({ existsSync: () => false }));

vi.mock("electron", () => {
  class FakeNotification {
    public static isSupported(): boolean {
      return true;
    }

    public constructor(private readonly options: ShownNotification) {}

    public on(): this {
      return this;
    }

    public show(): void {
      harness.shown.push(this.options);
    }

    public close(): void {}
  }

  return {
    app: { name: "Ait" },
    BrowserWindow: { fromWebContents: () => null, getAllWindows: () => [] },
    Notification: FakeNotification,
    ipcMain: {
      handle: (channel: string, handler: SendHandler) => harness.handlers.set(channel, handler),
    },
    nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  };
});

vi.mock("../settings/desktop-settings-electron.js", () => ({
  getDesktopSettingsStore: () => ({
    get: async () => ({
      notifications: { enabled: harness.notificationsEnabled, playSound: harness.playSound },
    }),
  }),
}));

import { registerNotificationHandlers } from "./notifications.js";

function send(input: unknown): Promise<boolean> {
  const handler = harness.handlers.get("paseo:notification:send");
  if (!handler) throw new Error("The notification handler was not registered");
  return handler({ sender: {} }, input);
}

beforeEach(() => {
  harness.handlers.clear();
  harness.shown.length = 0;
  harness.notificationsEnabled = true;
  harness.playSound = true;
  vi.stubGlobal("__dirname", "/tmp/ait-desktop");
  registerNotificationHandlers();
});

describe("desktop notifications", () => {
  it("shows a notification while notifications are turned on", async () => {
    await expect(send({ title: "Agent finished", body: "Done" })).resolves.toBe(true);

    expect(harness.shown).toEqual([{ title: "Agent finished", body: "Done", silent: false }]);
  });

  it("shows nothing while notifications are turned off", async () => {
    harness.notificationsEnabled = false;

    await expect(send({ title: "Agent finished", body: "Done" })).resolves.toBe(false);

    expect(harness.shown).toEqual([]);
  });

  it("leaves an attention muted while turned off deliverable after it is turned back on", async () => {
    const data = { attentionKey: "agent-a-at-time" };
    harness.notificationsEnabled = false;
    await expect(send({ title: "Agent finished", data })).resolves.toBe(false);

    harness.notificationsEnabled = true;
    await expect(send({ title: "Agent finished", data })).resolves.toBe(true);

    expect(harness.shown).toEqual([{ title: "Agent finished", silent: false }]);
  });

  it("keeps a notification silent when the sound preference is off", async () => {
    harness.playSound = false;

    await expect(send({ title: "Agent finished" })).resolves.toBe(true);

    expect(harness.shown).toEqual([{ title: "Agent finished", silent: true }]);
  });
});
