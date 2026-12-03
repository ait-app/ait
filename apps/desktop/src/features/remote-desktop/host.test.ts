import { beforeEach, expect, it, vi } from "vitest";
import type { DesktopCloseCode } from "./signaling.js";

type Listener = (...args: unknown[]) => unknown;

const state = vi.hoisted(() => ({
  ipc: new Map<string, (...args: unknown[]) => unknown>(),
  mainFrame: {},
  displayMedia: undefined as
    | ((media: object, callback: (streams: object) => void) => Promise<void>)
    | undefined,
  getSources: vi.fn(),
  showMessageBox: vi.fn(),
}));

vi.mock("electron", () => {
  const events = { on: () => {}, once: () => {}, off: () => {} };
  const display = { id: 1, bounds: { x: 0, y: 0, width: 800, height: 600 } };
  class BrowserWindow {
    webContents = {
      mainFrame: state.mainFrame,
      setWindowOpenHandler: () => {},
      on: () => {},
      once: () => {},
      ipc: {
        handleOnce: (name: string, listener: Listener) => state.ipc.set(name, listener),
        on: (name: string, listener: Listener) => state.ipc.set(name, listener),
        once: (name: string, listener: Listener) => state.ipc.set(name, listener),
      },
    };
    setMenu() {}
    once() {}
    isDestroyed = () => false;
    destroy() {}
    loadFile = async () => {};
    show() {}
  }
  return {
    app: { getLocale: () => "en-US" },
    BrowserWindow,
    desktopCapturer: { getSources: state.getSources },
    dialog: { showMessageBox: state.showMessageBox },
    powerMonitor: events,
    screen: { ...events, getAllDisplays: () => [display], getPrimaryDisplay: () => display },
    session: {
      fromPartition: () => ({
        setDisplayMediaRequestHandler: (handler: typeof state.displayMedia) => {
          state.displayMedia = handler ?? undefined;
        },
        setPermissionRequestHandler: () => {},
        setPermissionCheckHandler: () => {},
      }),
    },
    systemPreferences: {},
  };
});
vi.mock("./input.js", () => ({
  isWayland: () => false,
  screenArea: () => ({ x: 0, y: 0, width: 800, height: 600 }),
  startNativeInput: vi.fn(),
}));
vi.mock("./monitor.js", () => ({
  displayForCapture: () => undefined,
  displayForSource: () => ({ id: 1 }),
  sourceDisplayId: () => "1",
}));
vi.mock("./native/linux-session.js", () => ({
  watchLinuxSession: (show: () => void) => {
    show();
    return () => {};
  },
}));

import { startDesktopHost } from "./host.js";

const screenSource = { id: "screen:1:0", name: "Screen", display_id: "1" };

function offer() {
  const closed = Promise.withResolvers<DesktopCloseCode>();
  const reply = { answer: vi.fn(async () => {}), close: vi.fn(closed.resolve) };
  const host = startDesktopHost();
  host.offer(
    {
      nodeId: "node",
      sessionId: crypto.randomUUID(),
      offer: "v=0",
      control: false,
      iceServers: [],
    },
    reply,
  );
  return { host, closed: closed.promise };
}

async function pick() {
  const picked = Promise.withResolvers<object>();
  await state.displayMedia!(
    {
      userGesture: true,
      frame: state.mainFrame,
      audioRequested: false,
      videoRequested: true,
    },
    picked.resolve,
  );
  return picked.promise;
}

function send(name: string) {
  state.ipc.get(name)!({});
}

beforeEach(() => {
  state.ipc.clear();
  state.displayMedia = undefined;
  vi.resetAllMocks();
});

it("reports a cancelled screen picker as declined without a permission warning", async () => {
  state.getSources.mockResolvedValue([]);
  const { host, closed } = offer();
  try {
    expect(await pick()).toEqual({});
    send("desktop-share:cancelled");
    expect(await closed).toBe("desktop_denied");
    expect(state.showMessageBox).not.toHaveBeenCalled();
  } finally {
    host.close();
  }
});

it("warns about permissions when capture is refused after a screen was granted", async () => {
  state.getSources.mockResolvedValue([screenSource]);
  state.showMessageBox.mockResolvedValue({ response: 0 });
  const { host, closed } = offer();
  try {
    expect(await pick()).toEqual({ video: screenSource });
    send("desktop-share:cancelled");
    expect(await closed).toBe("desktop_unavailable");
    expect(state.showMessageBox).toHaveBeenCalledOnce();
  } finally {
    host.close();
  }
});

it("reports a capture that ends before the answer as unavailable, not declined", async () => {
  state.getSources.mockResolvedValue([screenSource]);
  const { host, closed } = offer();
  try {
    await pick();
    send("desktop-share:ended");
    expect(await closed).toBe("desktop_unavailable");
    expect(state.showMessageBox).not.toHaveBeenCalled();
  } finally {
    host.close();
  }
});
