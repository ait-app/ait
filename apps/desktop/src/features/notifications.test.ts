import { EventEmitter } from "node:events";
import { beforeEach, expect, it, vi } from "vitest";

interface ShownNotification {
  title: string;
  body?: string;
  silent?: boolean;
}

type FakeNotification = EventEmitter & { options: ShownNotification };

const state = vi.hoisted(() => ({
  handle: vi.fn(),
  fromWebContents: vi.fn(),
  getAllWindows: vi.fn(),
  notifications: [] as unknown[],
  notificationsEnabled: true,
  playSound: true,
}));

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    BrowserWindow: { fromWebContents: state.fromWebContents, getAllWindows: state.getAllWindows },
    ipcMain: { handle: state.handle },
    Notification: class extends EventEmitter {
      static isSupported = () => true;
      constructor(readonly options: ShownNotification) {
        super();
      }
      show() {
        state.notifications.push(this);
      }
    },
    nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  };
});
vi.mock("../settings/desktop-settings-electron.js", () => ({
  getDesktopSettingsStore: () => ({
    get: async () => ({
      notifications: { enabled: state.notificationsEnabled, playSound: state.playSound },
    }),
  }),
}));

import { registerNotificationHandlers } from "./notifications.js";

function makeWindow() {
  return {
    isMinimized: () => true,
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
    webContents: { send: vi.fn() },
  };
}

function shownNotifications(): FakeNotification[] {
  return state.notifications as FakeNotification[];
}

/** Uses the most recent registration so a test can replace the one before it. */
async function send(input: unknown): Promise<boolean> {
  const registered = [...state.handle.mock.calls]
    .reverse()
    .find(([name]) => name === "paseo:notification:send");
  if (!registered) throw new Error("The notification handler was not registered");
  const [, handler] = registered;
  return await handler({ sender: { isDestroyed: () => true } }, input);
}

beforeEach(() => {
  state.notifications.length = 0;
  state.notificationsEnabled = true;
  state.playSound = true;
  vi.resetAllMocks();
});

it("delivers a notification from a closed window to a workspace even when the quota panel is first", async () => {
  const panel = makeWindow();
  const workspace = makeWindow();
  state.getAllWindows.mockReturnValue([panel, workspace]);
  registerNotificationHandlers((window) => window.webContents === workspace.webContents);
  const [, send] = state.handle.mock.calls.find(([name]) => name === "paseo:notification:send")!;
  const data = { agentId: "agent" };
  await send({ sender: { isDestroyed: () => true } }, { title: "Agent finished", data });
  state.notifications[0].emit("click");
  expect(workspace.restore).toHaveBeenCalledOnce();
  expect(workspace.focus).toHaveBeenCalledOnce();
  expect(workspace.webContents.send).toHaveBeenCalledExactlyOnceWith(
    "paseo:event:notification-click",
    { data },
  );
  expect(panel.show).not.toHaveBeenCalled();
});

it("shows a notification while notifications are turned on", async () => {
  registerNotificationHandlers(() => true);

  await expect(send({ title: "Agent finished", body: "Done" })).resolves.toBe(true);

  expect(shownNotifications().map((notification) => notification.options)).toEqual([
    { title: "Agent finished", body: "Done", silent: false },
  ]);
});

it("shows nothing while notifications are turned off", async () => {
  registerNotificationHandlers(() => true);
  state.notificationsEnabled = false;

  await expect(send({ title: "Agent finished", body: "Done" })).resolves.toBe(false);

  expect(state.notifications).toEqual([]);
});

it("leaves an attention muted while turned off deliverable after it is turned back on", async () => {
  registerNotificationHandlers(() => true);
  const data = { attentionKey: "agent-a-at-time" };
  state.notificationsEnabled = false;
  await expect(send({ title: "Agent finished", data })).resolves.toBe(false);

  state.notificationsEnabled = true;
  await expect(send({ title: "Agent finished", data })).resolves.toBe(true);

  expect(shownNotifications().map((notification) => notification.options)).toEqual([
    { title: "Agent finished", silent: false },
  ]);
});

it("keeps a notification silent when the sound preference is off", async () => {
  registerNotificationHandlers(() => true);
  state.playSound = false;

  await expect(send({ title: "Agent finished" })).resolves.toBe(true);

  expect(shownNotifications().map((notification) => notification.options)).toEqual([
    { title: "Agent finished", silent: true },
  ]);
});
