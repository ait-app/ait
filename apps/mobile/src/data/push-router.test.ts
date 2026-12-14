import { daemonConfigQueryKey } from "@/data/daemon-config";
import { providersSnapshotQueryKey } from "@/data/providers-snapshot";
import {
  checkoutDiffPushRoute,
  invalidateServerDataQueriesAfterReconnect,
  mountServerDataPushRouter,
  workspaceTerminalsPushRoute,
} from "@/data/push-router";
import { checkoutDiffQueryKey } from "@/git/query-keys";
import { buildTerminalsQueryKey } from "@/screens/workspace/terminals/state";
import type { OwnedSubscription, SubscriptionObserver } from "@ait/client";
import type { MutableDaemonConfig, SessionOutboundMessage } from "@ait/protocol/messages";
import { QueryClient, QueryObserver, skipToken } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

type ProvidersSnapshotUpdateMessage = Extract<
  SessionOutboundMessage,
  { type: "provider.snapshot.update" }
>;
type CheckoutDiffUpdateMessage = Extract<SessionOutboundMessage, { type: "checkout.diff.update" }>;
type SubscribeCheckoutDiffResponseMessage = Extract<
  SessionOutboundMessage,
  { type: "checkout.diff.subscribe.response" }
>;
type StatusMessage = Extract<SessionOutboundMessage, { type: "status" }>;
type TerminalsChangedMessage = Extract<SessionOutboundMessage, { type: "terminal.list.changed" }>;
type RouterMessage =
  | ProvidersSnapshotUpdateMessage
  | CheckoutDiffUpdateMessage
  | SubscribeCheckoutDiffResponseMessage
  | StatusMessage
  | TerminalsChangedMessage;
type RouterMessageType = RouterMessage["type"];
type RouterHandler = (message: RouterMessage) => void;
type RouterClient = Parameters<typeof mountServerDataPushRouter>[0]["client"];

const daemonConfig: MutableDaemonConfig = {
  relay: { enabled: false },
  mcp: { injectIntoAgents: true },
  browserTools: { enabled: false },
  providers: {},
  metadataGeneration: { providers: [] },
  autoArchiveAfterMerge: false,
  enableTerminalAgentHooks: false,
  appendSystemPrompt: "",
};

function createFakeClient(config: { rejectCheckoutDiffSubscribe?: boolean } = {}): {
  client: RouterClient;
  emit: <K extends RouterMessageType>(message: Extract<RouterMessage, { type: K }>) => void;
  subscribeCheckoutDiffCalls: {
    cwd: string;
    compare: { mode: "uncommitted" | "base" | "all"; baseRef?: string; ignoreWhitespace?: boolean };
    subscriptionId: string;
  }[];
  unsubscribeCheckoutDiffCalls: string[];
  subscribeTerminalCalls: { cwd: string; workspaceId?: string }[];
  unsubscribeTerminalCalls: { cwd: string; workspaceId?: string }[];
} {
  const handlers: Record<RouterMessageType, RouterHandler[]> = {
    "provider.snapshot.update": [],
    "checkout.diff.update": [],
    "checkout.diff.subscribe.response": [],
    status: [],
    "terminal.list.changed": [],
  };
  const subscribeCheckoutDiffCalls: {
    cwd: string;
    compare: { mode: "uncommitted" | "base" | "all"; baseRef?: string; ignoreWhitespace?: boolean };
    subscriptionId: string;
  }[] = [];
  const unsubscribeCheckoutDiffCalls: string[] = [];
  const subscribeTerminalCalls: { cwd: string; workspaceId?: string }[] = [];
  const unsubscribeTerminalCalls: { cwd: string; workspaceId?: string }[] = [];

  function on<K extends RouterMessageType>(
    type: K,
    handler: (message: Extract<RouterMessage, { type: K }>) => void,
  ): () => void {
    const routerHandler: RouterHandler = (message) => {
      if (message.type === type) {
        handler(message as Extract<RouterMessage, { type: K }>);
      }
    };
    handlers[type].push(routerHandler);
    return () => {
      handlers[type] = handlers[type].filter((candidate) => candidate !== routerHandler);
    };
  }

  function emit<K extends RouterMessageType>(message: Extract<RouterMessage, { type: K }>): void {
    for (const handler of handlers[message.type]) {
      handler(message);
    }
  }

  function observe<T extends { subscriptionId: string }>(
    snapshot: T,
    types: RouterMessageType[],
    released: () => void,
    matches: (message: RouterMessage) => boolean = () => true,
  ): OwnedSubscription<T> {
    const observers = new Set<SubscriptionObserver<T>>();
    let active = true;
    const cleanups = types.map((type) =>
      on(type, (message) => {
        if (!matches(message)) return;
        for (const observer of observers) {
          if (message.type === "checkout.diff.subscribe.response")
            observer.snapshot({ ...snapshot, ...message.payload });
          else observer.update(message);
        }
      }),
    );
    return {
      subscriptionId: snapshot.subscriptionId,
      ready: Promise.resolve(snapshot),
      subscribe: (observer) => {
        observers.add(observer);
        observer.snapshot(snapshot);
        return () => {
          observers.delete(observer);
        };
      },
      release: async () => {
        if (!active) return;
        active = false;
        cleanups.forEach((cleanup) => cleanup());
        observers.clear();
        released();
      },
    };
  }

  return {
    client: {
      async getProvidersSnapshot() {
        throw new Error("Unexpected snapshot pull");
      },
      observeEvents: () =>
        observe(
          { subscriptionId: "events", requestId: "events", events: [] },
          ["status", "provider.snapshot.update"],
          () => {},
        ),
      observeCheckoutDiff(cwd, compare) {
        const subscriptionId = `server-diff-${subscribeCheckoutDiffCalls.length + 1}`;
        subscribeCheckoutDiffCalls.push({ cwd, compare, subscriptionId });
        const handle = observe(
          {
            subscriptionId,
            cwd,
            files: [],
            error: null,
            requestId: "subscribe-checkout-diff",
          },
          ["checkout.diff.update", "checkout.diff.subscribe.response"],
          () => unsubscribeCheckoutDiffCalls.push(subscriptionId),
          (message) =>
            "subscriptionId" in message.payload &&
            message.payload.subscriptionId === subscriptionId,
        );
        if (!config.rejectCheckoutDiffSubscribe) return handle;
        return {
          ...handle,
          subscribe: (observer) => {
            queueMicrotask(() => observer.error?.(new Error("subscribe failed")));
            return () => {};
          },
        };
      },
      observeTerminals(input) {
        const { signal: _signal, ...query } = input;
        subscribeTerminalCalls.push(query);
        return observe(
          {
            ...query,
            subscriptionId: `terminal-${subscribeTerminalCalls.length}`,
            requestId: "terminals",
            terminals: [],
          },
          ["terminal.list.changed"],
          () => unsubscribeTerminalCalls.push(query),
          (message) =>
            message.type === "terminal.list.changed" && message.payload.cwd === query.cwd,
        );
      },
    },
    emit,
    subscribeCheckoutDiffCalls,
    unsubscribeCheckoutDiffCalls,
    subscribeTerminalCalls,
    unsubscribeTerminalCalls,
  };
}

function providerUpdate(generatedAt: string): ProvidersSnapshotUpdateMessage {
  return {
    type: "provider.snapshot.update",
    payload: {
      entries: [{ provider: "codex", status: "ready", enabled: true, models: [] }],
      generatedAt,
    },
  };
}

describe("server data push router", () => {
  it("negotiates bootstrap events against each connected host's catalog", () => {
    const queryClient = new QueryClient();
    const fake = createFakeClient();
    const observeEvents = vi.spyOn(fake.client, "observeEvents");
    const unmount = mountServerDataPushRouter({
      client: fake.client,
      queryClient,
      serverId: "host",
    });
    try {
      expect(observeEvents).toHaveBeenCalledWith(
        ["provider.snapshot.update", "status.daemon_config_changed"],
        { supportedOnly: true },
      );
    } finally {
      unmount();
      queryClient.clear();
    }
  });

  it("retains equal diff files without reconstructing changed file bodies", () => {
    const queryClient = new QueryClient();
    const fake = createFakeClient();
    const serverId = "diff-sharing";
    const cwd = "/repo";
    const queryKey = checkoutDiffQueryKey(serverId, cwd, "uncommitted", undefined, false);
    const subscriptionId = "diff-sharing";
    const observer = new QueryObserver(queryClient, {
      queryKey,
      queryFn: skipToken,
      meta: checkoutDiffPushRoute({
        enabled: true,
        serverId,
        cwd,
        subscriptionId,
        compare: { mode: "uncommitted" },
      }),
    });
    const unsubscribe = observer.subscribe(() => {});
    const unmount = mountServerDataPushRouter({ queryClient, client: fake.client, serverId });
    type Payload = SubscribeCheckoutDiffResponseMessage["payload"];
    const files: Payload["files"] = ["a.ts", "b.ts"].map((path) => ({
      path,
      isNew: true,
      isDeleted: false,
      additions: 2,
      deletions: 0,
      hunks: [
        {
          oldStart: 0,
          oldCount: 0,
          newStart: 1,
          newCount: 2,
          lines: [
            {
              type: "add",
              content: "const answer = 42",
              tokens: [
                { text: "const", style: "keyword" },
                { text: " answer = 42", style: null },
              ],
            },
            {
              type: "add",
              content: "answer",
              tokens: [{ text: "answer", style: null }],
            },
          ],
        },
      ],
    }));
    const publish = (incomingFiles: Payload["files"], requestId: string) => {
      fake.emit({
        type: "checkout.diff.subscribe.response",
        payload: {
          subscriptionId: fake.subscribeCheckoutDiffCalls[0]!.subscriptionId,
          cwd,
          files: incomingFiles,
          requestId,
          error: null,
        },
      });
      return queryClient.getQueryData<Payload>(queryKey)!;
    };
    try {
      const first = publish(files, "first");
      const same = publish(structuredClone(files), "reopen");
      expect(same.files).toBe(first.files);
      expect(same.requestId).toBe("reopen");
      const changed = structuredClone(files);
      changed[0]!.hunks[0]!.lines[0]!.tokens![0]!.style = "variable";
      const next = publish(changed, "edit");
      expect(next.files[1]).toBe(first.files[1]);
      expect(next.files[0]).toBe(changed[0]);
      expect(next.files[0]!.hunks[0]!.lines[0]!.tokens![0]!.style).toBe("variable");
      expect(publish([], "deleted").files).toEqual([]);
    } finally {
      unsubscribe();
      unmount();
      queryClient.clear();
    }
  });

  it("routes provider snapshot and daemon config payloads until detached", async () => {
    const queryClient = new QueryClient();
    const fake = createFakeClient();
    const serverId = "server-1";
    const unmount = mountServerDataPushRouter({ client: fake.client, queryClient, serverId });

    fake.emit(providerUpdate("2026-01-01T00:00:00.000Z"));
    fake.emit({
      type: "status",
      payload: { status: "daemon_config_changed", config: daemonConfig },
    });

    await expect
      .poll(() => queryClient.getQueryData(providersSnapshotQueryKey(serverId)))
      .toEqual({
        entries: [{ provider: "codex", status: "ready", enabled: true, models: [] }],
        generatedAt: "2026-01-01T00:00:00.000Z",
        requestId: "provider.snapshot.update",
      });
    expect(queryClient.getQueryData(daemonConfigQueryKey(serverId))).toEqual(daemonConfig);

    unmount();
    fake.emit(providerUpdate("2026-01-01T00:00:01.000Z"));

    await expect
      .poll(() => queryClient.getQueryData(providersSnapshotQueryKey(serverId)))
      .toEqual({
        entries: [{ provider: "codex", status: "ready", enabled: true, models: [] }],
        generatedAt: "2026-01-01T00:00:00.000Z",
        requestId: "provider.snapshot.update",
      });
  });

  it("keeps the pushed config when a read is already in flight", async () => {
    const queryClient = new QueryClient();
    const fake = createFakeClient();
    const serverId = "server-1";
    const queryKey = daemonConfigQueryKey(serverId);
    const stale = { ...daemonConfig, appendSystemPrompt: "stale" };
    const read = Promise.withResolvers<MutableDaemonConfig>();
    queryClient.setQueryData(queryKey, stale);
    void queryClient
      .fetchQuery({ queryKey, queryFn: () => read.promise, retry: false })
      .catch(() => {});
    const unmount = mountServerDataPushRouter({ client: fake.client, queryClient, serverId });

    fake.emit({
      type: "status",
      payload: { status: "daemon_config_changed", config: daemonConfig },
    });
    // The read resolves after the push: without cancelling it, its stale snapshot would land
    // last and revert the config the daemon just published.
    read.resolve(stale);
    await vi.waitFor(() => expect(queryClient.isFetching({ queryKey })).toBe(0));

    expect(queryClient.getQueryData(queryKey)).toEqual(daemonConfig);
    unmount();
  });

  it("subscribes active checkout diff queries and writes matching diff events", () => {
    const queryClient = new QueryClient();
    const fake = createFakeClient();
    const serverId = "server-1";
    const cwd = "/repo";
    const queryKey = checkoutDiffQueryKey(serverId, cwd, "base", "main", true);
    const subscriptionId = `checkoutDiff:${JSON.stringify(queryKey)}`;
    const observer = new QueryObserver(queryClient, {
      queryKey,
      queryFn: skipToken,
      enabled: true,
      gcTime: Infinity,
      staleTime: Infinity,
      meta: checkoutDiffPushRoute({
        enabled: true,
        serverId,
        subscriptionId,
        cwd,
        compare: { mode: "base", baseRef: "main", ignoreWhitespace: true },
      }),
    });
    const unsubscribeObserver = observer.subscribe(() => undefined);
    const unmount = mountServerDataPushRouter({ client: fake.client, queryClient, serverId });

    const serverSubscriptionId = fake.subscribeCheckoutDiffCalls[0]!.subscriptionId;
    expect(fake.subscribeCheckoutDiffCalls).toEqual([
      {
        cwd,
        compare: { mode: "base", baseRef: "main", ignoreWhitespace: true },
        subscriptionId: serverSubscriptionId,
      },
    ]);

    fake.emit({
      type: "checkout.diff.subscribe.response",
      payload: {
        subscriptionId: serverSubscriptionId,
        cwd,
        files: [],
        error: null,
        diffTooLarge: true,
        requestId: "diff-1",
      },
    });

    expect(queryClient.getQueryData(queryKey)).toEqual({
      cwd,
      files: [],
      error: null,
      diffTooLarge: true,
      requestId: "diff-1",
    });

    fake.emit({
      type: "checkout.diff.update",
      payload: {
        subscriptionId: serverSubscriptionId,
        cwd,
        files: [],
        error: null,
        diffTooLarge: true,
      },
    });

    expect(queryClient.getQueryData(queryKey)).toEqual({
      cwd,
      files: [],
      error: null,
      diffTooLarge: true,
      requestId: `subscription:${serverSubscriptionId}`,
    });

    unsubscribeObserver();

    expect(fake.unsubscribeCheckoutDiffCalls).toEqual([serverSubscriptionId]);

    unmount();
  });

  it("subscribes the all-changes comparison with its base ref", () => {
    const queryClient = new QueryClient();
    const fake = createFakeClient();
    const serverId = "server-1";
    const cwd = "/repo";
    const queryKey = checkoutDiffQueryKey(serverId, cwd, "all", "main", false);
    const compare = { mode: "all" as const, baseRef: "main", ignoreWhitespace: false };
    const observer = new QueryObserver(queryClient, {
      queryKey,
      queryFn: skipToken,
      enabled: true,
      gcTime: Infinity,
      staleTime: Infinity,
      meta: checkoutDiffPushRoute({
        enabled: true,
        serverId,
        subscriptionId: `checkoutDiff:${JSON.stringify(queryKey)}`,
        cwd,
        compare,
      }),
    });
    const unsubscribeObserver = observer.subscribe(() => undefined);
    const unmount = mountServerDataPushRouter({ client: fake.client, queryClient, serverId });

    expect(fake.subscribeCheckoutDiffCalls).toEqual([
      { cwd, compare, subscriptionId: expect.any(String) },
    ]);

    unsubscribeObserver();
    unmount();
  });

  it("keeps a checkout diff subscribed while any observer on its key is enabled", () => {
    const queryClient = new QueryClient();
    const fake = createFakeClient();
    const serverId = "server-1";
    const cwd = "/repo";
    const compare = { mode: "uncommitted" as const, ignoreWhitespace: false };
    const queryKey = checkoutDiffQueryKey(serverId, cwd, "uncommitted", undefined, false);
    const subscriptionId = `checkoutDiff:${JSON.stringify(queryKey)}`;
    const createObserver = (enabled: boolean) =>
      new QueryObserver(queryClient, {
        queryKey,
        queryFn: skipToken,
        gcTime: Infinity,
        staleTime: Infinity,
        meta: checkoutDiffPushRoute({ enabled, serverId, subscriptionId, cwd, compare }),
      });
    const unmount = mountServerDataPushRouter({ client: fake.client, queryClient, serverId });
    // A visible diff tab and a hidden panel on the same key: the hidden one sets its options last.
    const visibleObserver = createObserver(true);
    const hiddenObserver = createObserver(false);
    const unsubscribeHidden = hiddenObserver.subscribe(() => undefined);
    const unsubscribeVisible = visibleObserver.subscribe(() => undefined);

    expect(fake.subscribeCheckoutDiffCalls).toEqual([
      { cwd, compare, subscriptionId: fake.subscribeCheckoutDiffCalls[0]?.subscriptionId },
    ]);

    unsubscribeVisible();

    expect(fake.unsubscribeCheckoutDiffCalls).toEqual([
      fake.subscribeCheckoutDiffCalls[0]?.subscriptionId,
    ]);

    unsubscribeHidden();
    unmount();
  });

  it("does not retry failed subscriptions on unrelated cache events", async () => {
    const queryClient = new QueryClient();
    const fake = createFakeClient({ rejectCheckoutDiffSubscribe: true });
    const serverId = "server-1";
    const cwd = "/repo";
    const queryKey = checkoutDiffQueryKey(serverId, cwd, "base", "main", true);
    const subscriptionId = `checkoutDiff:${JSON.stringify(queryKey)}`;
    const observer = new QueryObserver(queryClient, {
      queryKey,
      queryFn: skipToken,
      enabled: true,
      gcTime: Infinity,
      staleTime: Infinity,
      meta: checkoutDiffPushRoute({
        enabled: true,
        serverId,
        subscriptionId,
        cwd,
        compare: { mode: "base", baseRef: "main", ignoreWhitespace: true },
      }),
    });
    const unsubscribeObserver = observer.subscribe(() => undefined);
    const unmount = mountServerDataPushRouter({ client: fake.client, queryClient, serverId });

    expect(fake.subscribeCheckoutDiffCalls).toHaveLength(1);

    await Promise.resolve();
    await Promise.resolve();

    queryClient.setQueryData(["unrelated"], "value");

    expect(fake.subscribeCheckoutDiffCalls).toHaveLength(1);

    unsubscribeObserver();
    unmount();
  });

  it("subscribes active terminal queries and filters terminal pushes by workspace", () => {
    const queryClient = new QueryClient();
    const fake = createFakeClient();
    const serverId = "server-1";
    const cwd = "/repo";
    const workspaceId = "workspace-a";
    const queryKey = buildTerminalsQueryKey(serverId, cwd, workspaceId);
    const observer = new QueryObserver(queryClient, {
      queryKey,
      queryFn: skipToken,
      enabled: true,
      gcTime: Infinity,
      staleTime: Infinity,
      meta: workspaceTerminalsPushRoute({
        enabled: true,
        serverId,
        cwd,
        workspaceId,
      }),
    });
    const unsubscribeObserver = observer.subscribe(() => undefined);
    const unmount = mountServerDataPushRouter({ client: fake.client, queryClient, serverId });

    expect(fake.subscribeTerminalCalls).toEqual([{ cwd, workspaceId }]);

    fake.emit({
      type: "terminal.list.changed",
      payload: {
        cwd,
        terminals: [
          { id: "terminal-a", name: "Main", workspaceId },
          { id: "terminal-b", name: "Sibling", workspaceId: "workspace-b" },
        ],
      },
    });

    expect(queryClient.getQueryData(queryKey)).toEqual({
      cwd,
      terminals: [{ id: "terminal-a", name: "Main", workspaceId }],
      requestId: expect.stringMatching(/^terminals-changed-/),
    });

    unsubscribeObserver();

    expect(fake.unsubscribeTerminalCalls).toEqual([{ cwd, workspaceId }]);

    unmount();
  });

  it.each([
    ["a non-boolean enabled flag", { domain: "workspaceTerminals", enabled: "yes", cwd: "/repo" }],
    ["an unknown domain", { domain: "files", enabled: true, cwd: "/repo" }],
    [
      "a terminal route with a numeric workspace",
      { domain: "workspaceTerminals", enabled: true, cwd: "/repo", workspaceId: 7 },
    ],
    [
      "a diff route without a subscription id",
      { domain: "checkoutDiff", enabled: true, cwd: "/repo", compare: { mode: "uncommitted" } },
    ],
    [
      "a diff route without a comparison",
      {
        domain: "checkoutDiff",
        enabled: true,
        cwd: "/repo",
        subscriptionId: "s",
        compare: "uncommitted",
      },
    ],
    [
      "a diff route with an unknown mode",
      {
        domain: "checkoutDiff",
        enabled: true,
        cwd: "/repo",
        subscriptionId: "s",
        compare: { mode: "staged" },
      },
    ],
    [
      "a diff route with a numeric base ref",
      {
        domain: "checkoutDiff",
        enabled: true,
        cwd: "/repo",
        subscriptionId: "s",
        compare: { mode: "base", baseRef: 1 },
      },
    ],
    [
      "a diff route with a textual whitespace flag",
      {
        domain: "checkoutDiff",
        enabled: true,
        cwd: "/repo",
        subscriptionId: "s",
        compare: { mode: "uncommitted", ignoreWhitespace: "no" },
      },
    ],
  ])("ignores query metadata with %s", (_label, route) => {
    const queryClient = new QueryClient();
    const fake = createFakeClient();
    const serverId = "server-1";
    const observer = new QueryObserver(queryClient, {
      queryKey: ["malformed-route", serverId],
      queryFn: skipToken,
      enabled: true,
      meta: { serverData: { serverId, ...route } },
    });
    const unsubscribeObserver = observer.subscribe(() => undefined);
    const unmount = mountServerDataPushRouter({ client: fake.client, queryClient, serverId });

    expect(fake.subscribeTerminalCalls).toEqual([]);
    expect(fake.subscribeCheckoutDiffCalls).toEqual([]);

    unsubscribeObserver();
    unmount();
  });

  it("keeps stable handles while invalidating caches after reconnect", () => {
    const queryClient = new QueryClient();
    const fake = createFakeClient();
    const serverId = "server-1";
    const cwd = "/repo";
    const workspaceId = "workspace-a";
    const checkoutDiffKey = checkoutDiffQueryKey(serverId, cwd, "base", "main", true);
    const checkoutDiffSubscriptionId = `checkoutDiff:${JSON.stringify(checkoutDiffKey)}`;
    const terminalKey = buildTerminalsQueryKey(serverId, cwd, workspaceId);
    const checkoutDiffObserver = new QueryObserver(queryClient, {
      queryKey: checkoutDiffKey,
      queryFn: skipToken,
      enabled: true,
      gcTime: Infinity,
      staleTime: Infinity,
      meta: checkoutDiffPushRoute({
        enabled: true,
        serverId,
        subscriptionId: checkoutDiffSubscriptionId,
        cwd,
        compare: { mode: "base", baseRef: "main", ignoreWhitespace: true },
      }),
    });
    const terminalObserver = new QueryObserver(queryClient, {
      queryKey: terminalKey,
      queryFn: skipToken,
      enabled: true,
      gcTime: Infinity,
      staleTime: Infinity,
      meta: workspaceTerminalsPushRoute({
        enabled: true,
        serverId,
        cwd,
        workspaceId,
      }),
    });
    const unsubscribeCheckoutDiffObserver = checkoutDiffObserver.subscribe(() => undefined);
    const unsubscribeTerminalObserver = terminalObserver.subscribe(() => undefined);
    const unmount = mountServerDataPushRouter({ client: fake.client, queryClient, serverId });
    const plainCheckoutDiffObserver = new QueryObserver(queryClient, {
      queryKey: checkoutDiffKey,
      queryFn: skipToken,
      enabled: true,
      gcTime: Infinity,
      staleTime: Infinity,
    });
    const plainTerminalObserver = new QueryObserver(queryClient, {
      queryKey: terminalKey,
      queryFn: skipToken,
      enabled: true,
      gcTime: Infinity,
      staleTime: Infinity,
    });
    const unsubscribePlainCheckoutDiffObserver = plainCheckoutDiffObserver.subscribe(
      () => undefined,
    );
    const unsubscribePlainTerminalObserver = plainTerminalObserver.subscribe(() => undefined);

    invalidateServerDataQueriesAfterReconnect({ queryClient, serverId });

    expect(fake.subscribeCheckoutDiffCalls).toEqual([
      {
        cwd,
        compare: { mode: "base", baseRef: "main", ignoreWhitespace: true },
        subscriptionId: "server-diff-1",
      },
    ]);
    expect(fake.subscribeTerminalCalls).toEqual([{ cwd, workspaceId }]);

    fake.emit({
      type: "terminal.list.changed",
      payload: {
        cwd,
        terminals: [
          { id: "terminal-a", name: "Main", workspaceId },
          { id: "terminal-b", name: "Sibling", workspaceId: "workspace-b" },
        ],
      },
    });

    expect(queryClient.getQueryData(terminalKey)).toEqual({
      cwd,
      terminals: [{ id: "terminal-a", name: "Main", workspaceId }],
      requestId: expect.stringMatching(/^terminals-changed-/),
    });

    unsubscribePlainCheckoutDiffObserver();
    unsubscribePlainTerminalObserver();
    unsubscribeCheckoutDiffObserver();
    unsubscribeTerminalObserver();
    unmount();
  });

  it("routes terminal pushes after another observer attaches without push metadata", () => {
    const queryClient = new QueryClient();
    const fake = createFakeClient();
    const serverId = "server-1";
    const cwd = "/repo";
    const workspaceId = "workspace-a";
    const queryKey = buildTerminalsQueryKey(serverId, cwd, workspaceId);
    const pushObserver = new QueryObserver(queryClient, {
      queryKey,
      queryFn: skipToken,
      enabled: true,
      gcTime: Infinity,
      staleTime: Infinity,
      meta: workspaceTerminalsPushRoute({
        enabled: true,
        serverId,
        cwd,
        workspaceId,
      }),
    });
    const unsubscribePushObserver = pushObserver.subscribe(() => undefined);
    const unmount = mountServerDataPushRouter({ client: fake.client, queryClient, serverId });
    expect(fake.subscribeTerminalCalls).toEqual([{ cwd, workspaceId }]);

    const plainObserver = new QueryObserver(queryClient, {
      queryKey,
      queryFn: skipToken,
      enabled: true,
      gcTime: Infinity,
      staleTime: Infinity,
    });
    const unsubscribePlainObserver = plainObserver.subscribe(() => undefined);

    fake.emit({
      type: "terminal.list.changed",
      payload: {
        cwd,
        terminals: [
          {
            id: "terminal-a",
            name: "Main",
            workspaceId,
            activity: { state: "idle", attentionReason: "needs_input", changedAt: 1 },
          },
        ],
      },
    });

    expect(queryClient.getQueryData(queryKey)).toEqual({
      cwd,
      terminals: [
        {
          id: "terminal-a",
          name: "Main",
          workspaceId,
          activity: { state: "idle", attentionReason: "needs_input", changedAt: 1 },
        },
      ],
      requestId: expect.stringMatching(/^terminals-changed-/),
    });
    expect(fake.unsubscribeTerminalCalls).toEqual([]);

    unsubscribePlainObserver();
    unsubscribePushObserver();
    unmount();
  });

  it("invalidates only the reconnect-repair scopes for one server", () => {
    const queryClient = new QueryClient();
    const serverId = "server-1";
    const otherServerId = "server-2";
    const providerKey = providersSnapshotQueryKey(serverId);
    const daemonConfigKey = daemonConfigQueryKey(serverId);
    const diffKey = checkoutDiffQueryKey(serverId, "/repo", "uncommitted", undefined, false);
    const terminalKey = buildTerminalsQueryKey(serverId, "/repo", "workspace-a");
    const otherProviderKey = providersSnapshotQueryKey(otherServerId);

    queryClient.setQueryData(providerKey, { entries: [], generatedAt: "now", requestId: "p" });
    queryClient.setQueryData(daemonConfigKey, daemonConfig);
    queryClient.setQueryData(diffKey, { cwd: "/repo", files: [], error: null, requestId: "d" });
    queryClient.setQueryData(terminalKey, { cwd: "/repo", terminals: [], requestId: "t" });
    queryClient.setQueryData(otherProviderKey, {
      entries: [],
      generatedAt: "now",
      requestId: "other",
    });

    invalidateServerDataQueriesAfterReconnect({ queryClient, serverId });

    expect(queryClient.getQueryState(providerKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(daemonConfigKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(diffKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(terminalKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(otherProviderKey)?.isInvalidated).toBe(false);
  });
});
