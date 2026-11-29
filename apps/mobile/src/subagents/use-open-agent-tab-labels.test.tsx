/** @vitest-environment jsdom */
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { getOpenAgentTabLabel } from "@ait/protocol/agent-labels";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceTab } from "@/workspace-tabs/model";
import { useOpenAgentTabLabels } from "./use-open-agent-tab-labels";

const fixture = vi.hoisted(() => ({
  session: null as { agents: Map<string, unknown>; agentDetails: Map<string, unknown> } | null,
  getOrCreateClientId: vi.fn(),
}));

vi.mock("@/stores/session-store", () => ({
  useSessionStore: (select: (state: unknown) => unknown) =>
    select({ sessions: fixture.session ? { host: fixture.session } : {} }),
}));
vi.mock("@/utils/client-id", () => ({ getOrCreateClientId: fixture.getOrCreateClientId }));

const LABEL = getOpenAgentTabLabel("client-1");
const RETRY_DELAY_MS = 2_000;

function agentTab(agentId: string): WorkspaceTab {
  return { tabId: `tab-${agentId}`, target: { kind: "agent", agentId } } as WorkspaceTab;
}

function subagent(id: string, labels: Record<string, string> = {}) {
  return [id, { id, parentAgentId: "parent", labels }] as const;
}

let updateAgent: ReturnType<typeof vi.fn<(agentId: string, update: unknown) => Promise<void>>>;
let client: DaemonClient;

function mount(overrides: Partial<Parameters<typeof useOpenAgentTabLabels>[0]> = {}) {
  const initialProps = {
    client: client as DaemonClient | null,
    serverId: "host",
    tabs: [agentTab("child")],
    enabled: true,
    ...overrides,
  };
  return renderHook((props: typeof initialProps) => useOpenAgentTabLabels(props), { initialProps });
}

/** Lets the client-id lookup and the label updates it leads to finish. */
async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0); // virtual time
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  updateAgent = vi.fn<(agentId: string, update: unknown) => Promise<void>>();
  updateAgent.mockResolvedValue(undefined);
  client = { updateAgent } as unknown as DaemonClient;
  fixture.getOrCreateClientId.mockResolvedValue("client-1");
  fixture.session = { agents: new Map([subagent("child")]), agentDetails: new Map() };
});

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

describe("useOpenAgentTabLabels", () => {
  it("labels a subagent that is open in a tab as open on this client", async () => {
    mount();
    await settle();

    expect(updateAgent.mock.calls).toEqual([["child", { labels: { [LABEL]: "true" } }]]);
  });

  it("labels each open subagent once, reading agents known only by their details", async () => {
    fixture.session = {
      agents: new Map([subagent("child")]),
      agentDetails: new Map([subagent("detail-only")]),
    };
    mount({ tabs: [agentTab("child"), agentTab("child"), agentTab("detail-only")] });
    await settle();

    expect(updateAgent.mock.calls.map(([agentId]) => agentId)).toEqual(["child", "detail-only"]);
  });

  it("leaves alone top-level agents, already labelled subagents and non-agent tabs", async () => {
    fixture.session = {
      agents: new Map<string, unknown>([
        ["root", { id: "root", parentAgentId: null, labels: {} }],
        subagent("labelled", { [LABEL]: "true" }),
      ]),
      agentDetails: new Map(),
    };
    mount({
      tabs: [
        agentTab("root"),
        agentTab("labelled"),
        agentTab("unknown"),
        { tabId: "file", target: { kind: "file", path: "/repo/a.ts" } } as WorkspaceTab,
      ],
    });
    await settle();

    expect(updateAgent).not.toHaveBeenCalled();
  });

  it("does nothing while disabled, without a client or with no agent tabs open", async () => {
    mount({ enabled: false });
    mount({ client: null });
    mount({ tabs: [{ tabId: "file", target: { kind: "file", path: "/a" } } as WorkspaceTab] });
    await settle();

    expect(fixture.getOrCreateClientId).not.toHaveBeenCalled();
    expect(updateAgent).not.toHaveBeenCalled();
  });

  it("starts labelling once it is enabled", async () => {
    const view = mount({ enabled: false });
    await settle();
    expect(updateAgent).not.toHaveBeenCalled();

    view.rerender({ client, serverId: "host", tabs: [agentTab("child")], enabled: true });
    await settle();

    expect(updateAgent).toHaveBeenCalledTimes(1);
  });

  it("retries a failed label after a pause", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    updateAgent.mockRejectedValueOnce(new Error("offline"));
    mount();
    await settle();
    expect(updateAgent).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      "[OpenAgentTabLabels] Failed to mark open subagent tab",
      expect.objectContaining({ agentId: "child" }),
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS - 1); // virtual time
    });
    expect(updateAgent).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1); // virtual time
    });
    expect(updateAgent).toHaveBeenCalledTimes(2);
  });

  it("drops a pending retry when it unmounts", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    updateAgent.mockRejectedValue(new Error("offline"));
    const view = mount();
    await settle();

    view.unmount();
    await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS * 2); // virtual time

    expect(updateAgent).toHaveBeenCalledTimes(1);
  });

  it("gives up for now when the client id cannot be resolved", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    fixture.getOrCreateClientId.mockRejectedValue(new Error("storage unavailable"));
    mount();
    await settle();

    expect(updateAgent).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      "[OpenAgentTabLabels] Failed to resolve client ID",
      expect.objectContaining({ error: expect.any(Error) }),
    );
  });
});
