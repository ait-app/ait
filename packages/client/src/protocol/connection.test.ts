import { describe, expect, it, vi } from "vitest";
import { DaemonClient } from "../daemon-client.js";
import { createPaseoClient } from "../index.js";
import type { HubShareResourceKind } from "../hub/index.js";
import {
  decodeFileTransferFrame,
  encodeFileTransferFrame,
  FileTransferOpcode,
} from "@ait/protocol/binary-frames/index";
import { CHANNEL_CAPABILITIES, createDaemonConnection } from "./connection.js";
import { METHODS } from "./methods.js";
import { object, type Payload, type TransportFactory } from "./types.js";
function harness(
  implemented = Object.values(METHODS).map((spec) => spec.method),
  url = "ws://127.0.0.1:7316/v1/ws",
  guestScope?: HubShareResourceKind,
) {
  const sockets: {
    send: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    open(): void;
    message(value: unknown, binary?: boolean): void;
    error(): void;
    end(): void;
  }[] = [];
  const factory: TransportFactory = () => {
    let onOpen = () => {};
    let onMessage = (_value: unknown, _binary: boolean) => {};
    let onError = () => {};
    let onClose = () => {};
    const socket = {
      send: vi.fn(),
      close: vi.fn(),
      open: () => onOpen(),
      message: (value: unknown, binary = false) =>
        onMessage(binary ? value : JSON.stringify(value), binary),
      error: () => onError(),
      end: () => onClose(),
    };
    sockets.push(socket);
    return {
      ...socket,
      onOpen: (fn) => {
        onOpen = fn;
        return () => {
          onOpen = () => {};
        };
      },
      onMessage: (fn) => {
        onMessage = fn;
        return () => {
          onMessage = () => {};
        };
      },
      onError: (fn) => {
        onError = fn;
        return () => {
          onError = () => {};
        };
      },
      onClose: (fn) => {
        onClose = fn;
        return () => {
          onClose = () => {};
        };
      },
    };
  };
  const base = vi.fn(factory);
  const transport = createDaemonConnection(base, {
    mode: "split",
    guestScope,
    url,
    headers: { Authorization: "Bearer test" },
  });
  const received: Payload[] = [];
  const errors = vi.fn();
  const closed = vi.fn();
  transport.onMessage((value, binary) => {
    if (!binary) received.push(object(value));
  });
  transport.onError(errors);
  transport.onClose(closed);
  const stopHello = transport.onOpen(() => transport.send({ type: "hello", clientId: "test" }));
  function ready(version?: string, features: string[] = [], permission?: unknown) {
    for (const socket of sockets) socket.open();
    for (const [index, socket] of sockets.entries())
      socket.message({
        type: "server_info",
        share_permission: permission,
        info: {
          server_id: "server",
          version,
          instance_id: "instance",
          features,
          protocol: { major: 1, minor: 0 },
          implemented_capabilities: implemented,
        },
        // A single-connection socket negotiates every capability.
        negotiated_capabilities:
          sockets.length === 1 ? CHANNEL_CAPABILITIES.flat() : CHANNEL_CAPABILITIES[index],
      });
  }
  function send(message: Payload) {
    transport.send(message);
  }
  function last(channel: number) {
    return JSON.parse(sockets[channel].send.mock.lastCall![0]);
  }
  return {
    transport,
    stopHello: () => {
      stopHello();
      transport.close();
      sockets.length = 0;
    },
    sockets,
    ready,
    send,
    last,
    received,
    base,
    errors,
    closed,
  };
}

it.each([
  [true, true],
  [true, false],
  [false, true],
  [false, false],
])("negotiates export with export=%s and cancel=%s", (exportSupported, cancelSupported) => {
  const methods = Object.values(METHODS)
    .map((spec) => spec.method)
    .filter(
      (method) =>
        (exportSupported || method !== "agent.timeline.export.request") &&
        (cancelSupported || method !== "agent.timeline.export.cancel.request"),
    );
  const h = harness(methods);
  try {
    h.ready();
    const status = h.received.find((message) => message.type === "status");
    expect(object(object(status).payload).features).toMatchObject({
      agentTimelineExport: exportSupported && cancelSupported,
    });
  } finally {
    h.transport.close();
  }
});

it.each([
  [true, true],
  [true, false],
  [false, true],
  [false, false],
])("negotiates child controls with guide=%s and stop=%s", (guide, stop) => {
  const methods = Object.values(METHODS)
    .map((spec) => spec.method)
    .filter(
      (method) =>
        (guide || method !== "agent.subagents.guide.request") &&
        (stop || method !== "agent.subagents.stop.request"),
    );
  const h = harness(methods);
  try {
    h.ready();
    const status = h.received.find((message) => message.type === "status");
    expect(object(object(status).payload).features).toMatchObject({
      subagentControls: guide && stop,
    });
  } finally {
    h.transport.close();
  }
});

it("routes child controls together without retrying rejected admission", async () => {
  vi.useFakeTimers();
  const h = harness();
  try {
    h.ready();
    const request = {
      type: "agent.subagents.guide.request",
      requestId: "guide-1",
      parentAgentId: "parent",
      childAgentId: "child",
      message: "  proceed\n",
      expectedRevision: 4,
    };
    h.send(request);
    expect(h.last(3)).toEqual({
      type: "request",
      request_id: "guide-1",
      method: "agent.subagents.guide.request",
      params: {
        parentAgentId: "parent",
        childAgentId: "child",
        message: "  proceed\n",
        expectedRevision: 4,
      },
    });
    const sent = h.sockets[3].send.mock.calls.length;
    h.sockets[3].message({
      type: "error",
      request_id: "guide-1",
      code: "resource_exhausted",
      message: "busy",
      retryable: true,
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.sockets[3].send).toHaveBeenCalledTimes(sent);
    expect(object(h.received.at(-1)).type).toBe("rpc_error");
    h.send({
      type: "agent.subagents.stop.request",
      requestId: "stop-1",
      parentAgentId: "parent",
      childAgentId: "child",
      expectedRevision: 4,
    });
    expect(h.last(3)).toMatchObject({
      method: "agent.subagents.stop.request",
      params: { parentAgentId: "parent", childAgentId: "child", expectedRevision: 4 },
    });
  } finally {
    h.transport.close();
    vi.useRealTimers();
  }
});

it("negotiates business ping only on the liveness connection while retaining releases", () => {
  for (const [channel, capabilities] of CHANNEL_CAPABILITIES.entries()) {
    expect(capabilities.includes("connection.ping")).toBe(channel === 0);
    expect(capabilities).toContain("subscription.release.request");
    expect(capabilities.length).toBeLessThanOrEqual(64);
  }
});

it("routes preset selection and context on their negotiated split connections", () => {
  const h = harness();
  try {
    h.ready();
    for (const [channel, method] of [
      [2, "agent.model_preset.select.request"],
      [1, "agent.model_preset.context.request"],
    ] as const) {
      expect(CHANNEL_CAPABILITIES[channel]).toContain(method);
      h.send({ type: method, requestId: method, agentId: "agent" });
      expect(h.last(channel)).toMatchObject({ method, request_id: method });
    }
  } finally {
    h.transport.close();
  }
});

it("negotiates and sends PR updates on the extra split connection", () => {
  const h = harness();
  try {
    h.ready();
    const method = "checkout.pr.update.request";
    const params = {
      cwd: "/repo",
      action: "ready",
      expectedUrl: "https://github.com/acme/app/pull/7",
    };
    expect(CHANNEL_CAPABILITIES[4]).toContain(method);
    h.send({ type: method, requestId: "publish", ...params });
    expect(h.last(4)).toMatchObject({ method, request_id: "publish", params });
  } finally {
    h.transport.close();
  }
});

it("releases a file subscription through its owning split connection", () => {
  const h = harness();
  try {
    h.ready();
    h.send({ type: "fs.file.subscribe.request", requestId: "subscribe-file", path: "/file" });
    expect(h.last(2).method).toBe("fs.file.subscribe.request");
    h.sockets[2].message({
      type: "response",
      request_id: "subscribe-file",
      result: { subscriptionId: "file-lease" },
    });
    h.send({
      type: "subscription.release.request",
      requestId: "release-file",
      subscriptionId: "file-lease",
    });
    expect(h.last(2)).toMatchObject({
      method: "subscription.release.request",
      params: { subscriptionId: "file-lease" },
    });
  } finally {
    h.transport.close();
  }
});

it.each([
  ["markdown", "conversation"],
  ["markdown", "timeline"],
  ["html", "conversation"],
  ["html", "timeline"],
])("maps %s / %s export and cancellation directly to daemon requests", (format, scope) => {
  const h = harness();
  try {
    h.ready();
    const result = {
      agentId: "agent-1",
      format,
      scope,
      source: "persisted_timeline",
      token: "download-token",
      fileName: format === "html" ? "timeline.html" : "timeline.md",
      mimeType: format === "html" ? "text/html" : "text/markdown",
      size: 512,
      entries: 3,
      expiresAt: "2026-11-11T00:05:00Z",
    };
    h.send({
      type: "agent.timeline.export.request",
      requestId: "export-1",
      agentId: "agent-1",
      format,
      scope,
    });
    expect(h.last(3)).toEqual({
      type: "request",
      request_id: "export-1",
      method: "agent.timeline.export.request",
      params: { agentId: "agent-1", format, scope },
    });
    h.sockets[3].message({ type: "response", request_id: "export-1", result });
    expect(h.received.at(-1)).toEqual({
      type: "agent.timeline.export.response",
      payload: { ...result, requestId: "export-1" },
    });
    h.send({
      type: "agent.timeline.export.cancel.request",
      requestId: "cancel-1",
      agentId: "agent-1",
      token: result.token,
    });
    expect(h.last(3)).toEqual({
      type: "request",
      request_id: "cancel-1",
      method: "agent.timeline.export.cancel.request",
      params: { agentId: "agent-1", token: result.token },
    });
    h.sockets[3].message({
      type: "response",
      request_id: "cancel-1",
      result: { released: false },
    });
    expect(h.received.at(-1)).toEqual({
      type: "agent.timeline.export.cancel.response",
      payload: { released: false, requestId: "cancel-1" },
    });
  } finally {
    h.transport.close();
  }
});

it.each(["not_found", "expired", "resource_exhausted"])(
  "does not replay export requests even when %s is marked retryable",
  async (code) => {
    vi.useFakeTimers();
    const h = harness();
    try {
      h.ready();
      for (const type of [
        "agent.timeline.export.request",
        "agent.timeline.export.cancel.request",
      ]) {
        h.send({
          type,
          requestId: type,
          agentId: "agent-1",
          ...(type === "agent.timeline.export.request"
            ? { format: "markdown", scope: "conversation" }
            : { token: "expired-token" }),
        });
        const sentCount = h.sockets[3].send.mock.calls.length;
        h.sockets[3].message({
          type: "error",
          request_id: type,
          code,
          message: "Explicit user action required",
          retryable: true,
        });
        expect(h.received.at(-1)).toMatchObject({
          type: "rpc_error",
          payload: { requestId: type, code },
        });
        await vi.advanceTimersByTimeAsync(10_000);
        expect(h.sockets[3].send).toHaveBeenCalledTimes(sentCount);
      }
    } finally {
      h.transport.close();
      vi.useRealTimers();
    }
  },
);

describe("Rust v1 connection", () => {
  it("connects the public SDK directly to raw Rust transports with Bearer authentication", async () => {
    const h = harness();
    h.stopHello();
    h.base.mockClear();
    const client = createPaseoClient({
      url: "ws://127.0.0.1:7316/v1/ws",
      clientId: "native-sdk",
      password: "private-test-token",
      transportFactory: h.base,
      reconnect: { enabled: false },
    });
    try {
      const connected = client.connect();
      // Current daemons carry every capability on one socket.
      expect(h.base).toHaveBeenCalledOnce();
      expect(h.base).toHaveBeenCalledWith({
        url: "ws://127.0.0.1:7316/v1/ws",
        headers: { Authorization: "Bearer private-test-token" },
      });
      h.ready();
      await connected;
      expect(JSON.parse(h.sockets[0].send.mock.calls[0][0])).toEqual({
        type: "hello",
        client_id: "native-sdk",
        protocol: { major: 1, min_minor: 0, max_minor: 0 },
        capabilities: [...new Set(CHANNEL_CAPABILITIES.flat())],
        required_capabilities: ["connection.single.v1"],
      });
    } finally {
      await client.close();
    }
  });

  it("negotiates provider preset CRUD and preserves role snapshots across Rust frames", async () => {
    const h = harness();
    h.stopHello();
    const client = new DaemonClient({
      url: "ws://127.0.0.1:7316/v1/ws",
      clientId: "provider-presets",
      transportFactory: h.base,
      reconnect: { enabled: false },
    });
    const preset = {
      name: "Review",
      model: "test-model",
      thinkingOptionId: "high",
      featureValues: { "modelRole.advisor": "native", "modelRole.worker": "unset" },
    };
    try {
      const connected = client.connect();
      h.ready();
      await connected;
      expect(client.getLastServerInfoMessage()?.features?.providerPresets).toBe(true);

      const descriptor = {
        backend: "ait",
        canCreate: true,
        canEdit: true,
        canDelete: true,
        canRename: true,
      };
      const described = client.describeProviderPresets("omp", "/project", {
        requestId: "describe",
      });
      expect(h.last(0)).toMatchObject({
        type: "request",
        method: "provider.presets.describe.request",
        params: { provider: "omp", cwd: "/project" },
        request_id: "describe",
      });
      h.sockets[0].message({
        type: "response",
        request_id: "describe",
        result: { provider: "omp", descriptor },
      });
      expect((await described).descriptor).toEqual(descriptor);

      const saved = client.saveProviderPreset("omp", preset, "/project", { requestId: "save" });
      expect(h.last(0)).toMatchObject({
        method: "provider.presets.save.request",
        params: { provider: "omp", preset, cwd: "/project" },
      });
      h.sockets[0].message({
        type: "response",
        request_id: "save",
        result: { provider: "omp", saved: "Review" },
      });
      expect((await saved).saved).toBe("Review");

      const listed = client.listProviderPresets("omp", "/project", { requestId: "list" });
      expect(h.last(0)).toMatchObject({ method: "provider.presets.list.request" });
      const entry = { ...preset, source: "ait", editable: true };
      h.sockets[0].message({
        type: "response",
        request_id: "list",
        result: { provider: "omp", presets: [entry] },
      });
      expect((await listed).presets).toEqual([entry]);

      const deleted = client.deleteProviderPreset("omp", "Review", "/project", {
        requestId: "delete",
      });
      expect(h.last(0)).toMatchObject({
        method: "provider.presets.delete.request",
        params: { provider: "omp", name: "Review", cwd: "/project" },
      });
      h.sockets[0].message({
        type: "response",
        request_id: "delete",
        result: { provider: "omp", deleted: "Review" },
      });
      expect((await deleted).deleted).toBe("Review");
    } finally {
      await client.close();
    }
  });

  it("clears correlation and admission retries at the SDK request deadline", async () => {
    vi.useFakeTimers();
    const h = harness();
    h.stopHello();
    const client = new DaemonClient({
      url: "ws://127.0.0.1:7316/v1/ws",
      clientId: "request-deadline",
      transportFactory: h.base,
      reconnect: { enabled: false },
    });
    try {
      const connected = client.connect();
      h.ready();
      await connected;
      const pending = client.fetchAgents({ requestId: "deadline", timeout: 10 });
      const rejected = expect(pending).rejects.toThrow("Timeout waiting for message");
      h.sockets[0].message({
        type: "error",
        request_id: "deadline",
        code: "resource_exhausted",
        retryable: true,
        message: "Busy",
      });
      const sent = h.sockets[0].send.mock.calls.length;
      await vi.advanceTimersByTimeAsync(200);
      await rejected;
      expect(h.sockets[0].send).toHaveBeenCalledTimes(sent);
      // Reusing a completed request ID must not collide with stale protocol state.
      const next = client.fetchAgents({ requestId: "deadline", timeout: 1000 });
      const denied = expect(next).rejects.toMatchObject({ code: "invalid_message" });
      h.sockets[0].message({
        type: "error",
        request_id: "deadline",
        code: "invalid_message",
        message: "Rejected",
      });
      await denied;
    } finally {
      await client.close();
      vi.useRealTimers();
    }
  });
  it("traces wire frames and JSON parsing at the native protocol boundary", async () => {
    const h = harness();
    h.stopHello();
    const beginSection = vi.fn();
    const endSection = vi.fn();
    const client = new DaemonClient({
      url: "ws://127.0.0.1:7316/v1/ws",
      clientId: "native-tracing",
      transportFactory: h.base,
      reconnect: { enabled: false },
      trace: { isEnabled: () => true, beginSection, endSection },
    });
    try {
      const connected = client.connect();
      h.ready();
      await connected;
      for (const name of [
        "paseo.ws.frame.outbound",
        "paseo.ws.frame.inbound",
        "paseo.ws.json.parse",
      ]) {
        expect(beginSection.mock.calls.filter(([section]) => section === name)).toHaveLength(1);
      }
      expect(endSection).toHaveBeenCalledTimes(beginSection.mock.calls.length);
    } finally {
      await client.close();
    }
  });
  it("gates Bot permissions on the permissions method independently of the core Bot set", () => {
    const core = Object.values(METHODS)
      .map((spec) => spec.method)
      .filter(
        (method) =>
          !method.startsWith("bot.chat.") &&
          method !== "bot.context.reset.request" &&
          method !== "bot.permissions.update.request" &&
          method !== "bot.notifications.list.request" &&
          !method.startsWith("bot.ticket.") &&
          !method.startsWith("workspace.notepad.") &&
          !method.includes(".feishu.") &&
          !method.includes(".lark.") &&
          !method.includes(".telegram.") &&
          !method.includes(".weixin.") &&
          !method.includes(".qq.") &&
          !method.includes(".imessage.") &&
          !method.includes(".webhook.") &&
          !method.includes(".channel.github."),
      );
    const old = harness(core);
    old.ready(undefined, ["workspace-bots-v2"]);
    const oldInfo = old.received.find((message) => object(message).type === "status");
    expect(object(object(oldInfo).payload).features).toMatchObject({
      workspaceBots: true,
      workspaceBotChatReception: false,
      workspaceBotSharedContext: false,
      workspaceBotPermissions: false,
      workspaceBotNotifications: false,
      workspaceBotTickets: false,
      workspaceBotTicketAnswers: false,
      workspaceNotepad: false,
      workspaceBotFeishuSetup: false,
      workspaceBotLarkSetup: false,
      workspaceBotTelegramSetup: false,
      workspaceBotWeixinSetup: false,
      workspaceBotQqSetup: false,
      workspaceBotImessageSetup: false,
      workspaceBotWebhookSetup: false,
      workspaceBotGithubSetup: false,
      workspaceBotGithubCredentialSetup: false,
      workspaceBotGithubSlugDiscovery: false,
      workspaceBotPermissionGroups: false,
      workspaceBotManageScope: false,
      workspaceBotAgentConfigs: false,
      workspaceBotChannelAccess: false,
      workspaceBotImages: false,
    });
    const previous = harness();
    previous.ready(undefined, ["workspace-bots-v2"]);
    const previousInfo = previous.received.find((message) => object(message).type === "status");
    expect(object(object(previousInfo).payload).features).toMatchObject({
      workspaceBotGithubCredentialSetup: true,
      workspaceBotGithubSlugDiscovery: false,
      workspaceBotPermissionGroups: false,
      workspaceBotManageScope: false,
      workspaceBotAgentConfigs: false,
      workspaceBotChannelAccess: false,
      workspaceBotImages: false,
    });
    const current = harness();
    current.ready(undefined, [
      "workspace-bots-v2",
      "github-app-slug-discovery-v1",
      "workspace-bot-permission-groups-v1",
      "workspace-bot-manage-scope-v1",
      "workspace-bot-agent-configs-v1",
      "workspace-bot-channel-access-v1",
      "workspace-bot-images-v1",
    ]);
    const info = current.received.find((message) => object(message).type === "status");
    expect(object(object(info).payload).features).toMatchObject({
      workspaceBots: true,
      workspaceBotChatReception: true,
      workspaceBotSharedContext: true,
      workspaceBotPermissions: true,
      workspaceBotNotifications: true,
      workspaceBotTickets: true,
      workspaceBotTicketAnswers: true,
      workspaceNotepad: true,
      workspaceBotFeishuSetup: true,
      workspaceBotLarkSetup: true,
      workspaceBotTelegramSetup: true,
      workspaceBotWeixinSetup: true,
      workspaceBotQqSetup: true,
      workspaceBotImessageSetup: true,
      workspaceBotWebhookSetup: true,
      workspaceBotGithubSetup: true,
      workspaceBotGithubCredentialSetup: true,
      workspaceBotGithubSlugDiscovery: true,
      workspaceBotPermissionGroups: true,
      workspaceBotManageScope: true,
      workspaceBotAgentConfigs: true,
      workspaceBotChannelAccess: true,
      workspaceBotImages: true,
    });
  });
  it("requires both chat reception methods and routes new configuration off the full background connection", () => {
    const methods = Object.keys(METHODS).filter((method) => method !== "bot.chat.update.request");
    const h = harness(methods);
    h.ready(undefined, ["workspace-bots-v2"]);
    const info = h.received.find((message) => object(message).type === "status");
    expect(object(object(info).payload).features).toMatchObject({
      workspaceBotChatReception: false,
      workspaceBotSharedContext: true,
    });
    for (const method of [
      "bot.chat.list.request",
      "bot.chat.update.request",
      "bot.context.reset.request",
    ]) {
      expect(METHODS[method]?.channel).toBe(4);
    }
  });
  it.each([
    ["bot.chat.list.request", { workspaceId: "w" }, { chats: [] }],
    [
      "bot.chat.update.request",
      { workspaceId: "w", channelId: "c", peer: "p", enabled: false, listenAllMessages: false },
      { chat: { channelId: "c", peer: "p", enabled: false } },
    ],
    ["bot.context.reset.request", { workspaceId: "w" }, { conversation: { id: "context" } }],
    [
      "checkout.set_base.request",
      { cwd: "/repo", baseRef: "develop" },
      { cwd: "/repo", success: true, error: null },
    ],
  ] as const)(
    "carries %s and its response over the dedicated split connection",
    (method, params, result) => {
      const h = harness();
      try {
        h.ready(undefined, ["workspace-bots-v2"]);
        h.send({ type: method, requestId: "configuration", ...params });
        expect(h.last(4)).toMatchObject({ method, request_id: "configuration", params });
        h.sockets[4].message({ type: "response", request_id: "configuration", result });
        expect(h.received.at(-1)).toEqual({
          type: method.replace(/\.request$/, ".response"),
          payload: { requestId: "configuration", ...result },
        });
      } finally {
        h.transport.close();
      }
    },
  );
  it("does not enable Bot features for the v1-only capability", () => {
    const h = harness();
    h.ready(undefined, ["workspace-bots-v1"]);
    const info = h.received.find((message) => object(message).type === "status");
    expect(object(object(info).payload).features).toMatchObject({ workspaceBots: false });
  });
  it("projects custom access from the Host without assuming Agent visibility", () => {
    const h = harness(
      ["workspace.list.request"],
      "ait+desktop://account-relay/host?center=https://center.test",
      "workspace",
    );
    try {
      h.ready("test", [], {
        custom: {
          files: "edit",
          download: false,
          agents: "disabled",
          control: "disabled",
          create: false,
          approve: false,
          terminal: "disabled",
          git: "view",
        },
      });
      expect(h.received[0].payload).toMatchObject({
        sharePermission: "custom",
        shareCapabilities: {
          listAgents: false,
          sendMessage: false,
          terminalInput: false,
          submitTask: false,
        },
      });
    } finally {
      h.transport.close();
    }
  });
  it("sends a shared Agent message when the Host advertises it", () => {
    const method = "agent.message.send.request";
    const h = harness(
      ["agent.timeline.get.request", method],
      "ait+desktop://account-relay/host?center=https://center.test",
      "agent",
    );
    try {
      h.ready("test", [], "collaborator");
      expect(object(h.received[0].payload).shareCapabilities).toEqual({
        listAgents: false,
        sendMessage: true,
        submitTask: false,
        terminalInput: false,
      });
      h.send({
        type: method,
        requestId: "send",
        agentId: "one",
        text: "hello",
        messageId: "dd565f34-c2b9-41b1-bd11-251b9d5c9a57",
      });
      expect(h.last(0)).toMatchObject({
        method,
        request_id: "send",
        params: { agentId: "one", text: "hello" },
      });
    } finally {
      h.transport.close();
    }
  });
  it.each(["viewer", "submitter", "collaborator", "operate", undefined])(
    "uses the guest hello grant %s for a node, including subsequent status events",
    (permission) => {
      const h = harness(
        undefined,
        "ait+desktop://account-relay/host?center=https://center.test",
        "node",
      );
      try {
        expect(h.received).toHaveLength(0);
        const features = ["directory-sync-v1", "directory-subscriptions-v1"];
        h.ready("test", features, permission);
        h.sockets[0].message({
          type: "event",
          method: "status.server_info",
          params: { info: { server_id: "server", features } },
        });
        expect(h.received).toHaveLength(2);
        for (const message of h.received) {
          expect(object(message.payload).sharePermission).toBe(permission ?? "operate");
          if (permission && permission !== "operate")
            expect(object(message.payload).sessionEventTypes).toEqual([]);
        }
      } finally {
        h.transport.close();
      }
    },
  );
  it.each(["workspace", "project"] as const)(
    "keeps %s guests on scoped directories through hello and later server-info updates",
    (scope) => {
      const h = harness(
        undefined,
        "ait+desktop://account-relay/host?center=https://center.test",
        scope,
      );
      const features = ["directory-sync-v1", "directory-subscriptions-v1"];
      try {
        h.ready("test", features);
        h.sockets[0].message({
          type: "event",
          method: "status.server_info",
          params: { info: { server_id: "server", features }, subscriptionId: "status" },
        });
        expect(h.received).toHaveLength(2);
        for (const message of h.received) {
          expect(message).toMatchObject({
            payload: {
              features: {
                directorySubscriptions: false,
                directorySync: false,
                projectList: scope === "project",
              },
            },
          });
        }
      } finally {
        h.transport.close();
      }
    },
  );
  it("subscribes to canonical setup and activity events after supported-only filtering", async () => {
    const h = harness();
    h.stopHello();
    const client = new DaemonClient({
      url: "ws://127.0.0.1:7316/v1/ws",
      clientId: "setup-activity-subscription-test",
      transportFactory: h.base,
      reconnect: { enabled: false },
    });
    try {
      const connected = client.connect();
      h.ready(undefined, ["workspace-setup-events-v1", "activity-log-events-v1"]);
      await connected;
      const events = ["workspace.setup.progress", "activity.log"] as const;
      const subscription = client.observeEvents([...events], { supportedOnly: true });
      const update = vi.fn();
      subscription.subscribe({ snapshot: () => {}, update });
      const request = h.last(0);
      expect(request).toMatchObject({
        method: "session.events.set_subscription.request",
        params: { events: [...events] },
      });
      h.sockets[0].message({
        type: "response",
        request_id: request.request_id,
        result: { subscriptionId: "setup-activity" },
      });
      await subscription.ready;
      const payloads = [
        {
          workspaceId: "workspace",
          status: "running",
          detail: {
            type: "worktree_setup",
            worktreePath: "/workspace",
            branchName: "main",
            log: "Installing dependencies\n",
            commands: [],
          },
          error: null,
        },
        {
          id: "failure",
          timestamp: "2026-10-18T00:00:00Z",
          type: "error",
          content: "Provider execution failed",
          metadata: { agentId: "agent" },
        },
      ];
      for (const [index, method] of events.entries()) {
        h.sockets[0].message({
          type: "event",
          method,
          params: { ...payloads[index], subscriptionId: "setup-activity" },
        });
      }
      expect(update).toHaveBeenCalledTimes(2);
      expect(update).toHaveBeenNthCalledWith(1, {
        type: "workspace.setup.progress",
        payload: { ...payloads[0], subscriptionId: "setup-activity" },
      });
      expect(update).toHaveBeenNthCalledWith(2, {
        type: "activity.log",
        payload: {
          ...payloads[1],
          timestamp: new Date("2026-10-18T00:00:00Z"),
          subscriptionId: "setup-activity",
        },
      });
      const released = subscription.release();
      await vi.waitFor(() => expect(h.last(0).method).toBe("subscription.release.request"));
      h.sockets[0].message({
        type: "response",
        request_id: h.last(0).request_id,
        result: { subscriptionId: "setup-activity", released: true },
      });
      await released;
    } finally {
      await client.close();
    }
  });
  it("negotiates Bot capabilities and maps their requests and results on the execution channel", () => {
    const h = harness();
    h.ready(undefined, ["workspace-bots-v2"]);
    const info = h.received.find((message) => object(message).type === "status");
    expect(object(object(info).payload).features).toMatchObject({ workspaceBots: true });
    h.send({ type: "bot.get.request", requestId: "bot-list", workspaceId: "workspace-a" });
    expect(h.last(3)).toMatchObject({
      type: "request",
      method: "bot.get.request",
      request_id: "bot-list",
      params: { workspaceId: "workspace-a" },
    });
    h.sockets[3].message({ type: "response", request_id: "bot-list", result: { bot: null } });
    expect(h.received.at(-1)).toEqual({
      type: "bot.get.response",
      payload: { requestId: "bot-list", bot: null },
    });
  });
  it.each([
    {
      name: "timeline producer",
      timestamp: "2026-10-07T00:00:00Z",
      event: {
        type: "timeline",
        provider: "codex",
        item: { type: "assistant_message", text: "Live reply" },
      },
    },
    {
      name: "0.0.27 usage",
      timestamp: undefined,
      event: {
        type: "usage_updated",
        provider: "codex",
        turnId: null,
        usage: { inputTokens: 100 },
      },
    },
    {
      name: "timestamped usage",
      timestamp: "2026-10-11T00:00:00Z",
      event: {
        type: "usage_updated",
        provider: "codex",
        turnId: "turn",
        usage: { inputTokens: 100, outputTokens: 20, totalCostUsd: 0.01 },
      },
    },
    {
      name: "0.0.27 turn start",
      timestamp: undefined,
      event: { type: "turn_started", provider: "codex", turnId: "turn" },
    },
    {
      name: "0.0.27 permission request",
      timestamp: undefined,
      event: {
        type: "permission_requested",
        provider: "codex",
        request: { id: "permission", provider: "codex", name: "Shell", kind: "tool" },
      },
    },
    {
      name: "0.0.27 permission resolution",
      timestamp: undefined,
      event: {
        type: "permission_resolved",
        provider: "codex",
        requestId: "permission",
        resolution: { behavior: "allow" },
      },
    },
  ] as const)(
    "delivers $name notifications to the owning SDK observation",
    async ({ event, timestamp }) => {
      const h = harness();
      h.stopHello();
      const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
      const client = new DaemonClient({
        url: "ws://127.0.0.1:7316/v1/ws",
        clientId: "timeline-producer-test",
        transportFactory: h.base,
        reconnect: { enabled: false },
        logger,
      });
      try {
        const connected = client.connect();
        h.ready();
        await connected;
        const timeline = client.observeTimeline(["agent"]);
        const updates = vi.fn();
        timeline.subscribe({ snapshot: () => {}, update: updates });
        const request = h.last(0);
        expect(request.method).toBe("agent.timeline.set_subscription.request");
        h.sockets[0].message({
          type: "response",
          request_id: request.request_id,
          method: request.method,
          result: { subscriptionId: "timeline-lease", agentIds: ["agent"] },
        });
        await timeline.ready;
        const payload = {
          subscriptionId: "timeline-lease",
          agentId: "agent",
          ...(timestamp ? { timestamp } : {}),
          ...(event.type === "timeline" ? { seq: 3, epoch: "epoch" } : {}),
          event,
        };
        h.sockets[0].message({ type: "event", method: "agent_stream", params: payload });
        expect(updates).toHaveBeenCalledExactlyOnceWith({
          type: "agent.stream",
          payload: {
            ...payload,
            timestamp: timestamp ?? expect.any(String),
            event:
              event.type === "usage_updated" && event.turnId === null
                ? { ...event, turnId: undefined }
                : event,
          },
        });
        expect(Number.isFinite(Date.parse(updates.mock.calls[0][0].payload.timestamp))).toBe(true);
        expect(logger.warn).not.toHaveBeenCalled();
      } finally {
        await client.close();
      }
    },
  );
  it("preserves managed Host ownership from Rust through the SDK status response", async () => {
    const h = harness();
    h.stopHello();
    const client = new DaemonClient({
      url: "ws://127.0.0.1:7316/v1/ws",
      clientId: "managed-host-test",
      transportFactory: h.base,
      reconnect: { enabled: false },
    });
    try {
      const connected = client.connect();
      h.ready();
      await connected;
      const status = client.getPublicationStatus();
      const request = h.last(0);
      h.sockets[0].message({
        type: "response",
        request_id: request.request_id,
        method: request.method,
        result: {
          serverId: "stable",
          instanceId: "instance",
          platform: "linux",
          hub: { status: { online: true, connecting: false, rejected: null, error: null } },
          management: { mode: "managed", phase: "running", binding: null },
        },
      });
      expect((await status).management).toEqual({
        mode: "managed",
        phase: "running",
        binding: null,
      });
    } finally {
      await client.close();
    }
  });
  it("completes an SDK agent attention clear from the Rust result", async () => {
    const h = harness();
    h.stopHello();
    const client = new DaemonClient({
      url: "ws://127.0.0.1:7316/v1/ws",
      clientId: "attention-clear-test",
      transportFactory: h.base,
      reconnect: { enabled: false },
    });
    try {
      const connected = client.connect();
      h.ready();
      await connected;
      const cleared = client.clearAgentAttention("agent-1");
      const request = h.last(0);
      expect(request.method).toBe("agent.attention.clear.request");
      expect(request.params).toEqual({ agentId: "agent-1" });
      h.sockets[0].message({
        type: "response",
        request_id: request.request_id,
        method: request.method,
        result: { agentId: "agent-1", agents: [] },
      });
      await expect(cleared).resolves.toBeUndefined();
    } finally {
      await client.close();
    }
  });
  it("negotiates autonomous publication and carries write-only authorization through the SDK", async () => {
    const h = harness();
    h.stopHello();
    const client = new DaemonClient({
      url: "ws://127.0.0.1:7316/v1/ws",
      clientId: "publication-test",
      transportFactory: h.base,
      reconnect: { enabled: false },
    });
    const result = {
      serverId: "server",
      instanceId: "instance",
      platform: "linux",
      management: { mode: "managed", autonomous: true, phase: "connecting", binding: null },
      hub: {
        status: { online: false, connecting: false, error: null, rejected: null },
      },
    };
    try {
      const connected = client.connect();
      h.ready();
      await connected;
      const authorization = {
        kind: "enrollment" as const,
        token: "one-use-enrollment",
        request_id: "00000000-0000-4000-8000-000000000001",
      };
      const calls: [string, () => Promise<unknown>, object][] = [
        ["publication.status.request", () => client.getPublicationStatus(), {}],
        [
          "publication.authorize.request",
          () => client.authorizePublication(authorization),
          { authorization, mode: "explicit" },
        ],
        ["publication.stop.request", () => client.disconnectPublication(), {}],
      ];
      for (const [method, call, params] of calls) {
        const pending = call();
        const request = h.last(0);
        expect(request).toMatchObject({ method, params });
        h.sockets[0].message({ type: "response", request_id: request.request_id, method, result });
        await expect(pending).resolves.toMatchObject(result);
      }
    } finally {
      await client.close();
    }
  });
  it("passes the connected server's software version to the SDK", async () => {
    const h = harness();
    h.stopHello();
    const client = new DaemonClient({
      url: "ws://127.0.0.1:7316/v1/ws",
      clientId: "server-version-test",
      transportFactory: h.base,
      reconnect: { enabled: false },
    });
    try {
      const connected = client.connect();
      h.ready("0.0.10");
      await connected;
      expect(client.getLastServerInfoMessage()?.version).toBe("0.0.10");
    } finally {
      await client.close();
    }
  });
  it("completes interleaved SDK file reads using the original request IDs", async () => {
    const h = harness();
    h.stopHello();
    const client = new DaemonClient({
      url: "ws://127.0.0.1:7316/v1/ws",
      clientId: "file-read-test",
      transportFactory: h.base,
      reconnect: { enabled: false },
    });
    const completed = vi.fn();
    const failed = vi.fn();
    try {
      const connected = client.connect();
      h.ready();
      await connected;
      const first = client.readFile("/workspace", "one.rs", "file-one");
      const firstId = h.last(0).request_id;
      const second = client.readFile("/workspace", "two.rs", "file-two-longer");
      const secondId = h.last(0).request_id;
      void Promise.all([first, second]).then(completed, failed);
      expect([firstId, secondId]).toEqual(["file-one", "file-two-longer"]);
      for (const id of [firstId, secondId]) {
        h.sockets[0].message(
          encodeFileTransferFrame({
            opcode: FileTransferOpcode.FileBegin,
            requestId: id,
            metadata: {
              mime: "text/plain",
              size: 3,
              encoding: "utf-8",
              modifiedAt: "now",
            },
          }).buffer,
          true,
        );
      }
      for (const [id, payload] of [
        [secondId, "two"],
        [firstId, "one"],
      ]) {
        h.sockets[0].message(
          encodeFileTransferFrame({
            opcode: FileTransferOpcode.FileChunk,
            requestId: id,
            payload,
          }),
          true,
        );
        h.sockets[0].message(
          encodeFileTransferFrame({
            opcode: FileTransferOpcode.FileEnd,
            requestId: id,
          }),
          true,
        );
      }
      await vi.waitFor(() => expect(completed).toHaveBeenCalledOnce());
      expect(failed).not.toHaveBeenCalled();
      expect(
        completed.mock.calls[0][0].map((file: { bytes: Uint8Array }) =>
          new TextDecoder().decode(file.bytes),
        ),
      ).toEqual(["one", "two"]);
      expect(client.isConnected).toBe(true);
    } finally {
      await client.close();
    }
  });
  it("releases binary read admission and timers at FileEnd and ignores late frames", () => {
    vi.useFakeTimers();
    const h = harness();
    const received = vi.fn();
    h.transport.onMessage((data, binary) => {
      if (binary) received(data);
    });
    try {
      h.ready();
      for (let index = 0; index < 260; index++) {
        const requestId = `file-${index}`;
        h.send({
          type: "fs.explorer.request",
          requestId,
          cwd: "/workspace",
          path: "empty.txt",
          mode: "file",
          acceptBinary: true,
        });
        const id = h.last(2).request_id;
        h.sockets[2].message(
          encodeFileTransferFrame({
            opcode: FileTransferOpcode.FileBegin,
            requestId: id,
            metadata: {
              mime: "text/plain",
              size: 0,
              encoding: "utf-8",
              modifiedAt: "now",
            },
          }),
          true,
        );
        const end = encodeFileTransferFrame({
          opcode: FileTransferOpcode.FileEnd,
          requestId: id,
        });
        h.sockets[2].message(end, true);
        expect(received.mock.lastCall![0]).toBe(end);
        expect(decodeFileTransferFrame(received.mock.lastCall![0])).toMatchObject({
          requestId,
        });
        const count = received.mock.calls.length;
        h.sockets[2].message(end, true);
        expect(received).toHaveBeenCalledTimes(count);
      }
      vi.advanceTimersByTime(300001);
      expect(h.received).toHaveLength(1); // No completed read becomes a later timeout.
      expect(h.errors).not.toHaveBeenCalled();
    } finally {
      h.transport.close();
      vi.useRealTimers();
    }
  });
  it("discards file data arriving after a correlated read failure", () => {
    const h = harness();
    const binary = vi.fn();
    h.transport.onMessage((data, isBinary) => {
      if (isBinary) binary(data);
    });
    try {
      h.ready();
      h.send({
        type: "fs.explorer.request",
        requestId: "failed-read",
        cwd: "/workspace",
        path: "removed.rs",
        mode: "file",
        acceptBinary: true,
      });
      const id = h.last(2).request_id;
      h.sockets[2].message({
        type: "response",
        request_id: id,
        result: {
          cwd: "/workspace",
          path: "removed.rs",
          mode: "file",
          directory: null,
          file: null,
          error: "File disappeared",
        },
      });
      expect(h.received.at(-1)).toMatchObject({
        type: "fs.explorer.response",
        payload: { requestId: "failed-read", error: "File disappeared" },
      });
      h.sockets[2].message(
        encodeFileTransferFrame({
          opcode: FileTransferOpcode.FileChunk,
          requestId: id,
          payload: "stale",
        }),
        true,
      );
      expect(binary).not.toHaveBeenCalled();
      expect(h.errors).not.toHaveBeenCalled();
    } finally {
      h.transport.close();
    }
  });
  it("rejects a binary read response on a different physical connection", () => {
    const h = harness();
    try {
      h.ready();
      h.send({
        type: "fs.explorer.request",
        requestId: "wrong-channel",
        cwd: "/workspace",
        path: "empty.rs",
        mode: "file",
        acceptBinary: true,
      });
      h.sockets[1].message(
        encodeFileTransferFrame({
          opcode: FileTransferOpcode.FileEnd,
          requestId: h.last(2).request_id,
        }),
        true,
      );
      expect(h.errors).toHaveBeenCalledWith(
        expect.objectContaining({ message: "Rust file came from the wrong connection" }),
      );
      expect(h.closed).toHaveBeenCalledOnce();
    } finally {
      h.transport.close();
    }
  });
  it("uses Rust negotiation and RPC for SSH channels", () => {
    const h = harness(undefined, "ait+desktop://ssh?host=build-box&daemonPort=7316");
    try {
      h.ready();
      expect(h.received).toHaveLength(1);
      expect(h.base).toHaveBeenCalledTimes(CHANNEL_CAPABILITIES.length);
      for (const [options] of h.base.mock.calls) {
        expect(options).toMatchObject({
          url: "ait+desktop://ssh?host=build-box&daemonPort=7316",
          headers: { Authorization: "Bearer test" },
        });
      }
      expect(h.last(0)).toMatchObject({
        type: "hello",
        protocol: { major: 1 },
      });
      h.send({ type: "project.list.request", requestId: "ssh-projects" });
      expect(h.last(1)).toMatchObject({ method: "project.list.request" });
    } finally {
      h.transport.close();
    }
  });
  it("uses canonical names and stays within Rust's per-connection limits", () => {
    for (const [name, spec] of Object.entries(METHODS)) expect(spec.method).toBe(name);
    expect(new Set(Object.values(METHODS).map((spec) => spec.method)).size).toBe(
      Object.keys(METHODS).length,
    );
    for (const capabilities of CHANNEL_CAPABILITIES) {
      expect(capabilities.length).toBeLessThanOrEqual(64);
      expect(capabilities.some((name) => /^(hub|chat|loop|plugin)[./]/.test(name))).toBe(false);
    }
    expect(Object.keys(METHODS).some((name) => /^(hub|chat|loop|plugin)[./]/.test(name))).toBe(
      false,
    );
  });
  it("maps group sharing RPCs onto the background channel", () => {
    const methods = [
      "share.list.request",
      "share.groups.list.request",
      "share.set.request",
      "share.remove.request",
    ];
    const h = harness();
    try {
      h.ready();
      for (const [index, method] of methods.entries()) {
        h.send({
          type: method,
          requestId: `share-${index}`,
          ...(method === "share.set.request"
            ? {
                resourceKind: "workspace",
                resourceKey: "workspace-1",
                groupId: "group-1",
                displayName: "Workspace 1",
              }
            : {}),
          ...(method === "share.remove.request"
            ? {
                resourceKind: "workspace",
                resourceKey: "workspace-1",
                groupId: "group-1",
              }
            : {}),
        });
        expect(h.last(3)).toMatchObject({ method, request_id: `share-${index}` });
      }
    } finally {
      h.transport.close();
    }
  });
  it("sends storage RPCs on the fifth connection with empty parameters", () => {
    const h = harness();
    const storage = { state: "idle", startedAt: null, completedAt: null, entries: [] };
    try {
      h.ready();
      h.send({ type: "workspace.storage.scan.request", requestId: "storage-1" });
      expect(h.last(4)).toMatchObject({
        method: "workspace.storage.scan.request",
        request_id: "storage-1",
        params: {},
      });
      h.sockets[4].message({ type: "response", request_id: "storage-1", result: storage });
      expect(h.received.at(-1)).toEqual({
        type: "workspace.storage.scan.response",
        payload: { ...storage, requestId: "storage-1" },
      });

      h.send({ type: "workspace.storage.compact.request", requestId: "storage-2", pool: "pool-1" });
      expect(h.last(4)).toMatchObject({
        method: "workspace.storage.compact.request",
        request_id: "storage-2",
        params: { pool: "pool-1" },
      });
      const compacted = { outcomes: [] };
      h.sockets[4].message({ type: "response", request_id: "storage-2", result: compacted });
      expect(h.received.at(-1)).toEqual({
        type: "workspace.storage.compact.response",
        payload: { ...compacted, requestId: "storage-2" },
      });

      h.send({ type: "workspace.storage.doctor.request", requestId: "storage-3" });
      expect(h.last(4)).toMatchObject({
        method: "workspace.storage.doctor.request",
        request_id: "storage-3",
        params: {},
      });
      const doctor = { outcomes: [{ pool: "pool-1", ok: true }] };
      h.sockets[4].message({ type: "response", request_id: "storage-3", result: doctor });
      expect(h.received.at(-1)).toEqual({
        type: "workspace.storage.doctor.response",
        payload: { ...doctor, requestId: "storage-3" },
      });
    } finally {
      h.transport.close();
    }
  });
  it("sends turn rewinds and forks on the fifth connection with flat parameters", () => {
    const h = harness();
    try {
      h.ready();
      const rewind = { workspaceId: "w1", commit: "c0ffee" };
      h.send({ type: "workspace.turn.rewind.request", requestId: "turn-1", ...rewind });
      expect(h.last(4)).toMatchObject({
        method: "workspace.turn.rewind.request",
        request_id: "turn-1",
        params: rewind,
      });
      const rewound = { commit: "c0ffee", error: null };
      h.sockets[4].message({ type: "response", request_id: "turn-1", result: rewound });
      expect(h.received.at(-1)).toEqual({
        type: "workspace.turn.rewind.response",
        payload: { ...rewound, requestId: "turn-1" },
      });
      const fork = { sourceWorkspaceId: "w1", commit: "c0ffee", title: "Second try" };
      h.send({ type: "workspace.turn.fork.request", requestId: "turn-2", ...fork });
      expect(h.last(4)).toMatchObject({
        method: "workspace.turn.fork.request",
        request_id: "turn-2",
        params: fork,
      });
    } finally {
      h.transport.close();
    }
  });
  it("sends super workspace member edits on the fifth connection with flat parameters", () => {
    const h = harness();
    try {
      h.ready();
      const edit = { workspaceId: "w1", projectId: "p1" };
      h.send({ type: "workspace.member.remove.request", requestId: "member-1", ...edit });
      expect(h.last(4)).toMatchObject({
        method: "workspace.member.remove.request",
        request_id: "member-1",
        params: edit,
      });
      const result = { workspace: null, error: "Last member", errorCode: "invalid_request" };
      h.sockets[4].message({ type: "response", request_id: "member-1", result });
      expect(h.received.at(-1)).toEqual({
        type: "workspace.member.remove.response",
        payload: { ...result, requestId: "member-1" },
      });
    } finally {
      h.transport.close();
    }
  });
  it("sends notepad RPCs on the background channel and adapts the result", () => {
    const h = harness();
    const notepad = {
      workspaceId: "w1",
      path: "/data/notepads/w1/notepad.md",
      directory: "/data/notepads/w1",
      revision: "r1",
      text: "",
    };
    try {
      h.ready();
      h.send({ type: "workspace.notepad.get.request", requestId: "notepad-1", workspaceId: "w1" });
      expect(h.last(3)).toMatchObject({
        method: "workspace.notepad.get.request",
        request_id: "notepad-1",
        params: { workspaceId: "w1" },
      });
      h.sockets[3].message({
        type: "response",
        request_id: "notepad-1",
        result: notepad,
      });
      expect(h.received.at(-1)).toEqual({
        type: "workspace.notepad.get.response",
        payload: { ...notepad, requestId: "notepad-1" },
      });
    } finally {
      h.transport.close();
    }
  });
  it("rejects the retired pairing offer even when an older host implements it", () => {
    const method = "daemon.get_pairing_offer.request";
    const h = harness([...Object.values(METHODS).map((spec) => spec.method), method]);
    try {
      h.ready();
      for (const capabilities of CHANNEL_CAPABILITIES) expect(capabilities).not.toContain(method);
      const sent = h.sockets.map((socket) => socket.send.mock.calls.length);
      expect(() => h.send({ type: method, requestId: "retired-pairing" })).toThrow(
        `No Rust daemon method mapping for ${method}`,
      );
      expect(h.sockets.map((socket) => socket.send.mock.calls.length)).toEqual(sent);
    } finally {
      h.transport.close();
    }
  });
  it("routes the local workspace reset method on the Git channel", () => {
    const method = "checkout.reset_workspace.request";
    const h = harness([...Object.values(METHODS).map((spec) => spec.method), method]);
    try {
      h.ready();
      expect(CHANNEL_CAPABILITIES[2]).toContain(method);
      h.send({
        type: "checkout.reset_workspace.request",
        requestId: "reset-1",
        cwd: "/workspace",
        workspaceId: "workspace-1",
        initialBranch: "initial-workspace",
      });
      expect(h.last(2)).toMatchObject({
        method,
        params: {
          cwd: "/workspace",
          workspaceId: "workspace-1",
          initialBranch: "initial-workspace",
        },
      });
    } finally {
      h.transport.close();
    }
  });
  it("waits for every handshake and keeps credentials out of subprotocols and URLs", () => {
    const h = harness();
    try {
      h.ready();
      expect(h.received).toHaveLength(1);
      expect(h.received[0]).toMatchObject({
        type: "status",
        payload: {
          serverId: "server",
          features: { directorySync: false },
        },
      });
      expect(h.base.mock.calls.every(([options]) => options.protocols === undefined)).toBe(true);
      expect(h.last(0)).toMatchObject({
        type: "hello",
        client_id: "test",
        protocol: { major: 1 },
      });
    } finally {
      h.transport.close();
    }
  });
  it("preserves native session search and workspace import targets", () => {
    const h = harness();
    try {
      h.ready();
      h.send({
        type: "provider.sessions.recent.list.request",
        requestId: "recent-sessions",
        cwd: "/repo",
        providers: ["codex"],
        query: "session title",
        limit: 15,
      });
      expect(h.last(METHODS["provider.sessions.recent.list.request"].channel)).toMatchObject({
        method: "provider.sessions.recent.list.request",
        params: { cwd: "/repo", providers: ["codex"], query: "session title", limit: 15 },
      });
      h.send({
        type: "agent.import.request",
        requestId: "import-session",
        providerId: "codex",
        providerHandleId: "native-session",
        cwd: "/repo",
        workspaceId: "wks_0123456789abcdef",
      });
      expect(h.last(METHODS["agent.import.request"].channel)).toMatchObject({
        method: "agent.import.request",
        params: {
          providerId: "codex",
          providerHandleId: "native-session",
          cwd: "/repo",
          workspaceId: "wks_0123456789abcdef",
        },
      });
    } finally {
      h.transport.close();
    }
  });
  it("correlates concurrent replies and sends params without envelope fields", () => {
    const h = harness();
    try {
      h.ready();
      h.send({ type: "project.list.request", requestId: "projects" });
      const first = h.last(1);
      h.send({
        type: "workspace.list.request",
        requestId: "workspaces",
      });
      const second = h.last(1);
      expect([first.request_id, second.request_id]).toEqual(["projects", "workspaces"]);
      expect(first.params).toEqual({});
      expect(second.method).toBe("workspace.list.request");
      h.sockets[1].message({
        type: "response",
        request_id: second.request_id,
        result: { entries: [] },
      });
      h.sockets[1].message({
        type: "response",
        request_id: first.request_id,
        result: { projects: [] },
      });
      expect(h.received.at(-1)).toMatchObject({
        type: "project.list.response",
        payload: { requestId: "projects" },
      });
      expect(h.received.at(-2)).toMatchObject({
        type: "workspace.list.response",
        payload: { requestId: "workspaces" },
      });
    } finally {
      h.transport.close();
    }
  });
  it("rejects a duplicate pending ID without replacing the original request", () => {
    const h = harness();
    try {
      h.ready();
      h.send({ type: "project.list.request", requestId: "shared-id" });
      expect(() => h.send({ type: "workspace.list.request", requestId: "shared-id" })).toThrow(
        "Duplicate pending Rust daemon request ID",
      );
      h.sockets[1].message({
        type: "response",
        request_id: "shared-id",
        result: { projects: [] },
      });
      expect(h.received.at(-1)).toMatchObject({
        type: "project.list.response",
        payload: { requestId: "shared-id" },
      });
      h.send({ type: "workspace.list.request", requestId: "shared-id" });
      expect(h.last(1).request_id).toBe("shared-id");
    } finally {
      h.transport.close();
    }
  });
  it("bootstraps SDK terminal subscriptions and routes updates without reconnecting", async () => {
    const h = harness();
    h.stopHello();
    const client = new DaemonClient({
      url: "ws://127.0.0.1:7316/v1/ws",
      clientId: "terminal-subscription-test",
      transportFactory: h.base,
      reconnect: { enabled: false },
    });
    try {
      const connected = client.connect();
      h.ready();
      await connected;
      const subscription = client.observeTerminals({
        cwd: "/workspace",
        workspaceId: "workspace",
      });
      const update = vi.fn();
      subscription.subscribe({ snapshot: () => {}, update });
      const request = h.last(0);
      expect(request.method).toBe("terminal.list.subscribe.request");
      const snapshot = {
        subscriptionId: "terminal-list",
        cwd: "/workspace",
        workspaceId: "workspace",
        terminals: [],
      };
      h.sockets[0].message({
        type: "response",
        request_id: request.request_id,
        result: snapshot,
      });
      await expect(subscription.ready).resolves.toMatchObject(snapshot);
      h.sockets[0].message({
        type: "event",
        method: "terminal.list.changed",
        params: snapshot,
      });
      expect(update).toHaveBeenCalledWith({
        type: "terminal.list.changed",
        payload: snapshot,
      });
      expect(client.isConnected).toBe(true);
      expect(h.sockets.every((socket) => socket.close.mock.calls.length === 0)).toBe(true);
      const released = subscription.release();
      await vi.waitFor(() => expect(h.last(0).method).toBe("subscription.release.request"));
      h.sockets[0].message({
        type: "response",
        request_id: h.last(0).request_id,
        result: { subscriptionId: "terminal-list", released: true },
      });
      await released;
    } finally {
      await client.close();
    }
  });
  it("releases each subscription on the socket that owns it", () => {
    const h = harness();
    try {
      h.ready();
      h.send({
        type: "workspace.label.list.request",
        requestId: "labels",
        subscribe: {},
      });
      h.sockets[1].message({
        type: "response",
        request_id: h.last(1).request_id,
        result: { subscriptionId: "label-sub", labels: [] },
      });
      h.send({
        type: "subscription.release.request",
        requestId: "release",
        subscriptionId: "label-sub",
      });
      expect(h.last(1)).toMatchObject({
        method: "subscription.release.request",
        params: { subscriptionId: "label-sub" },
      });
    } finally {
      h.transport.close();
    }
  });
  it("delivers server errors as correlated SDK errors and exposes unavailable methods immediately", () => {
    const h = harness(["project.list.request", "connection.ping"]);
    try {
      h.ready();
      h.send({ type: "project.list.request", requestId: "list" });
      h.sockets[1].message({
        type: "error",
        request_id: h.last(1).request_id,
        code: "registry_io",
        message: "Registry failed",
      });
      expect(h.received.at(-1)).toMatchObject({
        type: "rpc_error",
        payload: { requestId: "list", code: "registry_io" },
      });
      h.send({ type: "schedule.list.request", requestId: "schedule" });
      expect(h.received.at(-1)).toMatchObject({
        type: "rpc_error",
        payload: { requestId: "schedule", code: "not_implemented" },
      });
    } finally {
      h.transport.close();
    }
  });
  it("preserves permission identity and voice stream ownership", () => {
    const h = harness();
    try {
      h.ready();
      h.send({
        type: "agent.permission.resolve.request",
        requestId: "permission",
        agentId: "agent",
        response: { behavior: "allow" },
      });
      expect(h.last(0).params.requestId).toBe("permission");
      h.send({
        type: "dictation.stream.start",
        dictationId: "dictation",
        format: "audio/wav",
      });
      expect(h.last(0)).toMatchObject({
        type: "event",
        method: "dictation.stream.start",
        params: { dictationId: "dictation" },
      });
      h.sockets[0].message({
        type: "event",
        method: "dictation.stream.ack",
        params: { dictationId: "dictation", ackSeq: -1 },
      });
      expect(h.received.at(-1)).toMatchObject({ type: "dictation.stream.ack" });
    } finally {
      h.transport.close();
    }
  });
  it("routes terminal/file binary frames without corrupting them", () => {
    const h = harness();
    try {
      h.ready();
      const terminal = new Uint8Array([1, 2, 3]);
      const file = new Uint8Array([0x10, 2, 3]);
      h.transport.send(terminal);
      h.transport.send(file);
      expect(h.sockets[1].send).toHaveBeenLastCalledWith(terminal);
      expect(h.sockets[2].send).toHaveBeenLastCalledWith(file);
    } finally {
      h.transport.close();
    }
  });
  it("translates the SDK liveness ping and cleans every socket on partial failure", () => {
    const h = harness();
    h.ready();
    h.transport.send({ type: "connection.ping" });
    const ping = h.last(0);
    expect(ping.request_id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(ping.params.nonce).toBe(ping.request_id);
    h.sockets[0].message({
      type: "response",
      request_id: ping.request_id,
      result: { nonce: ping.params.nonce },
    });
    expect(h.received.at(-1)).toEqual({ type: "connection.pong" });
    h.sockets[2].end();
    expect(h.sockets.every((socket) => socket.close.mock.calls.length === 1)).toBe(true);
    expect(h.closed).toHaveBeenCalledTimes(1);
    expect(() => h.send({ type: "project.list.request" })).toThrow("closed");
  });
  it("keeps a GitHub clone pending through foreground verification on a nonce-only daemon", async () => {
    vi.useFakeTimers();
    const h = harness();
    h.stopHello();
    const client = new DaemonClient({
      url: "ws://127.0.0.1:7316/v1/ws",
      clientId: "clone-foreground",
      transportFactory: h.base,
      reconnect: { enabled: false },
    });
    try {
      const connected = client.connect();
      h.ready();
      await connected;
      const clone = client.cloneGithubProject(
        {
          repo: "https://github.com/acme/app.git",
          targetDirectory: "/repo/app",
          progress: true,
        },
        "clone",
      );
      const outcome = clone.then(
        (value) => ({ value }),
        (error: Error) => ({ error: error.message }),
      );
      await vi.advanceTimersByTimeAsync(0);
      const cloneRequest = h.last(0);
      expect(cloneRequest.method).toBe("project.github.clone.request");
      expect(cloneRequest.params).toMatchObject({
        repo: "https://github.com/acme/app.git",
        targetDirectory: "/repo/app",
        progress: true,
      });
      client.ensureConnected({ verify: true });
      await vi.advanceTimersByTimeAsync(0);
      const ping = h.last(0);
      expect(ping).toMatchObject({ type: "request", method: "connection.ping" });
      expect(ping.params).toEqual({ nonce: ping.request_id });
      h.sockets[0].message({
        type: "response",
        request_id: ping.request_id,
        result: { nonce: ping.params.nonce },
      });
      await vi.advanceTimersByTimeAsync(3000);
      const project = {
        projectId: "app",
        projectDisplayName: "app",
        projectRootPath: "/repo/app",
        projectKind: "git",
      };
      h.sockets[0].message({
        type: "response",
        request_id: cloneRequest.request_id,
        result: { repo: "acme/app", checkoutPath: "/repo/app", project, error: null },
      });
      await expect(outcome).resolves.toMatchObject({ value: { project, error: null } });
      expect(client.isConnected).toBe(true);
      expect(h.sockets.every((socket) => socket.close.mock.calls.length === 0)).toBe(true);
    } finally {
      await client.close();
      vi.useRealTimers();
    }
  });
  it("rejects mixed server instances and never reports a successful connection", () => {
    const h = harness();
    for (const socket of h.sockets) socket.open();
    for (const index of [0, 1])
      h.sockets[index].message({
        type: "server_info",
        info: {
          server_id: "server",
          instance_id: String(index),
          protocol: { major: 1, minor: 0 },
          implemented_capabilities: [],
        },
        negotiated_capabilities: [],
      });
    expect(h.received).toHaveLength(0);
    expect(h.errors).toHaveBeenCalledTimes(1);
    expect(h.sockets.every((socket) => socket.close.mock.calls.length === 1)).toBe(true);
  });
  it("closes every socket when only part of the handshake completes", () => {
    vi.useFakeTimers();
    const h = harness();
    try {
      h.sockets[0].open();
      vi.advanceTimersByTime(10001);
      expect(h.errors).toHaveBeenCalledTimes(1);
      expect(h.received).toHaveLength(0);
      expect(h.sockets.every((socket) => socket.close.mock.calls.length === 1)).toBe(true);
    } finally {
      h.transport.close();
      vi.useRealTimers();
    }
  });
  it("expires pending RPCs and ignores late replies", () => {
    vi.useFakeTimers();
    const h = harness();
    try {
      h.ready();
      h.send({ type: "project.list.request", requestId: "expired" });
      const id = h.last(1).request_id;
      vi.advanceTimersByTime(300001);
      expect(h.received.at(-1)).toMatchObject({
        type: "rpc_error",
        payload: { requestId: "expired", code: "timeout" },
      });
      const count = h.received.length;
      h.sockets[1].message({
        type: "response",
        request_id: id,
        result: { projects: [] },
      });
      expect(h.received).toHaveLength(count);
    } finally {
      h.transport.close();
      vi.useRealTimers();
    }
  });
  it.each([
    "agent.permission.resolve.request",
    "agent.message.send.request",
    "subscription.release.request",
  ])("does not stack generic admission retries for %s", (type) => {
    vi.useFakeTimers();
    const h = harness();
    try {
      h.ready();
      h.send({
        type,
        requestId: "one-attempt",
        agentId: "agent",
        subscriptionId: "interest",
        text: "message",
        response: { behavior: "allow" },
      });
      const sent = h.sockets[0].send.mock.calls.length;
      h.sockets[0].message({
        type: "error",
        request_id: "one-attempt",
        code: "resource_exhausted",
        message: "Busy",
        retryable: true,
      });
      expect(h.received.at(-1)).toMatchObject({
        type: "rpc_error",
        payload: { code: "resource_exhausted" },
      });
      vi.advanceTimersByTime(10_000);
      expect(h.sockets[0].send.mock.calls).toHaveLength(sent);
      expect(h.errors).not.toHaveBeenCalled();
    } finally {
      h.transport.close();
      vi.useRealTimers();
    }
  });
  it("retains a permission request for the full sixty-second confirmation budget", () => {
    vi.useFakeTimers();
    const h = harness();
    try {
      h.ready();
      const request = {
        type: "agent.permission.resolve.request",
        requestId: "permission",
        agentId: "agent",
        response: { behavior: "deny" },
      };
      h.send(request);
      vi.advanceTimersByTime(59_999);
      expect(h.received.at(-1)).not.toMatchObject({ type: "rpc_error" });
      vi.advanceTimersByTime(1);
      expect(h.received.at(-1)).toMatchObject({
        type: "rpc_error",
        payload: { requestId: "permission", code: "timeout" },
      });
      expect(() => h.send(request)).not.toThrow();
      expect(h.last(0)).toMatchObject({
        method: request.type,
        request_id: "permission",
        params: { agentId: "agent", requestId: "permission" },
      });
      h.sockets[0].message({ type: "response", request_id: "permission", result: {} });
      vi.advanceTimersByTime(5000);
      expect(h.received.filter((value) => object(value).type === "rpc_error")).toHaveLength(1);
    } finally {
      h.transport.close();
      expect(vi.getTimerCount()).toBe(0);
      vi.useRealTimers();
    }
  });
  it("preserves server identity and ownership in lifecycle status events", () => {
    const h = harness();
    try {
      h.ready();
      h.sockets[0].message({
        type: "event",
        method: "status.server_info",
        params: {
          subscriptionId: "lifecycle",
          info: { server_id: "server", version: "0.0.10", lifecycle: "draining" },
        },
      });
      expect(h.received.at(-1)).toMatchObject({
        type: "status",
        payload: {
          status: "server_info",
          serverId: "server",
          version: "0.0.10",
          subscriptionId: "lifecycle",
        },
      });
    } finally {
      h.transport.close();
    }
  });
});
describe("Browser host bridge", () => {
  it.each([false, true])(
    "sends workspaceScoped only to daemons that advertised it (%s)",
    (enabled) => {
      const h = harness();
      try {
        h.ready(undefined, enabled ? ["workspace-browser-tools-v1"] : []);
        h.send({
          type: "browser.host.register.request",
          requestId: "register",
          hostKind: "desktop",
          supportedCommands: ["snapshot"],
          workspaceScoped: true,
        });
        expect(
          h.last(METHODS["browser.host.register.request"].channel).params.workspaceScoped,
        ).toBe(enabled ? true : undefined);
      } finally {
        h.transport.close();
      }
    },
  );

  it("preserves server request fields and uses the payload requestId for callbacks", () => {
    const h = harness();
    try {
      h.ready();
      const channel = METHODS["browser.host.register.request"].channel;
      h.send({
        type: "browser.host.register.request",
        requestId: "register",
        hostKind: "desktop",
        supportedCommands: ["list_tabs"],
      });
      const registered = h.last(channel);
      h.sockets[channel].message({
        type: "response",
        request_id: registered.request_id,
        result: { subscriptionId: "host-lease" },
      });
      h.sockets[channel].message({
        type: "event",
        method: "browser.automation.execute.request",
        params: {
          subscriptionId: "host-lease",
          requestId: "browser-call",
          command: { command: "list_tabs", args: {} },
          workspaceId: "workspace",
        },
      });
      expect(h.received.at(-1)).toEqual({
        type: "browser.automation.execute.request",
        subscriptionId: "host-lease",
        requestId: "browser-call",
        command: { command: "list_tabs", args: {} },
        workspaceId: "workspace",
      });
      const payload = {
        requestId: "browser-call",
        ok: true,
        result: { command: "list_tabs", tabs: [] },
      };
      h.send({ type: "browser.automation.execute.response", payload });
      expect(h.last(channel)).toEqual({
        type: "response",
        method: "browser.automation.execute.response",
        request_id: "browser-call",
        params: payload,
      });
      h.send({
        type: "subscription.release.request",
        requestId: "release",
        subscriptionId: "host-lease",
      });
      expect(h.last(channel).method).toBe("subscription.release.request");
    } finally {
      h.transport.close();
    }
  });
});
describe("Rust admission retries", () => {
  it("retries a rejected busy read with the same correlation and returns its result", async () => {
    vi.useFakeTimers();
    const h = harness();
    try {
      h.ready();
      h.send({ type: "daemon.config.get.request", requestId: "config" });
      const wire = h.last(1);
      h.sockets[1].message({
        type: "error",
        request_id: wire.request_id,
        code: "resource_exhausted",
        message: "Busy",
        retryable: true,
      });
      expect(h.received).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(100);
      expect(h.last(1)).toEqual(wire);
      h.sockets[1].message({
        type: "response",
        request_id: wire.request_id,
        result: { config: { appendSystemPrompt: "saved" } },
      });
      expect(h.received.at(-1)).toMatchObject({
        type: "daemon.config.get.response",
        payload: {
          requestId: "config",
          config: { appendSystemPrompt: "saved" },
        },
      });
    } finally {
      h.transport.close();
      vi.useRealTimers();
    }
  });
  it("bounds retries and cancels pending retry timers on close", async () => {
    vi.useFakeTimers();
    const h = harness();
    try {
      h.ready();
      h.send({ type: "daemon.config.get.request", requestId: "config" });
      const wire = h.last(1);
      for (let attempt = 0; attempt < 6; attempt++) {
        h.sockets[1].message({
          type: "error",
          request_id: wire.request_id,
          code: "resource_exhausted",
          message: "Busy",
          retryable: true,
        });
        await vi.advanceTimersByTimeAsync(2000);
      }
      expect(h.received.at(-1)).toMatchObject({
        type: "rpc_error",
        payload: { code: "resource_exhausted" },
      });
      h.send({
        type: "daemon.config.get.request",
        requestId: "cancelled",
      });
      h.sockets[1].message({
        type: "error",
        request_id: h.last(1).request_id,
        code: "resource_exhausted",
        message: "Busy",
        retryable: true,
      });
      const sent = h.sockets[1].send.mock.calls.length;
      h.transport.close();
      await vi.advanceTimersByTimeAsync(1000);
      expect(h.sockets[1].send).toHaveBeenCalledTimes(sent);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      h.transport.close();
      vi.useRealTimers();
    }
  });
  it("keeps terminal event rejections in the session without reconnecting the host", () => {
    const h = harness();
    try {
      h.ready();
      expect(h.received[0]).toMatchObject({
        payload: {
          features: {
            "terminal-input-mode-replay": true,
            "terminal-size-ownership": true,
          },
        },
      });
      h.sockets[1].message({
        type: "error",
        request_id: null,
        code: "invalid_message",
        message: "Invalid terminal parameters",
        retryable: false,
      });
      expect(h.errors).not.toHaveBeenCalled();
      expect(h.closed).not.toHaveBeenCalled();
      expect(h.sockets.every((socket) => socket.close.mock.calls.length === 0)).toBe(true);
      expect(h.received.at(-1)).toMatchObject({
        type: "rpc_error",
        payload: {
          requestType: "terminal.input",
          code: "invalid_message",
          error: "Invalid terminal parameters",
        },
      });
      h.send({
        type: "daemon.get_status.request",
        requestId: "still-alive",
      });
      const sent = h.last(1);
      h.sockets[1].message({
        type: "response",
        request_id: sent.request_id,
        result: { serverId: "server" },
      });
      expect(h.received.at(-1)).toMatchObject({ payload: { requestId: "still-alive" } });
      h.sockets[1].error();
      expect(h.errors).toHaveBeenCalledOnce();
      expect(h.closed).toHaveBeenCalledOnce();
    } finally {
      h.transport.close();
    }
  });
  it("never retries a non-retryable error", async () => {
    vi.useFakeTimers();
    const h = harness();
    try {
      h.ready();
      h.send({ type: "daemon.config.get.request", requestId: "config" });
      const sent = h.sockets[1].send.mock.calls.length;
      h.sockets[1].message({
        type: "error",
        request_id: h.last(1).request_id,
        code: "resource_exhausted",
        message: "Busy",
        retryable: false,
      });
      await vi.advanceTimersByTimeAsync(5000);
      expect(h.sockets[1].send).toHaveBeenCalledTimes(sent);
      expect(h.received.at(-1)).toMatchObject({ type: "rpc_error" });
    } finally {
      h.transport.close();
      vi.useRealTimers();
    }
  });
});
it("account relay negotiates and routes every capability through one business socket", () => {
  const h = harness(undefined, "ait+desktop://account-relay/00000000-0000-4000-8000-000000000001");
  expect(h.sockets).toHaveLength(1);
  h.sockets[0].open();
  expect(h.last(0).required_capabilities).toEqual(["connection.single.v1"]);
  expect(h.last(0).capabilities.length).toBeGreaterThan(64);
  h.sockets[0].message({
    type: "server_info",
    info: {
      server_id: "server",
      instance_id: "instance",
      protocol: { major: 1, minor: 0 },
      implemented_capabilities: Object.values(METHODS).map((spec) => spec.method),
    },
    negotiated_capabilities: CHANNEL_CAPABILITIES.flat(),
  });
  h.transport.send(new Uint8Array([1, 2, 3]));
  h.transport.send(new Uint8Array([0x10, 2, 3]));
  expect(h.sockets[0].send).toHaveBeenLastCalledWith(new Uint8Array([0x10, 2, 3]));
  h.transport.close();
});
it("chunks canonical envelopes and consumes upload acknowledgements inside the SDK", async () => {
  const h = harness();
  h.ready(undefined, ["client-message-chunks-v1"]);
  const text = "x".repeat(2 * 1024 * 1024);
  h.send({ type: "agent.message.send.request", requestId: "large", agentId: "agent", text });
  const channel = METHODS["agent.message.send.request"].channel;
  const socket = h.sockets[channel];
  const pieces: Uint8Array[] = [];
  for (;;) {
    const bytes = socket.send.mock.lastCall![0] as Uint8Array;
    expect(bytes[0]).toBe(0x30);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const offset = view.getUint32(9) + bytes.length - 13;
    pieces.push(bytes.slice(13));
    socket.message({
      type: "event",
      method: "connection.chunk.ack",
      params: { id: view.getUint32(1), offset },
    });
    if (offset === view.getUint32(5)) break;
  }
  const joined = new Uint8Array(pieces.reduce((size, piece) => size + piece.length, 0));
  let offset = 0;
  for (const piece of pieces) {
    joined.set(piece, offset);
    offset += piece.length;
  }
  expect(JSON.parse(new TextDecoder().decode(joined))).toMatchObject({
    type: "request",
    method: "agent.message.send.request",
    request_id: "large",
    params: { text },
  });
  const upload = encodeFileTransferFrame({
    opcode: FileTransferOpcode.FileChunk,
    requestId: "upload",
    payload: new Uint8Array([1]),
  });
  h.transport.send(upload);
  const waiting = h.transport.drain!();
  const uploadChannel = METHODS["file.upload.request"].channel;
  expect(h.sockets[uploadChannel].send.mock.lastCall![0][0]).toBe(0x41);
  h.sockets[uploadChannel].message({
    type: "event",
    method: "connection.upload.ack",
    params: { requestId: "upload", opcode: 0x11 },
  });
  await waiting;
  expect(h.errors).not.toHaveBeenCalled();
  expect(
    h.received.filter((entry) => JSON.stringify(entry).includes("connection.chunk.ack")),
  ).toEqual([]);
  h.transport.close();
});

it("negotiates pinned PR reads and retries without changing their target", () => {
  const h = harness();
  try {
    h.ready();
    const target = {
      cwd: "/repo",
      expectedUrl: "https://github.com/acme/app/pull/11",
      headSha: "aaaa",
    };
    h.send({
      type: "checkout.pr.diff.request",
      requestId: "context",
      ...target,
      baseSha: "bbbb",
      path: "a.rs",
    });
    expect(h.last(4)).toMatchObject({
      method: "checkout.pr.diff.request",
      params: { ...target, baseSha: "bbbb", path: "a.rs" },
    });
    h.send({
      type: "checkout.pr.rerun.request",
      requestId: "retry",
      ...target,
      runId: 44,
      jobId: 51,
    });
    expect(h.last(4)).toMatchObject({
      method: "checkout.pr.rerun.request",
      params: { ...target, runId: 44, jobId: 51 },
    });
  } finally {
    h.transport.close();
  }
});
