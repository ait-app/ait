/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  HubAccountConnection,
  HubAccountEvent,
  HubAccountSnapshot,
  HubDirectoryItem,
} from "@ait/client/internal/hub";
import { AccountHubLifecycle } from "./account-hub-state";
import { useHubServices } from "./hub-service-store";

interface ObserveOptions {
  events: string[];
  snapshot(): Promise<void>;
  active(active: boolean): void;
  event(event: HubAccountEvent): Promise<void>;
  error(error: unknown): void;
}

interface AccountDouble {
  status: string;
  center: string;
  accountId: string | null;
  hosts: Array<{ host_id: string; server_id?: string }>;
}

interface SessionDouble {
  sessions: Record<string, { focusedAgentId?: string | null; focusedTerminalId?: string | null }>;
}

const harness = vi.hoisted(() => ({
  connect: vi.fn(),
  observe: [] as Array<{ options: unknown; removed: boolean }>,
  loadAgents: vi.fn(),
  attention: vi.fn(),
  visible: true,
  pathname: "/",
  notify: vi.fn(async () => {}),
  claim: vi.fn(() => true),
  push: vi.fn(),
  stopPush: vi.fn(),
  bindShared: vi.fn(),
  stopShared: vi.fn(),
  setShared: vi.fn(),
  stores: {} as { account?: unknown; session?: unknown },
}));

vi.mock("expo-crypto", () => ({ randomUUID: () => "uuid" }));
vi.mock("expo-router", () => ({ usePathname: () => harness.pathname }));
vi.mock("@ait/client/internal/hub", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ait/client/internal/hub")>()),
  // The subscription protocol has its own tests; here the lifecycle's handlers are driven directly.
  observeHubEvents: (_connection: unknown, options: unknown) => {
    const record = { options, removed: false };
    harness.observe.push(record);
    return () => {
      record.removed = true;
    };
  },
}));
vi.mock("./account-state", async () => {
  const { create } = await import("zustand");
  const store = create(() => ({
    status: "logged_out",
    center: "https://center.test",
    accountId: null,
    hosts: [],
  }));
  harness.stores.account = store;
  return { useAccountState: store };
});
vi.mock("@/stores/session-store", async () => {
  const { create } = await import("zustand");
  const store = create(() => ({ sessions: {} }));
  harness.stores.session = store;
  return { useSessionStore: store };
});
vi.mock("./account-hub", () => ({ connectAccountHub: harness.connect }));
vi.mock("./hub-services", () => ({
  loadHubAgentSummaries: harness.loadAgents,
  hubAttentionNotification: harness.attention,
}));
vi.mock("@/hooks/use-app-visible", () => ({ useAppVisible: () => harness.visible }));
vi.mock("@/utils/os-notifications", () => ({ sendOsNotification: harness.notify }));
vi.mock("@/utils/attention-notification-dedup", () => ({
  claimAttentionNotification: harness.claim,
}));
vi.mock("@/push-notifications", () => ({ startAccountPushNotifications: harness.push }));
vi.mock("./host-runtime", () => ({
  getHostRuntimeStore: () => ({ setSharedAccountRelayResources: harness.setShared }),
}));
vi.mock("./shared-hosts", () => ({ bindSharedHosts: harness.bindShared }));
vi.mock("./use-online-service-connection-notice", () => ({
  useOnlineServiceConnectionNotice: () => {},
}));

interface Store<T> {
  setState(partial: Partial<T>): void;
  getState(): T;
}
const account = () => harness.stores.account as Store<AccountDouble>;
const session = () => harness.stores.session as Store<SessionDouble>;

function hubSnapshot(overrides: Partial<HubAccountSnapshot> = {}): HubAccountSnapshot {
  return {
    state: "online",
    linkId: "link-1",
    centerUrl: "https://center.test",
    methods: [],
    groups: null,
    shares: null,
    ...overrides,
  } as HubAccountSnapshot;
}

function createHub(initial: HubAccountSnapshot = hubSnapshot()) {
  let current = initial;
  const listeners = new Set<() => void>();
  const stopShares = vi.fn();
  const reportPresence = vi.fn(async (_presence: unknown) => {});
  const connection = {
    snapshot: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    onEvent: () => () => {},
    subscribeShares: () => stopShares,
    reportPresence,
    call: vi.fn(),
  } as unknown as HubAccountConnection;
  const dispose = vi.fn();
  return {
    connection,
    handle: { connection, dispose },
    dispose,
    stopShares,
    reportPresence,
    listenerCount: () => listeners.size,
    publish(next: HubAccountSnapshot) {
      current = next;
      for (const listener of listeners) listener();
    },
  };
}

function agent(id: string): HubDirectoryItem {
  return { id, hostId: "host-1", data: {} } as unknown as HubDirectoryItem;
}

function observed(index = -1): ObserveOptions {
  const record = harness.observe.at(index);
  if (!record) throw new Error("the lifecycle did not subscribe to hub events");
  return record.options as ObserveOptions;
}

function hubEvent(overrides: Partial<HubAccountEvent> = {}): HubAccountEvent {
  return {
    hostId: "host-1",
    method: "agent_attention_required",
    params: { agentId: "agent-1" },
    ...overrides,
  } as HubAccountEvent;
}

/** Signs in and mounts the lifecycle against a connected hub. */
async function mountSignedIn(hub = createHub()) {
  harness.connect.mockResolvedValue(hub.handle);
  account().setState({
    status: "online",
    accountId: "account-1",
    hosts: [{ host_id: "host-1", server_id: "server-1" }],
  });
  const view = render(<AccountHubLifecycle />);
  await act(async () => {});
  return { hub, view };
}

describe("AccountHubLifecycle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    harness.observe = [];
    harness.visible = true;
    harness.pathname = "/";
    harness.claim.mockReturnValue(true);
    harness.loadAgents.mockResolvedValue([]);
    harness.attention.mockReturnValue(null);
    harness.push.mockReturnValue(harness.stopPush);
    harness.bindShared.mockReturnValue(harness.stopShared);
    account().setState({
      status: "logged_out",
      center: "https://center.test",
      accountId: null,
      hosts: [],
    });
    session().setState({ sessions: {} });
    useHubServices.setState({
      connection: null,
      snapshot: null,
      agents: [],
      eventsActive: false,
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("does not connect while signed out", async () => {
    render(<AccountHubLifecycle />);
    await act(async () => {});

    expect(harness.connect).not.toHaveBeenCalled();
    expect(useHubServices.getState().connection).toBeNull();
  });

  it("publishes the hub connection and follows its state once signed in", async () => {
    const { hub } = await mountSignedIn();

    expect(useHubServices.getState()).toMatchObject({
      connection: hub.connection,
      snapshot: { linkId: "link-1", state: "online" },
    });

    act(() => hub.publish(hubSnapshot({ state: "connecting", linkId: "link-2" })));

    expect(useHubServices.getState().snapshot).toMatchObject({
      state: "connecting",
      linkId: "link-2",
    });
  });

  it("starts the account-wide services for the signed-in account", async () => {
    const { hub } = await mountSignedIn();

    expect(harness.bindShared).toHaveBeenCalledWith(
      hub.connection,
      expect.objectContaining({ setSharedAccountRelayResources: harness.setShared }),
      { center: "https://center.test", accountId: "account-1" },
    );
    expect(harness.push).toHaveBeenCalledWith({
      connection: hub.connection,
      key: "https://center.test",
    });
    expect(observed().events).toEqual(
      expect.arrayContaining(["agent_attention_required", "terminal_attention_required"]),
    );
  });

  it("releases everything it started when the account signs out", async () => {
    const { hub } = await mountSignedIn();
    useHubServices.setState({ agents: [agent("a")], eventsActive: true });

    act(() => account().setState({ status: "logged_out" }));

    expect(harness.stopPush).toHaveBeenCalledTimes(1);
    expect(harness.stopShared).toHaveBeenCalledTimes(1);
    expect(hub.stopShares).toHaveBeenCalledTimes(1);
    expect(hub.dispose).toHaveBeenCalledTimes(1);
    expect(hub.listenerCount()).toBe(0);
    expect(harness.observe.at(-1)?.removed).toBe(true);
    expect(useHubServices.getState()).toMatchObject({
      connection: null,
      snapshot: null,
      agents: [],
      eventsActive: false,
    });
    expect(harness.setShared).toHaveBeenLastCalledWith([], null);
  });

  it("reconnects for the new account when the signed-in account changes", async () => {
    const { hub } = await mountSignedIn();
    const next = createHub(hubSnapshot({ linkId: "link-next" }));
    harness.connect.mockResolvedValue(next.handle);

    await act(async () => account().setState({ accountId: "account-2" }));

    expect(hub.dispose).toHaveBeenCalledTimes(1);
    expect(harness.connect).toHaveBeenCalledTimes(2);
    expect(useHubServices.getState().connection).toBe(next.connection);
    expect(harness.bindShared).toHaveBeenLastCalledWith(next.connection, expect.anything(), {
      center: "https://center.test",
      accountId: "account-2",
    });
  });

  it("disposes a connection that arrives after the component is gone", async () => {
    const hub = createHub();
    let deliver: (handle: unknown) => void = () => {};
    harness.connect.mockReturnValue(new Promise((resolve) => (deliver = resolve)));
    account().setState({ status: "online" });
    const view = render(<AccountHubLifecycle />);

    view.unmount();
    await act(async () => deliver(hub.handle));

    expect(hub.dispose).toHaveBeenCalledTimes(1);
    expect(useHubServices.getState().connection).toBeNull();
    expect(harness.observe).toEqual([]);
  });

  it("stays disconnected when the platform offers no hub link", async () => {
    harness.connect.mockResolvedValue(null);
    account().setState({ status: "online" });

    render(<AccountHubLifecycle />);
    await act(async () => {});

    expect(useHubServices.getState().connection).toBeNull();
    expect(harness.observe).toEqual([]);
  });

  it("warns instead of crashing when the hub cannot be reached", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    harness.connect.mockRejectedValue(new Error("offline"));
    account().setState({ status: "online" });

    render(<AccountHubLifecycle />);
    await act(async () => {});

    expect(warn).toHaveBeenCalledWith("[Hub] Account event connection unavailable");
    expect(useHubServices.getState().connection).toBeNull();
  });

  describe("agent summaries", () => {
    it("loads them when the event subscription asks for a snapshot", async () => {
      await mountSignedIn();
      harness.loadAgents.mockResolvedValue([agent("a"), agent("b")]);

      await act(() => observed().snapshot());

      expect(useHubServices.getState().agents.map((item) => item.id)).toEqual(["a", "b"]);
    });

    it("drops a result loaded for a link that was replaced meanwhile", async () => {
      const { hub } = await mountSignedIn();
      harness.loadAgents.mockImplementation(async () => {
        hub.publish(hubSnapshot({ linkId: "link-2" }));
        return [agent("stale")];
      });

      await act(() => observed().snapshot());

      expect(useHubServices.getState().agents).toEqual([]);
    });

    it("runs one more load when a refresh is requested during a load", async () => {
      await mountSignedIn();
      let finishFirst: (items: HubDirectoryItem[]) => void = () => {};
      harness.loadAgents
        .mockReturnValueOnce(new Promise((resolve) => (finishFirst = resolve)))
        .mockResolvedValueOnce([agent("fresh")]);

      const first = observed().snapshot();
      const second = observed().snapshot();
      const third = observed().snapshot();
      await act(async () => {
        finishFirst([agent("first")]);
        await Promise.all([first, second, third]);
      });

      expect(harness.loadAgents).toHaveBeenCalledTimes(2);
      expect(useHubServices.getState().agents.map((item) => item.id)).toEqual(["fresh"]);
    });

    it("refreshes once, shortly after a burst of directory events", async () => {
      vi.useFakeTimers();
      await mountSignedIn();
      harness.loadAgents.mockResolvedValue([agent("updated")]);

      await observed().event(hubEvent({ method: "agent.update" }));
      await observed().event(hubEvent({ method: "server.status" }));
      await observed().event(hubEvent({ method: "creation.update" }));
      expect(harness.loadAgents).not.toHaveBeenCalled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(750);
      });

      expect(harness.loadAgents).toHaveBeenCalledTimes(1);
      expect(useHubServices.getState().agents.map((item) => item.id)).toEqual(["updated"]);
    });

    it("does not refresh for attention events or after sign-out", async () => {
      vi.useFakeTimers();
      await mountSignedIn();
      const options = observed();

      await options.event(hubEvent({ method: "agent_attention_required" }));
      await options.event(hubEvent({ method: "agent.update" }));
      act(() => account().setState({ status: "logged_out" }));
      await options.event(hubEvent({ method: "agent.update" }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000);
      });
      await options.snapshot();

      expect(harness.loadAgents).not.toHaveBeenCalled();
    });
  });

  describe("event subscription state", () => {
    it("tracks whether live events are flowing", async () => {
      await mountSignedIn();

      act(() => observed().active(true));
      expect(useHubServices.getState().eventsActive).toBe(true);

      act(() => observed().active(false));
      expect(useHubServices.getState().eventsActive).toBe(false);
    });

    it("warns when the subscription fails, and stays quiet once signed out", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      await mountSignedIn();
      const options = observed();

      options.error(new Error("subscription lost"));
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith("[Hub] Account event subscription unavailable; retrying");

      act(() => account().setState({ status: "logged_out" }));
      options.error(new Error("subscription lost"));
      options.active(true);

      expect(warn).toHaveBeenCalledTimes(1);
      expect(useHubServices.getState().eventsActive).toBe(false);
    });
  });

  describe("attention notifications", () => {
    const notification = { key: "agent-1:attention", title: "Agent finished", agentId: "agent-1" };

    it("notifies about an agent that needs attention on a known host", async () => {
      await mountSignedIn();
      useHubServices.setState({ agents: [agent("agent-1")] });
      harness.attention.mockReturnValue(notification);
      const event = hubEvent();

      await observed().event(event);

      expect(harness.attention).toHaveBeenCalledWith(event, "server-1", [agent("agent-1")]);
      expect(harness.claim).toHaveBeenCalledWith("agent-1:attention", undefined);
      expect(harness.notify).toHaveBeenCalledWith(notification);
    });

    it("uses a short dedup window for terminal attention", async () => {
      await mountSignedIn();
      const terminal = { key: "terminal-1:bell", title: "Terminal", terminalId: "terminal-1" };
      harness.attention.mockReturnValue(terminal);

      await observed().event(hubEvent({ method: "terminal_attention_required" }));

      expect(harness.claim).toHaveBeenCalledWith("terminal-1:bell", 5000);
      expect(harness.notify).toHaveBeenCalledWith(terminal);
    });

    it("does not notify for hosts this account does not know", async () => {
      await mountSignedIn();
      harness.attention.mockReturnValue(notification);

      await observed().event(hubEvent({ hostId: "unknown-host" }));

      expect(harness.attention).not.toHaveBeenCalled();
      expect(harness.notify).not.toHaveBeenCalled();
    });

    it("does not notify when the event is suppressed or was already delivered", async () => {
      await mountSignedIn();
      harness.attention.mockReturnValue(notification);

      await observed().event(hubEvent({ notificationSuppressed: true }));
      expect(harness.claim).not.toHaveBeenCalled();

      harness.claim.mockReturnValue(false);
      await observed().event(hubEvent());

      expect(harness.notify).not.toHaveBeenCalled();
    });

    it("does not notify about the agent the user is looking at", async () => {
      harness.pathname = "/h/server-1/workspace/w1";
      session().setState({ sessions: { "server-1": { focusedAgentId: "agent-1" } } });
      await mountSignedIn();
      harness.attention.mockReturnValue(notification);

      await observed().event(hubEvent());

      expect(harness.notify).not.toHaveBeenCalled();
    });

    it("does not notify about the terminal the user is looking at", async () => {
      harness.pathname = "/h/server-1";
      session().setState({ sessions: { "server-1": { focusedTerminalId: "terminal-1" } } });
      await mountSignedIn();
      harness.attention.mockReturnValue({ key: "t", title: "Terminal", terminalId: "terminal-1" });

      await observed().event(hubEvent({ method: "terminal_attention_required" }));

      expect(harness.notify).not.toHaveBeenCalled();
    });

    it("still notifies when the app is hidden or another agent is focused", async () => {
      harness.pathname = "/h/server-1";
      harness.visible = false;
      session().setState({ sessions: { "server-1": { focusedAgentId: "agent-1" } } });
      const { view } = await mountSignedIn();
      harness.attention.mockReturnValue(notification);

      await observed().event(hubEvent());
      expect(harness.notify).toHaveBeenCalledTimes(1);

      harness.visible = true;
      act(() => session().setState({ sessions: { "server-1": { focusedAgentId: "agent-2" } } }));
      view.rerender(<AccountHubLifecycle />);
      await observed().event(hubEvent());
      expect(harness.notify).toHaveBeenCalledTimes(2);
    });
  });

  describe("presence", () => {
    it("reports where the user is while the hub is online", async () => {
      harness.pathname = "/h/server-1";
      session().setState({
        sessions: { "server-1": { focusedAgentId: "agent-1", focusedTerminalId: null } },
      });
      const { hub } = await mountSignedIn();

      // Events are not flowing yet, so the app does not count as watching.
      expect(hub.reportPresence).toHaveBeenLastCalledWith({
        appVisible: false,
        deviceType: "web",
        focusedHostId: "host-1",
        focusedAgentId: "agent-1",
        focusedTerminalId: null,
      });

      act(() => observed().active(true));

      expect(hub.reportPresence).toHaveBeenLastCalledWith(
        expect.objectContaining({ appVisible: true, focusedHostId: "host-1" }),
      );
    });

    it("omits focus when the current screen is not a known host", async () => {
      harness.pathname = "/settings";
      const { hub } = await mountSignedIn();

      expect(hub.reportPresence).toHaveBeenLastCalledWith({
        appVisible: false,
        deviceType: "web",
      });
    });

    it("repeats the report so the desktop does not treat the window as hidden", async () => {
      vi.useFakeTimers();
      const { hub } = await mountSignedIn();
      const initial = hub.reportPresence.mock.calls.length;

      act(() => {
        vi.advanceTimersByTime(30_000);
      });
      expect(hub.reportPresence).toHaveBeenCalledTimes(initial + 2);

      act(() => account().setState({ status: "logged_out" }));
      act(() => {
        vi.advanceTimersByTime(60_000);
      });
      expect(hub.reportPresence).toHaveBeenCalledTimes(initial + 2);
    });

    it("does not report while the hub link is offline", async () => {
      const hub = createHub(hubSnapshot({ state: "connecting" }));
      await mountSignedIn(hub);

      expect(hub.reportPresence).not.toHaveBeenCalled();

      act(() => hub.publish(hubSnapshot({ state: "online" })));
      expect(hub.reportPresence).toHaveBeenCalledTimes(1);
    });

    it("tolerates a presence report the hub rejects", async () => {
      const hub = createHub();
      hub.reportPresence.mockRejectedValue(new Error("link closed"));

      await mountSignedIn(hub);
      await act(async () => {});

      expect(hub.reportPresence).toHaveBeenCalled();
      expect(useHubServices.getState().connection).toBe(hub.connection);
    });
  });
});
