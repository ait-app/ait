import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HubAccountSnapshot } from "@ait/client/internal/hub";
import { HubCallError } from "@ait/client/internal/hub";
import { connectAccountHub } from "./account-hub";

type Listener = (value: unknown) => void;

const mocks = vi.hoisted(() => ({
  desktop: undefined as unknown,
  browserSupported: false,
  browserLink: null as unknown,
  nativeLink: null as unknown,
}));
vi.mock("@/desktop/host", () => ({ getDesktopHost: () => mocks.desktop }));
vi.mock("./native-account", () => ({ getNativeHubLink: () => mocks.nativeLink }));
vi.mock("./browser-account", () => ({
  getBrowserHubLink: () => mocks.browserLink,
  supportsBrowserAccount: () => mocks.browserSupported,
}));

function snapshot(overrides: Partial<HubAccountSnapshot> = {}): HubAccountSnapshot {
  return {
    state: "online",
    linkId: "link-1",
    centerUrl: "https://center.example",
    methods: [],
    groups: null,
    shares: null,
    ...overrides,
  } as HubAccountSnapshot;
}

/** A desktop main process double: the renderer only talks to it through invoke and events. */
function createDesktop(input: { status?: HubAccountSnapshot } = {}) {
  const listeners = new Map<string, Set<Listener>>();
  const removed: string[] = [];
  const late = new Map<string, Listener>();
  const invoke = vi.fn(async (command: string, _args?: unknown): Promise<unknown> => {
    if (command === "account_hub_status") return input.status ?? snapshot();
    return undefined;
  });
  const on = vi.fn(async (name: string, listener: Listener) => {
    const set = listeners.get(name) ?? new Set<Listener>();
    set.add(listener);
    listeners.set(name, set);
    return () => {
      set.delete(listener);
      removed.push(name);
    };
  });
  return {
    host: { invoke, events: { on } },
    invoke,
    on,
    removed,
    late,
    emit(name: string, value: unknown) {
      for (const listener of listeners.get(name) ?? []) listener(value);
    },
    shareCalls: () =>
      invoke.mock.calls.filter(([command]) => command === "account_hub_shares").map(([, a]) => a),
  };
}

async function connectDesktop(desktop: ReturnType<typeof createDesktop>) {
  mocks.desktop = desktop.host;
  const handle = await connectAccountHub();
  if (!handle) throw new Error("expected a desktop hub connection");
  return handle;
}

beforeEach(() => {
  mocks.desktop = undefined;
  mocks.browserSupported = false;
  mocks.browserLink = null;
  mocks.nativeLink = null;
});

describe("connectAccountHub outside the desktop app", () => {
  it("uses the native hub link on mobile", async () => {
    const link = { snapshot: () => snapshot() };
    mocks.nativeLink = Promise.resolve(link);

    const handle = await connectAccountHub();

    expect(handle?.connection).toBe(link);
    expect(() => handle?.dispose()).not.toThrow();
  });

  it("uses the browser hub link where browser accounts are supported", async () => {
    const browser = { snapshot: () => snapshot({ linkId: "browser" }) };
    mocks.browserSupported = true;
    mocks.browserLink = browser;
    mocks.nativeLink = { snapshot: () => snapshot({ linkId: "native" }) };

    const handle = await connectAccountHub();

    expect(handle?.connection).toBe(browser);
  });

  it("reports no connection when the platform has no hub link", async () => {
    expect(await connectAccountHub()).toBeNull();

    // A desktop shell too old to invoke commands behaves like a platform without one.
    mocks.desktop = { events: { on: vi.fn() } };
    expect(await connectAccountHub()).toBeNull();
  });
});

describe("connectAccountHub in the desktop app", () => {
  it("reports no connection when the shell cannot deliver events", async () => {
    mocks.desktop = { invoke: vi.fn() };

    expect(await connectAccountHub()).toBeNull();
  });

  it("starts from the main process status and follows its state events", async () => {
    const desktop = createDesktop({ status: snapshot({ linkId: "initial" }) });
    const { connection } = await connectDesktop(desktop);
    const listener = vi.fn();
    const unsubscribe = connection.subscribe(listener);

    expect(connection.snapshot().linkId).toBe("initial");

    desktop.emit("account-hub-state", snapshot({ linkId: "next", state: "connecting" }));
    expect(connection.snapshot()).toMatchObject({ linkId: "next", state: "connecting" });
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    desktop.emit("account-hub-state", snapshot({ linkId: "later" }));
    expect(listener).toHaveBeenCalledTimes(1);
    expect(connection.snapshot().linkId).toBe("later");
  });

  it("keeps a state event that arrives while the initial status is still loading", async () => {
    const desktop = createDesktop();
    desktop.invoke.mockImplementation(async (command: string) => {
      if (command !== "account_hub_status") return undefined;
      // The main process publishes a newer state before the status reply lands.
      desktop.emit("account-hub-state", snapshot({ linkId: "pushed" }));
      return snapshot({ linkId: "stale status" });
    });

    const { connection } = await connectDesktop(desktop);

    expect(connection.snapshot().linkId).toBe("pushed");
  });

  it("delivers hub events to subscribers until they unsubscribe", async () => {
    const desktop = createDesktop();
    const { connection } = await connectDesktop(desktop);
    const listener = vi.fn();
    const unsubscribe = connection.onEvent(listener);
    const event = { hostId: "host-1", method: "agent.update", params: {} };

    desktop.emit("account-hub-event", event);
    expect(listener).toHaveBeenCalledWith(event);

    unsubscribe();
    desktop.emit("account-hub-event", event);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("asks for shares only while at least one consumer is interested", async () => {
    const desktop = createDesktop();
    const { connection } = await connectDesktop(desktop);

    const first = connection.subscribeShares?.();
    const second = connection.subscribeShares?.();
    expect(desktop.shareCalls()).toEqual([{ active: true }]);

    first?.();
    first?.();
    expect(desktop.shareCalls()).toEqual([{ active: true }]);

    second?.();
    expect(desktop.shareCalls()).toEqual([{ active: true }, { active: false }]);

    connection.subscribeShares?.();
    expect(desktop.shareCalls()).toEqual([{ active: true }, { active: false }, { active: true }]);
  });

  it("does not fail the caller when the shares request is rejected", async () => {
    const desktop = createDesktop();
    const { connection } = await connectDesktop(desktop);
    desktop.invoke.mockRejectedValue(new Error("main process gone"));

    const release = connection.subscribeShares?.();

    expect(() => release?.()).not.toThrow();
  });

  it("forwards presence and calls to the main process", async () => {
    const desktop = createDesktop();
    const { connection } = await connectDesktop(desktop);
    desktop.invoke.mockImplementation(async (command: string) =>
      command === "account_hub_call" ? { result: { agents: 2 } } : undefined,
    );
    const presence = { appVisible: true, deviceType: "web" as const };

    await connection.reportPresence(presence);
    const result = await connection.call("hosts.list", { limit: 5 });

    expect(desktop.invoke).toHaveBeenCalledWith("account_hub_presence", { presence });
    expect(desktop.invoke).toHaveBeenCalledWith("account_hub_call", {
      method: "hosts.list",
      params: { limit: 5 },
    });
    expect(result).toEqual({ agents: 2 });
  });

  it("raises hub call failures with their code", async () => {
    const desktop = createDesktop();
    const { connection } = await connectDesktop(desktop);
    desktop.invoke.mockResolvedValue({
      result: null,
      error: { code: "host_offline", message: "The host is offline" },
    });

    const failure = await connection.call("hosts.list", {}).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(HubCallError);
    expect(failure).toMatchObject({ code: "host_offline", message: "The host is offline" });
  });

  it("stops listening and releases shares when disposed", async () => {
    const desktop = createDesktop();
    const handle = await connectDesktop(desktop);
    const onState = vi.fn();
    const onEvent = vi.fn();
    handle.connection.subscribe(onState);
    handle.connection.onEvent(onEvent);
    const release = handle.connection.subscribeShares?.();

    handle.dispose();

    expect(desktop.removed.toSorted()).toEqual(["account-hub-event", "account-hub-state"]);
    expect(desktop.shareCalls()).toEqual([{ active: true }, { active: false }]);

    // A late release must not send a second "inactive".
    release?.();
    expect(desktop.shareCalls()).toEqual([{ active: true }, { active: false }]);
  });

  it("ignores main process events delivered after disposal", async () => {
    const desktop = createDesktop({ status: snapshot({ linkId: "initial" }) });
    // Keep the listeners registered so late deliveries reach the connection.
    desktop.on.mockImplementation(async (name: string, listener: Listener) => {
      desktop.late.set(name, listener);
      return () => {};
    });
    const handle = await connectDesktop(desktop);
    const onEvent = vi.fn();
    handle.connection.onEvent(onEvent);

    handle.dispose();
    desktop.late.get("account-hub-state")?.(snapshot({ linkId: "after dispose" }));
    desktop.late.get("account-hub-event")?.({ method: "agent.update" });

    expect(handle.connection.snapshot().linkId).toBe("initial");
    expect(onEvent).not.toHaveBeenCalled();
  });

  it("does not send a shares release on disposal when nobody subscribed", async () => {
    const desktop = createDesktop();
    const handle = await connectDesktop(desktop);

    handle.dispose();

    expect(desktop.shareCalls()).toEqual([]);
  });

  it("removes its listeners and rethrows when the initial status cannot be read", async () => {
    const desktop = createDesktop();
    desktop.invoke.mockRejectedValue(new Error("status unavailable"));
    mocks.desktop = desktop.host;

    await expect(connectAccountHub()).rejects.toThrow("status unavailable");

    expect(desktop.removed.toSorted()).toEqual(["account-hub-event", "account-hub-state"]);
  });
});
