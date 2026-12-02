import { EventEmitter } from "node:events";
import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  handle: vi.fn(),
  fromWebContents: vi.fn(),
  getAllWindows: vi.fn(),
  notifications: [] as EventEmitter[],
}));

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    BrowserWindow: { fromWebContents: state.fromWebContents, getAllWindows: state.getAllWindows },
    ipcMain: { handle: state.handle },
    Notification: class extends EventEmitter {
      static isSupported = () => true;
      show() {
        state.notifications.push(this);
      }
    },
    nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  };
});
vi.mock("../settings/desktop-settings-electron.js", () => ({
  getDesktopSettingsStore: () => ({ get: async () => ({ notifications: { playSound: true } }) }),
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

beforeEach(() => {
  state.notifications.length = 0;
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
