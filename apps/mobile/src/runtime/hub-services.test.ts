import { describe, expect, it, vi } from "vitest";
import type {
  HubAccountConnection,
  HubAccountEvent,
  HubDirectoryItem,
} from "@ait/client/internal/hub";
import { hubAttentionNotification, loadHubAgentSummaries } from "./hub-services";

const item = (hostId: string): HubDirectoryItem => ({
  hostId,
  id: "same-id",
  data: { title: "Agent", workspaceId: "workspace", requiresAttention: true },
  revision: 1,
  updatedAt: "now",
  online: false,
  stale: true,
});
const attention: HubAccountEvent = {
  subscriptionId: "sub",
  cursor: 10,
  hostId: "host-b",
  eventId: "event",
  method: "agent_attention_required",
  params: { agentId: "same-id", reason: "finished", timestamp: "2026-10-22T00:00:00Z" },
};
describe("internal Hub notification metadata", () => {
  it("loads all pages and preserves Host-scoped identities and offline summaries", async () => {
    const call = vi.fn(async (method: string, params: { after: unknown }) => {
      if (method !== "agent.list.request") return { items: [], nextCursor: null };
      return params.after
        ? { items: [item("host-b")], nextCursor: null }
        : { items: [item("host-a")], nextCursor: { hostId: "host-a", id: "same-id" } };
    });
    const value = await loadHubAgentSummaries({ call } as unknown as HubAccountConnection);
    expect(value.map((row) => row.hostId)).toEqual(["host-a", "host-b"]);
    expect(value.every((row) => row.stale && !row.online)).toBe(true);
    expect(call.mock.calls.every(([method]) => method === "agent.list.request")).toBe(true);
    expect(call).toHaveBeenCalledWith("agent.list.request", {
      after: { hostId: "host-a", id: "same-id" },
      limit: 100,
    });
  });
  it("uses authoritative Host routing even when two Hosts share a resource ID", () => {
    const agents: HubDirectoryItem[] = [
      item("host-a"),
      { ...item("host-b"), data: { title: "B", workspaceId: "workspace-b" } },
    ];
    const notification = hubAttentionNotification(attention, "server-b", agents);
    expect(notification?.data).toMatchObject({
      serverId: "server-b",
      hostId: "host-b",
      agentId: "same-id",
      workspaceId: "workspace-b",
      eventId: "event",
    });
    expect(notification?.body).toBe("B");
  });
  it("drops cleared or superseded attention and ignores timeline markers for notifications", () => {
    const agents: HubDirectoryItem[] = [
      { ...item("host-b"), data: { requiresAttention: false, updatedAt: "2026-10-22T01:00:00Z" } },
    ];
    expect(hubAttentionNotification(attention, "server-b", agents)).toBeNull();
    agents[0] = { ...item("host-b"), data: { attentionTimestamp: "2026-10-22T01:00:00Z" } };
    expect(hubAttentionNotification(attention, "server-b", agents)).toBeNull();
    expect(
      hubAttentionNotification(
        { ...attention, method: "agent.timeline.update" },
        "server-b",
        agents,
      ),
    ).toBeNull();
  });
  it("raises no notification for an attention the Host muted", () => {
    const agents: HubDirectoryItem[] = [item("host-b")];
    expect(hubAttentionNotification(attention, "server-b", agents)).not.toBeNull();
    expect(
      hubAttentionNotification(
        { ...attention, params: { ...(attention.params as object), muted: true } },
        "server-b",
        agents,
      ),
    ).toBeNull();
  });
  it("accepts attention that arrives before its newer directory summary", () => {
    const agents: HubDirectoryItem[] = [
      { ...item("host-b"), data: { requiresAttention: false, updatedAt: "2026-10-21T23:00:00Z" } },
    ];
    expect(hubAttentionNotification(attention, "server-b", agents)).not.toBeNull();
  });
});

describe("Hub notification payload guards", () => {
  it("rejects a directory whose pagination does not advance", async () => {
    const call = vi.fn(async () => ({ items: [], nextCursor: { hostId: "h", id: "stuck" } }));
    await expect(
      loadHubAgentSummaries({ call } as unknown as HubAccountConnection),
    ).rejects.toThrow("Agent summary pagination did not advance.");
    expect(call).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["missing params", { ...attention, params: undefined }],
    ["array params", { ...attention, params: [] }],
    ["a missing timestamp", { ...attention, params: { agentId: "same-id", reason: "finished" } }],
    [
      "an unknown reason",
      { ...attention, params: { ...(attention.params as object), reason: "x" } },
    ],
    [
      "an incomplete terminal attention",
      { ...attention, method: "terminal_attention_required", params: { terminalId: "t" } },
    ],
  ] as [string, HubAccountEvent][])("ignores an event with %s", (_label, event) => {
    expect(hubAttentionNotification(event, "server-b", [item("host-b")])).toBeNull();
  });

  it("titles an attention for an agent the directory does not list yet", () => {
    const notification = hubAttentionNotification(
      { ...attention, params: { ...(attention.params as object), reason: "permission" } },
      "server-b",
      [],
    );
    expect(notification).toMatchObject({
      title: "Agent needs permission",
      body: "Agent needs permission",
      agentId: "same-id",
      terminalId: null,
    });
    expect(notification?.data).not.toHaveProperty("workspaceId");
  });

  it("routes a terminal attention to its terminal and workspace", () => {
    const params = { terminalId: "term-1", title: "Build done", body: "exit 0", workspaceId: "ws" };
    const notification = hubAttentionNotification(
      { ...attention, method: "terminal_attention_required", params },
      "server-b",
      [],
    );
    const key = JSON.stringify(["server-b", "terminal", "term-1", "Build done", "exit 0"]);
    expect(notification).toEqual({
      title: "Build done",
      body: "exit 0",
      data: {
        serverId: "server-b",
        hostId: "host-b",
        eventId: "event",
        attentionKey: key,
        terminalId: "term-1",
        workspaceId: "ws",
      },
      key,
      agentId: null,
      terminalId: "term-1",
    });
  });
});
