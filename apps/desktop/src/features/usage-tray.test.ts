import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  windows: [] as FakeWindow[],
  title: vi.fn(),
  tooltip: vi.fn(),
  menu: vi.fn(),
  destroy: vi.fn(),
  icon: vi.fn(),
  template: vi.fn(),
  publish: vi.fn(),
  popoverContents: { mainFrame: {}, setWindowOpenHandler: vi.fn(), on: vi.fn() },
}));

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    app: Object.assign(new EventEmitter(), {
      quit: vi.fn(),
      getPreferredSystemLanguages: () => ["en-US"],
      getPath: () => "/nonexistent/ait-usage-tests",
    }),
    autoUpdater: new EventEmitter(),
    BrowserWindow: class extends EventEmitter {
      static getAllWindows = () => state.windows;
      webContents = state.popoverContents;
      loadURL = vi.fn().mockResolvedValue(undefined);
    },
    ipcMain: {
      handle: (name: string, handler: (...args: unknown[]) => unknown) =>
        state.handlers.set(name, handler),
    },
    Menu: { buildFromTemplate: (template: unknown) => template },
    nativeImage: {
      createFromPath: state.icon.mockReturnValue({ setTemplateImage: state.template }),
    },
    screen: {
      getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
    },
    Tray: class {
      getBounds = () => ({ x: 240, y: 0, width: 20, height: 24 });
      on = vi.fn();
      setTitle = state.title;
      setToolTip = state.tooltip;
      setContextMenu = state.menu;
      destroy = state.destroy;
    },
  };
});

vi.mock("./usage-widget.js", () => ({
  createUsageWidgetWriter: () => ({ available: false, publish: state.publish }),
}));

import { app, autoUpdater } from "electron";
import { openUsageTray, registerUsageTray } from "./usage-tray.js";

class FakeWindow extends EventEmitter {
  hide = vi.fn();
  webContents: { id: number; mainFrame: object; send: ReturnType<typeof vi.fn> };
  constructor(id: number) {
    super();
    this.webContents = { id, mainFrame: {}, send: vi.fn() };
  }
}

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const snapshot = {
  hosts: [
    {
      serverId: "mac",
      label: "Mac",
      status: "ready",
      providers: [
        {
          providerId: "codex",
          displayName: "Codex",
          status: "available",
          planLabel: "Pro",
          windows: [
            { id: "codex:primary", label: "codex Primary", shortLabel: "5h", remainingPct: 74 },
          ],
        },
      ],
    },
  ],
};

beforeEach(() => {
  Object.defineProperty(process, "platform", { value: "darwin" });
  vi.useFakeTimers();
  vi.clearAllMocks();
  state.windows = [];
  state.handlers.clear();
  app.removeAllListeners();
  autoUpdater.removeAllListeners();
  registerUsageTray({
    isAppWindow: (contents) =>
      state.windows.some((window) => window.webContents.id === contents.id),
    open: vi.fn().mockResolvedValue(undefined),
    onError: vi.fn(),
  });
});

afterEach(() => {
  app.emit("will-quit");
  vi.useRealTimers();
  Object.defineProperty(process, "platform", platform);
});

function invoke(name: string, window: FakeWindow, value?: unknown, mainFrame = true) {
  return state.handlers.get(`ait:usage-tray:${name}`)?.(
    { sender: window.webContents, senderFrame: mainFrame ? window.webContents.mainFrame : {} },
    value,
  );
}

describe("macOS usage tray lifecycle", () => {
  it("immediately relabels the cached widget and tooltip without renewing quota freshness", () => {
    const first = new FakeWindow(1);
    const second = new FakeWindow(2);
    state.windows = [first, second];
    invoke("publish", first, { ...snapshot, locale: "en" });
    const { updatedAt } = state.publish.mock.lastCall![0];
    vi.advanceTimersByTime(320_000); // virtual time
    invoke("publish", second, { locale: "ar" });
    expect(state.publish).toHaveBeenCalledTimes(1);
    invoke("publish", first, { locale: "zh-CN" });
    const localized = state.publish.mock.lastCall![0];
    expect(localized).toMatchObject({ updatedAt, locale: "zh-CN" });
    expect(localized.reports[0].windows[0].label).toBe(
      new Intl.NumberFormat("zh-CN", { style: "unit", unit: "hour", unitDisplay: "long" }).format(
        5,
      ),
    );
    expect(state.tooltip).toHaveBeenLastCalledWith("AIT · 查看所有在线设备的套餐额度");
    expect(() => invoke("publish", first, { locale: "invalid" })).toThrow();
  });
  it("uses only the Ait template icon without a quota title", () => {
    expect(state.icon).toHaveBeenCalledWith(expect.stringMatching(/assets\/trayTemplate\.png$/));
    expect(state.template).toHaveBeenCalledWith(true);
    expect(state.title).toHaveBeenLastCalledWith("");
  });
  it("admits only the elected application's top-level frame", () => {
    const first = new FakeWindow(1);
    const second = new FakeWindow(2);
    state.windows = [second, first];
    expect(invoke("publisher", first)).toBe(true);
    expect(invoke("publisher", second)).toBe(false);
    expect(invoke("publisher", first, undefined, false)).toBe(false);
    invoke("publish", second, snapshot);
    expect(state.publish).not.toHaveBeenCalled();
    invoke("publish", first, snapshot);
    expect(state.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        hostCount: 1,
        reports: [expect.objectContaining({ providerName: "Codex" })],
      }),
    );
    expect(state.title.mock.calls).toEqual([[""]]);
    state.windows = [second];
    expect(invoke("publisher", second)).toBe(true);
  });

  it("hides the last window but allows other windows and quit to close", () => {
    const first = new FakeWindow(1);
    const second = new FakeWindow(2);
    state.windows = [first, second];
    app.emit("browser-window-created", {}, first);
    const event = { preventDefault: vi.fn() };
    first.emit("close", event);
    expect(event.preventDefault).not.toHaveBeenCalled();
    state.windows = [first];
    first.emit("close", event);
    expect(first.hide).toHaveBeenCalledOnce();
    event.preventDefault.mockClear();
    app.emit("before-quit");
    first.emit("close", event);
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it("lets an update install close the last window", () => {
    const window = new FakeWindow(1);
    state.windows = [window];
    app.emit("browser-window-created", {}, window);
    autoUpdater.emit("before-quit-for-update");
    const event = { preventDefault: vi.fn() };
    window.emit("close", event);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(window.hide).not.toHaveBeenCalled();
  });

  it("polls the elected hidden workspace, hands off after close, and forces only manual refresh", async () => {
    const first = new FakeWindow(1);
    const second = new FakeWindow(2);
    state.windows = [first];
    app.emit("browser-window-created", {}, first);
    first.emit("close", { preventDefault: vi.fn() });
    expect(first.hide).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(60_000); // virtual time
    const channel = "paseo:event:usage-tray-refresh";
    expect(first.webContents.send).toHaveBeenCalledExactlyOnceWith(channel, false);

    state.windows = [second];
    vi.advanceTimersByTime(60_000); // virtual time
    expect(second.webContents.send).toHaveBeenCalledExactlyOnceWith(channel, false);
    expect(first.webContents.send).toHaveBeenCalledOnce();

    openUsageTray();
    await state.handlers.get("ait:quota:action")!(
      { sender: state.popoverContents, senderFrame: state.popoverContents.mainFrame },
      "refresh",
    );
    expect(second.webContents.send).toHaveBeenLastCalledWith(channel, true);
    app.emit("will-quit");
    vi.advanceTimersByTime(60_000); // virtual time
    expect(second.webContents.send).toHaveBeenCalledTimes(2);
  });

  it("keeps the icon text-free after refresh and expiry and destroys it on exit", () => {
    const window = new FakeWindow(1);
    state.windows = [window];
    invoke("publish", window, snapshot);
    vi.advanceTimersByTime(330_000); // virtual time
    expect(state.title.mock.calls).toEqual([[""]]);
    app.emit("will-quit");
    expect(state.destroy).toHaveBeenCalledOnce();
  });
});
