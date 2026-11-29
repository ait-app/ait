/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import type { PanelDescriptor } from "@/panels/panel-registry";
import { useSessionStore, type Agent } from "@/stores/session-store";
import {
  providerSubagentKey,
  useProviderSubagentStore,
  type ProviderSubagentTimelineState,
} from "@/subagents/provider-store";

const SERVER = "host-a";
const PARENT = "agent-parent";
const CHILD = "task/1";
const KEY = providerSubagentKey(SERVER, PARENT, CHILD);

type Descriptor = NonNullable<
  ReturnType<ReturnType<typeof useProviderSubagentStore.getState>["descriptors"]["get"]>
>;

interface StreamProps {
  agentId: string;
  serverId: string;
  context: {
    id: string;
    provider?: string;
    status: string;
    cwd: string;
    workspaceId?: string;
  };
  streamItems: unknown[];
  streamHead: unknown[];
  turnPresentation: { isActive: boolean };
  readOnly: boolean;
  isAuthoritativeHistoryReady: boolean;
  onOpenWorkspaceFile: unknown;
  historyPagination: {
    hasOlder: boolean;
    isLoadingOlder: boolean;
    progressKey: string | null;
    onLoadOlder: () => boolean;
  };
  bottomOverlayTailClearance: number;
  bottomOverlayControlClearance: number;
}

interface TrackProps {
  opensInSheet: boolean;
  serverId: string;
  rows: unknown[];
  onOpenProviderSubagent: (parentAgentId: string, subagentId: string) => void;
}

const h = vi.hoisted(() => ({
  compact: false,
  childRows: [] as unknown[],
  childRowsInput: null as unknown,
  opensInSheetKey: null as unknown,
  stream: null as unknown,
  track: null as unknown,
  pane: null as unknown,
  refresh: null as unknown as (...args: unknown[]) => Promise<void>,
  observe: null as unknown as (input: unknown) => () => void,
  acceptSnapshot: null as unknown as (...args: unknown[]) => Promise<void>,
}));

vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/subagents/unified", () => ({
  acceptSubagentSnapshot: (...args: unknown[]) => h.acceptSnapshot(...args),
}));
vi.mock("@/subagents", () => ({
  useSubagentOpensInSheet: (workspaceKey: unknown) => {
    h.opensInSheetKey = workspaceKey;
    return true;
  },
}));
vi.mock("@/agent-stream/view", () => ({
  AgentStreamView: (props: unknown) => {
    h.stream = props;
    return <div data-testid="agent-stream" />;
  },
}));
vi.mock("@/components/provider-icons", () => ({
  getProviderIcon: (provider: string) => {
    const Icon = () => null;
    Icon.displayName = `icon:${provider}`;
    return Icon;
  },
}));
vi.mock("@/composer/pill-styles", () => ({
  resolveComposerTrackTailClearance: (compact: boolean) => (compact ? 31 : 41),
  resolveComposerTrackControlClearance: (compact: boolean) => (compact ? 32 : 42),
}));
vi.mock("@/composer/tracks", () => ({
  ComposerTrackBar: (props: { children: ReactNode }) => (
    <div data-testid="track-bar">{props.children}</div>
  ),
}));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => h.compact,
}));
vi.mock("@/panels/pane-context", () => ({ usePaneContext: () => h.pane }));
vi.mock("@/panels/pane-subtitle", () => ({
  PaneSubtitle: (props: { text: string; testID: string }) => (
    <div data-testid={props.testID}>{props.text}</div>
  ),
}));
vi.mock("@/subagents/select", () => ({
  useSubagentsForParent: (input: unknown) => {
    h.childRowsInput = input;
    return h.childRows;
  },
}));
vi.mock("@/subagents/track", () => ({
  SubagentsTrack: (props: unknown) => {
    h.track = props;
    return <div data-testid="subagents-track" />;
  },
}));
vi.mock("@/subagents/provider-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/subagents/provider-store")>()),
  refreshProviderSubagents: (...args: unknown[]) => h.refresh(...args),
  observeProviderSubagentTimeline: (input: unknown) => h.observe(input),
}));

const { providerSubagentPanelRegistration } = await import("./provider-subagent-panel");
const ProviderSubagentPanel = providerSubagentPanelRegistration.component;

interface FakeClient {
  isConnected: boolean;
  statusListener: ((event: { status: string }) => void) | null;
  unsubscribeStatus: ReturnType<typeof vi.fn>;
  subscribeConnectionStatus: ReturnType<typeof vi.fn>;
  listSubagents: ReturnType<typeof vi.fn>;
  fetchProviderSubagentTimeline: ReturnType<typeof vi.fn>;
}

let client: FakeClient;
let originalReplaceTimeline: ReturnType<
  typeof useProviderSubagentStore.getState
>["replaceTimeline"];
let replaceTimeline: ReturnType<typeof vi.fn>;

function createClient(): FakeClient {
  const fake: FakeClient = {
    isConnected: true,
    statusListener: null,
    unsubscribeStatus: vi.fn(),
    subscribeConnectionStatus: vi.fn((listener: (event: { status: string }) => void) => {
      fake.statusListener = listener;
      return fake.unsubscribeStatus;
    }),
    listSubagents: vi.fn(async () => ({ agents: [{ id: "agent-child" }] })),
    fetchProviderSubagentTimeline: vi.fn(async () => ({ page: "older" })),
  };
  return fake;
}

function connect(features: Record<string, boolean> | null): void {
  client = createClient();
  useSessionStore.getState().initializeSession(SERVER, client as unknown as DaemonClient);
  patchSession({ serverInfo: features ? { features } : null });
}

function patchSession(patch: Record<string, unknown>): void {
  act(() => {
    useSessionStore.setState((previous) => ({
      sessions: {
        ...previous.sessions,
        [SERVER]: { ...previous.sessions[SERVER]!, ...patch },
      },
    }));
  });
}

function parentAgent(overrides: Record<string, unknown> = {}): Agent {
  return {
    id: PARENT,
    serverId: SERVER,
    provider: "claude",
    cwd: "/repo",
    workspaceId: "workspace-a",
    projectPlacement: { projectKey: "project-1" },
    ...overrides,
  } as unknown as Agent;
}

function descriptor(overrides: Record<string, unknown> = {}): Descriptor {
  return {
    parentAgentId: PARENT,
    id: CHILD,
    provider: "codex",
    title: "explorer",
    description: "Map the build graph",
    status: "running",
    ...overrides,
  } as unknown as Descriptor;
}

function setDescriptor(value: Descriptor | null): void {
  act(() => {
    useProviderSubagentStore.setState({
      descriptors: value ? new Map([[KEY, value]]) : new Map(),
    });
  });
}

function setTimeline(overrides: Partial<ProviderSubagentTimelineState>): void {
  act(() => {
    useProviderSubagentStore.setState({
      timelines: new Map([
        [
          KEY,
          {
            tail: [],
            head: [],
            epoch: "epoch-1",
            lastSeq: 9,
            hasOlder: true,
            cursor: { epoch: "epoch-1", startSeq: 5, endSeq: 9 },
            needsRefresh: false,
            ...overrides,
          } as ProviderSubagentTimelineState,
        ],
      ]),
    });
  });
}

function stream(): StreamProps {
  return h.stream as StreamProps;
}

function paneContext(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    serverId: SERVER,
    workspaceId: "workspace-a",
    target: { kind: "provider_subagent", parentAgentId: PARENT, subagentId: CHILD },
    openFileInWorkspace: vi.fn(),
    openTab: vi.fn(),
    retargetCurrentTab: vi.fn(),
    ...overrides,
  };
}

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  h.compact = false;
  h.childRows = [];
  h.childRowsInput = null;
  h.opensInSheetKey = null;
  h.stream = null;
  h.track = null;
  h.pane = paneContext();
  h.refresh = vi.fn(async () => undefined);
  h.observe = vi.fn(() => vi.fn());
  h.acceptSnapshot = vi.fn(async () => undefined);
  originalReplaceTimeline = useProviderSubagentStore.getState().replaceTimeline;
  replaceTimeline = vi.fn();
  useProviderSubagentStore.setState({
    replaceTimeline: replaceTimeline as unknown as typeof originalReplaceTimeline,
  });
});

afterEach(() => {
  cleanup();
  useSessionStore.getState().clearSession(SERVER);
  useProviderSubagentStore.setState({
    descriptors: new Map(),
    timelines: new Map(),
    replaceTimeline: originalReplaceTimeline,
  });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("provider subagent tab descriptor", () => {
  function describeTab(): PanelDescriptor {
    let result: PanelDescriptor | null = null;
    function Probe() {
      result = providerSubagentPanelRegistration.useDescriptor(
        { kind: "provider_subagent", parentAgentId: PARENT, subagentId: CHILD },
        { serverId: SERVER, workspaceId: "workspace-a", tabId: "tab-1" },
      );
      return null;
    }
    render(<Probe />);
    return result!;
  }

  function iconName(value: PanelDescriptor): string | undefined {
    return (value.icon as { displayName?: string }).displayName;
  }

  it("is a loading subagent tab that borrows the parent's provider until the child is known", () => {
    connect({});
    patchSession({ agents: new Map([[PARENT, parentAgent()]]) });

    const result = describeTab();

    expect(result).toMatchObject({
      label: "panels.providerSubagent.label",
      tooltip: "panels.providerSubagent.label",
      subtitle: "Claude subagent",
      titleState: "loading",
      statusBucket: null,
    });
    expect(iconName(result)).toBe("icon:claude");
  });

  it("falls back to a generic agent when neither child nor parent is known", () => {
    expect(iconName(describeTab())).toBe("icon:agent");
  });

  it("names the tab after the task and keeps the subagent type beside the provider", () => {
    setDescriptor(descriptor());

    const result = describeTab();

    expect(result).toMatchObject({
      label: "Map the build graph",
      tooltip: "Map the build graph",
      subtitle: "explorer · Codex subagent",
      titleState: "ready",
      statusBucket: "running",
    });
    expect(iconName(result)).toBe("icon:codex");
  });

  it("uses the subagent type as the name when the task has no description", () => {
    setDescriptor(descriptor({ description: "  ", status: "failed" }));

    expect(describeTab()).toMatchObject({
      label: "explorer",
      subtitle: "Codex subagent",
      statusBucket: "failed",
    });
  });

  it("reads as done once the child has finished", () => {
    setDescriptor(descriptor({ status: "completed" }));

    expect(describeTab().statusBucket).toBe("done");
  });
});

describe("ProviderSubagentPanel on a host with projected child timelines", () => {
  beforeEach(() => {
    connect({ projectedSubagentTimeline: true });
    patchSession({ agents: new Map([[PARENT, parentAgent()]]) });
  });

  it("refreshes the parent's children and observes this child's timeline", () => {
    const stopObserving = vi.fn();
    h.observe = vi.fn(() => stopObserving);
    const view = render(<ProviderSubagentPanel />);

    expect(h.refresh).toHaveBeenCalledWith(client, SERVER, PARENT);
    expect(h.observe).toHaveBeenCalledWith(
      expect.objectContaining({
        client,
        serverId: SERVER,
        parentAgentId: PARENT,
        subagentId: CHILD,
        limit: expect.any(Number),
      }),
    );

    view.unmount();
    expect(stopObserving).toHaveBeenCalledTimes(1);
  });

  it("logs a timeline refresh failure with the child it belongs to", () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    render(<ProviderSubagentPanel />);
    const failure = new Error("history unavailable");

    const observed = (h.observe as ReturnType<typeof vi.fn>).mock.calls[0]![0] as {
      reportError: (error: unknown) => void;
    };
    observed.reportError(failure);

    expect(logged).toHaveBeenCalledWith(
      expect.stringContaining("ProviderSubagentTimeline"),
      expect.objectContaining({ error: failure, parentAgentId: PARENT, subagentId: CHILD }),
    );
  });

  it("still shows the panel when the child list cannot be refreshed", async () => {
    h.refresh = vi.fn(async () => {
      throw new Error("offline");
    });
    render(<ProviderSubagentPanel />);
    await settle();

    expect(screen.getByTestId("provider-subagent-panel")).toBeTruthy();
  });

  it("shows a read-only stream that initializes from the parent until the child is known", () => {
    render(<ProviderSubagentPanel />);

    expect(stream()).toMatchObject({
      agentId: "provider:agent-parent:task%2F1",
      serverId: SERVER,
      readOnly: true,
      isAuthoritativeHistoryReady: true,
      streamItems: [],
      streamHead: [],
      turnPresentation: { isActive: false },
      bottomOverlayTailClearance: 0,
      bottomOverlayControlClearance: 0,
    });
    expect(stream().context).toMatchObject({
      id: "provider:agent-parent:task%2F1",
      provider: "claude",
      status: "initializing",
      cwd: "/repo",
      workspaceId: "workspace-a",
    });
    expect(stream().historyPagination).toMatchObject({
      hasOlder: false,
      isLoadingOlder: false,
      progressKey: null,
    });
    expect(stream().onOpenWorkspaceFile).toBe(
      (h.pane as { openFileInWorkspace: unknown }).openFileInWorkspace,
    );
    expect(screen.queryByTestId("provider-subagent-pane-subtitle")).toBeNull();
    expect(screen.queryByTestId("subagents-track")).toBeNull();
  });

  it("streams the child's own timeline, status and working directory once known", () => {
    const tail = [{ kind: "assistant_message", id: "item-2" }];
    const head = [{ kind: "assistant_message", id: "item-3" }];
    setDescriptor(descriptor({ cwd: "/repo/packages/app", subtitle: " Reading files " }));
    setTimeline({ tail, head } as unknown as Partial<ProviderSubagentTimelineState>);
    render(<ProviderSubagentPanel />);

    expect(stream().streamItems).toBe(tail);
    expect(stream().streamHead).toBe(head);
    expect(stream().context).toMatchObject({
      provider: "codex",
      status: "running",
      cwd: "/repo/packages/app",
    });
    expect(stream().turnPresentation.isActive).toBe(true);
    expect(stream().historyPagination).toMatchObject({ hasOlder: true, progressKey: "epoch-1:5" });
    expect(screen.getByTestId("provider-subagent-pane-subtitle").textContent).toBe("Reading files");
  });

  it("reads a parent known only from a detail fetch", () => {
    patchSession({
      agents: new Map(),
      agentDetails: new Map([[PARENT, parentAgent({ cwd: "/detail" })]]),
    });
    render(<ProviderSubagentPanel />);

    expect(stream().context.cwd).toBe("/detail");
  });

  it("loads the page before the oldest loaded item, once at a time", async () => {
    let finish: (payload: unknown) => void = () => {};
    client.fetchProviderSubagentTimeline.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    setTimeline({});
    render(<ProviderSubagentPanel />);

    let started = false;
    act(() => {
      started = stream().historyPagination.onLoadOlder();
    });

    expect(started).toBe(true);
    expect(client.fetchProviderSubagentTimeline).toHaveBeenCalledWith(PARENT, CHILD, {
      direction: "before",
      cursor: { epoch: "epoch-1", seq: 5 },
      limit: expect.any(Number),
    });
    expect(stream().historyPagination.isLoadingOlder).toBe(true);
    expect(stream().historyPagination.onLoadOlder()).toBe(false);

    const page = { page: "older" };
    finish(page);
    await settle();

    expect(replaceTimeline).toHaveBeenCalledWith(SERVER, page);
    expect(stream().historyPagination.isLoadingOlder).toBe(false);
  });

  it("stops loading and keeps the timeline when the older page fails", async () => {
    client.fetchProviderSubagentTimeline.mockRejectedValue(new Error("offline"));
    setTimeline({});
    render(<ProviderSubagentPanel />);

    act(() => {
      stream().historyPagination.onLoadOlder();
    });
    await settle();

    expect(replaceTimeline).not.toHaveBeenCalled();
    expect(stream().historyPagination.isLoadingOlder).toBe(false);
  });

  it.each([
    ["there is nothing older", { hasOlder: false }],
    ["the timeline has no epoch yet", { epoch: null }],
    ["the timeline has no cursor yet", { cursor: undefined }],
  ])("does not ask for an older page when %s", (_name, timeline) => {
    setTimeline(timeline as Partial<ProviderSubagentTimelineState>);
    render(<ProviderSubagentPanel />);

    expect(stream().historyPagination.onLoadOlder()).toBe(false);
    expect(client.fetchProviderSubagentTimeline).not.toHaveBeenCalled();
  });

  it("lists the child's own subagents and opens one in a tab", () => {
    h.compact = true;
    h.childRows = [{ id: "grandchild" }];
    const openTab = vi.fn();
    h.pane = paneContext({ openTab });
    render(<ProviderSubagentPanel />);

    expect(h.childRowsInput).toEqual({
      serverId: SERVER,
      parentAgentId: PARENT,
      providerParentSubagentId: CHILD,
    });
    expect(screen.getByTestId("subagents-track")).toBeTruthy();
    const track = h.track as TrackProps;
    expect(track).toMatchObject({ opensInSheet: true, serverId: SERVER, rows: h.childRows });
    expect(h.opensInSheetKey).toBe(`${SERVER}:workspace-a`);
    expect(stream().bottomOverlayTailClearance).toBe(31);
    expect(stream().bottomOverlayControlClearance).toBe(32);

    track.onOpenProviderSubagent(PARENT, "task/2");

    expect(openTab).toHaveBeenCalledWith({
      kind: "provider_subagent",
      parentAgentId: PARENT,
      subagentId: "task/2",
    });
  });
});

describe("ProviderSubagentPanel on other hosts", () => {
  it("says child timelines are unavailable on a host that cannot project them", () => {
    connect({});
    render(<ProviderSubagentPanel />);

    expect(screen.getByTestId("provider-subagent-panel-unsupported").textContent).toBe(
      "message.actions.forkUnavailable",
    );
    expect(h.refresh).not.toHaveBeenCalled();
    expect(h.observe).not.toHaveBeenCalled();
    expect(screen.queryByTestId("agent-stream")).toBeNull();
  });

  it("waits with an empty stream until the host has described itself", () => {
    connect(null);
    render(<ProviderSubagentPanel />);

    expect(screen.getByTestId("provider-subagent-panel")).toBeTruthy();
    expect(h.observe).not.toHaveBeenCalled();
    expect(stream().historyPagination.onLoadOlder()).toBe(false);
    expect(stream().context).toMatchObject({ status: "initializing", cwd: "" });
  });

  it("rejects a tab that is not a provider subagent", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    connect({ projectedSubagentTimeline: true });
    h.pane = paneContext({ target: { kind: "agent", agentId: PARENT } });

    expect(() => render(<ProviderSubagentPanel />)).toThrow(/requires provider target/);
  });
});

describe("ProviderSubagentPanel on a host with unified subagents", () => {
  beforeEach(() => {
    connect({ unifiedSubagentAgents: true });
  });

  it("turns the tab into the child's agent tab once the host is connected", async () => {
    const retargetCurrentTab = vi.fn();
    h.pane = paneContext({ retargetCurrentTab });
    const view = render(<ProviderSubagentPanel />);

    expect(view.container.textContent).toBe("common.states.loading");
    expect(client.listSubagents).not.toHaveBeenCalled();

    act(() => client.statusListener!({ status: "connected" }));
    await settle();

    expect(client.listSubagents).toHaveBeenCalledWith(PARENT, { subagentId: CHILD });
    expect(h.acceptSnapshot).toHaveBeenCalledWith(SERVER, { id: "agent-child" }, client);
    expect(retargetCurrentTab).toHaveBeenCalledWith({ kind: "agent", agentId: "agent-child" });
  });

  it("waits while the host is not connected", async () => {
    render(<ProviderSubagentPanel />);

    act(() => client.statusListener!({ status: "connecting" }));
    await settle();

    expect(client.listSubagents).not.toHaveBeenCalled();
  });

  it("explains when the host no longer has the child", async () => {
    client.listSubagents.mockResolvedValue({ agents: [] });
    const retargetCurrentTab = vi.fn();
    h.pane = paneContext({ retargetCurrentTab });
    const view = render(<ProviderSubagentPanel />);

    act(() => client.statusListener!({ status: "connected" }));
    await settle();

    expect(view.container.textContent).toBe("subagents.observationUnavailable");
    expect(retargetCurrentTab).not.toHaveBeenCalled();
  });

  it("shows a lookup failure and clears it on the next connection", async () => {
    client.listSubagents.mockRejectedValueOnce(new Error("request timed out"));
    const view = render(<ProviderSubagentPanel />);

    act(() => client.statusListener!({ status: "connected" }));
    await settle();
    expect(view.container.textContent).toBe("request timed out");

    client.listSubagents.mockReturnValue(new Promise(() => {}));
    act(() => client.statusListener!({ status: "connected" }));

    expect(view.container.textContent).toBe("common.states.loading");
  });

  it("drops an answer that a newer connection status has superseded", async () => {
    let answer: (payload: unknown) => void = () => {};
    client.listSubagents.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const retargetCurrentTab = vi.fn();
    h.pane = paneContext({ retargetCurrentTab });
    render(<ProviderSubagentPanel />);

    act(() => client.statusListener!({ status: "connected" }));
    act(() => client.statusListener!({ status: "disconnected" }));
    answer({ agents: [{ id: "agent-child" }] });
    await settle();

    expect(h.acceptSnapshot).not.toHaveBeenCalled();
    expect(retargetCurrentTab).not.toHaveBeenCalled();
  });

  it("does not retarget when the connection dropped while the child was being stored", async () => {
    h.acceptSnapshot = vi.fn(async () => {
      client.isConnected = false;
    });
    const retargetCurrentTab = vi.fn();
    h.pane = paneContext({ retargetCurrentTab });
    render(<ProviderSubagentPanel />);

    act(() => client.statusListener!({ status: "connected" }));
    await settle();

    expect(h.acceptSnapshot).toHaveBeenCalledTimes(1);
    expect(retargetCurrentTab).not.toHaveBeenCalled();
  });

  it("stops listening for the connection when the tab closes", async () => {
    client.listSubagents.mockRejectedValue(new Error("request timed out"));
    const view = render(<ProviderSubagentPanel />);
    act(() => client.statusListener!({ status: "connected" }));

    view.unmount();
    await settle();

    expect(client.unsubscribeStatus).toHaveBeenCalledTimes(1);
  });

  it("shows only the loading state while there is no client to ask", () => {
    useSessionStore.getState().clearSession(SERVER);
    useSessionStore.getState().initializeSession(SERVER, null as unknown as DaemonClient);
    patchSession({ serverInfo: { features: { unifiedSubagentAgents: true } } });
    const view = render(<ProviderSubagentPanel />);

    expect(view.container.textContent).toBe("common.states.loading");
    expect(client.subscribeConnectionStatus).not.toHaveBeenCalled();
  });
});
