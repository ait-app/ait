/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AccountRelayLifecycle,
  createShareInvitation,
  useAccountState,
  type AccountState,
} from "./account-state";

type SnapshotListener = (snapshot: AccountState) => void;

const mocks = vi.hoisted(() => ({
  platform: "android",
  desktop: undefined as unknown,
  browserSupported: false,
  nativeManager: null as unknown,
  browserManager: null as unknown,
  nativeListeners: new Set<unknown>(),
  browserListeners: new Set<unknown>(),
  loadRegistry: vi.fn(async () => {}),
  discover: vi.fn(async () => {}),
  setCenter: vi.fn(),
  setAvailable: vi.fn(),
  markStartupPhase: vi.fn(),
}));
vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return mocks.platform;
    },
  },
}));
vi.mock("@/push-notifications", () => ({ revokeAccountPushNotifications: vi.fn() }));
vi.mock("@/desktop/host", () => ({ getDesktopHost: () => mocks.desktop }));
vi.mock("./startup-timeline", () => ({ markStartupPhase: mocks.markStartupPhase }));
vi.mock("./native-account", () => ({
  getNativeAccount: async () => {
    if (!mocks.nativeManager) throw new Error("secure storage unavailable");
    return mocks.nativeManager;
  },
  subscribeNativeAccount: (listener: unknown) => {
    mocks.nativeListeners.add(listener);
    return () => mocks.nativeListeners.delete(listener);
  },
}));
vi.mock("./browser-account", () => ({
  supportsBrowserAccount: () => mocks.browserSupported,
  getBrowserAccount: async () => {
    if (!mocks.browserManager) throw new Error("browser storage unavailable");
    return mocks.browserManager;
  },
  subscribeBrowserAccount: (listener: unknown) => {
    mocks.browserListeners.add(listener);
    return () => mocks.browserListeners.delete(listener);
  },
}));
vi.mock("./host-runtime", () => ({
  getHostRuntimeStore: () => ({
    loadRegistry: mocks.loadRegistry,
    addDiscoveredAccountRelayHosts: mocks.discover,
    setAccountRelayCenter: mocks.setCenter,
    setAvailableAccountRelayHosts: mocks.setAvailable,
  }),
}));

const CENTER = "https://center.test/api";

function accountSnapshot(overrides: Partial<AccountState> = {}): AccountState {
  return {
    status: "online",
    center: CENTER,
    name: "me@example.test",
    hostOnline: false,
    hosts: [],
    stale: false,
    error: null,
    selected: null,
    ...overrides,
  };
}

function manager(snapshot: AccountState) {
  return { snapshot: () => snapshot, createShareInvitation: vi.fn(async () => "https://invite") };
}

function emit(listeners: Set<unknown>, snapshot: AccountState) {
  for (const listener of listeners) (listener as SnapshotListener)(snapshot);
}

/** The desktop shell double: account state arrives over IPC events, commands go through invoke. */
function createDesktop(status: AccountState = accountSnapshot()) {
  const listeners = new Set<(value: unknown) => void>();
  let unsubscribed = 0;
  const invoke = vi.fn(
    async (command: string): Promise<unknown> =>
      command === "account_status" ? status : undefined,
  );
  const on = vi.fn(async (_name: string, listener: (value: unknown) => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      unsubscribed += 1;
    };
  });
  return {
    host: { invoke, events: { on } },
    invoke,
    on,
    unsubscribed: () => unsubscribed,
    emit: (value: AccountState) => {
      for (const listener of listeners) listener(value);
    },
    commands: () => invoke.mock.calls.map(([command]) => command),
  };
}

async function mount() {
  const view = render(<AccountRelayLifecycle />);
  await act(async () => {});
  return view;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.platform = "android";
  mocks.desktop = undefined;
  mocks.browserSupported = false;
  mocks.nativeManager = null;
  mocks.browserManager = null;
  mocks.nativeListeners.clear();
  mocks.browserListeners.clear();
  mocks.loadRegistry.mockImplementation(async () => {});
  useAccountState.setState({ status: "logged_out", name: "", error: null, hosts: [] });
});

afterEach(() => {
  cleanup();
});

describe("AccountRelayLifecycle on mobile", () => {
  it("restores the saved account and publishes it", async () => {
    mocks.nativeManager = manager(accountSnapshot({ name: "restored@example.test" }));

    await mount();

    expect(useAccountState.getState()).toMatchObject({
      status: "online",
      name: "restored@example.test",
    });
    expect(mocks.markStartupPhase).toHaveBeenCalledWith("account_restored");
    expect(mocks.setCenter).toHaveBeenCalledWith(CENTER);
  });

  it("follows account changes pushed by the native session", async () => {
    mocks.nativeManager = manager(accountSnapshot());
    await mount();

    await act(async () => emit(mocks.nativeListeners, accountSnapshot({ status: "logged_out" })));

    expect(useAccountState.getState().status).toBe("logged_out");
    expect(mocks.setCenter).toHaveBeenLastCalledWith(null);
  });

  it("asks the user to sign in again when the saved account cannot be restored", async () => {
    await mount();

    expect(useAccountState.getState().error).toBe(
      "Could not restore the account. Please sign in again.",
    );
  });

  it("reports a host synchronization failure without losing the account", async () => {
    mocks.nativeManager = manager(accountSnapshot());
    mocks.loadRegistry.mockRejectedValue(new Error("registry unreadable"));

    await mount();

    expect(useAccountState.getState()).toMatchObject({
      status: "online",
      error: "Could not synchronize online hosts.",
    });
  });

  it("stops listening when unmounted", async () => {
    mocks.nativeManager = manager(accountSnapshot());
    const view = await mount();
    expect(mocks.nativeListeners.size).toBe(1);
    const [listener] = mocks.nativeListeners;

    view.unmount();
    await act(async () => (listener as SnapshotListener)(accountSnapshot({ name: "late" })));

    expect(mocks.nativeListeners.size).toBe(0);
    expect(useAccountState.getState().name).not.toBe("late");
  });

  it("does not report a restore failure that lands after unmount", async () => {
    const view = render(<AccountRelayLifecycle />);
    view.unmount();
    await act(async () => {});

    expect(useAccountState.getState().error).toBeNull();
  });

  it("does nothing on a platform without account support", async () => {
    mocks.platform = "web";
    mocks.nativeManager = manager(accountSnapshot());

    await mount();

    expect(mocks.nativeListeners.size).toBe(0);
    expect(useAccountState.getState().status).toBe("logged_out");
  });
});

describe("AccountRelayLifecycle in the browser", () => {
  it("uses the browser account session instead of the native one", async () => {
    mocks.platform = "web";
    mocks.browserSupported = true;
    mocks.browserManager = manager(accountSnapshot({ name: "browser@example.test" }));
    mocks.nativeManager = manager(accountSnapshot({ name: "native@example.test" }));

    await mount();

    expect(useAccountState.getState().name).toBe("browser@example.test");
    expect(mocks.browserListeners.size).toBe(1);
    expect(mocks.nativeListeners.size).toBe(0);
  });
});

describe("AccountRelayLifecycle in the desktop app", () => {
  beforeEach(() => {
    mocks.platform = "web";
  });

  it("loads the account status from the main process and follows its events", async () => {
    const desktop = createDesktop(accountSnapshot({ name: "desktop@example.test" }));
    mocks.desktop = desktop.host;

    await mount();

    expect(desktop.on).toHaveBeenCalledWith("account-state", expect.any(Function));
    expect(useAccountState.getState().name).toBe("desktop@example.test");

    await act(async () => desktop.emit(accountSnapshot({ name: "changed@example.test" })));
    expect(useAccountState.getState().name).toBe("changed@example.test");
  });

  it("keeps a pushed state that arrives while the status is still loading", async () => {
    const desktop = createDesktop();
    desktop.invoke.mockImplementation(async (command: string) => {
      if (command !== "account_status") return undefined;
      desktop.emit(accountSnapshot({ name: "pushed@example.test" }));
      return accountSnapshot({ name: "stale-status@example.test" });
    });
    mocks.desktop = desktop.host;

    await mount();

    expect(useAccountState.getState().name).toBe("pushed@example.test");
  });

  it("refreshes the account when the machine comes online or the window is focused", async () => {
    const desktop = createDesktop();
    mocks.desktop = desktop.host;
    const view = await mount();
    desktop.invoke.mockClear();

    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("focus"));
    expect(desktop.commands()).toEqual(["account_refresh", "account_refresh"]);

    view.unmount();
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("focus"));
    expect(desktop.commands()).toHaveLength(2);
    expect(desktop.unsubscribed()).toBe(1);
  });

  it("tolerates a refresh the main process rejects", async () => {
    const desktop = createDesktop();
    mocks.desktop = desktop.host;
    await mount();
    desktop.invoke.mockRejectedValue(new Error("main process busy"));

    window.dispatchEvent(new Event("focus"));
    await act(async () => {});

    expect(useAccountState.getState().error).toBeNull();
  });

  it("reports a host synchronization failure", async () => {
    const desktop = createDesktop();
    mocks.desktop = desktop.host;
    mocks.loadRegistry.mockRejectedValue(new Error("registry unreadable"));

    await mount();

    expect(useAccountState.getState().error).toBe("Could not synchronize online hosts.");
  });

  it("unsubscribes at once when unmounted before the subscription is ready", async () => {
    const desktop = createDesktop(accountSnapshot({ name: "never applied" }));
    mocks.desktop = desktop.host;

    const view = render(<AccountRelayLifecycle />);
    view.unmount();
    await act(async () => {});

    expect(desktop.unsubscribed()).toBe(1);
    expect(desktop.commands()).not.toContain("account_status");
    expect(useAccountState.getState().name).toBe("");
  });

  it("ignores state events delivered after unmount", async () => {
    const desktop = createDesktop();
    let late: (value: unknown) => void = () => {};
    desktop.on.mockImplementation(async (_name, listener) => {
      late = listener;
      return () => {};
    });
    mocks.desktop = desktop.host;
    const view = await mount();

    view.unmount();
    await act(async () => late(accountSnapshot({ name: "late@example.test" })));

    expect(useAccountState.getState().name).not.toBe("late@example.test");
  });

  it("does not subscribe when the shell cannot deliver events", async () => {
    const invoke = vi.fn();
    mocks.desktop = { invoke };

    await mount();
    window.dispatchEvent(new Event("focus"));

    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("createShareInvitation outside the desktop app", () => {
  it("creates the invitation through the native account session", async () => {
    const native = manager(accountSnapshot());
    mocks.nativeManager = native;

    await expect(createShareInvitation(CENTER, "share-1", "alice@example.test")).resolves.toBe(
      "https://invite",
    );

    expect(native.createShareInvitation).toHaveBeenCalledWith(
      CENTER,
      "share-1",
      "alice@example.test",
    );
  });

  it("creates the invitation through the browser account session on the web", async () => {
    const browser = manager(accountSnapshot());
    mocks.browserSupported = true;
    mocks.browserManager = browser;
    mocks.nativeManager = manager(accountSnapshot());

    await createShareInvitation(CENTER, "share-1", "alice@example.test");

    expect(browser.createShareInvitation).toHaveBeenCalledTimes(1);
  });
});
