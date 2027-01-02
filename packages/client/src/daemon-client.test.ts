import {
  decodeFileTransferFrame,
  encodeFileTransferFrame,
  encodeTerminalSnapshotPayload,
  encodeTerminalStreamFrame,
  FileTransferOpcode,
  TerminalStreamOpcode,
} from "@ait/protocol/binary-frames/index";
import { afterEach, expect, expectTypeOf, test, vi } from "vitest";
import { z } from "zod";
import {
  DaemonClient,
  AgentConfigUncertainError,
  type CreateAgentRequestOptions,
  type DaemonClientTrace,
  type DaemonTransport,
  type Logger,
} from "./daemon-client";
import type {
  AgentTimelineExportResult,
  AgentTimelineExportCancelResult,
} from "@ait/protocol/messages";

expectTypeOf<"getGitDiff" extends keyof DaemonClient ? true : false>().toEqualTypeOf<false>();
expectTypeOf<
  "getHighlightedDiff" extends keyof DaemonClient ? true : false
>().toEqualTypeOf<false>();
expectTypeOf<
  "exploreFileSystem" extends keyof DaemonClient ? true : false
>().toEqualTypeOf<false>();

const retiredSdkMethods = [
  "connectHub",
  "updateHubPermissions",
  "getHubStatus",
  "disconnectHub",
  "getPluginCatalog",
  "listPlugins",
  "getPluginLogs",
  "installDirectoryPlugin",
  "installPluginSource",
  "getPluginSourceStatus",
  "previewPluginUpdates",
  "applyPluginUpdates",
  "updatePluginSources",
  "inspectDirectoryPlugin",
  "reloadPlugin",
  "enablePlugin",
  "disablePlugin",
  "removePlugin",
  "invokePluginRpc",
] as const;

expectTypeOf<
  Extract<(typeof retiredSdkMethods)[number], keyof DaemonClient>
>().toEqualTypeOf<never>();

test.each(retiredSdkMethods)("no longer exposes the retired SDK method %s", (method) => {
  expect(method in DaemonClient.prototype).toBe(false);
});

test("subscription failures identify the host and requested event categories", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "subscription-diagnostics",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen();
  await connected;
  const events = ["project.update", "script_status_update"] as const;
  const subscription = client.observeEvents([...events]);
  await vi.waitFor(() => expect(mock.sent).toHaveLength(1));
  const request = parseSentFrame(mock.sent[0]);
  mock.triggerMessage(
    wrapSessionMessage({
      type: "rpc_error",
      payload: {
        requestId: request.requestId,
        error: "Capability was not negotiated",
        code: "unsupported_capability",
      },
    }),
  );
  await expect(subscription.ready).rejects.toMatchObject({
    requestType: "session.events.set_subscription.request",
    eventTypes: events,
    code: "unsupported_capability",
  });
  await vi.waitFor(() =>
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        serverId: "srv_test_1",
        err: expect.objectContaining({ eventTypes: events, requestId: request.requestId }),
      }),
      "Subscription failed",
    ),
  );
});

test("reads Workspace targets with independent correlated responses", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "workspace-target",
    transportFactory: () => mock.transport,
    reconnect: { enabled: false },
    logger: createMockLogger(),
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen({ features: { workspaceTargetRead: true } });
  await connected;
  const first = client.getWorkspace("first");
  const second = client.getWorkspace("second");
  const requests = mock.sent.map(parseSentFrame);
  expect(requests.map((request) => [request.type, request.workspaceId])).toEqual([
    ["workspace.get.request", "first"],
    ["workspace.get.request", "second"],
  ]);
  for (const [index, state] of [
    [1, "archived"],
    [0, "missing"],
  ] as const) {
    const request = requests[index];
    mock.triggerMessage(
      wrapSessionMessage({
        type: "workspace.get.response",
        payload: {
          requestId: request.requestId,
          workspaceId: request.workspaceId,
          state,
          workspace: null,
          project: null,
        },
      }),
    );
  }
  expect(await first).toMatchObject({ workspaceId: "first", state: "missing" });
  expect(await second).toMatchObject({ workspaceId: "second", state: "archived" });
});

test.each([
  ["markdown", "conversation"],
  ["markdown", "timeline"],
  ["html", "conversation"],
  ["html", "timeline"],
] as const)("exports %s / %s with a typed single-use artifact", async (format, scope) => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "timeline-export",
    transportFactory: () => mock.transport,
    reconnect: { enabled: false },
    logger: createMockLogger(),
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen({ features: { agentTimelineExport: true } });
  await connected;
  const result = client.exportAgentTimeline("agent-1", { format, scope });
  expectTypeOf(result).toEqualTypeOf<Promise<AgentTimelineExportResult>>();
  const request = parseSentFrame(mock.sent[0]);
  expect(request).toEqual({
    type: "agent.timeline.export.request",
    requestId: expect.any(String),
    agentId: "agent-1",
    format,
    scope,
  });
  const artifact: AgentTimelineExportResult = {
    agentId: "agent-1",
    format,
    scope,
    source: "persisted_timeline",
    token: "single-use-token",
    fileName: format === "html" ? "timeline.html" : "timeline.md",
    mimeType: format === "html" ? "text/html" : "text/markdown",
    size: 1024,
    entries: 2,
    expiresAt: "2026-11-11T00:05:00Z",
  };
  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.timeline.export.response",
      payload: { ...artifact, requestId: request.requestId },
    }),
  );
  expect(await result).toEqual(artifact);
  const cancelled = client.cancelAgentTimelineExport("agent-1", artifact.token);
  expectTypeOf(cancelled).toEqualTypeOf<Promise<AgentTimelineExportCancelResult>>();
  const cancelRequest = parseSentFrame(mock.sent[1]);
  expect(cancelRequest).toEqual({
    type: "agent.timeline.export.cancel.request",
    requestId: expect.any(String),
    agentId: "agent-1",
    token: artifact.token,
  });
  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.timeline.export.cancel.response",
      payload: { requestId: cancelRequest.requestId, released: true },
    }),
  );
  expect(await cancelled).toEqual({ released: true });
  expect(mock.sent).toHaveLength(2);
});

test.each([undefined, false])(
  "does not export or cancel on an unsupported host (%s)",
  async (supported) => {
    const mock = createMockTransport();
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "export-old-host",
      transportFactory: () => mock.transport,
      reconnect: { enabled: false },
      logger: createMockLogger(),
    });
    clients.push(client);
    const connected = client.connect();
    mock.triggerOpen({ features: { agentTimelineExport: supported } });
    await connected;
    await expect(
      client.exportAgentTimeline("agent-1", { format: "markdown", scope: "conversation" }),
    ).rejects.toMatchObject({ code: "unsupported_capability" });
    await expect(client.cancelAgentTimelineExport("agent-1", "token")).rejects.toMatchObject({
      code: "unsupported_capability",
    });
    expect(mock.sent).toHaveLength(0);
  },
);

test.each(["not_found", "expired", "resource_exhausted"])(
  "does not retry or regenerate after export failure %s",
  async (code) => {
    const mock = createMockTransport();
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "export-failure",
      transportFactory: () => mock.transport,
      reconnect: { enabled: false },
      logger: createMockLogger(),
    });
    clients.push(client);
    const connected = client.connect();
    mock.triggerOpen({ features: { agentTimelineExport: true } });
    await connected;
    for (const result of [
      () => client.exportAgentTimeline("agent-1", { format: "html", scope: "timeline" }),
      () => client.cancelAgentTimelineExport("agent-1", "expired-token"),
    ]) {
      const pending = result();
      const request = parseSentFrame(mock.sent.at(-1)!);
      mock.triggerMessage(
        wrapSessionMessage({
          type: "rpc_error",
          payload: { requestId: request.requestId, code, error: "Export failed" },
        }),
      );
      await expect(pending).rejects.toMatchObject({ code });
    }
    expect(mock.sent.map((frame) => parseSentFrame(frame).type)).toEqual([
      "agent.timeline.export.request",
      "agent.timeline.export.cancel.request",
    ]);
  },
);

test("sends child guidance and stop with typed receipts and revision fences", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "child-controls",
    transportFactory: () => mock.transport,
    reconnect: { enabled: false },
    logger: createMockLogger(),
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen({ features: { subagentControls: true } });
  await connected;
  const pendingGuide = client.guideSubagent("parent", "child", "  proceed\n", {
    expectedRevision: 4,
  });
  const guide = parseSentFrame(mock.sent[0]);
  expect(guide).toMatchObject({
    type: "agent.subagents.guide.request",
    parentAgentId: "parent",
    childAgentId: "child",
    message: "  proceed\n",
    expectedRevision: 4,
  });
  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.subagents.guide.response",
      payload: {
        requestId: guide.requestId,
        parentAgentId: "parent",
        childAgentId: "child",
        disposition: "accepted",
        error: null,
      },
    }),
  );
  expect(await pendingGuide).toMatchObject({ disposition: "accepted" });
  const pendingStop = client.stopSubagent("parent", "child", { expectedRevision: 4 });
  const stop = parseSentFrame(mock.sent[1]);
  expect(stop).toMatchObject({
    type: "agent.subagents.stop.request",
    parentAgentId: "parent",
    childAgentId: "child",
    expectedRevision: 4,
  });
  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.subagents.stop.response",
      payload: {
        requestId: stop.requestId,
        parentAgentId: "parent",
        childAgentId: "child",
        disposition: "not_running",
        error: null,
      },
    }),
  );
  expect(await pendingStop).toMatchObject({ disposition: "not_running" });
});

test.each([undefined, false])(
  "old host rejects child controls without sending (%s)",
  async (supported) => {
    const mock = createMockTransport();
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "child-controls-old",
      transportFactory: () => mock.transport,
      reconnect: { enabled: false },
      logger: createMockLogger(),
    });
    clients.push(client);
    const connected = client.connect();
    mock.triggerOpen({ features: { subagentControls: supported } });
    await connected;
    await expect(client.guideSubagent("parent", "child", "hello")).rejects.toMatchObject({
      code: "unsupported_capability",
    });
    await expect(client.stopSubagent("parent", "child")).rejects.toMatchObject({
      code: "unsupported_capability",
    });
    expect(mock.sent).toHaveLength(0);
  },
);

function createMockLogger() {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

interface TraceRecord {
  phase: "begin" | "end";
  name?: string;
  args?: Record<string, string>;
}

function createTraceRecorder(): { trace: DaemonClientTrace; records: TraceRecord[] } {
  const records: TraceRecord[] = [];
  return {
    trace: {
      isEnabled: () => true,
      beginSection: (name, args) => records.push({ phase: "begin", name, args }),
      endSection: () => records.push({ phase: "end" }),
    },
    records,
  };
}

function createMockTransport() {
  const sent: Array<string | Uint8Array | ArrayBuffer> = [];

  let onMessage: (data: unknown) => void = () => {};
  let onOpen: () => void = () => {};
  let onClose: (_event?: unknown) => void = () => {};
  let onError: (_event?: unknown) => void = () => {};
  let serverInfoOrdinal = 1;

  const transport: DaemonTransport = {
    send: (data) => {
      sent.push(data);
      if (typeof data !== "string") {
        return;
      }
      const frame = JSON.parse(data) as { type?: string };
      if (frame.type === "connection.ping") {
        onMessage(JSON.stringify({ type: "connection.pong" }));
      }
    },
    close: () => {},
    onMessage: (handler) => {
      onMessage = (data) => handler(data, typeof data !== "string");
      return () => {};
    },
    onOpen: (handler) => {
      onOpen = handler;
      return () => {};
    },
    onClose: (handler) => {
      onClose = handler;
      return () => {};
    },
    onError: (handler) => {
      onError = handler;
      return () => {};
    },
  };

  return {
    transport,
    sent,
    triggerOpen: (options?: {
      preserveSent?: boolean;
      features?: Record<string, boolean>;
      version?: string;
    }) => {
      onOpen();
      if (!options?.preserveSent) {
        // Ignore HELLO handshake payloads in assertions.
        sent.length = 0;
      }
      onMessage(
        JSON.stringify({
          type: "session",
          message: {
            type: "status",
            payload: {
              status: "server_info",
              serverId: `srv_test_${serverInfoOrdinal++}`,
              hostname: null,
              version: options?.version ?? null,
              features: options?.features ?? { ownedSubscriptions: true },
            },
          },
        }),
      );
    },
    triggerClose: (event?: unknown) => onClose(event),
    triggerError: (event?: unknown) => onError(event),
    triggerMessage: (data: unknown) => onMessage(data),
  };
}

function wrapSessionMessage(message: unknown): string {
  return JSON.stringify({
    type: "session",
    message,
  });
}

function assertStr(data: string | Uint8Array | ArrayBuffer | undefined): string {
  if (typeof data !== "string") throw new Error("Expected string frame");
  return data;
}

function assertUint8Array(data: string | Uint8Array | ArrayBuffer | undefined): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  throw new Error("Expected binary frame");
}

function parseSentFrame(
  data: string | Uint8Array | ArrayBuffer | undefined,
): Record<string, unknown> {
  return z
    .object({
      type: z.literal("session"),
      message: z.record(z.string(), z.unknown()),
    })
    .parse(JSON.parse(assertStr(data))).message;
}

function respondToScheduleRequest(
  mock: ReturnType<typeof createMockTransport>,
  request: Record<string, unknown>,
): void {
  const responseType =
    request.type === "schedule.create.request"
      ? "schedule.create.response"
      : "schedule.update.response";

  mock.triggerMessage(
    wrapSessionMessage({
      type: responseType,
      payload: {
        requestId: request.requestId,
        schedule: null,
        error: null,
      },
    }),
  );
}

const clients: DaemonClient[] = [];

afterEach(async () => {
  await Promise.all(clients.map((client) => client.close()));
  clients.length = 0;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("connect retries after the transport factory fails synchronously", async () => {
  const mock = createMockTransport();
  let attempts = 0;
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "retry_after_factory_failure",
    transportFactory: () => {
      if (++attempts === 1) throw new Error("Transport temporarily unavailable");
      return mock.transport;
    },
    reconnect: { enabled: false },
    logger: createMockLogger(),
  });
  clients.push(client);

  await expect(client.connect()).rejects.toThrow("Transport temporarily unavailable");
  const retry = client.connect();
  void retry.catch(() => {});
  expect(attempts).toBe(2);
  mock.triggerOpen();
  await retry;
  expect(client.getConnectionState().status).toBe("connected");
});

test("traces SDK messages without reparsing JSON", async () => {
  const mock = createMockTransport();
  const recorder = createTraceRecorder();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "trace_unit_test",
    transportFactory: () => mock.transport,
    reconnect: { enabled: false },
    trace: recorder.trace,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen({ preserveSent: true });
  await connectPromise;

  expect(recorder.records).toEqual([
    {
      phase: "begin",
      name: "paseo.ws.message.outbound",
      args: { envelopeType: "hello", messageType: "hello" },
    },
    { phase: "end" },
    {
      phase: "begin",
      name: "paseo.ws.message.inbound",
      args: { envelopeType: "session", messageType: "status" },
    },
    { phase: "end" },
  ]);
});

test.each([
  { receipts: false, structured: false },
  { receipts: true, structured: false },
  { receipts: false, structured: true },
  { receipts: true, structured: true },
])(
  "legacy creation preserves the original payload with receipts=$receipts, structured=$structured",
  async ({ receipts, structured }) => {
    const transport = createMockTransport();
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "receipt-gate",
      transportFactory: () => transport.transport,
      reconnect: { enabled: false },
    });
    clients.push(client);
    const connecting = client.connect();
    transport.triggerOpen({ features: { agentRequestReceipts: receipts } });
    await connecting;
    const input: CreateAgentRequestOptions = {
      config: {
        provider: "codex",
        cwd: "/project",
        title: "Explicit title",
        model: "gpt-5",
        modeId: "full-access",
      },
      workspaceId: "workspace",
      callerAgentId: "parent",
      env: { CREATION_CONTEXT: "preserved" },
      labels: { source: "test" },
      idempotencyKey: "creation",
      clientMessageId: "first-message",
      initialPrompt: "Start this agent",
      images: [{ data: "aGVsbG8=", mimeType: "image/png" }],
      attachments: [
        {
          type: "github_pr",
          mimeType: "application/github-pr",
          number: 123,
          title: "Review this PR",
          url: "https://github.com/getpaseo/paseo/pull/123",
        },
      ],
      ...(structured ? { outputSchema: { type: "object" } } : {}),
    };
    const created = client.createAgent(input);
    void created.catch(() => {});
    const duplicate = client.createAgent(input);
    void duplicate.catch(() => {});
    expect(transport.sent).toHaveLength(1);
    const request = parseSentFrame(transport.sent[0]);
    expect(request).toMatchObject({
      type: "agent.create.request",
      config: input.config,
      workspaceId: input.workspaceId,
      callerAgentId: input.callerAgentId,
      env: input.env,
      labels: input.labels,
      clientMessageId: input.clientMessageId,
      initialPrompt: input.initialPrompt,
      images: input.images,
      attachments: input.attachments,
      ...(structured ? { outputSchema: input.outputSchema } : {}),
    });
    expect(request).not.toHaveProperty("idempotencyKey");
    transport.triggerMessage(
      wrapSessionMessage({
        type: "agent.create.response",
        payload: {
          agent: null,
          requestId: request.requestId,
          error: "Provider failed",
        },
      }),
    );
    await expect(created).rejects.toThrow("Provider failed");
    await expect(duplicate).rejects.toThrow("Provider failed");
  },
);

test.each([false, true])(
  "legacy workspace creation preserves availability with receipt support=%s",
  async (receipts) => {
    const transport = createMockTransport();
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "legacy-workspace",
      transportFactory: () => transport.transport,
      reconnect: { enabled: false },
    });
    clients.push(client);
    const connecting = client.connect();
    transport.triggerOpen({ features: { workspaceRequestReceipts: receipts } });
    await connecting;
    const input = {
      source: { kind: "directory" as const, path: "/project" },
      idempotencyKey: "workspace",
    };
    const created = client.createWorkspace(input);
    void created.catch(() => {});
    const duplicate = client.createWorkspace(input);
    void duplicate.catch(() => {});
    expect(transport.sent).toHaveLength(1);
    const request = parseSentFrame(transport.sent[0]);
    expect(request).toMatchObject({ type: "workspace.create.request", source: input.source });
    expect(request.idempotencyKey).toBe(receipts ? input.idempotencyKey : undefined);
    transport.triggerMessage(
      wrapSessionMessage({
        type: "workspace.create.response",
        payload: {
          requestId: request.requestId,
          workspace: null,
          error: "Directory unavailable",
          setupTerminalId: null,
        },
      }),
    );
    await expect(created).resolves.toMatchObject({ error: "Directory unavailable" });
    await expect(duplicate).resolves.toMatchObject({ error: "Directory unavailable" });
  },
);

test.each(["agent", "workspace"] as const)(
  "a lost legacy %s response is not automatically replayed on reconnect",
  async (kind) => {
    const transport = createMockTransport();
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "legacy-disconnect",
      transportFactory: () => transport.transport,
      reconnect: { enabled: false },
    });
    clients.push(client);
    const connecting = client.connect();
    transport.triggerOpen({ features: {} });
    await connecting;
    const creation =
      kind === "agent"
        ? client.createAgent({
            provider: "codex",
            cwd: "/project",
            initialPrompt: "Start once",
            idempotencyKey: "intent",
          })
        : client.createWorkspace({
            source: { kind: "directory", path: "/project" },
            idempotencyKey: "intent",
          });
    void creation.catch(() => {});
    expect(transport.sent).toHaveLength(1);
    transport.triggerClose({ code: 1006, reason: "Connection lost after dispatch" });
    await expect(creation).rejects.toThrow();
    const reconnecting = client.connect();
    transport.triggerOpen({ features: {} });
    await reconnecting;
    expect(transport.sent).toEqual([]);
  },
);

test("timeline observation consumes broadcasts from a host without selective delivery", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "timeline_legacy",
    transportFactory: () => mock.transport,
    reconnect: { enabled: false },
  });
  clients.push(client);
  const connecting = client.connect();
  mock.triggerOpen({ features: {} });
  await connecting;
  const observation = client.observeTimeline(["agent"]);
  await expect(observation.ready).resolves.toMatchObject({ agentIds: ["agent"] });
  const updates: unknown[] = [];
  observation.subscribe({ snapshot: () => {}, update: (message) => updates.push(message) });
  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.stream",
      payload: {
        agentId: "agent",
        timestamp: "2026-09-11T00:00:00Z",
        event: { type: "turn_completed", provider: "codex" },
      },
    }),
  );
  expect(updates).toEqual([expect.objectContaining({ type: "agent.stream" })]);
  await observation.release();
  expect(mock.sent).toEqual([]);
});

const noopLogger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

type PongMode = { kind: "answer"; delayMs: number } | { kind: "silent" };

class FakeDaemon {
  private onMessage: (data: unknown) => void = () => {};
  private onOpen: () => void = () => {};
  private onClose: (event?: unknown) => void = () => {};
  private onError: (event?: unknown) => void = () => {};
  private pongMode: PongMode = { kind: "answer", delayMs: 0 };
  private withheldPongs = 0;
  private pingsSentAt: number[] = [];
  private closeEvents: Array<{ code?: number; reason?: string }> = [];

  readonly transport: DaemonTransport = {
    send: (data) => {
      if (typeof data !== "string") {
        return;
      }
      const frame = JSON.parse(data) as {
        type?: string;
        message?: { type?: string; requestId: string; clientSentAt: number };
      };
      const sessionPing =
        frame.type === "session" && frame.message?.type === "connection.ping"
          ? frame.message
          : null;
      if (frame.type !== "connection.ping" && !sessionPing) {
        return;
      }
      this.pingsSentAt.push(performance.now());
      if (this.withheldPongs > 0) {
        this.withheldPongs -= 1;
        return;
      }
      if (this.pongMode.kind === "silent") {
        return;
      }
      const pong = sessionPing
        ? wrapSessionMessage({
            type: "connection.pong",
            payload: {
              ...sessionPing,
              serverReceivedAt: Date.now(),
              serverSentAt: Date.now(),
            },
          })
        : JSON.stringify({ type: "connection.pong" });
      if (this.pongMode.delayMs === 0) {
        this.onMessage(pong);
        return;
      }
      setTimeout(() => {
        this.onMessage(pong);
      }, this.pongMode.delayMs);
    },
    close: (code?: number, reason?: string) => {
      this.closeEvents.push({ code, reason });
    },
    onMessage: (handler) => {
      this.onMessage = (data) => handler(data, typeof data !== "string");
      return () => {};
    },
    onOpen: (handler) => {
      this.onOpen = handler;
      return () => {};
    },
    onClose: (handler) => {
      this.onClose = handler;
      return () => {};
    },
    onError: (handler) => {
      this.onError = handler;
      return () => {};
    },
  };

  openConnection(): void {
    this.onOpen();
    this.onMessage(
      JSON.stringify({
        type: "session",
        message: {
          type: "status",
          payload: {
            status: "server_info",
            serverId: "srv_heartbeat_test",
            hostname: null,
            version: null,
          },
        },
      }),
    );
  }

  daemonAnswersPingsAfter(delay: "fast" | `${number}s`): void {
    this.pongMode = {
      kind: "answer",
      delayMs: delay === "fast" ? 0 : Number.parseFloat(delay) * 1000,
    };
  }

  daemonGoesSilent(): void {
    this.pongMode = { kind: "silent" };
  }

  daemonWithholdsNextPongThenAnswersFast(): void {
    this.withheldPongs += 1;
    this.daemonAnswersPingsAfter("fast");
  }

  daemonClosesWith(reason: string): void {
    this.onClose({ reason });
  }

  triggerError(event?: unknown): void {
    this.onError(event);
  }

  pingTimestamps(): string[] {
    return this.pingsSentAt.map((timestamp) => `${timestamp / 1000}s`);
  }

  teardownCount(): number {
    return this.closeEvents.filter((event) => event.reason === "Liveness check timed out").length;
  }

  closesFromClient(): Array<{ code?: number; reason?: string }> {
    return this.closeEvents;
  }
}

class DaemonClientSession {
  private readonly daemon = new FakeDaemon();
  private readonly client: DaemonClient;

  constructor() {
    this.client = new DaemonClient({
      url: "ws://test",
      clientId: "clsk_heartbeat_test",
      logger: noopLogger,
      reconnect: { enabled: false },
      transportFactory: () => this.daemon.transport,
    });
    clients.push(this.client);
  }

  async connect(): Promise<void> {
    const connection = this.client.connect();
    this.daemon.openConnection();
    await connection;
  }

  async advance(ms: number): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms);
  }

  daemonAnswersPingsAfter(delay: "fast" | `${number}s`): void {
    this.daemon.daemonAnswersPingsAfter(delay);
  }

  daemonGoesSilent(): void {
    this.daemon.daemonGoesSilent();
  }

  daemonWithholdsNextPongThenAnswersFast(): void {
    this.daemon.daemonWithholdsNextPongThenAnswersFast();
  }

  daemonClosesWith(reason: string): void {
    this.daemon.daemonClosesWith(reason);
  }

  pingTimestamps(): string[] {
    return this.daemon.pingTimestamps();
  }

  state(): ReturnType<DaemonClient["getConnectionState"]> {
    return this.client.getConnectionState();
  }

  lastError(): string | null {
    return this.client.lastError;
  }

  teardownCount(): number {
    return this.daemon.teardownCount();
  }

  closesFromClient(): Array<{ code?: number; reason?: string }> {
    return this.daemon.closesFromClient();
  }

  lastLivenessRttMs(): number | null {
    return this.client.getLastLivenessRttMs();
  }

  measureLatency(input: { timeoutMs: number }): Promise<number> {
    return this.client.measureLatency(input);
  }
}

function useHeartbeatClock(): void {
  vi.useFakeTimers({
    toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"],
  });
}

test("sends checkout push without a target override", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "pr-push",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connection = client.connect();
  mock.triggerOpen();
  await connection;

  const response = client.checkoutPush("/repo");
  const request = parseSentFrame(mock.sent.at(-1));
  expect(request).toMatchObject({ type: "checkout.push.request", cwd: "/repo" });
  mock.triggerMessage(
    wrapSessionMessage({
      type: "checkout.push.response",
      payload: { cwd: "/repo", success: true, error: null, requestId: request.requestId },
    }),
  );
  await response;
});

test("dedupes in-flight checkout status requests per agentId", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const p1 = client.getCheckoutStatus("/tmp/project");
  const p2 = client.getCheckoutStatus("/tmp/project");

  expect(mock.sent).toHaveLength(1);

  const request = parseSentFrame(mock.sent[0]);

  const response = {
    type: "session",
    message: {
      type: "checkout.status.get.response",
      payload: {
        cwd: "/tmp/project",
        error: null,
        requestId: request.requestId,
        isGit: false,
        isManagedWorktree: false,
        repoRoot: null,
        currentBranch: null,
        isDirty: null,
        baseRef: null,
        aheadBehind: null,
        aheadOfOrigin: null,
        behindOfOrigin: null,
        hasRemote: false,
        remoteUrl: null,
      },
    },
  };

  mock.triggerMessage(JSON.stringify(response));
  const [r1, r2] = await Promise.all([p1, p2]);
  expect(r1).toMatchObject({
    cwd: "/tmp/project",
    requestId: request.requestId,
    isGit: false,
  });
  expect(r2).toMatchObject({
    cwd: "/tmp/project",
    requestId: request.requestId,
    isGit: false,
  });

  // After completion, a new call should issue a new request.
  const p3 = client.getCheckoutStatus("/tmp/project");
  expect(mock.sent).toHaveLength(2);

  const request2 = parseSentFrame(mock.sent[1]);

  mock.triggerMessage(
    JSON.stringify({
      ...response,
      message: {
        ...response.message,
        payload: { ...response.message.payload, requestId: request2.requestId },
      },
    }),
  );

  await expect(p3).resolves.toMatchObject({
    cwd: "/tmp/project",
    requestId: request2.requestId,
    isGit: false,
  });
});

test("passes password to the raw transport as an HTTP bearer header", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();
  const transportFactory = vi.fn(() => mock.transport);

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    password: "shared-secret",
    logger,
    reconnect: { enabled: false },
    transportFactory,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  expect(transportFactory).toHaveBeenCalledWith({
    url: "ws://test",
    headers: { Authorization: "Bearer shared-secret" },
  });
});

test("sends new-agent run options when creating schedules", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const createPromise = client.scheduleCreate({
    workspaceId: "wks-example",
    startAt: "2030-01-01T09:00:00.000Z",
    requestId: "request-1",
    prompt: "Run the task",
    cadence: { type: "cron", expression: "* * * * *" },
    target: {
      type: "new-agent",
      config: {
        provider: "claude",
        cwd: "/tmp/project",
        thinkingOptionId: "think-hard",
        archiveOnFinish: false,
        isolation: "worktree",
      },
    },
  });

  const request = parseSentFrame(mock.sent[0]);
  expect(request).toEqual({
    type: "schedule.create.request",
    workspaceId: "wks-example",
    startAt: "2030-01-01T09:00:00.000Z",
    requestId: "request-1",
    prompt: "Run the task",
    cadence: { type: "cron", expression: "* * * * *" },
    target: {
      type: "new-agent",
      config: {
        provider: "claude",
        cwd: "/tmp/project",
        thinkingOptionId: "think-hard",
        archiveOnFinish: false,
        isolation: "worktree",
      },
    },
  });

  respondToScheduleRequest(mock, request);
  await expect(createPromise).resolves.toEqual({
    requestId: "request-1",
    schedule: null,
    error: null,
  });
});

test("sends new-agent run options when updating schedules", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const updatePromise = client.scheduleUpdate({
    id: "schedule-1",
    requestId: "request-1",
    newAgentConfig: {
      thinkingOptionId: "think-hard",
      archiveOnFinish: false,
      isolation: "worktree",
    },
  });

  const request = parseSentFrame(mock.sent[0]);
  expect(request).toEqual({
    type: "schedule.update.request",
    requestId: "request-1",
    scheduleId: "schedule-1",
    newAgentConfig: {
      thinkingOptionId: "think-hard",
      archiveOnFinish: false,
      isolation: "worktree",
    },
  });

  respondToScheduleRequest(mock, request);
  await expect(updatePromise).resolves.toEqual({
    requestId: "request-1",
    schedule: null,
    error: null,
  });
});

test("preserves schedule scope and trigger fields across the transport", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen();
  await connected;
  const cadence = { type: "once" as const, at: "2030-01-01T09:00:00.000Z" };
  const target = { type: "agent" as const, agentId: "11111111-1111-4111-8111-111111111111" };
  const quotaFailureId = "22222222-2222-4222-8222-222222222222";
  const create = client.scheduleCreate({
    quotaFailureId,
    workspaceId: "wks-1",
    requestId: "create-1",
    prompt: "Review",
    cadence,
    target,
  });
  const created = parseSentFrame(mock.sent[0]);
  expect(created).toMatchObject({ workspaceId: "wks-1", cadence, target, quotaFailureId });
  respondToScheduleRequest(mock, created);
  await create;
  const update = client.scheduleUpdate({
    id: "schedule-1",
    requestId: "update-1",
    workspaceId: "wks-1",
    target,
    startAt: null,
  });
  const updated = parseSentFrame(mock.sent[1]);
  expect(updated).toMatchObject({ workspaceId: "wks-1", target, startAt: null });
  respondToScheduleRequest(mock, updated);
  await update;
  const list = client.scheduleList({ requestId: "list-1", workspaceId: "wks-1" });
  expect(parseSentFrame(mock.sent[2])).toEqual({
    type: "schedule.list.request",
    requestId: "list-1",
    workspaceId: "wks-1",
  });
  mock.triggerMessage(
    wrapSessionMessage({
      type: "schedule.list.response",
      payload: { requestId: "list-1", schedules: [], error: null },
    }),
  );
  await expect(list).resolves.toMatchObject({ schedules: [], error: null });
});

test("sends typed browser automation execute responses", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  client.sendBrowserAutomationExecuteResponse({
    type: "browser.automation.execute.response",
    payload: {
      requestId: "req-1",
      ok: true,
      result: { command: "list_tabs", tabs: [] },
    },
  });

  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "browser.automation.execute.response",
    payload: {
      requestId: "req-1",
      ok: true,
      result: { command: "list_tabs", tabs: [] },
    },
  });
});

test("does not reconnect after close when ensureConnected is called", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;
  expect(client.getConnectionState().status).toBe("connected");

  await client.close();
  expect(client.getConnectionState().status).toBe("disposed");

  client.ensureConnected();
  expect(client.getConnectionState().status).toBe("disposed");
});

test("ensureConnected reconnects immediately without leaving the scheduled retry armed", async () => {
  useHeartbeatClock();
  try {
    const first = createMockTransport();
    const second = createMockTransport();
    const third = createMockTransport();
    const transports = [first, second, third];
    let transportIndex = 0;
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "clsk_immediate_reconnect",
      reconnect: { enabled: true, baseDelayMs: 1_500, maxDelayMs: 1_500 },
      transportFactory: () => {
        const transport = transports[transportIndex];
        if (!transport) throw new Error("unexpected extra reconnect");
        transportIndex += 1;
        return transport.transport;
      },
    });
    clients.push(client);

    const initialConnect = client.connect();
    first.triggerOpen();
    await initialConnect;
    first.triggerClose({ code: 1001, reason: "app resumed" });
    expect(client.getConnectionState().status).toBe("disconnected");

    client.ensureConnected();
    expect(client.getConnectionState().status).toBe("connecting");
    expect(transportIndex).toBe(2);

    second.triggerOpen();
    expect(client.getConnectionState().status).toBe("connected");
    await vi.advanceTimersByTimeAsync(1_500);

    expect(client.getConnectionState().status).toBe("connected");
    expect(transportIndex).toBe(2);
  } finally {
    vi.useRealTimers();
  }
});

test("connect during a scheduled retry reconnects immediately without leaving the retry armed", async () => {
  useHeartbeatClock();
  try {
    const first = createMockTransport();
    const second = createMockTransport();
    const third = createMockTransport();
    const transports = [first, second, third];
    let transportIndex = 0;
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "clsk_explicit_reconnect",
      reconnect: { enabled: true, baseDelayMs: 1_500, maxDelayMs: 1_500 },
      transportFactory: () => {
        const transport = transports[transportIndex];
        if (!transport) throw new Error("unexpected extra reconnect");
        transportIndex += 1;
        return transport.transport;
      },
    });
    clients.push(client);

    const initialConnect = client.connect();
    first.triggerOpen();
    await initialConnect;
    first.triggerClose({ code: 1001, reason: "daemon restarted" });
    expect(client.getConnectionState().status).toBe("disconnected");

    const reconnect = client.connect();
    expect(client.getConnectionState().status).toBe("connecting");
    expect(transportIndex).toBe(2);

    second.triggerOpen();
    await reconnect;
    expect(client.getConnectionState().status).toBe("connected");
    await vi.advanceTimersByTimeAsync(1_500);

    expect(client.getConnectionState().status).toBe("connected");
    expect(transportIndex).toBe(2);
  } finally {
    vi.useRealTimers();
  }
});

test("disabling reconnect cancels a pending retry until explicitly resumed", async () => {
  useHeartbeatClock();
  try {
    const first = createMockTransport();
    const second = createMockTransport();
    const transports = [first, second];
    let transportIndex = 0;
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "clsk_paused_reconnect",
      reconnect: { enabled: true, baseDelayMs: 1_500, maxDelayMs: 1_500 },
      transportFactory: () => {
        const transport = transports[transportIndex];
        if (!transport) throw new Error("unexpected extra reconnect");
        transportIndex += 1;
        return transport.transport;
      },
    });
    clients.push(client);

    const initialConnect = client.connect();
    first.triggerOpen();
    await initialConnect;
    first.triggerClose({ code: 1001, reason: "app backgrounded" });

    client.setReconnectEnabled(false);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(client.getConnectionState().status).toBe("disconnected");
    expect(transportIndex).toBe(1);

    client.setReconnectEnabled(true);
    client.ensureConnected();
    expect(client.getConnectionState().status).toBe("connecting");
    expect(transportIndex).toBe(2);
  } finally {
    vi.useRealTimers();
  }
});

test("keeps the transport connected when a session RPC ping times out", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;
  expect(client.getConnectionState().status).toBe("connected");

  await expect(client.ping({ timeoutMs: 1 })).rejects.toThrow("Timeout waiting for message");

  expect(client.getConnectionState().status).toBe("connected");
});

test("waits for the daemon to acknowledge push token revocation", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_push_revocation",
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connectPromise = client.connect();
  mock.triggerOpen({ features: { pushTokenRevocation: true } });
  await connectPromise;

  const revocation = client.unregisterPushToken("ExponentPushToken[test-device]");
  const request = parseSentFrame(mock.sent.at(-1));
  expect(request).toMatchObject({
    type: "push.unregister.request",
    token: "ExponentPushToken[test-device]",
  });
  mock.triggerMessage(
    wrapSessionMessage({
      type: "push.unregister.response",
      payload: { requestId: request.requestId },
    }),
  );

  await revocation;
});

test("bounds the wait for push token revocation", async () => {
  useHeartbeatClock();
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_push_revocation_timeout",
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connectPromise = client.connect();
  mock.triggerOpen({ features: { pushTokenRevocation: true } });
  await connectPromise;

  const revocation = client.unregisterPushToken("ExponentPushToken[test-device]");
  const rejection = expect(revocation).rejects.toThrow("Timeout waiting for message (2000ms)");
  await vi.advanceTimersByTimeAsync(1_999);
  expect(client.getConnectionState().status).toBe("connected");

  await vi.advanceTimersByTimeAsync(1);
  await rejection;
  expect(client.getConnectionState().status).toBe("connected");
});

test("preset selection requires both host capabilities and preserves source", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "preset",
    transportFactory: () => mock.transport,
    reconnect: { enabled: false },
    logger: createMockLogger(),
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen({ features: { agentModelPresetSelection: true } });
  await connected;
  const pending = client.selectAgentModelPreset("agent", { name: "Work", source: "project" });
  const request = parseSentFrame(mock.sent[0]);
  expect(request).toMatchObject({
    type: "agent.model_preset.select.request",
    agentId: "agent",
    name: "Work",
    source: "project",
  });
  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.model_preset.select.response",
      payload: { requestId: request.requestId, agentId: "agent", accepted: true, error: null },
    }),
  );
  await expect(pending).resolves.toBeNull();
});

test("old hosts reject preset selection and preset creation before sending", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "old-preset",
    transportFactory: () => mock.transport,
    reconnect: { enabled: false },
    logger: createMockLogger(),
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen();
  await connected;
  await expect(
    client.selectAgentModelPreset("agent", { name: "Work", source: "ait" }),
  ).rejects.toThrow("Update the host");
  await expect(
    client.createAgent({
      provider: "omp",
      cwd: "/repo",
      modelPreset: { name: "Work", source: "ait", baseFeatureValues: {} },
    }),
  ).rejects.toThrow("Update the host");
  expect(mock.sent).toHaveLength(0);
});

test("preset context preserves the selected source from the owner-only response", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "preset-context",
    transportFactory: () => mock.transport,
    reconnect: { enabled: false },
    logger: createMockLogger(),
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen({ features: { agentModelPresetSelection: true } });
  await connected;
  const pending = client.getAgentModelPresetContext("agent");
  const request = parseSentFrame(mock.sent[0]);
  expect(request).toMatchObject({ type: "agent.model_preset.context.request", agentId: "agent" });
  const payload = {
    requestId: request.requestId,
    agentId: "agent",
    provider: "omp",
    presets: [{ name: "Work", source: "project", model: "fast" }],
    selectedModelPreset: { name: "Work", source: "project" },
    selectedAvailable: true,
    error: null,
  };
  mock.triggerMessage(wrapSessionMessage({ type: "agent.model_preset.context.response", payload }));
  expect(await pending).toEqual(payload);
});

test.each(["timeout", "disconnect"] as const)(
  "a configuration %s leaves the result unknown without retrying",
  async (failure) => {
    useHeartbeatClock();
    const mock = createMockTransport();
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "config-unknown",
      transportFactory: () => mock.transport,
      reconnect: { enabled: false },
      logger: createMockLogger(),
    });
    clients.push(client);
    const connected = client.connect();
    mock.triggerOpen();
    await connected;
    const pending = client.setAgentModel("agent", "model");
    const rejection = expect(pending).rejects.toBeInstanceOf(AgentConfigUncertainError);
    if (failure === "timeout") await vi.advanceTimersByTimeAsync(60_000);
    else mock.triggerClose({ code: 1006, reason: "connection lost" });
    await rejection;
    expect(
      mock.sent.filter(
        (frame) => JSON.parse(assertStr(frame)).message?.type === "agent.model.set.request",
      ),
    ).toHaveLength(1);
  },
);

test("defaults session RPC waiters to sixty seconds", async () => {
  useHeartbeatClock();
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const responsePromise = client.fetchAgent({
    agentId: "agent-1",
    requestId: "req-agent-1",
  });
  let settled = false;
  void responsePromise.then(
    () => {
      settled = true;
      return undefined;
    },
    () => {
      settled = true;
      return undefined;
    },
  );

  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "agent.get.request",
    requestId: "req-agent-1",
    agentId: "agent-1",
  });

  await vi.advanceTimersByTimeAsync(59_999);
  expect(settled).toBe(false);

  await vi.advanceTimersByTimeAsync(1);
  await expect(responsePromise).rejects.toThrow("Timeout waiting for message (60000ms)");
});

test("honors explicit fetchAgent timeout below the session RPC default", async () => {
  useHeartbeatClock();
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const responsePromise = client.fetchAgent({
    agentId: "agent-1",
    requestId: "req-agent-1",
    timeout: 5_000,
  });
  let settled = false;
  void responsePromise.then(
    () => {
      settled = true;
      return undefined;
    },
    () => {
      settled = true;
      return undefined;
    },
  );

  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "agent.get.request",
    requestId: "req-agent-1",
    agentId: "agent-1",
  });

  await vi.advanceTimersByTimeAsync(4_999);
  expect(settled).toBe(false);

  await vi.advanceTimersByTimeAsync(1);
  await expect(responsePromise).rejects.toThrow("Timeout waiting for message (5000ms)");
});

test("preserves legacy fetchAgent id overload", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const responsePromise = client.fetchAgent("agent-1", "req-agent-legacy");

  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "agent.get.request",
    requestId: "req-agent-legacy",
    agentId: "agent-1",
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.get.response",
      payload: {
        requestId: "req-agent-legacy",
        agent: null,
        project: null,
        error: "legacy fetch sentinel",
      },
    }),
  );

  await expect(responsePromise).rejects.toThrow("legacy fetch sentinel");
});

test("honors explicit fetchAgentTimeline timeout below the session RPC default", async () => {
  useHeartbeatClock();
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const responsePromise = client.fetchAgentTimeline("agent-1", {
    requestId: "req-timeline-1",
    direction: "tail",
    limit: 0,
    projection: "projected",
    timeout: 2_000,
  });
  let settled = false;
  void responsePromise.then(
    () => {
      settled = true;
      return undefined;
    },
    () => {
      settled = true;
      return undefined;
    },
  );

  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "agent.timeline.get.request",
    requestId: "req-timeline-1",
    agentId: "agent-1",
    direction: "tail",
    limit: 0,
    projection: "projected",
  });

  await vi.advanceTimersByTimeAsync(1_999);
  expect(settled).toBe(false);

  await vi.advanceTimersByTimeAsync(1);
  await expect(responsePromise).rejects.toThrow("Timeout waiting for message (2000ms)");
});

test("sends cached timeline preference only when enabled and preserves revalidation hints", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen();
  await connected;

  for (const allowCached of [true, false]) {
    const requestId = `cached-${allowCached}`;
    const read = client.fetchAgentTimeline("agent-1", {
      requestId,
      direction: "tail",
      limit: 40,
      allowCached,
    });
    expect(parseSentFrame(mock.sent.at(-1)!)).toEqual({
      type: "agent.timeline.get.request",
      agentId: "agent-1",
      requestId,
      direction: "tail",
      limit: 40,
      ...(allowCached ? { allowCached: true } : {}),
    });
    mock.triggerMessage(
      wrapSessionMessage({
        type: "agent.timeline.get.response",
        payload: {
          requestId,
          agentId: "agent-1",
          agent: null,
          direction: "tail",
          projection: "projected",
          epoch: "epoch",
          reset: false,
          staleCursor: false,
          gap: false,
          window: { minSeq: 0, maxSeq: 0, nextSeq: 1 },
          startCursor: null,
          endCursor: null,
          hasOlder: false,
          hasNewer: false,
          historyNeedsRefresh: allowCached,
          entries: [],
          error: null,
        },
      }),
    );
    await expect(read).resolves.toMatchObject({ historyNeedsRefresh: allowCached });
  }
});

test("lists the full agent prompt index", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const responsePromise = client.listAgentTimelinePrompts("agent-1", {
    requestId: "req-prompts-1",
  });

  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "agent.timeline.list_prompts.request",
    requestId: "req-prompts-1",
    agentId: "agent-1",
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.timeline.list_prompts.response",
      payload: {
        requestId: "req-prompts-1",
        agentId: "agent-1",
        epoch: "epoch-1",
        prompts: [{ seq: 1, timestamp: "2026-01-01T00:00:00.000Z", preview: "First prompt" }],
        error: null,
      },
    }),
  );

  await expect(responsePromise).resolves.toMatchObject({
    epoch: "epoch-1",
    prompts: [{ seq: 1, preview: "First prompt" }],
  });
});

test.each([true, false])(
  "uses unified Agent identity only when the host advertises it (%s)",
  async (supported) => {
    const mock = createMockTransport();
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "unified",
      logger: createMockLogger(),
      reconnect: { enabled: false },
      transportFactory: () => mock.transport,
    });
    clients.push(client);
    const connected = client.connect();
    mock.triggerOpen({ features: { unifiedSubagentAgents: supported } });
    await connected;
    const listing = client.fetchAgents({ requestId: "directory", scope: "active" });
    expect(parseSentFrame(mock.sent[0]).includeObserved).toBe(supported ? true : undefined);
    mock.triggerMessage(
      wrapSessionMessage({
        type: "agent.list.response",
        payload: {
          requestId: "directory",
          entries: [],
          pageInfo: { nextCursor: null, prevCursor: null, hasMore: false },
        },
      }),
    );
    await listing;
    const history = client.fetchAgentHistory({ requestId: "history" });
    expect(parseSentFrame(mock.sent[1]).includeObserved).toBe(supported ? true : undefined);
    mock.triggerMessage(
      wrapSessionMessage({
        type: "agent.history.get.response",
        payload: {
          requestId: "history",
          entries: [],
          pageInfo: { nextCursor: null, prevCursor: null, hasMore: false },
        },
      }),
    );
    await history;
    if (supported) {
      const resolved = client.listSubagents("parent", {
        requestId: "resolve",
        subagentId: "native-child",
      });
      expect(parseSentFrame(mock.sent[2])).toMatchObject({
        type: "agent.subagents.list.request",
        parentAgentId: "parent",
        subagentId: "native-child",
      });
      mock.triggerMessage(
        wrapSessionMessage({
          type: "agent.subagents.list.response",
          payload: { requestId: "resolve", parentAgentId: "parent", agents: [], error: null },
        }),
      );
      await expect(resolved).resolves.toMatchObject({ parentAgentId: "parent", agents: [] });
    }
  },
);

test("honors explicit fetchAgents timeout below the session RPC default", async () => {
  useHeartbeatClock();
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const responsePromise = client.fetchAgents({
    requestId: "req-agents-1",
    scope: "active",
    timeout: 1_200,
  });
  let settled = false;
  void responsePromise.then(
    () => {
      settled = true;
      return undefined;
    },
    () => {
      settled = true;
      return undefined;
    },
  );

  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "agent.list.request",
    requestId: "req-agents-1",
    scope: "active",
  });

  await vi.advanceTimersByTimeAsync(1_199);
  expect(settled).toBe(false);

  await vi.advanceTimersByTimeAsync(1);
  await expect(responsePromise).rejects.toThrow("Timeout waiting for message (1200ms)");
});

test("honors explicit getDaemonStatus timeout below the session RPC default", async () => {
  useHeartbeatClock();
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const responsePromise = client.getDaemonStatus({
    requestId: "req-daemon-status-1",
    timeout: 1_500,
  });
  let settled = false;
  void responsePromise.then(
    () => {
      settled = true;
      return undefined;
    },
    () => {
      settled = true;
      return undefined;
    },
  );

  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "daemon.get_status.request",
    requestId: "req-daemon-status-1",
  });

  await vi.advanceTimersByTimeAsync(1_499);
  expect(settled).toBe(false);

  await vi.advanceTimersByTimeAsync(1);
  await expect(responsePromise).rejects.toThrow("Timeout waiting for message (1500ms)");
});

test("keeps waitForAgentUpsert initial fetch inside the requested deadline", async () => {
  useHeartbeatClock();
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const waitPromise = client.waitForAgentUpsert("agent-1", () => false, 5_000);
  let settled = false;
  void waitPromise.then(
    () => {
      settled = true;
      return undefined;
    },
    () => {
      settled = true;
      return undefined;
    },
  );

  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "agent.get.request",
    requestId: expect.any(String),
    agentId: "agent-1",
  });

  await vi.advanceTimersByTimeAsync(4_999);
  expect(settled).toBe(false);

  await vi.advanceTimersByTimeAsync(1);
  await expect(waitPromise).rejects.toThrow("Timed out waiting for agent agent-1");
});

test("keeps default connect timeout shorter than session RPC waiters", async () => {
  useHeartbeatClock();
  try {
    const logger = createMockLogger();
    const mock = createMockTransport();

    const client = new DaemonClient({
      url: "ws://test",
      clientId: "clsk_unit_test",
      logger,
      reconnect: { enabled: false },
      transportFactory: () => mock.transport,
    });
    clients.push(client);

    let settled = false;
    const pendingConnect = client.connect().then(
      () => {
        settled = true;
        return { ok: true as const };
      },
      (error) => {
        settled = true;
        return { ok: false as const, error };
      },
    );

    await vi.advanceTimersByTimeAsync(14_999);
    expect(settled).toBe(false);
    expect(client.getConnectionState().status).toBe("connecting");

    await vi.advanceTimersByTimeAsync(1);
    const result = await pendingConnect;
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBeInstanceOf(Error);
      if (result.error instanceof Error) {
        expect(result.error.message).toContain("Connection timed out");
      }
    }
    expect(client.getConnectionState().status).toBe("disconnected");
  } finally {
    vi.useRealTimers();
  }
});

test.each([true, false])(
  "foreground recovery replaces a stalled handshake (automatic reconnect=%s)",
  async (enabled) => {
    useHeartbeatClock();
    const first = createMockTransport();
    const second = createMockTransport();
    const closed = vi.spyOn(first.transport, "close");
    const factory = vi.fn().mockReturnValueOnce(first.transport).mockReturnValue(second.transport);
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "stalled-resume",
      logger: noopLogger,
      connectTimeoutMs: 45_000,
      reconnect: { enabled },
      transportFactory: factory,
    });
    clients.push(client);
    const connection = client.connect();
    await vi.advanceTimersByTimeAsync(10_000);
    client.ensureConnected();
    expect(factory).toHaveBeenCalledOnce();
    client.ensureConnected({ verify: true });
    client.ensureConnected({ verify: true });
    expect(factory).toHaveBeenCalledTimes(2);
    expect(closed).toHaveBeenCalledOnce();
    // Adapters may already have queued callbacks even after listener removal.
    first.triggerOpen();
    first.triggerError(new Error("obsolete failure"));
    first.triggerClose({ code: 1006 });
    expect(second.sent).toEqual([]);
    expect(client.getConnectionState().status).toBe("connecting");
    second.triggerOpen();
    await connection;
    await vi.advanceTimersByTimeAsync(45_000);
    expect(factory).toHaveBeenCalledTimes(2);
    expect(client.getConnectionState().status).toBe("connected");
  },
);

test("foreground recovery lets a fresh handshake finish normally", async () => {
  useHeartbeatClock();
  const socket = createMockTransport();
  const factory = vi.fn(() => socket.transport);
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "fresh-resume",
    logger: noopLogger,
    transportFactory: factory,
  });
  clients.push(client);
  const connection = client.connect();
  await vi.advanceTimersByTimeAsync(2_999);
  client.ensureConnected({ verify: true });
  client.ensureConnected({ verify: true });
  expect(factory).toHaveBeenCalledOnce();
  socket.triggerOpen();
  await connection;
  expect(client.getConnectionState().status).toBe("connected");
});

test("foreground verification replaces a silently broken socket without waiting for heartbeats", async () => {
  useHeartbeatClock();
  const first = new FakeDaemon();
  const second = new FakeDaemon();
  first.daemonGoesSilent();
  let attempts = 0;
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "foreground-recovery",
    logger: noopLogger,
    transportFactory: () => (++attempts === 1 ? first : second).transport,
  });
  clients.push(client);
  const connection = client.connect();
  first.openConnection();
  await connection;

  client.ensureConnected({ verify: true });
  await vi.advanceTimersByTimeAsync(3_000);
  expect(attempts).toBe(2);
  second.openConnection();
  expect(client.getConnectionState()).toEqual({ status: "connected" });
});

test("foreground verification preserves a healthy socket and deduplicates simultaneous checks", async () => {
  useHeartbeatClock();
  const daemon = new FakeDaemon();
  daemon.daemonAnswersPingsAfter("0.1s");
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "healthy-resume",
    logger: noopLogger,
    transportFactory: () => daemon.transport,
  });
  clients.push(client);
  const connection = client.connect();
  daemon.openConnection();
  await connection;
  client.ensureConnected({ verify: true });
  client.ensureConnected({ verify: true });
  await vi.advanceTimersByTimeAsync(3_000);
  expect(client.getConnectionState()).toEqual({ status: "connected" });
  expect(daemon.pingTimestamps()).toEqual(["0s"]);
  expect(daemon.closesFromClient()).toEqual([]);
});

test("an obsolete foreground probe cannot close a replacement connection", async () => {
  useHeartbeatClock();
  const first = new FakeDaemon();
  const second = new FakeDaemon();
  first.daemonGoesSilent();
  let attempts = 0;
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "resume-race",
    logger: noopLogger,
    transportFactory: () => (++attempts === 1 ? first : second).transport,
  });
  clients.push(client);
  const connection = client.connect();
  first.openConnection();
  await connection;
  client.ensureConnected({ verify: true });
  first.daemonClosesWith("network changed");
  client.ensureConnected();
  second.openConnection();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(attempts).toBe(2);
  expect(client.getConnectionState()).toEqual({ status: "connected" });
  expect(second.closesFromClient()).toEqual([]);
});

test.each([true, false])(
  "foreground verification sends a fresh ping with its own deadline during a pending latency probe (healthy=%s)",
  async (healthy) => {
    useHeartbeatClock();
    const first = new FakeDaemon();
    const second = new FakeDaemon();
    first.daemonGoesSilent();
    let attempts = 0;
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "independent-foreground-probe",
      logger: noopLogger,
      transportFactory: () => (++attempts === 1 ? first : second).transport,
    });
    clients.push(client);
    const connection = client.connect();
    first.openConnection();
    await connection;
    const latency = client.measureLatency({ timeoutMs: 15_000 }).then(
      (rttMs) => ({ rttMs }),
      (error: Error) => ({ error: error.message }),
    );
    await vi.advanceTimersByTimeAsync(1_000);
    if (healthy) first.daemonAnswersPingsAfter("0.1s");

    client.ensureConnected({ verify: true });
    await vi.advanceTimersByTimeAsync(3_000);

    expect(first.pingTimestamps()).toEqual(["0s", "1s"]);
    if (healthy) {
      expect(attempts).toBe(1);
      expect(client.isConnected).toBe(true);
      expect(first.closesFromClient()).toEqual([]);
      await expect(latency).resolves.toEqual({ rttMs: 1_100 });
    } else {
      expect(attempts).toBe(2);
      second.openConnection();
      expect(client.isConnected).toBe(true);
      await expect(latency).resolves.toMatchObject({ error: expect.any(String) });
    }
  },
);

test("stays online through ten minutes of pongs that arrive five seconds late", async () => {
  useHeartbeatClock();
  const session = new DaemonClientSession();
  session.daemonAnswersPingsAfter("5.5s");

  await session.connect();
  await session.advance(10 * 60 * 1000);

  expect(session.state()).toEqual({ status: "connected" });
  expect(session.teardownCount()).toBe(0);
  expect(session.lastError()).toBeNull();
  expect(session.pingTimestamps().length).toBeGreaterThan(0);
  expect(session.lastLivenessRttMs()).toBe(5500);
});

test("tears down and reports a liveness timeout after the daemon goes silent for two cycles", async () => {
  useHeartbeatClock();
  const session = new DaemonClientSession();
  session.daemonGoesSilent();

  await session.connect();
  await session.advance(51_000);

  expect(session.state()).toEqual({
    status: "disconnected",
    reason: "Liveness check timed out (15000ms)",
  });
  expect(session.teardownCount()).toBe(1);
  expect(session.closesFromClient()).toEqual([{ code: 1000, reason: "Liveness check timed out" }]);
});

test("survives a single missed pong when answers resume", async () => {
  useHeartbeatClock();
  const session = new DaemonClientSession();
  session.daemonWithholdsNextPongThenAnswersFast();

  await session.connect();
  await session.advance(40_000);

  expect(session.state()).toEqual({ status: "connected" });
  expect(session.teardownCount()).toBe(0);
});

test("keeps the connection proven online from heartbeats alone when no other traffic flows", async () => {
  useHeartbeatClock();
  const session = new DaemonClientSession();
  session.daemonAnswersPingsAfter("fast");

  await session.connect();
  await session.advance(35_000);

  expect(session.state()).toEqual({ status: "connected" });
  expect(session.pingTimestamps()).toEqual(["10s", "20s", "30s"]);
});

test("starts pinging one interval after connecting and holds the cadence", async () => {
  useHeartbeatClock();
  const session = new DaemonClientSession();
  session.daemonAnswersPingsAfter("fast");

  await session.connect();
  await session.advance(9_999);
  expect(session.pingTimestamps()).toEqual([]);

  await session.advance(20_001);
  expect(session.pingTimestamps()).toEqual(["10s", "20s", "30s"]);
});

test("stops pinging once the connection is gone", async () => {
  useHeartbeatClock();
  const session = new DaemonClientSession();
  session.daemonAnswersPingsAfter("fast");

  await session.connect();
  await session.advance(10_000);
  session.daemonClosesWith("daemon shutting down");
  await session.advance(30_000);

  expect(session.pingTimestamps()).toEqual(["10s"]);
});

test("sends only one ping while a slow pong is still outstanding", async () => {
  useHeartbeatClock();
  const session = new DaemonClientSession();
  session.daemonAnswersPingsAfter("15.1s");

  await session.connect();
  await session.advance(20_000);

  expect(session.pingTimestamps()).toEqual(["10s"]);
});

test("reports the round-trip time of the last successful heartbeat", async () => {
  useHeartbeatClock();
  const session = new DaemonClientSession();
  session.daemonAnswersPingsAfter("2.3s");

  await session.connect();
  await session.advance(12_300);

  expect(session.lastLivenessRttMs()).toBe(2300);
});

test("treats a pong just under the timeout as alive and just over as a miss", async () => {
  useHeartbeatClock();
  const alive = new DaemonClientSession();
  alive.daemonAnswersPingsAfter("14.9s");

  await alive.connect();
  await alive.advance(24_900);

  expect(alive.state()).toEqual({ status: "connected" });

  const missed = new DaemonClientSession();
  missed.daemonAnswersPingsAfter("15.1s");

  await missed.connect();
  await missed.advance(25_000);

  expect(missed.state()).toEqual({ status: "connected" });
  expect(missed.lastLivenessRttMs()).toBeNull();
});

test("goes red with the daemon's reason when the connection is closed", async () => {
  useHeartbeatClock();
  const session = new DaemonClientSession();

  await session.connect();
  session.daemonClosesWith("Control unresponsive");

  expect(session.state()).toEqual({
    status: "disconnected",
    reason: "Control unresponsive",
  });
  expect(session.lastError()).toBe("Control unresponsive");
  expect(session.closesFromClient()).toEqual([]);
});

test("two candidate latency timeouts do not tear down the live connection", async () => {
  useHeartbeatClock();
  const session = new DaemonClientSession();
  session.daemonGoesSilent();

  await session.connect();
  const firstMeasurement = session.measureLatency({ timeoutMs: 1000 });
  const firstMeasurementError = firstMeasurement.then(
    () => null,
    (error) => error,
  );
  await session.advance(1000);

  await expect(firstMeasurementError).resolves.toEqual(
    expect.objectContaining({
      message: "Latency measurement timed out (1000ms)",
    }),
  );

  const secondMeasurement = session.measureLatency({ timeoutMs: 1000 });
  const secondMeasurementError = secondMeasurement.then(
    () => null,
    (error) => error,
  );
  await session.advance(1000);

  await expect(secondMeasurementError).resolves.toEqual(
    expect.objectContaining({
      message: "Latency measurement timed out (1000ms)",
    }),
  );
  expect(session.state()).toEqual({ status: "connected" });
  expect(session.teardownCount()).toBe(0);
  expect(session.pingTimestamps()).toEqual(["0s", "1s"]);
});

test("a candidate measurement that times out under a heartbeat tick does not count toward teardown", async () => {
  useHeartbeatClock();
  const session = new DaemonClientSession();
  session.daemonGoesSilent();

  await session.connect();

  // A candidate measurement is still in flight when the +10s heartbeat tick lands,
  // so the heartbeat shares the in-flight ping. Let the measurement time out.
  await session.advance(9_000);
  const measurement = session.measureLatency({ timeoutMs: 5_000 });
  const measurementError = measurement.then(
    () => null,
    (error) => error,
  );
  await session.advance(5_500);
  await expect(measurementError).resolves.toEqual(
    expect.objectContaining({ message: "Latency measurement timed out (5000ms)" }),
  );

  // The measurement timeout must not have been recorded as a liveness failure: a
  // single genuine heartbeat miss after it must still leave the connection up.
  await session.advance(25_000);

  expect(session.state()).toEqual({ status: "connected" });
  expect(session.teardownCount()).toBe(0);
});

test("file context action RPCs correlate success and error responses", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_context_actions",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const createPromise = client.createFileEntry({
    cwd: "/tmp/project",
    parentPath: "src",
    name: "new.ts",
    kind: "file",
  });
  const createRequest = parseSentFrame(mock.sent.at(-1));
  expect(createRequest).toEqual({
    type: "fs.entry.create.request",
    cwd: "/tmp/project",
    parentPath: "src",
    name: "new.ts",
    kind: "file",
    requestId: expect.any(String),
  });
  mock.triggerMessage(
    wrapSessionMessage({
      type: "fs.entry.create.response",
      payload: {
        cwd: "/tmp/project",
        parentPath: "src",
        path: "src/new.ts",
        success: true,
        error: null,
        requestId: createRequest.requestId,
      },
    }),
  );
  await expect(createPromise).resolves.toMatchObject({
    path: "src/new.ts",
    success: true,
    error: null,
  });

  const renamePromise = client.renameFileEntry({
    cwd: "/tmp/project",
    path: "src/new.ts",
    name: "existing.ts",
  });
  const renameRequest = parseSentFrame(mock.sent.at(-1));
  expect(renameRequest).toMatchObject({
    type: "fs.entry.rename.request",
    cwd: "/tmp/project",
    path: "src/new.ts",
    name: "existing.ts",
  });
  mock.triggerMessage(
    wrapSessionMessage({
      type: "fs.entry.rename.response",
      payload: {
        cwd: "/tmp/project",
        path: "src/new.ts",
        renamedPath: null,
        success: false,
        error: '"existing.ts" already exists',
        requestId: renameRequest.requestId,
      },
    }),
  );
  await expect(renamePromise).resolves.toMatchObject({
    renamedPath: null,
    success: false,
    error: '"existing.ts" already exists',
  });

  const duplicatePromise = client.duplicateFileEntry({
    cwd: "/tmp/project",
    path: "src/new.ts",
  });
  const duplicateRequest = parseSentFrame(mock.sent.at(-1));
  expect(duplicateRequest).toMatchObject({
    type: "fs.entry.duplicate.request",
    cwd: "/tmp/project",
    path: "src/new.ts",
  });
  mock.triggerMessage(
    wrapSessionMessage({
      type: "fs.entry.duplicate.response",
      payload: {
        cwd: "/tmp/project",
        path: "src/new.ts",
        duplicatedPath: "src/new copy.ts",
        success: true,
        error: null,
        requestId: duplicateRequest.requestId,
      },
    }),
  );
  await expect(duplicatePromise).resolves.toMatchObject({
    duplicatedPath: "src/new copy.ts",
    success: true,
    error: null,
  });

  const deletePromise = client.deleteFileEntry({ cwd: "/tmp/project", path: "src/new.ts" });
  const deleteRequest = parseSentFrame(mock.sent.at(-1));
  expect(deleteRequest).toMatchObject({
    type: "fs.entry.delete.request",
    cwd: "/tmp/project",
    path: "src/new.ts",
  });
  mock.triggerMessage(
    wrapSessionMessage({
      type: "fs.entry.delete.response",
      payload: {
        cwd: "/tmp/project",
        path: "src/new.ts",
        success: true,
        error: null,
        requestId: deleteRequest.requestId,
      },
    }),
  );
  await expect(deletePromise).resolves.toMatchObject({ success: true, error: null });

  const discardPromise = client.checkoutDiscardChanges("/tmp/project", { paths: ["src"] });
  const discardRequest = parseSentFrame(mock.sent.at(-1));
  expect(discardRequest).toMatchObject({
    type: "checkout.discard_changes.request",
    cwd: "/tmp/project",
    paths: ["src"],
  });
  mock.triggerMessage(
    wrapSessionMessage({
      type: "checkout.discard_changes.response",
      payload: {
        cwd: "/tmp/project",
        success: false,
        error: { code: "NOT_GIT_REPO", message: "Not a git repository" },
        requestId: discardRequest.requestId,
      },
    }),
  );
  await expect(discardPromise).resolves.toMatchObject({
    success: false,
    error: { code: "NOT_GIT_REPO", message: "Not a git repository" },
  });
});

test("a connection loss rejects an in-flight file context action", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_context_disconnect",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const pending = client.deleteFileEntry({ cwd: "/tmp/project", path: "src/file.ts" });
  mock.triggerClose({ code: 1006, reason: "network lost" });

  await expect(pending).rejects.toThrow(/network lost|disconnected|closed/i);
});

test("listDirectory sends a list file explorer request and returns directory entries", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const responsePromise = client.listDirectory("/tmp/project", "src", "req-list");

  expect(JSON.parse(assertStr(mock.sent[0]))).toEqual({
    type: "session",
    message: {
      type: "fs.explorer.request",
      cwd: "/tmp/project",
      path: "src",
      mode: "list",
      requestId: "req-list",
    },
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "fs.explorer.response",
      payload: {
        cwd: "/tmp/project",
        path: "src",
        mode: "list",
        directory: {
          path: "src",
          entries: [
            {
              name: "index.ts",
              path: "src/index.ts",
              kind: "file",
              size: 12,
              modifiedAt: "2026-05-02T00:00:00.000Z",
            },
          ],
        },
        file: null,
        error: null,
        requestId: "req-list",
      },
    }),
  );

  await expect(responsePromise).resolves.toEqual({
    path: "src",
    entries: [
      {
        name: "index.ts",
        path: "src/index.ts",
        kind: "file",
        size: 12,
        modifiedAt: "2026-05-02T00:00:00.000Z",
      },
    ],
  });
});

test("readFile hides legacy base64 behind bytes", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const responsePromise = client.readFile("/tmp/project", "logo.png", "req-file");

  expect(JSON.parse(assertStr(mock.sent[0]))).toEqual({
    type: "session",
    message: {
      type: "fs.explorer.request",
      cwd: "/tmp/project",
      path: "logo.png",
      mode: "file",
      acceptBinary: true,
      requestId: "req-file",
    },
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "fs.explorer.response",
      payload: {
        cwd: "/tmp/project",
        path: "logo.png",
        mode: "file",
        directory: null,
        file: {
          path: "logo.png",
          kind: "image",
          encoding: "base64",
          content: "aGVsbG8=",
          mimeType: "image/png",
          size: 5,
          modifiedAt: "2026-05-02T00:00:00.000Z",
        },
        error: null,
        requestId: "req-file",
      },
    }),
  );

  const result = await responsePromise;
  expect(result).toMatchObject({
    mime: "image/png",
    size: 5,
    path: "logo.png",
    kind: "image",
    modifiedAt: "2026-05-02T00:00:00.000Z",
  });
  expect(new TextDecoder().decode(result.bytes)).toBe("hello");
});

test("readFile resolves from binary file frames when the daemon supports them", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const responsePromise = client.readFile("/tmp/project", "logo.png", "req-binary");

  expect(JSON.parse(assertStr(mock.sent[0]))).toEqual({
    type: "session",
    message: {
      type: "fs.explorer.request",
      cwd: "/tmp/project",
      path: "logo.png",
      mode: "file",
      acceptBinary: true,
      requestId: "req-binary",
    },
  });

  mock.triggerMessage(
    encodeFileTransferFrame({
      opcode: FileTransferOpcode.FileBegin,
      requestId: "req-binary",
      metadata: {
        mime: "image/png",
        size: 5,
        encoding: "binary",
        modifiedAt: "2026-05-02T00:00:00.000Z",
      },
    }),
  );
  mock.triggerMessage(
    encodeFileTransferFrame({
      opcode: FileTransferOpcode.FileChunk,
      requestId: "req-binary",
      payload: new TextEncoder().encode("hello"),
    }),
  );
  mock.triggerMessage(
    encodeFileTransferFrame({
      opcode: FileTransferOpcode.FileEnd,
      requestId: "req-binary",
    }),
  );

  const result = await responsePromise;
  expect(result).toMatchObject({
    mime: "image/png",
    size: 5,
    path: "logo.png",
    kind: "image",
    modifiedAt: "2026-05-02T00:00:00.000Z",
  });
  expect(new TextDecoder().decode(result.bytes)).toBe("hello");
});

test("readFile drops an old daemon's over-budget binary chunks and reports the refusal", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_file_budget_compat",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const responsePromise = client.readFile("/tmp/project", "large.txt", "req-budget", 10);
  expect(JSON.parse(assertStr(mock.sent[0]))).toEqual({
    type: "session",
    message: {
      type: "fs.explorer.request",
      cwd: "/tmp/project",
      path: "large.txt",
      mode: "file",
      acceptBinary: true,
      maxBytes: 10,
      requestId: "req-budget",
    },
  });

  mock.triggerMessage(
    encodeFileTransferFrame({
      opcode: FileTransferOpcode.FileBegin,
      requestId: "req-budget",
      metadata: {
        mime: "text/plain",
        size: 100,
        encoding: "utf-8",
        modifiedAt: "2026-05-02T00:00:00.000Z",
      },
    }),
  );
  mock.triggerMessage(
    encodeFileTransferFrame({
      opcode: FileTransferOpcode.FileChunk,
      requestId: "req-budget",
      payload: new Uint8Array(100),
    }),
  );
  mock.triggerMessage(
    encodeFileTransferFrame({ opcode: FileTransferOpcode.FileEnd, requestId: "req-budget" }),
  );

  await expect(responsePromise).rejects.toThrow("File is too large to display");
});

test("uploadFile sends metadata request and file bytes as binary chunks", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const responsePromise = client.uploadFile({
    fileName: "notes.txt",
    mimeType: "text/plain",
    bytes: new TextEncoder().encode("hello world"),
    modifiedAt: "2026-05-02T00:00:00.000Z",
    requestId: "req-upload",
    chunkSize: 5,
  });

  // Other tasks must run before a multi-chunk upload has queued all its bytes.
  await new Promise((resolve) => setTimeout(resolve, 0));
  const framesDuringUpload = mock.sent.slice(1).map(assertUint8Array).map(decodeFileTransferFrame);
  expect(framesDuringUpload.some((frame) => frame.opcode === FileTransferOpcode.FileEnd)).toBe(
    false,
  );
  await vi.waitFor(() => {
    const frames = mock.sent.slice(1).map(assertUint8Array).map(decodeFileTransferFrame);
    expect(frames.at(-1)?.opcode).toBe(FileTransferOpcode.FileEnd);
  });

  expect(JSON.parse(assertStr(mock.sent[0]))).toEqual({
    type: "session",
    message: {
      type: "file.upload.request",
      fileName: "notes.txt",
      mimeType: "text/plain",
      size: 11,
      modifiedAt: "2026-05-02T00:00:00.000Z",
      requestId: "req-upload",
    },
  });
  expect(mock.sent.slice(1).map(assertUint8Array).map(decodeFileTransferFrame)).toEqual([
    {
      opcode: FileTransferOpcode.FileBegin,
      requestId: "req-upload",
      metadata: {
        mime: "text/plain",
        size: 11,
        encoding: "binary",
        modifiedAt: "2026-05-02T00:00:00.000Z",
        fileName: "notes.txt",
      },
      payload: new Uint8Array(),
    },
    {
      opcode: FileTransferOpcode.FileChunk,
      requestId: "req-upload",
      payload: new TextEncoder().encode("hello"),
    },
    {
      opcode: FileTransferOpcode.FileChunk,
      requestId: "req-upload",
      payload: new TextEncoder().encode(" worl"),
    },
    {
      opcode: FileTransferOpcode.FileChunk,
      requestId: "req-upload",
      payload: new TextEncoder().encode("d"),
    },
    {
      opcode: FileTransferOpcode.FileEnd,
      requestId: "req-upload",
      payload: new Uint8Array(),
    },
  ]);

  mock.triggerMessage(
    wrapSessionMessage({
      type: "file.upload.response",
      payload: {
        requestId: "req-upload",
        file: {
          type: "uploaded_file",
          id: "upload_req-upload",
          fileName: "notes.txt",
          mimeType: "text/plain",
          size: 11,
          path: "/tmp/paseo-uploads/upload_req-upload/notes.txt",
        },
        error: null,
      },
    }),
  );

  await expect(responsePromise).resolves.toEqual({
    requestId: "req-upload",
    file: {
      type: "uploaded_file",
      id: "upload_req-upload",
      fileName: "notes.txt",
      mimeType: "text/plain",
      size: 11,
      path: "/tmp/paseo-uploads/upload_req-upload/notes.txt",
    },
    error: null,
  });
});

test("normalizes workspace.setup.progress into a workspace-scoped daemon event", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const events: Array<Parameters<Parameters<typeof client.subscribe>[0]>[0]> = [];
  client.subscribe((event) => {
    events.push(event);
  });

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  mock.triggerMessage(
    wrapSessionMessage({
      type: "workspace.setup.progress",
      payload: {
        workspaceId: "ws-feature-a",
        status: "running",
        detail: {
          type: "worktree_setup",
          worktreePath: "/tmp/project/.ait-server/worktrees/feature-a",
          branchName: "feature-a",
          log: "phase-one\n",
          commands: [
            {
              index: 1,
              command: "npm install",
              cwd: "/tmp/project/.ait-server/worktrees/feature-a",
              log: "phase-one\n",
              status: "running",
              exitCode: null,
            },
          ],
        },
        error: null,
      },
    }),
  );

  expect(events).toContainEqual({
    type: "workspace.setup.progress",
    workspaceId: "ws-feature-a",
    payload: {
      workspaceId: "ws-feature-a",
      status: "running",
      detail: {
        type: "worktree_setup",
        worktreePath: "/tmp/project/.ait-server/worktrees/feature-a",
        branchName: "feature-a",
        log: "phase-one\n",
        commands: [
          {
            index: 1,
            command: "npm install",
            cwd: "/tmp/project/.ait-server/worktrees/feature-a",
            log: "phase-one\n",
            status: "running",
            exitCode: null,
          },
        ],
      },
      error: null,
    },
  });
});

test("sends agent.create.request with workspace and caller identity", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen({ features: { agentRequestReceipts: true } });
  await connectPromise;

  const createPromise = client.createAgent({
    idempotencyKey: "one-creation",
    provider: "codex",
    cwd: "/tmp/project/.ait-server/worktrees/feature-a",
    workspaceId: "ws-feature-a",
    callerAgentId: "parent-agent",
    title: "Compat agent",
    modeId: "default",
  });

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  expect(request).toEqual(
    expect.objectContaining({
      type: "agent.create.request",
      idempotencyKey: "one-creation",
      workspaceId: "ws-feature-a",
      callerAgentId: "parent-agent",
    }),
  );

  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.create.response",
      payload: {
        agent: null,
        requestId: request.requestId,
        error: "compat test sentinel",
      },
    }),
  );

  await expect(createPromise).rejects.toThrow("compat test sentinel");
});

test("sends worktree target and autoArchive in agent.create.request", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const createPromise = client.createAgent({
    provider: "codex",
    cwd: "/tmp/project",
    worktree: {
      mode: "branch-off",
      newBranch: "agent-lifecycle-dispatch",
      base: "main",
    },
    autoArchive: true,
  });

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  expect(request).toEqual(
    expect.objectContaining({
      type: "agent.create.request",
      worktree: {
        mode: "branch-off",
        newBranch: "agent-lifecycle-dispatch",
        base: "main",
      },
      autoArchive: true,
    }),
  );

  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.create.response",
      payload: {
        agent: null,
        requestId: request.requestId,
        error: "worktree auto archive sentinel",
      },
    }),
  );

  await expect(createPromise).rejects.toThrow("worktree auto archive sentinel");
});

test("sends structured attachments with agent.create.request", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const createPromise = client.createAgent({
    provider: "codex",
    cwd: "/tmp/project",
    initialPrompt: "Review this PR",
    attachments: [
      {
        type: "github_pr",
        mimeType: "application/github-pr",
        number: 123,
        title: "Fix race in worktree setup",
        url: "https://github.com/getpaseo/paseo/pull/123",
        baseRefName: "main",
        headRefName: "fix/worktree-race",
      },
    ],
  });

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  expect(request.attachments).toEqual([
    {
      type: "github_pr",
      mimeType: "application/github-pr",
      number: 123,
      title: "Fix race in worktree setup",
      url: "https://github.com/getpaseo/paseo/pull/123",
      baseRefName: "main",
      headRefName: "fix/worktree-race",
    },
  ]);

  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.create.response",
      payload: {
        agent: null,
        requestId: request.requestId,
        error: "attachment test sentinel",
      },
    }),
  );

  await expect(createPromise).rejects.toThrow("attachment test sentinel");
});

test("sends worktree base-ref fields in agent.create.request git options", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const createPromise = client.createAgent({
    provider: "codex",
    cwd: "/tmp/project",
    requestId: "req-agent-ref",
    git: {
      createWorktree: true,
      worktreeSlug: "review-pr-123",
      refName: "feature/worktree-base-ref",
      action: "checkout",
      githubPrNumber: 123,
    },
  });

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  expect(request.git).toEqual({
    createWorktree: true,
    worktreeSlug: "review-pr-123",
    refName: "feature/worktree-base-ref",
    action: "checkout",
    githubPrNumber: 123,
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.create.response",
      payload: {
        agent: null,
        requestId: request.requestId,
        error: "git ref fields sentinel",
      },
    }),
  );

  await expect(createPromise).rejects.toThrow("git ref fields sentinel");
});

test("omitting agent.create.request worktree base-ref fields preserves legacy wire shape", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const createPromise = client.createAgent({
    provider: "codex",
    cwd: "/tmp/project",
    requestId: "req-agent-legacy",
    git: {
      createWorktree: true,
      worktreeSlug: "feature-a",
    },
  });

  expect(assertStr(mock.sent[0])).toBe(
    JSON.stringify({
      type: "session",
      message: {
        type: "agent.create.request",
        config: {
          provider: "codex",
          cwd: "/tmp/project",
        },
        git: {
          createWorktree: true,
          worktreeSlug: "feature-a",
        },
        labels: {},
        requestId: "req-agent-legacy",
      },
    }),
  );

  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.create.response",
      payload: {
        agent: null,
        requestId: "req-agent-legacy",
        error: "legacy git shape sentinel",
      },
    }),
  );

  await expect(createPromise).rejects.toThrow("legacy git shape sentinel");
});

test("sends structured first-agent context attachments with workspace.worktree.create.request", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const createPromise = client.createPaseoWorktree({
    cwd: "/tmp/project",
    worktreeSlug: "review-pr-123",
    firstAgentContext: {
      attachments: [
        {
          type: "github_pr",
          mimeType: "application/github-pr",
          number: 123,
          title: "Fix race in worktree setup",
          url: "https://github.com/getpaseo/paseo/pull/123",
        },
      ],
    },
  });

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  const firstAgentContext = z
    .object({ attachments: z.array(z.unknown()) })
    .parse(request.firstAgentContext);
  expect(firstAgentContext.attachments).toEqual([
    {
      type: "github_pr",
      mimeType: "application/github-pr",
      number: 123,
      title: "Fix race in worktree setup",
      url: "https://github.com/getpaseo/paseo/pull/123",
    },
  ]);

  mock.triggerMessage(
    wrapSessionMessage({
      type: "workspace.worktree.create.response",
      payload: {
        requestId: request.requestId,
        workspace: null,
        error: "worktree attachment sentinel",
        setupTerminalId: null,
      },
    }),
  );

  await expect(createPromise).resolves.toEqual({
    requestId: request.requestId,
    workspace: null,
    error: "worktree attachment sentinel",
    setupTerminalId: null,
  });
});

test("sends project.add.request without creating a workspace", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const addPromise = client.addProject("/tmp/project", "req-add-project");

  expect(mock.sent).toHaveLength(1);
  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "project.add.request",
    requestId: "req-add-project",
    cwd: "/tmp/project",
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "project.add.response",
      payload: {
        requestId: "req-add-project",
        project: {
          projectId: "/tmp/project",
          projectDisplayName: "project",
          projectCustomName: null,
          projectRootPath: "/tmp/project",
          projectKind: "git",
        },
        error: null,
      },
    }),
  );

  await expect(addPromise).resolves.toEqual({
    requestId: "req-add-project",
    project: {
      projectId: "/tmp/project",
      projectDisplayName: "project",
      projectCustomName: null,
      projectRootPath: "/tmp/project",
      projectKind: "git",
    },
    error: null,
  });
});

test("marks a workspace unread through the dotted RPC", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const markPromise = client.markWorkspaceUnread("workspace-1", "req-mark-unread");
  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "workspace.mark_unread.request",
    workspaceId: "workspace-1",
    requestId: "req-mark-unread",
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "workspace.mark_unread.response",
      payload: {
        requestId: "req-mark-unread",
        workspaceId: "workspace-1",
        markedAgentId: "agent-1",
        success: true,
        error: null,
      },
    }),
  );

  await expect(markPromise).resolves.toBeUndefined();
});

test("searches GitHub repositories through the dotted RPC", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const searchPromise = client.searchGithubRepositories(
    { query: "paseo", limit: 10 },
    "req-repositories",
  );
  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "workspace.github.search_repositories.request",
    query: "paseo",
    limit: 10,
    requestId: "req-repositories",
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "workspace.github.search_repositories.response",
      payload: {
        status: "success",
        requestId: "req-repositories",
        repositories: [
          {
            id: "R_paseo",
            name: "paseo",
            nameWithOwner: "getpaseo/paseo",
            description: "Development environment in your pocket",
            visibility: "public",
            updatedAt: "2026-07-15T10:00:00Z",
            cloneUrl: "git@github.com:getpaseo/paseo.git",
          },
        ],
        available: true,
        error: null,
      },
    }),
  );

  await expect(searchPromise).resolves.toEqual({
    status: "success",
    requestId: "req-repositories",
    repositories: [
      {
        id: "R_paseo",
        name: "paseo",
        nameWithOwner: "getpaseo/paseo",
        description: "Development environment in your pocket",
        visibility: "public",
        updatedAt: "2026-07-15T10:00:00Z",
        cloneUrl: "git@github.com:getpaseo/paseo.git",
      },
    ],
    available: true,
    error: null,
  });
});

test("creates and registers a project directory through the dotted RPC", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const createPromise = client.createProjectDirectory(
    { parentPath: "/tmp/projects", name: "new-project" },
    "req-create-project-directory",
  );
  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "project.create_directory.request",
    parentPath: "/tmp/projects",
    name: "new-project",
    requestId: "req-create-project-directory",
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "project.create_directory.response",
      payload: {
        requestId: "req-create-project-directory",
        directoryPath: "/tmp/projects/new-project",
        project: {
          projectId: "directory:/tmp/projects/new-project",
          projectDisplayName: "new-project",
          projectCustomName: null,
          projectRootPath: "/tmp/projects/new-project",
          projectKind: "non_git",
        },
        error: null,
        errorCode: null,
      },
    }),
  );

  await expect(createPromise).resolves.toEqual({
    requestId: "req-create-project-directory",
    directoryPath: "/tmp/projects/new-project",
    project: {
      projectId: "directory:/tmp/projects/new-project",
      projectDisplayName: "new-project",
      projectCustomName: null,
      projectRootPath: "/tmp/projects/new-project",
      projectKind: "non_git",
    },
    error: null,
    errorCode: null,
  });
});

test("sends first-agent prompt context with workspace.create.request", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const createPromise = client.createWorkspace(
    {
      source: {
        kind: "directory",
        path: "/tmp/project",
        projectId: "local:/tmp/project",
      },
      firstAgentContext: {
        prompt: "Fix login bug",
        attachments: [],
      },
    },
    "req-local-title",
  );

  expect(mock.sent).toHaveLength(1);
  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "workspace.create.request",
    requestId: "req-local-title",
    source: {
      kind: "directory",
      path: "/tmp/project",
      projectId: "local:/tmp/project",
    },
    firstAgentContext: {
      prompt: "Fix login bug",
      attachments: [],
    },
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "workspace.create.response",
      payload: {
        requestId: "req-local-title",
        workspace: null,
        error: "local title sentinel",
        setupTerminalId: null,
      },
    }),
  );

  await expect(createPromise).resolves.toEqual({
    requestId: "req-local-title",
    workspace: null,
    error: "local title sentinel",
    setupTerminalId: null,
  });
});

test("sends project.remove.request", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const removePromise = client.removeProject("remote:github.com/acme/app", "req-remove-project");

  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "project.remove.request",
    requestId: "req-remove-project",
    projectId: "remote:github.com/acme/app",
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "project.remove.response",
      payload: {
        requestId: "req-remove-project",
        projectId: "remote:github.com/acme/app",
        accepted: true,
        removedWorkspaceIds: ["ws-main"],
        error: null,
      },
    }),
  );

  await expect(removePromise).resolves.toEqual({ removedWorkspaceIds: ["ws-main"] });
});

test("sends worktree base-ref fields in workspace.worktree.create.request", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const createPromise = client.createPaseoWorktree(
    {
      cwd: "/tmp/project",
      projectId: "remote:github.com/acme/project",
      worktreeSlug: "review-pr-123",
      refName: "feature/worktree-base-ref",
      action: "checkout",
      githubPrNumber: 123,
    },
    "req-worktree-ref",
  );

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  expect(request).toEqual({
    type: "workspace.worktree.create.request",
    cwd: "/tmp/project",
    projectId: "remote:github.com/acme/project",
    worktreeSlug: "review-pr-123",
    refName: "feature/worktree-base-ref",
    action: "checkout",
    githubPrNumber: 123,
    requestId: "req-worktree-ref",
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "workspace.worktree.create.response",
      payload: {
        requestId: request.requestId,
        workspace: null,
        error: "worktree ref fields sentinel",
        setupTerminalId: null,
      },
    }),
  );

  await expect(createPromise).resolves.toEqual({
    requestId: request.requestId,
    workspace: null,
    error: "worktree ref fields sentinel",
    setupTerminalId: null,
  });
});

test("omitting workspace.worktree.create.request worktree base-ref fields preserves legacy wire shape", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const createPromise = client.createPaseoWorktree(
    {
      cwd: "/tmp/project",
      worktreeSlug: "feature-a",
    },
    "req-worktree-legacy",
  );

  expect(assertStr(mock.sent[0])).toBe(
    JSON.stringify({
      type: "session",
      message: {
        type: "workspace.worktree.create.request",
        cwd: "/tmp/project",
        worktreeSlug: "feature-a",
        requestId: "req-worktree-legacy",
      },
    }),
  );

  mock.triggerMessage(
    wrapSessionMessage({
      type: "workspace.worktree.create.response",
      payload: {
        requestId: "req-worktree-legacy",
        workspace: null,
        error: "legacy worktree shape sentinel",
        setupTerminalId: null,
      },
    }),
  );

  await expect(createPromise).resolves.toEqual({
    requestId: "req-worktree-legacy",
    workspace: null,
    error: "legacy worktree shape sentinel",
    setupTerminalId: null,
  });
});

test("restartServer remains restart-only and sends server.restart.request", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.restartServer("settings_update", "req-restart-1");

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  expect(request).toEqual({
    type: "server.restart.request",
    reason: "settings_update",
    requestId: "req-restart-1",
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "status",
      payload: {
        status: "restart_requested",
        clientId: "clsk_unit_test",
        reason: "settings_update",
        requestId: "req-restart-1",
      },
    }),
  );

  await expect(promise).resolves.toEqual({
    status: "restart_requested",
    clientId: "clsk_unit_test",
    reason: "settings_update",
    requestId: "req-restart-1",
  });
});

test("transitions out of connecting when connect timeout elapses", async () => {
  useHeartbeatClock();
  try {
    const logger = createMockLogger();
    const mock = createMockTransport();

    const client = new DaemonClient({
      url: "ws://test",
      clientId: "clsk_unit_test",
      logger,
      reconnect: { enabled: false },
      connectTimeoutMs: 100,
      transportFactory: () => mock.transport,
    });
    clients.push(client);

    const pendingConnect = client.connect().then(
      () => ({ ok: true as const }),
      (error) => ({ ok: false as const, error }),
    );
    expect(client.getConnectionState().status).toBe("connecting");

    await vi.advanceTimersByTimeAsync(120);
    const result = await pendingConnect;
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBeInstanceOf(Error);
      if (result.error instanceof Error) {
        expect(result.error.message).toContain("Connection timed out");
      }
    }
    expect(client.getConnectionState().status).toBe("disconnected");
  } finally {
    vi.useRealTimers();
  }
});

test("reconnects after the server replaces a connection", async () => {
  useHeartbeatClock();
  try {
    const logger = createMockLogger();
    const first = createMockTransport();
    const second = createMockTransport();
    const transports = [first, second];
    let transportIndex = 0;

    const client = new DaemonClient({
      url: "ws://server.test/v1/ws",
      clientId: "clsk_test",
      logger,
      reconnect: {
        enabled: true,
        baseDelayMs: 5,
        maxDelayMs: 5,
      },
      transportFactory: () => {
        const next = transports[Math.min(transportIndex, transports.length - 1)];
        transportIndex += 1;
        return next.transport;
      },
    });
    clients.push(client);

    const connectPromise = client.connect();
    first.triggerOpen();
    await connectPromise;
    expect(client.getConnectionState().status).toBe("connected");

    first.triggerClose({ code: 1008, reason: "Replaced by new connection" });
    expect(client.getConnectionState().status).toBe("disconnected");

    await vi.advanceTimersByTimeAsync(10);
    expect(client.getConnectionState().status).toBe("connecting");

    second.triggerOpen();
    expect(client.getConnectionState().status).toBe("connected");
  } finally {
    vi.useRealTimers();
  }
});

test("one transport failure reported as error then close schedules a single retry", async () => {
  useHeartbeatClock();
  const first = createMockTransport();
  const second = createMockTransport();
  const factory = vi.fn().mockReturnValueOnce(first.transport).mockReturnValue(second.transport);
  const states: string[] = [];
  const client = new DaemonClient({
    url: "ws://server.test/v1/ws",
    clientId: "single-retry",
    logger: noopLogger,
    reconnect: { enabled: true, baseDelayMs: 1_000, maxDelayMs: 10_000 },
    transportFactory: factory,
  });
  clients.push(client);
  const connected = client.connect();
  first.triggerOpen();
  await connected;
  client.subscribeConnectionStatus((state) => states.push(state.status));
  states.length = 0;

  // The SDK connection reports each failure to both error and close listeners.
  first.triggerError(new Error("network lost"));
  first.triggerClose({ code: 1006, reason: "network lost" });
  expect(states).toEqual(["disconnected"]);

  await vi.advanceTimersByTimeAsync(1_000);
  expect(factory).toHaveBeenCalledTimes(2);
  expect(client.getConnectionState().status).toBe("connecting");
});

test("a connection listener reads each handshake's server info when it reports connected", async () => {
  useHeartbeatClock();
  const first = createMockTransport();
  const second = createMockTransport();
  const factory = vi.fn().mockReturnValueOnce(first.transport).mockReturnValue(second.transport);
  const client = new DaemonClient({
    url: "ws://server.test/v1/ws",
    clientId: "restarted-daemon",
    logger: noopLogger,
    reconnect: { enabled: true, baseDelayMs: 1_000, maxDelayMs: 10_000 },
    transportFactory: factory,
  });
  clients.push(client);
  const seen: Array<string | null | undefined> = [];
  client.subscribeConnectionStatus(({ status }) => {
    if (status === "connected") seen.push(client.getLastServerInfoMessage()?.version);
  });
  const connected = client.connect();
  first.triggerOpen({ version: "0.3.23" });
  await connected;

  // The daemon restarts on a newer build behind the same address.
  first.triggerClose({ code: 1006, reason: "daemon restarted" });
  expect(client.getLastServerInfoMessage()).toBeNull();
  await vi.advanceTimersByTimeAsync(1_000);
  second.triggerOpen({ version: "0.3.24" });

  expect(seen).toEqual(["0.3.23", "0.3.24"]);
});

test("close rejects a connect that is still waiting for the handshake", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "close-during-connect",
    logger: noopLogger,
    reconnect: { enabled: true },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connected = client.connect();
  const settled = connected.then(
    () => "resolved",
    (error: Error) => error.message,
  );
  await client.close();
  expect(await settled).toBe("Daemon client closed");
});

test("a throwing event subscriber does not block RPC responses or later subscribers", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "throwing-subscriber",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen();
  await connected;
  client.subscribe(() => {
    throw new Error("subscriber bug");
  });
  const seen: string[] = [];
  client.subscribe((event) => seen.push(event.type));

  const deleted = client.deleteAgent("agent-1");
  const request = parseSentFrame(mock.sent[0]);
  expect(() =>
    mock.triggerMessage(
      wrapSessionMessage({
        type: "agent.delete.response",
        payload: { agentId: "agent-1", requestId: request.requestId },
      }),
    ),
  ).not.toThrow();

  await expect(deleted).resolves.toBeUndefined();
  expect(seen).toEqual(["agent.delete.response"]);
  expect(logger.error).toHaveBeenCalledWith(
    expect.objectContaining({ eventType: "agent.delete.response" }),
    "Daemon event handler failed",
  );
});

test("requires non-empty clientId", () => {
  expect(() => {
    const _client = new DaemonClient({
      url: "ws://server.test/v1/ws",
      clientId: "",
      reconnect: { enabled: false },
    });
    void _client;
  }).toThrow("Daemon client requires a non-empty clientId");
});

test("requires non-empty clientId for direct connections", () => {
  expect(() => {
    const _client = new DaemonClient({
      url: "ws://127.0.0.1:6767/ws",
      clientId: "   ",
      reconnect: { enabled: false },
    });
    void _client;
  }).toThrow("Daemon client requires a non-empty clientId");
});

test("logs configured runtime generation in connection transition events", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    runtimeGeneration: 7,
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const transitionPayloads = logger.debug.mock.calls.filter(
    ([, message]) => message === "DaemonClientTransition",
  );
  expect(transitionPayloads.length).toBeGreaterThan(0);
  for (const [payload] of transitionPayloads) {
    expect(
      z.object({ generation: z.number().nullable().optional() }).parse(payload).generation,
    ).toBe(7);
  }
});

test("subscribes to checkout diff updates via RPC handshake", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const subscription = client.observeCheckoutDiff("/tmp/project", { mode: "uncommitted" });
  const promise = subscription.ready;
  await vi.waitFor(() => expect(mock.sent).toHaveLength(1));

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  expect(request.type).toBe("checkout.diff.subscribe.request");
  expect(request.subscriptionId).toBeUndefined();
  expect(request.cwd).toBe("/tmp/project");
  expect(request.compare).toEqual({ mode: "uncommitted" });

  mock.triggerMessage(
    JSON.stringify({
      type: "session",
      message: {
        type: "checkout.diff.subscribe.response",
        payload: {
          subscriptionId: "checkout-sub-1",
          cwd: "/tmp/project",
          files: [],
          error: null,
          requestId: request.requestId,
        },
      },
    }),
  );

  await expect(promise).resolves.toEqual({
    subscriptionId: "checkout-sub-1",
    cwd: "/tmp/project",
    files: [],
    error: null,
    requestId: request.requestId,
  });
});

test("sends each checkout diff comparison with only the fields it uses", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const cases = [
    {
      compare: { mode: "all", baseRef: " main ", ignoreWhitespace: true },
      sent: { mode: "all", baseRef: "main", ignoreWhitespace: true },
    },
    { compare: { mode: "all", baseRef: " " }, sent: { mode: "all" } },
    { compare: { mode: "base", baseRef: "main" }, sent: { mode: "base", baseRef: "main" } },
    {
      compare: { mode: "uncommitted", baseRef: "main", ignoreWhitespace: false },
      sent: { mode: "uncommitted" },
    },
  ] as const;
  const subscriptions = cases.map(({ compare }) => client.observeCheckoutDiff("/repo", compare));
  await vi.waitFor(() => expect(mock.sent).toHaveLength(cases.length));

  expect(mock.sent.map((frame) => parseSentFrame(frame).compare)).toEqual(
    cases.map(({ sent }) => sent),
  );
  for (const subscription of subscriptions) {
    subscription.ready.catch(() => undefined);
  }
});

test("requests branch suggestions via RPC", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.getBranchSuggestions(
    { cwd: "/tmp/project", query: "mai", limit: 5 },
    "req-branches",
  );

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  expect(request.type).toBe("checkout.branch.suggestions.request");
  expect(request.cwd).toBe("/tmp/project");
  expect(request.query).toBe("mai");
  expect(request.limit).toBe(5);
  expect(request.requestId).toBe("req-branches");

  mock.triggerMessage(
    JSON.stringify({
      type: "session",
      message: {
        type: "checkout.branch.suggestions.response",
        payload: {
          branches: ["main"],
          error: null,
          requestId: "req-branches",
        },
      },
    }),
  );

  await expect(promise).resolves.toEqual({
    branches: ["main"],
    error: null,
    requestId: "req-branches",
  });
});

test("reads project config via correlated RPC", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.readProjectConfig("/repo/app", "read-project-config-1");

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  expect(request).toEqual({
    type: "project.config.read.request",
    requestId: "read-project-config-1",
    repoRoot: "/repo/app",
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "project.config.read.response",
      payload: {
        requestId: "read-project-config-1",
        repoRoot: "/repo/app",
        ok: true,
        config: { worktree: { setup: "npm install" } },
        revision: { mtimeMs: 10, size: 20 },
      },
    }),
  );

  await expect(promise).resolves.toEqual({
    requestId: "read-project-config-1",
    repoRoot: "/repo/app",
    ok: true,
    config: { worktree: { setup: "npm install" } },
    revision: { mtimeMs: 10, size: 20 },
  });
});

test("writes project config via correlated RPC and returns inline failures", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.writeProjectConfig({
    requestId: "write-project-config-1",
    repoRoot: "/repo/app",
    config: { worktree: { setup: ["npm install"] } },
    expectedRevision: { mtimeMs: 10, size: 20 },
  });

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  expect(request).toEqual({
    type: "project.config.write.request",
    requestId: "write-project-config-1",
    repoRoot: "/repo/app",
    config: { worktree: { setup: ["npm install"] } },
    expectedRevision: { mtimeMs: 10, size: 20 },
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "project.config.write.response",
      payload: {
        requestId: "write-project-config-1",
        repoRoot: "/repo/app",
        ok: false,
        error: {
          code: "stale_project_config",
          currentRevision: { mtimeMs: 11, size: 21 },
        },
      },
    }),
  );

  await expect(promise).resolves.toEqual({
    requestId: "write-project-config-1",
    repoRoot: "/repo/app",
    ok: false,
    error: {
      code: "stale_project_config",
      currentRevision: { mtimeMs: 11, size: 21 },
    },
  });
});

test("requests directory suggestions via RPC", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.getDirectorySuggestions(
    {
      query: "proj",
      limit: 10,
      cwd: "/tmp/project",
      includeFiles: true,
      includeDirectories: true,
      matchMode: "suffix",
    },
    "req-directories",
  );

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  expect(request.type).toBe("directory.suggestions.request");
  expect(request.query).toBe("proj");
  expect(request.cwd).toBe("/tmp/project");
  expect(request.includeFiles).toBe(true);
  expect(request.includeDirectories).toBe(true);
  expect(request.matchMode).toBe("suffix");
  expect(request.limit).toBe(10);
  expect(request.requestId).toBe("req-directories");

  mock.triggerMessage(
    JSON.stringify({
      type: "session",
      message: {
        type: "directory.suggestions.response",
        payload: {
          directories: ["/Users/test/projects/paseo"],
          entries: [{ path: "README.md", kind: "file" }],
          error: null,
          requestId: "req-directories",
        },
      },
    }),
  );

  await expect(promise).resolves.toEqual({
    directories: ["/Users/test/projects/paseo"],
    entries: [{ path: "README.md", kind: "file" }],
    error: null,
    requestId: "req-directories",
  });
});

test("requests a workspace reset with its initial branch", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.checkoutResetWorkspace(
    "/tmp/project",
    "workspace-1",
    "initial-workspace",
    "req-reset-workspace",
  );
  const request = parseSentFrame(mock.sent[0]);
  expect(request).toMatchObject({
    type: "checkout.reset_workspace.request",
    cwd: "/tmp/project",
    workspaceId: "workspace-1",
    initialBranch: "initial-workspace",
    requestId: "req-reset-workspace",
  });

  mock.triggerMessage(
    JSON.stringify({
      type: "session",
      message: {
        type: "checkout.reset_workspace.response",
        payload: {
          cwd: "/tmp/project",
          requestId: "req-reset-workspace",
          success: true,
          error: null,
        },
      },
    }),
  );
  await expect(promise).resolves.toMatchObject({ success: true, cwd: "/tmp/project" });
});

test("requests GitHub auto-merge enable via namespaced RPC", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.checkoutGithubSetAutoMerge(
    "/tmp/project",
    { enabled: true, method: "squash" },
    "req-enable-auto-merge",
  );

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  expect(request.type).toBe("checkout.github.set_auto_merge.request");
  expect(request.cwd).toBe("/tmp/project");
  expect(request.enabled).toBe(true);
  expect(request.mergeMethod).toBe("squash");
  expect(request.requestId).toBe("req-enable-auto-merge");

  mock.triggerMessage(
    JSON.stringify({
      type: "session",
      message: {
        type: "checkout.github.set_auto_merge.response",
        payload: {
          cwd: "/tmp/project",
          enabled: true,
          requestId: "req-enable-auto-merge",
          success: true,
          error: null,
        },
      },
    }),
  );

  await expect(promise).resolves.toEqual({
    cwd: "/tmp/project",
    enabled: true,
    requestId: "req-enable-auto-merge",
    success: true,
    error: null,
  });
});

test("requests GitHub auto-merge disable via namespaced RPC", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.checkoutGithubSetAutoMerge(
    "/tmp/project",
    { enabled: false },
    "req-disable-auto-merge",
  );

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  expect(request.type).toBe("checkout.github.set_auto_merge.request");
  expect(request.cwd).toBe("/tmp/project");
  expect(request.enabled).toBe(false);
  expect(request.mergeMethod).toBeUndefined();
  expect(request.requestId).toBe("req-disable-auto-merge");

  mock.triggerMessage(
    JSON.stringify({
      type: "session",
      message: {
        type: "checkout.github.set_auto_merge.response",
        payload: {
          cwd: "/tmp/project",
          enabled: false,
          requestId: "req-disable-auto-merge",
          success: true,
          error: null,
        },
      },
    }),
  );

  await expect(promise).resolves.toEqual({
    cwd: "/tmp/project",
    enabled: false,
    requestId: "req-disable-auto-merge",
    success: true,
    error: null,
  });
});

test("requests GitHub check details via namespaced RPC", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.checkoutGithubGetCheckDetails(
    {
      cwd: "/tmp/project",
      repoOwner: "getpaseo",
      repoName: "paseo",
      checkRunId: 12345,
      workflowRunId: 456,
    },
    "req-check-details",
  );

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  expect(request).toMatchObject({
    type: "checkout.github.get_check_details.request",
    cwd: "/tmp/project",
    repoOwner: "getpaseo",
    repoName: "paseo",
    checkRunId: 12345,
    workflowRunId: 456,
    requestId: "req-check-details",
  });

  mock.triggerMessage(
    JSON.stringify({
      type: "session",
      message: {
        type: "checkout.github.get_check_details.response",
        payload: {
          cwd: "/tmp/project",
          requestId: "req-check-details",
          success: true,
          details: {
            checkRunId: 12345,
            workflowRunId: 456,
            name: "server-tests",
            status: "completed",
            conclusion: "failure",
            annotations: [],
            failedJobs: [],
            truncated: false,
          },
          error: null,
        },
      },
    }),
  );

  await expect(promise).resolves.toEqual({
    cwd: "/tmp/project",
    requestId: "req-check-details",
    success: true,
    details: {
      checkRunId: 12345,
      workflowRunId: 456,
      name: "server-tests",
      status: "completed",
      conclusion: "failure",
      annotations: [],
      failedJobs: [],
      truncated: false,
    },
    error: null,
  });
});

test("requests checkout pull via RPC", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.checkoutPull("/tmp/project", "req-pull");

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  expect(request.type).toBe("checkout.pull.request");
  expect(request.cwd).toBe("/tmp/project");
  expect(request.requestId).toBe("req-pull");

  mock.triggerMessage(
    JSON.stringify({
      type: "session",
      message: {
        type: "checkout.pull.response",
        payload: {
          cwd: "/tmp/project",
          requestId: "req-pull",
          success: true,
          error: null,
        },
      },
    }),
  );

  await expect(promise).resolves.toEqual({
    cwd: "/tmp/project",
    requestId: "req-pull",
    success: true,
    error: null,
  });
});

test("records a checkout base branch via RPC", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.checkoutSetBase("/tmp/project", "develop", "wks_1", "req-set-base");

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  expect(request.type).toBe("checkout.set_base.request");
  expect(request.cwd).toBe("/tmp/project");
  expect(request.baseRef).toBe("develop");
  expect(request.workspaceId).toBe("wks_1");
  expect(request.requestId).toBe("req-set-base");

  mock.triggerMessage(
    JSON.stringify({
      type: "session",
      message: {
        type: "checkout.set_base.response",
        payload: {
          cwd: "/tmp/project",
          requestId: "req-set-base",
          success: true,
          error: null,
        },
      },
    }),
  );

  await expect(promise).resolves.toEqual({
    cwd: "/tmp/project",
    requestId: "req-set-base",
    success: true,
    error: null,
  });

  // A checkout that is not a workspace sends no workspace identity.
  void client.checkoutSetBase("/tmp/project", "develop", null, "req-plain").catch(() => undefined);
  expect("workspaceId" in parseSentFrame(mock.sent[1])).toBe(false);
});

test("only opts into a cached PR observation on request", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen();
  await connected;

  for (const requestId of ["initial", "refresh"]) {
    const cwd = "/repo";
    const pending =
      requestId === "initial"
        ? client.checkoutPrStatus(cwd, requestId, { preferCached: true })
        : client.checkoutPrStatus(cwd, requestId);
    const frame = parseSentFrame(mock.sent.at(-1)!);
    expect(frame).toMatchObject({ type: "checkout.pr.status.request", cwd, requestId });
    expect(frame.preferCached).toBe(requestId === "initial" ? true : undefined);
    const payload = {
      cwd,
      requestId,
      status: null,
      githubFeaturesEnabled: true,
      authState: "authenticated",
      forge: "github",
      error: null,
    };
    mock.triggerMessage(
      JSON.stringify({
        type: "session",
        message: { type: "checkout.pr.status.response", payload },
      }),
    );
    await expect(pending).resolves.toEqual(payload);
  }
});

test("binds checkout PR updates and merges to the displayed URL", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen();
  await connected;

  const cwd = "/repo";
  const expectedUrl = "https://github.com/acme/app/pull/7";
  for (const action of ["ready", "close", "merge"] as const) {
    const method = action === "merge" ? "merge" : "update";
    const pending =
      action === "merge"
        ? client.checkoutPrMerge(cwd, { method: "squash", expectedUrl }, action)
        : client.checkoutPrUpdate(cwd, { action, expectedUrl }, action);
    expect(parseSentFrame(mock.sent.at(-1)!)).toMatchObject({
      type: `checkout.pr.${method}.request`,
      cwd,
      expectedUrl,
      requestId: action,
      ...(action === "merge" ? { mergeMethod: "squash" } : { action }),
    });
    const payload = { cwd, requestId: action, success: true, error: null };
    mock.triggerMessage(
      JSON.stringify({
        type: "session",
        message: { type: `checkout.pr.${method}.response`, payload },
      }),
    );
    await expect(pending).resolves.toEqual(payload);
  }
});

test("requests checkout rebase via RPC", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.checkoutRebase("/tmp/project", "req-rebase");

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  expect(request.type).toBe("checkout.rebase.request");
  expect(request.cwd).toBe("/tmp/project");
  expect(request.requestId).toBe("req-rebase");

  mock.triggerMessage(
    JSON.stringify({
      type: "session",
      message: {
        type: "checkout.rebase.response",
        payload: {
          cwd: "/tmp/project",
          requestId: "req-rebase",
          success: true,
          error: null,
        },
      },
    }),
  );

  await expect(promise).resolves.toEqual({
    cwd: "/tmp/project",
    requestId: "req-rebase",
    success: true,
    error: null,
  });
});

test("resubscribes checkout diff streams after reconnect", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const observation = client.observeCheckoutDiff("/tmp/project", {
    mode: "base",
    baseRef: "main",
  });
  await vi.waitFor(() => expect(mock.sent).toHaveLength(1));
  const first = parseSentFrame(mock.sent[0]);
  mock.triggerMessage(
    wrapSessionMessage({
      type: "checkout.diff.subscribe.response",
      payload: {
        requestId: first.requestId,
        subscriptionId: "server-first",
        cwd: "/tmp/project",
        files: [],
        error: null,
      },
    }),
  );
  await observation.ready;
  mock.triggerClose();
  const reconnect = client.connect();
  mock.triggerOpen();
  await reconnect;
  await vi.waitFor(() => expect(mock.sent).toHaveLength(1));
  const request = parseSentFrame(mock.sent[0]);
  expect(request).toMatchObject({
    type: "checkout.diff.subscribe.request",
    cwd: "/tmp/project",
    compare: { mode: "base", baseRef: "main" },
  });
  expect(request.subscriptionId).toBeUndefined();
  expect(request.requestId).not.toBe(first.requestId);
  mock.triggerMessage(
    wrapSessionMessage({
      type: "checkout.diff.subscribe.response",
      payload: {
        requestId: request.requestId,
        subscriptionId: "server-second",
        cwd: "/tmp/project",
        files: [],
        error: null,
      },
    }),
  );
  await vi.waitFor(() => expect(observation.subscriptionId).toBe("server-second"));
});

test("fetches agents via RPC with filters, sort, and pagination", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.fetchAgents({
    filter: { labels: { surface: "workspace" }, workspaceIds: ["workspace-1"] },
    sort: [
      { key: "status_priority", direction: "asc" },
      { key: "created_at", direction: "desc" },
    ],
    page: { limit: 25, cursor: "cursor-1" },
    subscribe: {},
  });

  await vi.waitFor(() => expect(mock.sent).toHaveLength(1));
  const request = parseSentFrame(mock.sent[0]);
  expect(request.type).toBe("agent.list.request");
  expect(request.filter).toEqual({
    labels: { surface: "workspace" },
    workspaceIds: ["workspace-1"],
  });
  expect(request.sort).toEqual([
    { key: "status_priority", direction: "asc" },
    { key: "created_at", direction: "desc" },
  ]);
  expect(request.page).toEqual({ limit: 25, cursor: "cursor-1" });
  expect(request.subscribe).toEqual({});

  mock.triggerMessage(
    JSON.stringify({
      type: "session",
      message: {
        type: "agent.list.response",
        payload: {
          requestId: request.requestId,
          subscriptionId: "sub-1",
          entries: [],
          pageInfo: {
            nextCursor: null,
            prevCursor: "cursor-1",
            hasMore: false,
          },
        },
      },
    }),
  );

  await expect(promise).resolves.toEqual({
    requestId: request.requestId,
    subscriptionId: "sub-1",
    subscription: expect.objectContaining({
      subscriptionId: "sub-1",
      release: expect.any(Function),
    }),
    entries: [],
    pageInfo: {
      nextCursor: null,
      prevCursor: "cursor-1",
      hasMore: false,
    },
  });
});

test("detaches an agent through the namespaced detach RPC", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.detachAgent("child-agent");

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  expect(request).toMatchObject({
    type: "agent.detach.request",
    agentId: "child-agent",
  });
  expect(typeof request.requestId).toBe("string");

  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.detach.response",
      payload: {
        requestId: request.requestId,
        agentId: "child-agent",
        accepted: true,
        error: null,
      },
    }),
  );

  await expect(promise).resolves.toBeUndefined();
});

test("sends active-scoped agent.list.request", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.fetchAgents({
    scope: "active",
    page: { limit: 50 },
  });

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  expect(request).toMatchObject({
    type: "agent.list.request",
    scope: "active",
  });

  mock.triggerMessage(
    JSON.stringify({
      type: "session",
      message: {
        type: "agent.list.response",
        payload: {
          requestId: request.requestId,
          entries: [],
          pageInfo: {
            nextCursor: null,
            prevCursor: null,
            hasMore: false,
          },
        },
      },
    }),
  );

  await expect(promise).resolves.toMatchObject({
    requestId: request.requestId,
    entries: [],
  });
});

test("fetches paginated agent history separately from active agents", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.fetchAgentHistory({
    page: { limit: 25, cursor: "cursor-1" },
    sort: [{ key: "updated_at", direction: "desc" }],
  });

  expect(mock.sent).toHaveLength(1);
  const request = parseSentFrame(mock.sent[0]);
  expect(request.type).toBe("agent.history.get.request");
  expect(request.page).toEqual({ limit: 25, cursor: "cursor-1" });

  mock.triggerMessage(
    JSON.stringify({
      type: "session",
      message: {
        type: "agent.history.get.response",
        payload: {
          requestId: request.requestId,
          entries: [],
          pageInfo: {
            nextCursor: null,
            prevCursor: "cursor-1",
            hasMore: false,
          },
        },
      },
    }),
  );

  await expect(promise).resolves.toEqual({
    requestId: request.requestId,
    entries: [],
    pageInfo: {
      nextCursor: null,
      prevCursor: "cursor-1",
      hasMore: false,
    },
  });
});

test("fetches scoped recent provider sessions", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.fetchRecentProviderSessions({
    cwd: "/tmp/repo",
    providers: ["my-claude"],
    since: "2026-04-30T00:00:00.000Z",
    limit: 25,
    query: "invoice",
  });

  expect(mock.sent).toHaveLength(1);
  const request = JSON.parse(String(mock.sent[0])) as {
    type: "session";
    message: {
      type: "provider.sessions.recent.list.request";
      requestId: string;
      cwd?: string;
      providers?: string[];
      since?: string;
      limit?: number;
      query?: string;
    };
  };
  expect(request.message).toMatchObject({
    type: "provider.sessions.recent.list.request",
    cwd: "/tmp/repo",
    providers: ["my-claude"],
    since: "2026-04-30T00:00:00.000Z",
    limit: 25,
    query: "invoice",
  });

  mock.triggerMessage(
    JSON.stringify({
      type: "session",
      message: {
        type: "provider.sessions.recent.list.response",
        payload: {
          requestId: request.message.requestId,
          entries: [
            {
              providerId: "codex",
              providerLabel: "Codex",
              providerHandleId: "thread-1",
              cwd: "/tmp/repo",
              title: "Import me",
              firstPromptPreview: "first prompt",
              lastPromptPreview: "last prompt",
              lastActivityAt: "2026-04-30T12:34:56.000Z",
            },
          ],
        },
      },
    }),
  );

  await expect(promise).resolves.toEqual({
    requestId: request.message.requestId,
    entries: [
      {
        providerId: "codex",
        providerLabel: "Codex",
        providerHandleId: "thread-1",
        cwd: "/tmp/repo",
        title: "Import me",
        firstPromptPreview: "first prompt",
        lastPromptPreview: "last prompt",
        lastActivityAt: "2026-04-30T12:34:56.000Z",
      },
    ],
  });
});

test("fetches a read-only native session preview page and echoes its cursor", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.fetchProviderSessionPreview({
    providerId: "deepseek-harness",
    providerHandleId: "native-session-1",
    cwd: "/tmp/repo",
    cursor: "opaque-cursor",
    limit: 50,
  });

  expect(mock.sent).toHaveLength(1);
  const request = JSON.parse(String(mock.sent[0])) as {
    type: "session";
    message: {
      type: "provider.sessions.preview.get.request";
      requestId: string;
      providerId: string;
      providerHandleId: string;
      cwd: string;
      cursor?: string;
      limit?: number;
    };
  };
  expect(request.message).toMatchObject({
    type: "provider.sessions.preview.get.request",
    providerId: "deepseek-harness",
    providerHandleId: "native-session-1",
    cwd: "/tmp/repo",
    cursor: "opaque-cursor",
    limit: 50,
  });

  mock.triggerMessage(
    JSON.stringify({
      type: "session",
      message: {
        type: "provider.sessions.preview.get.response",
        payload: {
          requestId: request.message.requestId,
          providerId: "deepseek-harness",
          providerHandleId: "native-session-1",
          cwd: "/tmp/repo",
          title: null,
          lastActivityAt: "2026-11-11T12:00:00.000Z",
          active: false,
          entries: [
            {
              key: "item-1",
              timestamp: "2026-11-11T11:59:00.000Z",
              item: { type: "user_message", text: "question" },
            },
          ],
          olderCursor: null,
          hasOlder: false,
        },
      },
    }),
  );

  const payload = await promise;
  expect(payload.entries).toHaveLength(1);
  expect(payload.hasOlder).toBe(false);
  expect(payload.olderCursor).toBeNull();
});

test("imports an agent by provider handle id", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.importAgent({
    providerId: "custom-codex",
    providerHandleId: "thread-1",
    cwd: "/tmp/repo",
  });

  expect(mock.sent).toHaveLength(1);
  const request = JSON.parse(String(mock.sent[0])) as {
    type: "session";
    message: {
      type: "agent.import.request";
      requestId: string;
      providerId?: string;
      providerHandleId?: string;
      sessionId?: string;
      cwd?: string;
    };
  };
  expect(request.message).toMatchObject({
    type: "agent.import.request",
    providerId: "custom-codex",
    providerHandleId: "thread-1",
    cwd: "/tmp/repo",
  });
  expect(request.message).not.toHaveProperty("sessionId");

  mock.triggerMessage(
    wrapSessionMessage({
      type: "status",
      payload: {
        status: "agent_resumed",
        requestId: request.message.requestId,
        agentId: "agent-1",
        timelineSize: 0,
        agent: {
          id: "agent-1",
          provider: "custom-codex",
          cwd: "/tmp/repo",
          model: null,
          features: [],
          thinkingOptionId: null,
          effectiveThinkingOptionId: null,
          createdAt: "2026-04-30T00:00:00.000Z",
          updatedAt: "2026-04-30T00:00:00.000Z",
          lastUserMessageAt: null,
          status: "idle",
          capabilities: {
            supportsStreaming: false,
            supportsSessionPersistence: false,
            supportsDynamicModes: false,
            supportsMcpServers: false,
            supportsReasoningStream: false,
            supportsToolInvocations: false,
          },
          currentModeId: null,
          availableModes: [],
          pendingPermissions: [],
          persistence: {
            provider: "custom-codex",
            sessionId: "thread-1",
            nativeHandle: "thread-1",
          },
          title: null,
          labels: {},
          requiresAttention: false,
          attentionReason: null,
        },
      },
    }),
  );

  await expect(promise).resolves.toMatchObject({
    id: "agent-1",
    provider: "custom-codex",
  });
});

test("uses server-provided dictation finish timeout budget", async () => {
  useHeartbeatClock();
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const finishPromise = client.finishDictationStream("dict-1", 0);
  const finishError = finishPromise.then(
    () => null,
    (error) => error,
  );

  expect(mock.sent).toHaveLength(1);
  mock.triggerMessage(
    wrapSessionMessage({
      type: "dictation.stream.finish.accepted",
      payload: {
        dictationId: "dict-1",
        timeoutMs: 100,
      },
    }),
  );

  await vi.advanceTimersByTimeAsync(5_101);
  const error = await finishError;
  expect(error).toBeInstanceOf(Error);
  if (error instanceof Error) {
    expect(error.message).toContain("Timeout waiting for dictation finalization (5100ms)");
  }

  vi.useRealTimers();
});

test("resolves dictation finish when final arrives after finish accepted", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const finishPromise = client.finishDictationStream("dict-2", 1);
  expect(mock.sent).toHaveLength(1);

  mock.triggerMessage(
    wrapSessionMessage({
      type: "dictation.stream.finish.accepted",
      payload: {
        dictationId: "dict-2",
        timeoutMs: 1000,
      },
    }),
  );
  mock.triggerMessage(
    wrapSessionMessage({
      type: "dictation.stream.final",
      payload: {
        dictationId: "dict-2",
        text: "hello",
      },
    }),
  );

  await expect(finishPromise).resolves.toEqual({
    dictationId: "dict-2",
    text: "hello",
  });
});

test("cancels waiters when send fails (no leaked timeouts)", async () => {
  useHeartbeatClock();
  const logger = createMockLogger();
  const mock = createMockTransport();
  let sendCount = 0;

  const transportFactory = () => ({
    ...mock.transport,
    send: () => {
      sendCount += 1;
      if (sendCount > 1) {
        throw new Error("boom");
      }
    },
  });

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.getCheckoutStatus("/tmp/project");
  await expect(promise).rejects.toThrow("boom");

  // Ensure we didn't leave a waiter behind that will reject later.
  const internal = client as unknown as { waiters: Set<unknown> };
  expect(internal.waiters.size).toBe(0);

  await vi.advanceTimersByTimeAsync(0);
  vi.useRealTimers();
});

test("lists available providers via RPC", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.listAvailableProviders();
  expect(mock.sent).toHaveLength(1);

  const request = parseSentFrame(mock.sent[0]);
  expect(request.type).toBe("provider.available.list.request");

  mock.triggerMessage(
    JSON.stringify({
      type: "session",
      message: {
        type: "provider.available.list.response",
        payload: {
          providers: [
            { provider: "claude", available: true, error: null },
            { provider: "codex", available: false, error: "Missing binary" },
          ],
          error: null,
          fetchedAt: "2026-02-12T00:00:00.000Z",
          requestId: request.requestId,
        },
      },
    }),
  );

  await expect(promise).resolves.toEqual({
    providers: [
      { provider: "claude", available: true, error: null },
      { provider: "codex", available: false, error: "Missing binary" },
    ],
    error: null,
    fetchedAt: "2026-02-12T00:00:00.000Z",
    requestId: request.requestId,
  });
});

test("requests provider snapshots conditionally and expands the compact response", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_provider_snapshot_test",
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.getProvidersSnapshot({ cwd: "/repo", ifNoneMatch: "previous-hash" });
  const request = parseSentFrame(mock.sent[0]);
  expect(request).toMatchObject({
    type: "provider.snapshot.get.request",
    cwd: "/repo",
    ifNoneMatch: "previous-hash",
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "provider.snapshot.get.response",
      payload: {
        entries: [],
        compactSnapshot: {
          entries: [
            {
              provider: "pi",
              status: "ready",
              enabled: true,
              models: [
                { id: "model-a", label: "Model A", thinkingSet: 0 },
                { id: "model-b", label: "Model B", thinkingSet: 0 },
              ],
            },
          ],
          thinkingSets: [
            {
              options: [{ id: "high", label: "High", isDefault: true }],
              defaultOptionId: "high",
            },
          ],
        },
        snapshotHash: "next-hash",
        generatedAt: "2026-08-04T00:00:00.000Z",
        requestId: request.requestId,
      },
    }),
  );

  const response = await promise;
  expect(response.entries[0]?.models).toEqual([
    {
      provider: "pi",
      id: "model-a",
      label: "Model A",
      thinkingOptions: [{ id: "high", label: "High", isDefault: true }],
      defaultThinkingOptionId: "high",
    },
    {
      provider: "pi",
      id: "model-b",
      label: "Model B",
      thinkingOptions: [{ id: "high", label: "High", isDefault: true }],
      defaultThinkingOptionId: "high",
    },
  ]);
  expect(response.entries[0]?.models?.[0]?.thinkingOptions).toBe(
    response.entries[0]?.models?.[1]?.thinkingOptions,
  );
});

test("compacts imported context with the destination model selection", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_context_compact_test",
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.compactAgentContext({
    cwd: "/repo",
    provider: "claude",
    model: "sonnet",
    thinkingOptionId: "high",
    context: "Older conversation segment",
  });
  const request = parseSentFrame(mock.sent[0]);
  expect(request).toMatchObject({
    type: "agent.context.compact.request",
    cwd: "/repo",
    provider: "claude",
    model: "sonnet",
    thinkingOptionId: "high",
    context: "Older conversation segment",
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.context.compact.response",
      payload: { requestId: request.requestId, summary: "Earlier decisions." },
    }),
  );

  await expect(promise).resolves.toBe("Earlier decisions.");
});

test("lists commands with draft config via RPC", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.listCommands({
    agentId: "__new_agent__",
    draftConfig: {
      provider: "codex",
      cwd: "/tmp/project",
      modeId: "bypassPermissions",
      model: "gpt-5",
      thinkingOptionId: "off",
    },
  });
  expect(mock.sent).toHaveLength(1);

  const request = parseSentFrame(mock.sent[0]);
  expect(request.type).toBe("agent.commands.list.request");
  expect(request.agentId).toBe("__new_agent__");
  expect(request.draftConfig).toEqual({
    provider: "codex",
    cwd: "/tmp/project",
    modeId: "bypassPermissions",
    model: "gpt-5",
    thinkingOptionId: "off",
  });

  mock.triggerMessage(
    JSON.stringify({
      type: "session",
      message: {
        type: "agent.commands.list.response",
        payload: {
          agentId: "__new_agent__",
          commands: [{ name: "help", description: "Show help", argumentHint: "" }],
          error: null,
          requestId: request.requestId,
        },
      },
    }),
  );

  await expect(promise).resolves.toEqual({
    agentId: "__new_agent__",
    commands: [{ name: "help", description: "Show help", argumentHint: "" }],
    error: null,
    requestId: request.requestId,
    ownershipApplicable: false,
    ownershipComplete: false,
  });
});

test("lists commands with explicit requestId via RPC", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.listCommands({
    agentId: "agent-1",
    requestId: "req-commands",
  });
  expect(mock.sent).toHaveLength(1);

  const request = parseSentFrame(mock.sent[0]);
  expect(request.type).toBe("agent.commands.list.request");
  expect(request.agentId).toBe("agent-1");
  expect(request.requestId).toBe("req-commands");
  expect(request.draftConfig).toBeUndefined();

  mock.triggerMessage(
    JSON.stringify({
      type: "session",
      message: {
        type: "agent.commands.list.response",
        payload: {
          agentId: "agent-1",
          commands: [],
          error: null,
          requestId: "req-commands",
        },
      },
    }),
  );

  await expect(promise).resolves.toEqual({
    agentId: "agent-1",
    commands: [],
    error: null,
    requestId: "req-commands",
    ownershipApplicable: false,
    ownershipComplete: false,
  });
});

test("preserves legacy listCommands id overload", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.listCommands("agent-1", "req-commands-legacy");

  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "agent.commands.list.request",
    requestId: "req-commands-legacy",
    agentId: "agent-1",
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.commands.list.response",
      payload: {
        agentId: "agent-1",
        commands: [],
        error: null,
        requestId: "req-commands-legacy",
      },
    }),
  );

  await expect(promise).resolves.toEqual({
    agentId: "agent-1",
    commands: [],
    error: null,
    requestId: "req-commands-legacy",
    ownershipApplicable: false,
    ownershipComplete: false,
  });
});

test("preserves legacy listCommands options overload", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const promise = client.listCommands("__new_agent__", {
    requestId: "req-commands-draft-legacy",
    draftConfig: {
      provider: "codex",
      cwd: "/tmp/project",
      modeId: "bypassPermissions",
      model: "gpt-5",
      thinkingOptionId: "off",
    },
  });

  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "agent.commands.list.request",
    requestId: "req-commands-draft-legacy",
    agentId: "__new_agent__",
    draftConfig: {
      provider: "codex",
      cwd: "/tmp/project",
      modeId: "bypassPermissions",
      model: "gpt-5",
      thinkingOptionId: "off",
    },
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.commands.list.response",
      payload: {
        agentId: "__new_agent__",
        commands: [{ name: "help", description: "Show help", argumentHint: "" }],
        error: null,
        requestId: "req-commands-draft-legacy",
      },
    }),
  );

  await expect(promise).resolves.toEqual({
    agentId: "__new_agent__",
    commands: [{ name: "help", description: "Show help", argumentHint: "" }],
    error: null,
    requestId: "req-commands-draft-legacy",
    ownershipApplicable: false,
    ownershipComplete: false,
  });
});

test("createTerminal rejects removed ownership options before sending a command", async () => {
  type Options = NonNullable<Parameters<DaemonClient["createTerminal"]>[3]>;
  expectTypeOf<Extract<"agentId", keyof Options>>().toEqualTypeOf<never>();

  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen();
  await connected;

  const options = { workspaceId: "ws-1", command: "echo", args: ["hello"] };
  const legacy = { ...options, agentId: "agent-1" };
  await expect(client.createTerminal("/repo", "shell", "old", legacy)).rejects.toThrow(/agentId/);
  expect(mock.sent).toHaveLength(0);

  const request = client.createTerminal("/repo", "shell", "new", options);
  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "terminal.create.request",
    cwd: "/repo",
    name: "shell",
    requestId: "new",
    ...options,
  });
  const payload = { terminal: null, error: "command unavailable", requestId: "new" };
  mock.triggerMessage(wrapSessionMessage({ type: "terminal.create.response", payload }));
  await expect(request).resolves.toEqual(payload);
});

test("emits output events for the active terminal stream", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const seen: string[] = [];
  const unsubscribe = client.onTerminalStreamEvent((event) => {
    if (event.type !== "output") {
      return;
    }
    seen.push(new TextDecoder().decode(event.data));
  });

  const subscribePromise = client.subscribeTerminal("term-1", { requestId: "sub-1" });
  await vi.waitFor(() =>
    expect(parseSentFrame(mock.sent.at(-1)).type).toBe("terminal.subscribe.request"),
  );
  mock.triggerMessage(
    wrapSessionMessage({
      type: "terminal.subscribe.response",
      payload: {
        subscriptionId: "server-" + String(parseSentFrame(mock.sent.at(-1)).requestId),
        terminalId: "term-1",
        slot: 11,
        error: null,
        requestId: "sub-1",
      },
    }),
  );
  await subscribePromise;

  mock.triggerMessage(
    encodeTerminalStreamFrame({
      opcode: TerminalStreamOpcode.Output,
      slot: 11,
      payload: new TextEncoder().encode("hello"),
    }),
  );

  expect(seen).toEqual(["hello"]);
  expect(mock.sent).toHaveLength(1);
  unsubscribe();
});

test("emits snapshot events for the subscribed terminal stream", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const snapshots: unknown[] = [];
  client.onTerminalStreamEvent((event) => {
    if (event.type !== "snapshot") {
      return;
    }
    snapshots.push(event.state);
  });

  const subscribePromise = client.subscribeTerminal("term-1", { requestId: "sub-2" });
  await vi.waitFor(() =>
    expect(parseSentFrame(mock.sent.at(-1)).type).toBe("terminal.subscribe.request"),
  );
  mock.triggerMessage(
    wrapSessionMessage({
      type: "terminal.subscribe.response",
      payload: {
        subscriptionId: "server-" + String(parseSentFrame(mock.sent.at(-1)).requestId),
        terminalId: "term-1",
        slot: 12,
        error: null,
        requestId: "sub-2",
      },
    }),
  );
  await subscribePromise;

  const state = {
    rows: 1,
    cols: 5,
    grid: [[{ char: "h" }, { char: "e" }, { char: "l" }, { char: "l" }, { char: "o" }]],
    scrollback: [],
    cursor: { row: 0, col: 5 },
  };
  mock.triggerMessage(
    encodeTerminalStreamFrame({
      opcode: TerminalStreamOpcode.Snapshot,
      slot: 12,
      payload: encodeTerminalSnapshotPayload(state),
    }),
  );

  expect(snapshots).toEqual([state]);
});

test("tells a terminal observer its new size before the screen restored at it", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const events: unknown[] = [];
  const observation = client.observeTerminal("term-1", (event) => events.push(event), {
    requestId: "sub-resize",
  });
  await vi.waitFor(() =>
    expect(parseSentFrame(mock.sent.at(-1)).type).toBe("terminal.subscribe.request"),
  );
  mock.triggerMessage(
    wrapSessionMessage({
      type: "terminal.subscribe.response",
      payload: {
        subscriptionId: "server-sub-resize",
        terminalId: "term-1",
        slot: 13,
        error: null,
        requestId: "sub-resize",
      },
    }),
  );
  await observation.ready;

  // The daemon's frame: opcode 0x03, the slot, then the size as JSON.
  const restored = new TextEncoder().encode("screen at 30x100");
  mock.triggerMessage(
    encodeTerminalStreamFrame({
      opcode: TerminalStreamOpcode.Resize,
      slot: 13,
      payload: '{"rows":30,"cols":100}',
    }),
  );
  mock.triggerMessage(
    encodeTerminalStreamFrame({ opcode: TerminalStreamOpcode.Resize, slot: 13, payload: "{" }),
  );
  mock.triggerMessage(
    encodeTerminalStreamFrame({
      opcode: TerminalStreamOpcode.Restore,
      slot: 13,
      payload: restored,
    }),
  );

  const identity = { terminalId: "term-1", subscriptionId: "server-sub-resize" };
  expect(events).toEqual([
    { ...identity, type: "resize", rows: 30, cols: 100 },
    { ...identity, type: "restore", data: restored },
  ]);
  // Learning the size sends nothing: only the subscribe request ever left the client.
  expect(mock.sent).toHaveLength(1);
});

test("sends explicit terminal input and resize commands", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const subscribePromise = client.subscribeTerminal("term-1", { requestId: "sub-3" });
  await vi.waitFor(() =>
    expect(parseSentFrame(mock.sent.at(-1)).type).toBe("terminal.subscribe.request"),
  );
  mock.triggerMessage(
    wrapSessionMessage({
      type: "terminal.subscribe.response",
      payload: {
        subscriptionId: "server-" + String(parseSentFrame(mock.sent.at(-1)).requestId),
        terminalId: "term-1",
        slot: 13,
        error: null,
        requestId: "sub-3",
      },
    }),
  );
  await subscribePromise;
  mock.sent.length = 0;

  client.sendTerminalInput("term-1", {
    type: "input",
    data: "echo hello\r",
  });
  client.sendTerminalInput("term-1", {
    type: "resize",
    rows: 24,
    cols: 80,
    intent: "update",
  });

  expect(mock.sent.map(parseSentFrame)).toEqual([
    {
      type: "terminal.input",
      terminalId: "term-1",
      message: { type: "input", data: "echo hello\r" },
    },
    {
      type: "terminal.input",
      terminalId: "term-1",
      message: { type: "resize", rows: 24, cols: 80, intent: "update" },
    },
  ]);
});

test("routes concurrent terminal stream frames by slot", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const seen: string[] = [];
  client.onTerminalStreamEvent((event) => {
    if (event.type !== "output") {
      return;
    }
    seen.push(`${event.terminalId}:${new TextDecoder().decode(event.data)}`);
  });

  const subscribeFirstPromise = client.subscribeTerminal("term-1", { requestId: "sub-multi-1" });
  await vi.waitFor(() =>
    expect(parseSentFrame(mock.sent.at(-1)).type).toBe("terminal.subscribe.request"),
  );
  mock.triggerMessage(
    wrapSessionMessage({
      type: "terminal.subscribe.response",
      payload: {
        subscriptionId: "server-" + String(parseSentFrame(mock.sent.at(-1)).requestId),
        terminalId: "term-1",
        slot: 21,
        error: null,
        requestId: "sub-multi-1",
      },
    }),
  );
  await subscribeFirstPromise;

  const subscribeSecondPromise = client.subscribeTerminal("term-2", { requestId: "sub-multi-2" });
  await vi.waitFor(() =>
    expect(parseSentFrame(mock.sent.at(-1)).type).toBe("terminal.subscribe.request"),
  );
  mock.triggerMessage(
    wrapSessionMessage({
      type: "terminal.subscribe.response",
      payload: {
        subscriptionId: "server-" + String(parseSentFrame(mock.sent.at(-1)).requestId),
        terminalId: "term-2",
        slot: 22,
        error: null,
        requestId: "sub-multi-2",
      },
    }),
  );
  await subscribeSecondPromise;
  mock.sent.length = 0;

  mock.triggerMessage(
    encodeTerminalStreamFrame({
      opcode: TerminalStreamOpcode.Output,
      slot: 22,
      payload: new TextEncoder().encode("beta"),
    }),
  );
  mock.triggerMessage(
    encodeTerminalStreamFrame({
      opcode: TerminalStreamOpcode.Output,
      slot: 21,
      payload: new TextEncoder().encode("alpha"),
    }),
  );

  client.sendTerminalInput("term-2", {
    type: "input",
    data: "echo beta\r",
  });
  client.sendTerminalInput("term-1", {
    type: "resize",
    rows: 10,
    cols: 20,
  });

  expect(seen).toEqual(["term-2:beta", "term-1:alpha"]);
  expect(mock.sent.map(parseSentFrame)).toEqual([
    {
      type: "terminal.input",
      terminalId: "term-2",
      message: { type: "input", data: "echo beta\r" },
    },
    {
      type: "terminal.input",
      terminalId: "term-1",
      message: { type: "resize", rows: 10, cols: 20 },
    },
  ]);
});

test("ignores terminal stream frames after terminal.stream.exit", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const seen: string[] = [];
  const unsubscribe = client.onTerminalStreamEvent((event) => {
    if (event.type !== "output") {
      return;
    }
    seen.push(new TextDecoder().decode(event.data));
  });

  const subscribePromise = client.subscribeTerminal("term-1", { requestId: "sub-4" });
  await vi.waitFor(() =>
    expect(parseSentFrame(mock.sent.at(-1)).type).toBe("terminal.subscribe.request"),
  );
  mock.triggerMessage(
    wrapSessionMessage({
      type: "terminal.subscribe.response",
      payload: {
        subscriptionId: "server-" + String(parseSentFrame(mock.sent.at(-1)).requestId),
        terminalId: "term-1",
        slot: 14,
        error: null,
        requestId: "sub-4",
      },
    }),
  );
  await subscribePromise;

  mock.triggerMessage(
    encodeTerminalStreamFrame({
      opcode: TerminalStreamOpcode.Output,
      slot: 14,
      payload: new TextEncoder().encode("before-exit"),
    }),
  );
  expect(seen).toEqual(["before-exit"]);

  mock.triggerMessage(
    wrapSessionMessage({
      type: "terminal.stream.exit",
      payload: {
        subscriptionId: "server-sub-4",
        terminalId: "term-1",
      },
    }),
  );

  mock.triggerMessage(
    encodeTerminalStreamFrame({
      opcode: TerminalStreamOpcode.Output,
      slot: 14,
      payload: new TextEncoder().encode("after-exit"),
    }),
  );

  expect(seen).toEqual(["before-exit"]);
  await vi.waitFor(() =>
    expect(parseSentFrame(mock.sent.at(-1)).type).toBe("subscription.release.request"),
  );
  const release = parseSentFrame(mock.sent.at(-1));
  mock.triggerMessage(
    wrapSessionMessage({
      type: "subscription.release.response",
      payload: {
        requestId: release.requestId,
        subscriptionId: "server-sub-4",
        released: true,
      },
    }),
  );
  await Promise.resolve();
  unsubscribe();
});

test("parses canonical agent.stream tool_call payloads without crashing", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const received: unknown[] = [];
  const unsubscribe = client.on("agent.stream", (msg) => {
    received.push(msg);
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.stream",
      payload: {
        agentId: "agent_cli",
        timestamp: "2026-02-08T20:20:00.000Z",
        event: {
          type: "timeline",
          provider: "codex",
          item: {
            type: "tool_call",
            callId: "call_cli_stream",
            name: "shell",
            status: "running",
            detail: {
              type: "shell",
              command: "pwd",
            },
            error: null,
          },
        },
      },
    }),
  );

  unsubscribe();

  expect(received).toHaveLength(1);
  expect(received[0]).toMatchObject({
    payload: {
      event: {
        item: {
          status: "running",
          error: null,
          detail: { type: "shell" },
        },
      },
    },
  });
  expect(logger.warn).not.toHaveBeenCalled();
});

test("drops legacy agent.stream tool_call payloads and logs validation warning", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const received: unknown[] = [];
  const unsubscribe = client.on("agent.stream", (msg) => {
    received.push(msg);
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.stream",
      payload: {
        agentId: "agent_cli",
        timestamp: "2026-02-08T20:20:00.000Z",
        event: {
          type: "timeline",
          provider: "codex",
          item: {
            type: "tool_call",
            callId: "call_cli_stream_legacy",
            name: "shell",
            status: "inProgress",
            detail: {
              type: "unknown",
              input: { command: "pwd" },
              output: null,
            },
          },
        },
      },
    }),
  );

  unsubscribe();

  expect(received).toHaveLength(0);
  expect(logger.warn).toHaveBeenCalled();
});

test("parses canonical agent.timeline.get.response payloads without crashing", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const received: unknown[] = [];
  const unsubscribe = client.on("agent.timeline.get.response", (msg) => {
    received.push(msg);
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.timeline.get.response",
      payload: {
        requestId: "req-1",
        agentId: "agent_cli",
        agent: null,
        direction: "tail",
        projection: "projected",
        epoch: "epoch-1",
        reset: false,
        staleCursor: false,
        gap: false,
        window: { minSeq: 1, maxSeq: 1, nextSeq: 2 },
        startCursor: { epoch: "epoch-1", seq: 1 },
        endCursor: { epoch: "epoch-1", seq: 1 },
        hasOlder: false,
        hasNewer: false,
        entries: [
          {
            timestamp: "2026-02-08T20:20:00.000Z",
            provider: "codex",
            seqStart: 1,
            seqEnd: 1,
            sourceSeqRanges: [{ startSeq: 1, endSeq: 1 }],
            collapsed: [],
            item: {
              type: "tool_call",
              callId: "call_cli_snapshot",
              name: "shell",
              status: "running",
              detail: {
                type: "shell",
                command: "pwd",
              },
              error: null,
            },
          },
        ],
        error: null,
      },
    }),
  );

  unsubscribe();

  expect(received).toHaveLength(1);
  expect(received[0]).toMatchObject({
    payload: {
      entries: [
        {
          item: {
            type: "tool_call",
            status: "running",
            error: null,
            detail: { type: "shell" },
          },
        },
      ],
    },
  });
  expect(logger.warn).not.toHaveBeenCalled();
});

test("validation warnings identify uncorrelated stream messages without recording their payloads", async () => {
  const mock = createMockTransport();
  const logger = createMockLogger();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "stream-diagnostics",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen();
  await connected;
  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent_stream",
      payload: {
        agentId: "agent",
        timestamp: "2026-10-11T00:00:00Z",
        event: {
          type: "usage_updated",
          provider: "codex",
          usage: { inputTokens: "private-content" },
        },
      },
    }),
  );
  expect(logger.warn).toHaveBeenCalledWith(
    expect.objectContaining({
      msgType: "agent_stream",
      envelopeType: "session",
      serverId: "srv_test_1",
    }),
    "Message validation failed",
  );
  expect(JSON.stringify(logger.warn.mock.calls)).not.toContain("private-content");
});

test("rejects and logs a correlated response that violates the protocol schema", async () => {
  const mock = createMockTransport();
  const warnings: { fields: object; message: string }[] = [];
  const logger: Logger = {
    ...noopLogger,
    warn: (fields, message) => warnings.push({ fields, message: message ?? "" }),
  };

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const response = client.fetchAgentTimeline("agent_cli", {
    requestId: "req-invalid",
    timeout: 1,
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.timeline.get.response",
      payload: {
        requestId: "req-invalid",
        agentId: "agent_cli",
        agent: null,
        direction: "tail",
        projection: "projected",
        epoch: "epoch-1",
        reset: false,
        staleCursor: false,
        gap: false,
        window: { minSeq: 1, maxSeq: 1, nextSeq: 2 },
        startCursor: { epoch: "epoch-1", seq: 1 },
        endCursor: { epoch: "epoch-1", seq: 1 },
        hasOlder: false,
        hasNewer: false,
        entries: [
          {
            timestamp: "2026-02-08T20:20:00.000Z",
            provider: "codex",
            seqStart: 1,
            seqEnd: 1,
            sourceSeqRanges: [{ startSeq: 1, endSeq: 1 }],
            collapsed: [],
            item: {
              type: "tool_call",
              callId: "call_cli_invalid",
              name: "shell",
              status: "inProgress",
              detail: {
                type: "unknown",
                input: { command: "pwd" },
                output: null,
              },
            },
          },
        ],
        error: null,
      },
    }),
  );

  await expect(response).rejects.toMatchObject({
    requestId: "req-invalid",
    message: expect.stringMatching(/validation/i),
  });
  expect(warnings).toEqual([
    {
      message: "Message validation failed",
      fields: expect.objectContaining({
        msgType: "agent.timeline.get.response",
        requestId: "req-invalid",
        bytes: expect.any(Number),
        issueCount: expect.any(Number),
        issues: expect.arrayContaining([
          expect.objectContaining({ code: expect.any(String), path: expect.any(Array) }),
        ]),
      }),
    },
  ]);
  expect(JSON.stringify(warnings)).not.toContain('"command"');
});

test("does not reject a request for an invalid correlated progress event", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger: noopLogger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const response = client.updateDaemon("req-update");

  mock.triggerMessage(
    wrapSessionMessage({
      type: "daemon.update.progress",
      payload: {
        requestId: "req-update",
        phase: "verifying",
      },
    }),
  );
  mock.triggerMessage(
    wrapSessionMessage({
      type: "daemon.update.response",
      payload: {
        requestId: "req-update",
        success: true,
        error: null,
        previousVersion: "0.1.106",
        newVersion: "0.1.107",
      },
    }),
  );

  await expect(response).resolves.toMatchObject({
    requestId: "req-update",
    success: true,
  });
});

test("delivers validated GitHub clone progress to its listener", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger: noopLogger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const updates: Array<{
    requestId: string;
    repo: string;
    phase: string;
    percent: number;
  }> = [];
  const unsubscribe = client.on("project.github.clone.progress", (message) => {
    updates.push(message.payload);
  });
  mock.triggerMessage(
    wrapSessionMessage({
      type: "project.github.clone.progress",
      payload: {
        requestId: "clone-1",
        repo: "owner/repo",
        phase: "receiving",
        percent: 44,
      },
    }),
  );
  unsubscribe();

  expect(updates).toEqual([
    { requestId: "clone-1", repo: "owner/repo", phase: "receiving", percent: 44 },
  ]);
});

test("sends subscribe/unsubscribe terminals messages", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const observation = client.observeTerminals({ cwd: "/tmp/project" });
  await vi.waitFor(() => expect(mock.sent).toHaveLength(1));
  const request = parseSentFrame(mock.sent[0]);
  expect(request).toMatchObject({ type: "terminal.list.subscribe.request", cwd: "/tmp/project" });
  expect(request.subscriptionId).toBeUndefined();
  mock.triggerMessage(
    wrapSessionMessage({
      type: "terminal.list.changed",
      payload: {
        requestId: request.requestId,
        subscriptionId: "server-terminals",
        cwd: "/tmp/project",
        terminals: [],
      },
    }),
  );
  await observation.ready;
  const release = observation.release();
  await vi.waitFor(() => expect(mock.sent).toHaveLength(2));
  const requestRelease = parseSentFrame(mock.sent[1]);
  expect(requestRelease).toMatchObject({
    type: "subscription.release.request",
    subscriptionId: "server-terminals",
  });
  mock.triggerMessage(
    wrapSessionMessage({
      type: "subscription.release.response",
      payload: {
        requestId: requestRelease.requestId,
        subscriptionId: "server-terminals",
        released: true,
      },
    }),
  );
  await release;
});

test("keeps the original disconnect reason when a subscription release is pending", async () => {
  const mock = createMockTransport();
  const close = vi.spyOn(mock.transport, "close");
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "release-disconnect",
    logger: noopLogger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen();
  await connected;

  const observation = client.observeTerminals({ cwd: "/tmp/project" });
  await vi.waitFor(() => expect(mock.sent).toHaveLength(1));
  mock.triggerMessage(
    wrapSessionMessage({
      type: "terminal.list.changed",
      payload: {
        requestId: parseSentFrame(mock.sent[0]).requestId,
        subscriptionId: "server-terminals",
        cwd: "/tmp/project",
        terminals: [],
      },
    }),
  );
  await observation.ready;

  const release = observation.release();
  await vi.waitFor(() => expect(mock.sent).toHaveLength(2));
  expect(parseSentFrame(mock.sent[1]).type).toBe("subscription.release.request");

  mock.triggerClose({ code: 1006, reason: "Hub link reset (grace_expired)." });
  await expect(release).resolves.toBeUndefined();
  expect(client.getConnectionState()).toEqual({
    status: "disconnected",
    reason: "Hub link reset (grace_expired).",
  });
  expect(client.lastError).toBe("Hub link reset (grace_expired).");
  expect(close).not.toHaveBeenCalled();
});

test("dispatches terminal.list.changed events to typed listeners", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const received: Array<{ cwd: string; names: string[] }> = [];
  const unsubscribe = client.on("terminal.list.changed", (message) => {
    received.push({
      cwd: message.payload.cwd,
      names: message.payload.terminals.map((terminal) => terminal.name),
    });
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "terminal.list.changed",
      payload: {
        cwd: "/tmp/project",
        terminals: [
          {
            id: "term-1",
            name: "Dev Server",
          },
        ],
      },
    }),
  );

  unsubscribe();

  expect(received).toEqual([
    {
      cwd: "/tmp/project",
      names: ["Dev Server"],
    },
  ]);
});

test("sends provider.usage.list.request and resolves provider.usage.list.response", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const usagePromise = client.listProviderUsage({
    requestId: "usage-1",
    agentId: "agent-usage",
    providerId: "glm",
    forceRefresh: true,
  });

  expect(JSON.parse(assertStr(mock.sent[0]))).toEqual({
    type: "session",
    message: {
      type: "provider.usage.list.request",
      requestId: "usage-1",
      agentId: "agent-usage",
      providerId: "glm",
      forceRefresh: true,
    },
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "provider.usage.list.response",
      payload: {
        requestId: "usage-1",
        fetchedAt: "2026-06-19T00:00:00.000Z",
        providers: [
          {
            providerId: "glm",
            displayName: "GLM coding plan",
            status: "available",
            planLabel: "GLM coding plan",
            windows: [
              {
                id: "biweekly",
                label: "Biweekly",
                usedPct: 23,
                remainingPct: 77,
              },
            ],
          },
        ],
      },
    }),
  );

  await expect(usagePromise).resolves.toEqual({
    requestId: "usage-1",
    fetchedAt: "2026-06-19T00:00:00.000Z",
    providers: [
      {
        providerId: "glm",
        displayName: "GLM coding plan",
        status: "available",
        planLabel: "GLM coding plan",
        windows: [
          {
            id: "biweekly",
            label: "Biweekly",
            usedPct: 23,
            remainingPct: 77,
          },
        ],
      },
    ],
  });
});

test("sends provider.usage.ledger.request and resolves provider.usage.ledger.response", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const ledgerPromise = client.listUsageLedger({
    requestId: "ledger-1",
    from: 1_762_560_000_000,
    to: 1_762_646_400_000,
    groupBy: ["provider", "day"],
  });

  expect(JSON.parse(assertStr(mock.sent[0]))).toEqual({
    type: "session",
    message: {
      type: "provider.usage.ledger.request",
      requestId: "ledger-1",
      from: 1_762_560_000_000,
      to: 1_762_646_400_000,
      groupBy: ["provider", "day"],
    },
  });

  const payload = {
    requestId: "ledger-1",
    rows: [
      {
        key: { provider: "codex", day: "2025-11-08" },
        calls: 3,
        failedCalls: 1,
        requests: 5,
        inputTokens: 100,
        outputTokens: 200,
        cacheReadTokens: 300,
        cacheWriteTokens: 40,
        reportedCostUsd: 0,
        costReportedRequests: 0,
        lowerBoundCalls: 1,
        missingCalls: 0,
      },
    ],
    since: 1_762_000_000_000,
  };
  mock.triggerMessage(wrapSessionMessage({ type: "provider.usage.ledger.response", payload }));

  await expect(ledgerPromise).resolves.toEqual(payload);
});

test("sends agent.items.close.request and resolves agent.items.close.response", async () => {
  const logger = createMockLogger();
  const mock = createMockTransport();

  const client = new DaemonClient({
    url: "ws://test",
    clientId: "clsk_unit_test",
    logger,
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);

  const connectPromise = client.connect();
  mock.triggerOpen();
  await connectPromise;

  const responsePromise = client.closeItems(
    {
      agentIds: ["agent-1"],
      terminalIds: ["term-1"],
    },
    "req-close-items",
  );

  expect(JSON.parse(assertStr(mock.sent[0]))).toEqual({
    type: "session",
    message: {
      type: "agent.items.close.request",
      agentIds: ["agent-1"],
      terminalIds: ["term-1"],
      requestId: "req-close-items",
    },
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.items.close.response",
      payload: {
        agents: [{ agentId: "agent-1", archivedAt: "2026-04-01T00:00:00.000Z" }],
        terminals: [{ terminalId: "term-1", success: true }],
        requestId: "req-close-items",
      },
    }),
  );

  await expect(responsePromise).resolves.toEqual({
    agents: [{ agentId: "agent-1", archivedAt: "2026-04-01T00:00:00.000Z" }],
    terminals: [{ terminalId: "term-1", success: true }],
    requestId: "req-close-items",
  });
});

test("waitForFinish with timeout=0 omits timeoutMs and has no client deadline", async () => {
  useHeartbeatClock();
  try {
    const logger = createMockLogger();
    const mock = createMockTransport();

    const client = new DaemonClient({
      url: "ws://test",
      clientId: "clsk_unit_test",
      logger,
      reconnect: { enabled: false },
      transportFactory: () => mock.transport,
    });
    clients.push(client);

    const connectPromise = client.connect();
    mock.triggerOpen();
    await connectPromise;

    const waitPromise = client.waitForFinish("agent-wait-zero-timeout", 0);

    expect(mock.sent).toHaveLength(1);
    const request = parseSentFrame(mock.sent[0]);
    expect(request.type).toBe("agent.finish.wait.request");
    expect(request.agentId).toBe("agent-wait-zero-timeout");
    expect(request).not.toHaveProperty("timeoutMs");

    let settled: "pending" | "resolved" | "rejected" = "pending";
    void waitPromise.then(
      () => {
        settled = "resolved";
        return null;
      },
      () => {
        settled = "rejected";
        return null;
      },
    );

    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    expect(settled).toBe("pending");

    mock.triggerMessage(
      wrapSessionMessage({
        type: "agent.finish.wait.response",
        payload: {
          requestId: request.requestId,
          status: "idle",
          final: null,
          error: null,
          lastMessage: null,
        },
      }),
    );

    await expect(waitPromise).resolves.toEqual({
      status: "idle",
      final: null,
      error: null,
      lastMessage: null,
    });
  } finally {
    vi.useRealTimers();
  }
});

test("wire snapshot callers own expansion and receive hash references unchanged", async () => {
  const transport = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "wire-catalog",
    providerSnapshots: "wire",
    reconnect: { enabled: false },
    transportFactory: () => transport.transport,
  });
  clients.push(client);
  const connected = client.connect();
  transport.triggerOpen({ preserveSent: true });
  await connected;
  const received: unknown[] = [];
  client.on("provider.snapshot.update", (message) => received.push(message.payload));
  const payload = {
    entries: [],
    snapshotHash: "content",
    fetchedAt: { codex: "2026-09-06T12:00:00.000Z" },
    generatedAt: "2026-09-06T12:00:00.000Z",
  };
  transport.triggerMessage(wrapSessionMessage({ type: "provider.snapshot.update", payload }));
  expect(received).toEqual([payload]);
  const request = client.getProvidersSnapshot();
  const sent = parseSentFrame(transport.sent.at(-1)!);
  const body = {
    ...payload,
    compactSnapshot: {
      entries: [
        {
          provider: "codex",
          enabled: true,
          status: "ready",
          models: [{ id: "astra", label: "Astra" }],
        },
      ],
      thinkingSets: [],
    },
    requestId: sent.requestId,
  };
  transport.triggerMessage(
    wrapSessionMessage({ type: "provider.snapshot.get.response", payload: body }),
  );
  expect(await request).toEqual(body);
});

test("creation lifecycle sends the keyed agent and initial prompt as one intent", async () => {
  const transport = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "creation-contract",
    transportFactory: () => transport.transport,
    reconnect: { enabled: false },
  });
  clients.push(client);
  const connected = client.connect();
  transport.triggerOpen({ features: { creationLifecycle: true, agentRequestReceipts: true } });
  await connected;
  const creation = client.createAgent({
    idempotencyKey: "draft-one",
    provider: "codex",
    cwd: "/project",
    workspaceId: "wks_0123456789abcdef",
    initialPrompt: "Start once",
    clientMessageId: "first-message",
  });
  void creation.catch(() => undefined);
  const request = parseSentFrame(transport.sent[0]);
  expect(request).toMatchObject({
    type: "agent.create.request",
    idempotencyKey: "draft-one",
    initialPrompt: "Start once",
    clientMessageId: "first-message",
  });
  transport.triggerMessage(
    wrapSessionMessage({
      type: "agent.create.response",
      payload: { requestId: request.requestId, agent: null, error: "provider unavailable" },
    }),
  );
  await expect(creation).rejects.toThrow("provider unavailable");
  expect(transport.sent).toHaveLength(1);
});

test("creation lifecycle acknowledgement reaches the observer before the final response", async () => {
  const transport = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "creation-progress",
    transportFactory: () => transport.transport,
    reconnect: { enabled: false },
  });
  clients.push(client);
  const connected = client.connect();
  transport.triggerOpen({ features: { creationLifecycle: true } });
  await connected;
  const phases: string[] = [];
  const creation = client.createAgent({
    provider: "codex",
    cwd: "/project",
    idempotencyKey: "observe-one",
    onEvent: (snapshot) => phases.push(snapshot.phase),
  });
  void creation.catch(() => undefined);
  const request = parseSentFrame(transport.sent[0]);
  transport.triggerMessage(
    wrapSessionMessage({
      type: "agent.create.update",
      payload: {
        kind: "agent",
        idempotencyKey: "observe-one",
        revision: 0,
        phase: "accepted",
        workspaceId: null,
        agentId: "00000000-0000-4000-8000-000000000001",
        error: null,
      },
    }),
  );
  expect(phases).toEqual(["accepted"]);
  transport.triggerMessage(
    wrapSessionMessage({
      type: "agent.create.response",
      payload: { requestId: request.requestId, agent: null, error: "provider unavailable" },
    }),
  );
  await expect(creation).rejects.toThrow("provider unavailable");
});

test("creation reconnect observation uses connection-owned subscriptions and releases on completion", async () => {
  const transport = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "creation-reconnect",
    transportFactory: () => transport.transport,
    reconnect: { enabled: false },
  });
  clients.push(client);
  const features = { creationLifecycle: true, ownedSubscriptions: true };
  const connect = client.connect();
  transport.triggerOpen({ features });
  await connect;
  const phases: string[] = [];
  const creation = client.createWorkspace({
    idempotencyKey: "reconnect-one",
    source: { kind: "directory", path: "/project" },
    onEvent: (snapshot) => phases.push(snapshot.phase),
  });
  void creation.catch(() => undefined);
  const snapshot = {
    kind: "workspace",
    idempotencyKey: "reconnect-one",
    phase: "accepted",
    revision: 0,
    workspaceId: "wks_0123456789abcdef",
    agentId: null,
    error: null,
  };
  for (const subscriptionId of ["first-connection", "second-connection"]) {
    transport.triggerClose();
    const reconnected = client.connect();
    transport.triggerOpen({ features });
    await reconnected;
    await expect.poll(() => transport.sent.length).toBe(1);
    const request = parseSentFrame(transport.sent[0]);
    expect(request).toMatchObject({
      type: "creation.subscribe.request",
      idempotencyKey: "reconnect-one",
    });
    transport.triggerMessage(
      wrapSessionMessage({
        type: "creation.subscribe.response",
        payload: {
          requestId: request.requestId,
          subscriptionId,
          snapshot,
          error: null,
        },
      }),
    );
  }
  transport.triggerMessage(
    wrapSessionMessage({
      type: "workspace.create.update",
      payload: {
        ...snapshot,
        subscriptionId: "second-connection",
        revision: 1,
        phase: "failed",
        error: "Provisioning failed",
      },
    }),
  );
  expect(await creation).toMatchObject({ error: "Provisioning failed" });
  await expect.poll(() => transport.sent.length).toBe(2);
  const release = parseSentFrame(transport.sent.at(-1));
  expect(release).toMatchObject({
    type: "subscription.release.request",
    subscriptionId: "second-connection",
  });
  transport.triggerMessage(
    wrapSessionMessage({
      type: "subscription.release.response",
      payload: {
        requestId: release.requestId,
        subscriptionId: "second-connection",
      },
    }),
  );
  expect(phases).toEqual(["accepted", "failed"]);
});

test("uploadFile stops sending chunks when the connection closes between sends", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "upload-interrupted",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connection = client.connect();
  mock.triggerOpen();
  await connection;
  const upload = client.uploadFile({
    fileName: "test.bin",
    mimeType: "application/octet-stream",
    bytes: new Uint8Array(1024 * 1024),
  });
  const rejection = expect(upload).rejects.toThrow();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const beforeClose = mock.sent.length;
  mock.triggerClose();
  await rejection;
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(mock.sent).toHaveLength(beforeClose);
  expect(
    mock.sent
      .filter((frame) => typeof frame !== "string")
      .map(assertUint8Array)
      .map(decodeFileTransferFrame)
      .some((frame) => frame.opcode === FileTransferOpcode.FileEnd),
  ).toBe(false);
});

test("uploadFile waits for transport acknowledgements before sending another frame", async () => {
  const mock = createMockTransport();
  const acknowledgements: (() => void)[] = [];
  mock.transport.drain = () => new Promise<void>((resolve) => acknowledgements.push(resolve));
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "upload-backpressure",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen();
  await connected;
  await expect(
    client.uploadFile({
      fileName: "bad",
      mimeType: "text/plain",
      bytes: new Uint8Array([1]),
      chunkSize: 0,
    }),
  ).rejects.toThrow("chunk size");
  expect(mock.sent).toHaveLength(0);
  const upload = client.uploadFile({
    fileName: "test",
    mimeType: "text/plain",
    bytes: new Uint8Array([1, 2]),
    chunkSize: 1,
    requestId: "backpressure",
  });
  for (let index = 0; index < 4; index++) {
    await vi.waitFor(() => expect(acknowledgements).toHaveLength(index + 1));
    const frameCount = mock.sent.length;
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(mock.sent).toHaveLength(frameCount);
    acknowledgements[index]();
  }
  mock.triggerMessage(
    wrapSessionMessage({
      type: "file.upload.response",
      payload: {
        requestId: "backpressure",
        file: {
          type: "uploaded_file",
          id: "upload_backpressure",
          fileName: "test",
          mimeType: "text/plain",
          size: 2,
          path: "/tmp/test",
        },
        error: null,
      },
    }),
  );
  await expect(upload).resolves.toMatchObject({ requestId: "backpressure" });
  expect(
    mock.sent
      .slice(1)
      .map(assertUint8Array)
      .map(decodeFileTransferFrame)
      .map((frame) => frame.opcode),
  ).toEqual([
    FileTransferOpcode.FileBegin,
    FileTransferOpcode.FileChunk,
    FileTransferOpcode.FileChunk,
    FileTransferOpcode.FileEnd,
  ]);
});

test("setAgentModel returns the provider notice for a deferred switch", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "model-switch",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connecting = client.connect();
  mock.triggerOpen();
  await connecting;
  const switching = client.setAgentModel("agent", "next-model");
  const request = parseSentFrame(mock.sent.at(-1));
  expect(request).toMatchObject({ type: "agent.model.set.request", modelId: "next-model" });
  const notice = { type: "info", message: "Configuration applies next turn" };
  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.model.set.response",
      payload: {
        requestId: request.requestId,
        agentId: "agent",
        accepted: true,
        error: null,
        notice,
      },
    }),
  );
  await expect(switching).resolves.toEqual(notice);
});

test("Feishu onboarding resolves its saved channel through the validated transport", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "feishu-onboarding",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen();
  await connected;
  const params = {
    workspaceId: "workspace-a",
    scanId: "66666666-6666-4666-8666-666666666666",
  };
  const channel = {
    id: "11111111-1111-4111-8111-111111111111",
    config: {
      kind: "feishu",
      appId: "cli_test",
      secretRef: "env:AIT_SERVER_CREDENTIAL_STORED_11111111111141118111111111111111",
      allowedSenders: ["ou_scanner"],
      allowGroups: true,
    },
    enabled: true,
    cursor: null,
    deleted: false,
  };
  for (const status of [{ state: "waiting" }, { state: "complete", channel }]) {
    const pending = client.botRequest("bot.channel.feishu.scan.status.request", params);
    const request = parseSentFrame(mock.sent.at(-1)!);
    mock.triggerMessage(
      wrapSessionMessage({
        type: "bot.channel.feishu.scan.status.response",
        payload: { requestId: request.requestId, ...status },
      }),
    );
    await expect(pending).resolves.toMatchObject(status);
  }

  const listed = client.botRequest("bot.channel.list.request", { workspaceId: params.workspaceId });
  const request = parseSentFrame(mock.sent.at(-1)!);
  mock.triggerMessage(
    wrapSessionMessage({
      type: "bot.channel.list.response",
      payload: { requestId: request.requestId, channels: [channel] },
    }),
  );
  await expect(listed).resolves.toMatchObject({ channels: [channel] });
});

test("Bot requests validate params, correlate results and release errors", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "bot-test",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen();
  await connected;
  const pending = client.botRequest("bot.get.request", { workspaceId: "workspace-a" });
  const request = parseSentFrame(mock.sent[0]);
  expect(request).toMatchObject({ type: "bot.get.request", workspaceId: "workspace-a" });
  mock.triggerMessage(
    wrapSessionMessage({
      type: "bot.get.response",
      payload: { requestId: "other-request", bot: null },
    }),
  );
  mock.triggerMessage(
    wrapSessionMessage({
      type: "bot.get.response",
      payload: { requestId: request.requestId, bot: null },
    }),
  );
  await expect(pending).resolves.toMatchObject({ bot: null });
  await expect(client.botRequest("bot.get.request", { workspaceId: " " })).rejects.toThrow();
  expect(mock.sent).toHaveLength(1);
  const failed = client.botRequest("bot.memory.get.request", {
    workspaceId: "workspace-a",
  });
  const failure = parseSentFrame(mock.sent[1]);
  const rejection = expect(failed).rejects.toThrow("Bot not found");
  mock.triggerMessage(
    wrapSessionMessage({
      type: "rpc_error",
      payload: { requestId: failure.requestId, error: "Bot not found", code: "not_found" },
    }),
  );
  await rejection;
});

test("Bot ticket requests validate the user's status and resolve the full ticket", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "bot-ticket-test",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen();
  await connected;
  const ticketId = "11111111-1111-4111-8111-111111111111";
  await expect(
    client.botRequest("bot.ticket.update.request", {
      workspaceId: "workspace-a",
      ticketId,
      status: "waiting" as never,
    }),
  ).rejects.toThrow();
  expect(mock.sent).toHaveLength(0);
  const pending = client.botRequest("bot.ticket.update.request", {
    workspaceId: "workspace-a",
    ticketId,
    status: "done",
    outcome: "Shipped",
  });
  const request = parseSentFrame(mock.sent[0]);
  expect(request).toMatchObject({
    type: "bot.ticket.update.request",
    workspaceId: "workspace-a",
    ticketId,
    status: "done",
    outcome: "Shipped",
  });
  const at = "2026-11-13T08:00:00Z";
  const ticket = {
    id: ticketId,
    title: "Fix login",
    status: "done",
    waiting: null,
    conversationId: null,
    createdAt: at,
    updatedAt: at,
    closedAt: at,
    outcome: "Shipped",
    assignments: [],
    pulls: [],
    request: "Fix the login form",
    reports: [
      {
        sequence: 1,
        at,
        source: "user",
        kind: "status",
        agentId: null,
        text: "Shipped",
        status: "done",
      },
    ],
  };
  mock.triggerMessage(
    wrapSessionMessage({
      type: "bot.ticket.update.response",
      payload: { requestId: request.requestId, ticket, changed: true },
    }),
  );
  await expect(pending).resolves.toEqual({ requestId: request.requestId, ticket, changed: true });
});

test("answering a Bot ticket sends the owner's answer and resolves the delivered ticket", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "bot-ticket-answer-test",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen();
  await connected;
  const ticketId = "11111111-1111-4111-8111-111111111111";
  await expect(
    client.answerWorkspaceBotTicket("workspace-a", ticketId, "agt_1", ""),
  ).rejects.toThrow();
  expect(mock.sent).toHaveLength(0);

  const pending = client.answerWorkspaceBotTicket("workspace-a", ticketId, "agt_1", "Use staging");

  const request = parseSentFrame(mock.sent[0]);
  expect(request).toMatchObject({
    type: "bot.ticket.answer.request",
    workspaceId: "workspace-a",
    ticketId,
    agentId: "agt_1",
    answer: "Use staging",
  });
  const at = "2026-11-14T08:00:00Z";
  const ticket = {
    id: ticketId,
    title: "Fix login",
    status: "open",
    waiting: null,
    conversationId: null,
    createdAt: at,
    updatedAt: at,
    closedAt: null,
    outcome: null,
    assignments: [],
    pulls: [
      {
        number: 12,
        url: "https://github.com/acme/app/pull/12",
        title: "Fix login",
        boundBy: "agent",
        agentId: "agent-1",
        boundAt: at,
        state: "open",
        checks: { failing: 1, pending: 0, total: 2 },
        polledAt: at,
        error: null,
      },
    ],
    request: "Fix the login form",
    reports: [
      {
        sequence: 2,
        at,
        source: "user",
        kind: "answer",
        agentId: "agent-1",
        text: "Use staging",
        status: "open",
      },
    ],
  };
  mock.triggerMessage(
    wrapSessionMessage({
      type: "bot.ticket.answer.response",
      payload: { requestId: request.requestId, ticket, delivered: true },
    }),
  );
  await expect(pending).resolves.toEqual({ requestId: request.requestId, ticket, delivered: true });
});

test.each(["retry", "close", "reject"])(
  "bounds liveness recovery and ignores stale completion (%s)",
  async (action) => {
    useHeartbeatClock();
    const daemon = new FakeDaemon();
    daemon.daemonGoesSilent();
    let finish!: (recovered: boolean) => void;
    const recovery = vi.fn(() =>
      action === "reject"
        ? Promise.reject(new Error("recovery failed"))
        : new Promise<boolean>((resolve) => {
            finish = resolve;
          }),
    );
    daemon.transport.recoverLiveness = recovery;
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "recovery",
      logger: noopLogger,
      reconnect: { enabled: false },
      transportFactory: () => daemon.transport,
    });
    clients.push(client);
    const connected = client.connect();
    daemon.openConnection();
    await connected;
    client.ensureConnected({ verify: true });
    await vi.advanceTimersByTimeAsync(3000);
    expect(recovery).toHaveBeenCalledOnce();
    if (action === "reject") {
      expect(daemon.closesFromClient()).toEqual([
        { code: 1000, reason: "Connection verification failed" },
      ]);
      return;
    }
    expect(daemon.closesFromClient()).toEqual([]);
    if (action === "close") await client.close();
    finish(true);
    await vi.advanceTimersByTimeAsync(0);
    if (action === "close") {
      expect(daemon.pingTimestamps()).toHaveLength(1);
      expect(client.getConnectionState().status).toBe("disposed");
    } else {
      expect(daemon.pingTimestamps()).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(3000);
      expect(recovery).toHaveBeenCalledOnce();
      expect(daemon.closesFromClient()).toEqual([
        { code: 1000, reason: "Connection verification failed" },
      ]);
    }
  },
);

test("side-question calls refuse an old host that does not advertise the feature", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "side-questions-absent",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen();
  await connected;

  expect(client.supportsSideQuestions()).toBe(false);
  await expect(client.askSideQuestion({ agentId: "agent", question: "why?" })).rejects.toThrow(
    "This host does not support side questions",
  );
  await expect(client.cancelSideQuestion({ agentId: "agent" })).rejects.toThrow(
    "This host does not support side questions",
  );
  await expect(client.listSideQuestions({ agentId: "agent" })).rejects.toThrow(
    "This host does not support side questions",
  );
  // No half-sent RPC may leak to a host that cannot serve it.
  expect(mock.sent).toHaveLength(0);
});

test("side-question ask correlates the receipt and forwards the idempotency key", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "side-questions-ask",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen({ features: { sideQuestions: true } });
  await connected;
  expect(client.supportsSideQuestions()).toBe(true);

  const pending = client.askSideQuestion({
    agentId: "agent",
    question: "why?",
    recordId: "topic-1",
    requestId: "ask-1",
  });
  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "agent.side_question.ask.request",
    agentId: "agent",
    question: "why?",
    recordId: "topic-1",
    requestId: "ask-1",
  });

  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.side_question.ask.response",
      payload: {
        requestId: "ask-1",
        receipt: "accepted",
        recordId: "topic-1",
        strategy: "native",
      },
    }),
  );
  await expect(pending).resolves.toMatchObject({
    receipt: "accepted",
    recordId: "topic-1",
    strategy: "native",
  });
});

test("side-question ask surfaces rejection reasons and the durable uncertain receipt", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "side-questions-receipts",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen({ features: { sideQuestions: true } });
  await connected;

  const rejected = client.askSideQuestion({ agentId: "agent", question: "q", requestId: "ask-1" });
  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.side_question.ask.response",
      payload: { requestId: "ask-1", receipt: "rejected", reason: "busy" },
    }),
  );
  await expect(rejected).resolves.toMatchObject({ receipt: "rejected", reason: "busy" });

  // Acceptance could not be confirmed: the receipt is returned as a durable
  // state so the caller reconciles instead of retrying or reporting success.
  const uncertain = client.askSideQuestion({
    agentId: "agent",
    question: "q",
    requestId: "ask-2",
  });
  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.side_question.ask.response",
      payload: { requestId: "ask-2", receipt: "uncertain" },
    }),
  );
  await expect(uncertain).resolves.toMatchObject({ receipt: "uncertain" });
});

test("side-question cancel reports only a confirmed cancellation and history stays bounded", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "side-questions-cancel",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen({ features: { sideQuestions: true } });
  await connected;

  const cancelled = client.cancelSideQuestion({ agentId: "agent", recordId: "topic-1" });
  expect(parseSentFrame(mock.sent.at(-1))).toMatchObject({
    type: "agent.side_question.cancel.request",
    recordId: "topic-1",
  });
  const cancelRequest = parseSentFrame(mock.sent.at(-1));
  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.side_question.cancel.response",
      payload: { requestId: cancelRequest.requestId, cancelled: false },
    }),
  );
  await expect(cancelled).resolves.toBe(false);

  const history = client.listSideQuestions({ agentId: "agent" });
  const historyRequest = parseSentFrame(mock.sent.at(-1));
  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.side_question.history.response",
      payload: {
        requestId: historyRequest.requestId,
        records: [
          {
            id: "topic-1",
            question: "why?",
            answer: "",
            status: "running",
            createdAt: 1,
            updatedAt: 1,
            leafId: null,
            strategy: "native",
            truncated: false,
          },
        ],
        omitted: 2,
        runningId: "topic-1",
      },
    }),
  );
  await expect(history).resolves.toMatchObject({
    omitted: 2,
    runningId: "topic-1",
    records: [{ id: "topic-1", status: "running" }],
  });
});

test("side-question transfer correlates the full frozen bundle without asking a model", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "side-question-transfer",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen({ features: { sideQuestions: true } });
  await connected;
  const pending = client.transferSideQuestion({
    agentId: "agent",
    recordId: "topic-1",
    requestId: "transfer-1",
  });
  expect(parseSentFrame(mock.sent.at(-1))).toMatchObject({
    type: "agent.side_question.transfer.request",
    agentId: "agent",
    recordId: "topic-1",
    requestId: "transfer-1",
  });
  const topic = {
    id: "topic-1",
    question: "first",
    answer: "answer",
    status: "complete",
    createdAt: 1,
    updatedAt: 2,
    leafId: null,
    strategy: "isolated",
    truncated: false,
    followUps: Array.from({ length: 12 }, (_, index) => ({
      question: `q${index}`,
      answer: `a${index}`,
      status: "complete",
      createdAt: index + 10,
      updatedAt: index + 11,
    })),
  };
  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.side_question.transfer.response",
      payload: {
        requestId: "transfer-1",
        topic,
        snapshot: {
          v: 1,
          agentId: "agent",
          provider: "pi",
          model: "selected/model",
          capturedAt: 1,
          entries: [{ role: "user", text: "frozen parent" }],
          truncated: false,
        },
      },
    }),
  );
  await expect(pending).resolves.toMatchObject({
    topic: {
      followUps: expect.arrayContaining([
        { question: "q11", answer: "a11", status: "complete", createdAt: 21, updatedAt: 22 },
      ]),
    },
  });
  expect(mock.sent).toHaveLength(1);
});

// These tests cover SDK business behavior; protocol tests use real Rust wire frames.
vi.mock("./protocol/connection.js", async () => {
  const { createProtocolStub } = await import("./test-support/protocol-stub.js");
  return { createDaemonConnection: createProtocolStub };
});

test("workspace notepad reads and writes correlate their typed results", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "notepad",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen();
  await connected;

  const file = {
    path: "/home/me/.ait/notepads/wks_1/notepad.md",
    directory: "/home/me/.ait/notepads/wks_1",
  };
  const reading = client.getWorkspaceNotepad("wks_1");
  const get = parseSentFrame(mock.sent[0]);
  expect(get).toMatchObject({ type: "workspace.notepad.get.request", workspaceId: "wks_1" });
  mock.triggerMessage(
    wrapSessionMessage({
      type: "workspace.notepad.get.response",
      payload: {
        requestId: get.requestId,
        workspaceId: "wks_1",
        ...file,
        revision: "r1",
        text: "",
      },
    }),
  );
  await expect(reading).resolves.toMatchObject({ ...file, revision: "r1", text: "" });

  const appending = client.writeWorkspaceNotepad({
    workspaceId: "wks_1",
    text: "note",
    mode: "append",
  });
  const append = parseSentFrame(mock.sent[1]);
  expect(append).toMatchObject({
    type: "workspace.notepad.write.request",
    workspaceId: "wks_1",
    text: "note",
    mode: "append",
  });
  expect(append).not.toHaveProperty("expected");
  mock.triggerMessage(
    wrapSessionMessage({
      type: "workspace.notepad.write.response",
      payload: {
        requestId: append.requestId,
        accepted: true,
        workspaceId: "wks_1",
        path: file.path,
        revision: "r2",
      },
    }),
  );
  await expect(appending).resolves.toMatchObject({ accepted: true, revision: "r2" });

  const writing = client.writeWorkspaceNotepad({ workspaceId: "wks_1", text: "", expected: "r1" });
  const write = parseSentFrame(mock.sent[2]);
  expect(write).toMatchObject({
    type: "workspace.notepad.write.request",
    workspaceId: "wks_1",
    text: "",
    expected: "r1",
  });
  expect(write).not.toHaveProperty("mode");
  mock.triggerMessage(
    wrapSessionMessage({
      type: "workspace.notepad.write.response",
      payload: {
        requestId: write.requestId,
        accepted: false,
        workspaceId: "wks_1",
        path: file.path,
        revision: "r2",
        error: "The notepad changed.",
      },
    }),
  );
  await expect(writing).resolves.toMatchObject({ accepted: false, revision: "r2" });
});

test("workspace storage starts a scan and reads its progress", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "storage",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen();
  await connected;

  const entry = {
    workspaceId: "wks_1",
    path: "/home/me/.ait/worktrees/abc/blue-fox",
    reclaimPath: "/home/me/.ait/worktrees/abc/blue-fox",
    status: "pending" as const,
    bytes: null,
    truncated: false,
  };
  const scanning = client.scanWorkspaceStorage();
  const scan = parseSentFrame(mock.sent[0]);
  expect(scan).toMatchObject({ type: "workspace.storage.scan.request" });
  mock.triggerMessage(
    wrapSessionMessage({
      type: "workspace.storage.scan.response",
      payload: {
        requestId: scan.requestId,
        state: "scanning",
        startedAt: "2026-12-22T10:00:00.000Z",
        completedAt: null,
        entries: [entry],
      },
    }),
  );
  await expect(scanning).resolves.toMatchObject({ state: "scanning", entries: [entry] });

  const reading = client.getWorkspaceStorage();
  const get = parseSentFrame(mock.sent[1]);
  expect(get).toMatchObject({ type: "workspace.storage.get.request" });
  mock.triggerMessage(
    wrapSessionMessage({
      type: "workspace.storage.get.response",
      payload: {
        requestId: get.requestId,
        state: "complete",
        startedAt: "2026-12-22T10:00:00.000Z",
        completedAt: "2026-12-22T10:00:09.000Z",
        entries: [{ ...entry, status: "measured", bytes: 4096 }],
      },
    }),
  );
  await expect(reading).resolves.toMatchObject({
    state: "complete",
    entries: [{ workspaceId: "wks_1", status: "measured", bytes: 4096 }],
  });

  const compacting = client.compactWorkspaceStorage({ pool: "pool-1" });
  const compact = parseSentFrame(mock.sent[2]);
  expect(compact).toMatchObject({
    type: "workspace.storage.compact.request",
    pool: "pool-1",
  });
  mock.triggerMessage(
    wrapSessionMessage({
      type: "workspace.storage.compact.response",
      payload: {
        requestId: compact.requestId,
        outcomes: [
          {
            pool: "pool-1",
            freedBytes: 2048,
            physicalBytesBefore: 4096,
            physicalBytesAfter: 2048,
            busyWorkspaces: 0,
          },
        ],
      },
    }),
  );
  await expect(compacting).resolves.toMatchObject({
    outcomes: [{ pool: "pool-1", freedBytes: 2048 }],
  });

  const checking = client.doctorWorkspaceStorage();
  const doctor = parseSentFrame(mock.sent[3]);
  expect(doctor).toMatchObject({ type: "workspace.storage.doctor.request" });
  mock.triggerMessage(
    wrapSessionMessage({
      type: "workspace.storage.doctor.response",
      payload: {
        requestId: doctor.requestId,
        outcomes: [{ pool: "pool-1", ok: true }],
      },
    }),
  );
  await expect(checking).resolves.toMatchObject({
    outcomes: [{ pool: "pool-1", ok: true }],
  });
});

test("applying an isolated directory asks for force only when told to and returns conflicts", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "directory-apply",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen();
  await connected;

  const respond = (requestId: unknown, result: Record<string, unknown>) =>
    mock.triggerMessage(
      wrapSessionMessage({
        type: "workspace.directory.apply.response",
        payload: { requestId, workspaceId: "ws-copy", written: 0, deleted: 0, ...result },
      }),
    );

  const checking = client.applyWorkspaceDirectory({ workspaceId: "ws-copy" });
  const check = parseSentFrame(mock.sent[0]);
  expect(check).toMatchObject({
    type: "workspace.directory.apply.request",
    workspaceId: "ws-copy",
  });
  expect(check).not.toHaveProperty("force");
  respond(check.requestId, { conflicts: ["notes.md"] });
  await expect(checking).resolves.toMatchObject({ conflicts: ["notes.md"], error: null });

  const forcing = client.applyWorkspaceDirectory({ workspaceId: "ws-copy", force: true });
  const forced = parseSentFrame(mock.sent[1]);
  expect(forced).toMatchObject({ force: true });
  respond(forced.requestId, { written: 1, conflicts: [] });
  await expect(forcing).resolves.toMatchObject({ written: 1, conflicts: [] });
});

test("super workspace member edits resolve with the workspace or the host's refusal", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "super-members",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen();
  await connected;

  const edit = { workspaceId: "ws-super", projectId: "proj-server" };
  const member = {
    projectId: "proj-server",
    name: "server",
    worktreeRoot: "/data/worktrees/holy-gorilla/server",
    branch: "holy-gorilla",
  };
  const adding = client.addSuperWorkspaceMember(edit);
  const add = parseSentFrame(mock.sent[0]);
  expect(add).toMatchObject({ type: "workspace.member.add.request", ...edit });
  mock.triggerMessage(
    wrapSessionMessage({
      type: "workspace.member.add.response",
      payload: {
        requestId: add.requestId,
        workspace: {
          id: "ws-super",
          projectId: "proj-super",
          projectDisplayName: "Super Workspaces",
          projectRootPath: "/data/worktrees/.super-workspaces",
          workspaceDirectory: "/data/worktrees/holy-gorilla",
          projectKind: "non_git",
          workspaceKind: "directory",
          name: "holy-gorilla",
          status: "done",
          activityAt: null,
          scripts: [],
          superWorkspace: { members: [member] },
        },
        error: null,
      },
    }),
  );
  await expect(adding).resolves.toMatchObject({
    workspace: { id: "ws-super", superWorkspace: { members: [member] } },
    error: null,
  });

  const removing = client.removeSuperWorkspaceMember(edit);
  const remove = parseSentFrame(mock.sent[1]);
  expect(remove).toMatchObject({ type: "workspace.member.remove.request", ...edit });
  const refusal = {
    requestId: remove.requestId,
    workspace: null,
    error: "Archive the workspace instead.",
    errorCode: "invalid_request",
  };
  mock.triggerMessage(
    wrapSessionMessage({ type: "workspace.member.remove.response", payload: refusal }),
  );
  await expect(removing).resolves.toEqual(refusal);
});

test("turn rewinds and forks resolve with their result or the host's refusal", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "turn-checkpoints",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen();
  await connected;

  const rewinding = client.rewindWorkspaceTurn({ workspaceId: "ws-1", commit: "c0ffee" });
  const rewind = parseSentFrame(mock.sent[0]);
  expect(rewind).toMatchObject({
    type: "workspace.turn.rewind.request",
    workspaceId: "ws-1",
    commit: "c0ffee",
  });
  const busy = {
    requestId: rewind.requestId,
    commit: null,
    error: "An agent is still working in this workspace",
    errorCode: "workspace_busy",
  };
  mock.triggerMessage(
    wrapSessionMessage({ type: "workspace.turn.rewind.response", payload: busy }),
  );
  await expect(rewinding).resolves.toEqual(busy);

  const forking = client.forkWorkspaceTurn({
    sourceWorkspaceId: "ws-1",
    commit: "c0ffee",
    branchName: "second-try",
  });
  const fork = parseSentFrame(mock.sent[1]);
  expect(fork).toMatchObject({
    type: "workspace.turn.fork.request",
    sourceWorkspaceId: "ws-1",
    commit: "c0ffee",
    branchName: "second-try",
  });
  expect(fork).not.toHaveProperty("title");
  mock.triggerMessage(
    wrapSessionMessage({
      type: "workspace.turn.fork.response",
      payload: {
        requestId: fork.requestId,
        workspace: {
          id: "ws-2",
          projectId: "proj-1",
          projectDisplayName: "server",
          projectRootPath: "/server",
          workspaceDirectory: "/data/worktrees/hash/second-try",
          projectKind: "git",
          workspaceKind: "worktree",
          name: "second-try",
          status: "done",
          activityAt: null,
          scripts: [],
        },
        error: null,
      },
    }),
  );
  await expect(forking).resolves.toMatchObject({ workspace: { id: "ws-2" }, error: null });
});

test("host resource statistics gate old hosts and correlate a typed snapshot", async () => {
  for (const supported of [false, true]) {
    const mock = createMockTransport();
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "host-stats",
      logger: createMockLogger(),
      reconnect: { enabled: false },
      transportFactory: () => mock.transport,
    });
    clients.push(client);
    const connected = client.connect();
    mock.triggerOpen({ features: { hostStats: supported } });
    await connected;
    if (!supported) {
      await expect(client.getHostStats()).rejects.toThrow("Update the host");
      expect(mock.sent).toEqual([]);
      continue;
    }
    const pending = client.getHostStats(true);
    const summary = client.getHostStats(false);
    await Promise.resolve();
    expect(mock.sent).toHaveLength(1);
    const request = parseSentFrame(mock.sent[0]);
    expect(request).toMatchObject({ type: "daemon.host_stats.request", includeHistory: true });
    mock.triggerMessage(
      wrapSessionMessage({
        type: "daemon.host_stats.response",
        payload: {
          requestId: request.requestId,
          platform: "linux",
          cpuCount: 4,
          uptimeSeconds: 100,
          current: {
            at: 123,
            cpuPercent: null,
            memoryUsedBytes: 1,
            memoryTotalBytes: 2,
            rxBytesPerSecond: null,
            txBytesPerSecond: 0,
          },
          history: [],
          disks: [],
        },
      }),
    );
    await expect(pending).resolves.toMatchObject({
      platform: "linux",
      current: { cpuPercent: null, txBytesPerSecond: 0 },
    });
    await expect(summary).resolves.toMatchObject({ current: { at: 123 }, history: [] });
    const snapshot = await pending;
    const summaryFirst = client.getHostStats();
    const detailAfter = client.getHostStats(true);
    await Promise.resolve();
    expect(mock.sent).toHaveLength(2);
    const summaryRequest = parseSentFrame(mock.sent[1]);
    expect(summaryRequest.includeHistory).toBe(false);
    mock.triggerMessage(
      wrapSessionMessage({
        type: "daemon.host_stats.response",
        payload: { ...snapshot, requestId: summaryRequest.requestId },
      }),
    );
    await summaryFirst;
    await vi.waitFor(() => expect(mock.sent).toHaveLength(3));
    const detailRequest = parseSentFrame(mock.sent[2]);
    expect(detailRequest.includeHistory).toBe(true);
    mock.triggerMessage(
      wrapSessionMessage({
        type: "daemon.host_stats.response",
        payload: { ...snapshot, requestId: detailRequest.requestId },
      }),
    );
    await detailAfter;
  }
});

test("approval confirmation can take more than fifteen seconds without a second submission", async () => {
  vi.useFakeTimers();
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "approval-budget",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen();
  await connected;
  const response = { behavior: "allow" as const };
  const first = client.respondToPermissionAndWait("agent", "approval", response);
  const duplicate = client.respondToPermissionAndWait("agent", "approval", response);
  let settled = false;
  void first.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  await vi.advanceTimersByTimeAsync(20_000);
  expect(settled).toBe(false);
  expect(
    mock.sent
      .map((frame) => JSON.parse(assertStr(frame)))
      .filter((frame) => frame.type === "session")
      .map((frame) => frame.message)
      .filter((frame) => frame.type === "agent.permission.resolve.request"),
  ).toHaveLength(1);
  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.permission.resolved",
      payload: { agentId: "agent", requestId: "approval", resolution: response },
    }),
  );
  await expect(first).resolves.toMatchObject({ resolution: response });
  await expect(duplicate).resolves.toMatchObject({ resolution: response });
});

test.each([
  [true, "schedule.run_once.start"],
  [false, "schedule.run_once"],
] as const)(
  "starts a schedule run with the method the daemon supports (start=%s)",
  async (scheduleRunStart, method) => {
    const mock = createMockTransport();
    const client = new DaemonClient({
      url: "ws://test",
      clientId: "schedule-run",
      logger: createMockLogger(),
      reconnect: { enabled: false },
      transportFactory: () => mock.transport,
    });
    clients.push(client);
    const connected = client.connect();
    mock.triggerOpen({ features: { scheduleRunStart } });
    await connected;

    const pending = client.scheduleStartRun({ id: "schedule-1" });
    const request = parseSentFrame(mock.sent[0]);
    expect(request).toMatchObject({ type: `${method}.request`, scheduleId: "schedule-1" });
    const payload = { requestId: request.requestId, schedule: null, error: null };
    mock.triggerMessage(wrapSessionMessage({ type: `${method}.response`, payload }));
    await expect(pending).resolves.toEqual(payload);
  },
);

test("prefers command ownership v2 and preserves separate owners", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "ownership",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen({ features: { agentCommandOwnership: true } });
  await connected;
  const pending = client.listCommands({ agentId: "agent-1" });
  const request = parseSentFrame(mock.sent[0]);
  expect(request.type).toBe("agent.commands.list.v2.request");
  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.commands.list.v2.response",
      payload: {
        requestId: request.requestId,
        agentId: "agent-1",
        error: null,
        ownershipApplicable: true,
        ownershipComplete: true,
        commands: [
          {
            name: "clear",
            description: "extension",
            argumentHint: "",
            source: "extension",
            aliases: ["reset"],
            menuVisible: true,
            menuAliases: ["reset"],
          },
          {
            name: "clear",
            description: "builtin",
            argumentHint: "",
            source: "builtin",
            menuVisible: false,
          },
        ],
      },
    }),
  );
  const result = await pending;
  expect(result.ownershipApplicable).toBe(true);
  expect(result.ownershipComplete).toBe(true);
  expect(result.commands).toHaveLength(2);
  expect(result.commands[0]).toMatchObject({
    source: "extension",
    aliases: ["reset"],
    menuAliases: ["reset"],
  });
});

test("never trusts ownership completeness on a failed v2 catalog", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "ownership-failed",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen({ features: { agentCommandOwnership: true } });
  await connected;
  const pending = client.listCommands("agent-1");
  const request = parseSentFrame(mock.sent[0]);
  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.commands.list.v2.response",
      payload: {
        requestId: request.requestId,
        agentId: "agent-1",
        commands: [],
        error: "unavailable",
        ownershipApplicable: true,
        ownershipComplete: true,
      },
    }),
  );
  expect((await pending).ownershipComplete).toBe(false);
});

test("supports placement send, keepQueue cancel, and host-owned queue updates", async () => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "queue-client",
    logger: createMockLogger(),
    reconnect: { enabled: false },
    transportFactory: () => mock.transport,
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen({ features: { agentInputQueue: true } });
  await connected;
  expect(client.supportsAgentInputQueue()).toBe(true);

  const sendPromise = client.sendAgentMessageWithPlacement("agent-1", "queued", {
    messageId: "m-1",
    activeTurnBehavior: "queue",
  });
  const sendReq = parseSentFrame(mock.sent[0]);
  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.message.send.response",
      payload: {
        requestId: sendReq.requestId,
        agentId: "agent-1",
        accepted: true,
        error: null,
        messageId: "m-1",
        placement: "queued",
      },
    }),
  );
  await expect(sendPromise).resolves.toEqual({ messageId: "m-1", placement: "queued" });

  const updatePromise = client.updateAgentQueue("agent-1", {
    messageId: "m-1",
    action: "edit",
    text: "edited",
  });
  const updateReq = parseSentFrame(mock.sent[1]);
  expect(updateReq).toMatchObject({
    type: "agent.queue.update.request",
    agentId: "agent-1",
    messageId: "m-1",
    action: "edit",
    text: "edited",
  });
  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.queue.update.response",
      payload: {
        requestId: updateReq.requestId,
        agentId: "agent-1",
        accepted: true,
        error: null,
        queue: {
          nextTurn: [
            {
              messageId: "m-1",
              text: "edited",
              imageCount: 0,
              attachmentCount: 0,
              createdAt: "2026-12-21T00:00:00Z",
            },
          ],
          nextStep: [],
        },
      },
    }),
  );
  await expect(updatePromise).resolves.toMatchObject({ accepted: true });

  const cancelPromise = client.cancelAgent("agent-1", { keepQueue: true });
  const cancelReq = parseSentFrame(mock.sent[2]);
  expect(cancelReq).toMatchObject({
    type: "agent.cancel.request",
    agentId: "agent-1",
    keepQueue: true,
  });
  mock.triggerMessage(
    wrapSessionMessage({
      type: "agent.cancel.response",
      payload: {
        requestId: cancelReq.requestId,
        agentId: "agent-1",
        agent: null,
        error: null,
      },
    }),
  );
  await expect(cancelPromise).resolves.toBeUndefined();
});

test.each([true, false])("Agent statistics respect host support %s", async (supported) => {
  const mock = createMockTransport();
  const client = new DaemonClient({
    url: "ws://test",
    clientId: "statistics",
    transportFactory: () => mock.transport,
    reconnect: { enabled: false },
    logger: createMockLogger(),
  });
  clients.push(client);
  const connected = client.connect();
  mock.triggerOpen({ features: { agentStatistics: supported } });
  await connected;
  const options = {
    agentId: "agent-1",
    requestId: "stats",
  } as const;
  const result = client.getAgentStatistics(options);
  if (!supported) {
    await expect(result).rejects.toMatchObject({ code: "unsupported_capability" });
    expect(mock.sent).toHaveLength(0);
    return;
  }
  expect(parseSentFrame(mock.sent[0])).toEqual({
    type: "agent.statistics.get.request",
    ...options,
  });
  const payload = {
    requestId: "stats",
    turnId: "turn-1",
    turnRequests: 1,
    turnOutputTokens: 61,
    running: false,
    calls: 1,
    partial: false,
    requests: 1,
    inputTokens: 1,
    cacheReadTokens: 4,
    cacheWriteTokens: 0,
    cacheWrite1hTokens: null,
    childTokens: 12,
    childPartial: true,
    outputTokens: 61,
    reasoningTokens: null,
    reportedCostUsd: null,
    durationMs: 2300,
    firstTextMs: 300,
    firstTokenMs: 300,
    requestDurationMs: 2300,
    generation: { tokens: 60, elapsedMs: 2000, contentOnly: false, requests: 1 },
  };
  mock.triggerMessage(wrapSessionMessage({ type: "agent.statistics.get.response", payload }));
  await expect(result).resolves.toEqual(payload);
});
