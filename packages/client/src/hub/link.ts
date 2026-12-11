import type { WebSocketFactory, WebSocketLike } from "../daemon-client-transport-types.js";
import { extractWebSocketMessage } from "../daemon-client-transport-utils.js";
import { formatDiagnosticFields } from "../diagnostic-log.js";
import { bindWsHandler, closeWebSocket } from "../daemon-client-websocket-transport.js";
import {
  decodeHubFrame,
  encodeHubFrame,
  HUB_BULK_FEATURES,
  HUB_DEFLATE,
  HUB_FEATURES,
  HUB_MAX_PAYLOAD,
  HUB_MAX_WINDOW,
  HUB_PATH,
  HUB_REDIRECT,
  type HubHost,
  type HubInboundHeader,
  type HubLane,
  type HubOutboundHeader,
  type HubPresenceState,
  type HubWelcome,
} from "./frame.js";
import {
  HubBufferFullError,
  HubSession,
  type HubSessionHeader,
  type HubSessionLink,
} from "./session.js";
import { HubCalls, HubCallError } from "./calls.js";
import { HubInflateError, hubInflateSupported, inflateHubPayload } from "./inflate.js";
import { hubRoute, sameHubRoute, type HubRedirectTarget, type HubRoute } from "./route.js";
import type {
  HubAccountConnection,
  HubAccountSnapshot,
  HubAccountEvent,
  HubGroup,
  HubPresence,
  HubShare,
} from "./account.js";

/**
 * A one-use credential for `/v1/hub`, bound to the center that issued it. The issuer has checked
 * that the center advertises every feature in `HUB_CENTER_FEATURES`.
 */
export interface HubTicket {
  centerUrl: string;
  ticket: string;
  /** The center's `hub_features`; optional features are announced only when it lists them. */
  features?: readonly string[];
}

/**
 * - `stopped`: not started, or stopped by sign-out/suspension.
 * - `connecting`: obtaining a ticket or completing the first handshake of a new link.
 * - `online`: welcomed on the current connection.
 * - `reconnecting`: the link is within its grace period and resuming; sessions stay open.
 * - `unavailable`: the last attempt failed and a retry is scheduled.
 */
export type HubLinkState = "stopped" | "connecting" | "online" | "reconnecting" | "unavailable";

export interface HubLinkLogger {
  info(fields: object, message: string): void;
  warn(fields: object, message: string): void;
}

export interface HubLinkOptions {
  /** Issue a fresh access ticket; rejections carrying `status: 404` mean the center has no hub. */
  ticket(): Promise<HubTicket>;
  webSocketFactory: WebSocketFactory;
  /** Native stacks send the credential as a Bearer header; browsers use a subprotocol. */
  authentication?: "bearer" | "subprotocol";
  randomUUID?: () => string;
  logger?: HubLinkLogger;
  /**
   * `bulk`: a download-only link whose tickets are issued for that lane. It announces only
   * `credit` and `download`, never calls, subscribes or reports state, and is ready without
   * presence. Defaults to `main`.
   */
  lane?: HubLane;
  /** Stop the link after this long without sessions; the next `start()` creates a new link. */
  idleMs?: number;
  /**
   * Connect to this Hub WebSocket URL instead of the ticket center's `/v1/hub`. Set on the links
   * an account link opens to other DPs of its center (`redirect`).
   */
  hubUrl?: string;
}

interface LinkIdentity {
  id: string;
  token: string | null;
  centerUrl: string;
  nodeId: string;
  graceMs: number;
  lostAt: number | null;
  methods: readonly string[];
  pingMs: number;
  /** `hello.f` of this link; every resume repeats it. */
  features: readonly string[];
  /** `redirect` is enabled: `hosts` includes Hosts other DPs serve. */
  redirect: boolean;
  /** `welcome.user_id`: the account at the center, or null when the center does not say. */
  userId: string | null;
  /** `deflate` is enabled: `rpc` sessions opened on the link may receive `z` frames. */
  deflate: boolean;
  /** Most bytes one `z` payload may inflate to: `welcome.max_payload`, at most 1 MiB. */
  inflateLimit: number;
}

/** Center frames numbered in the link's sequence; each is handled once, in order. */
type HubSequencedHeader = Extract<HubInboundHeader, { seq: number }>;

/**
 * A sequenced frame held so it is handled in arrival order after a `z` payload before it, or
 * itself, finished inflating. `inflated` never rejects: it holds the error instead.
 */
interface Inbound {
  generation: number;
  header: HubSequencedHeader;
  payload: Uint8Array;
  inflated: Promise<Uint8Array | Error> | null;
}

interface PendingOpen {
  header: Extract<HubSessionHeader, { t: "open" }>;
  payload?: Uint8Array;
  bytes: number;
}

const RECONNECT_BASE_MS = 300;
const RECONNECT_MAX_MS = 8000;
/**
 * Slowest retry of a new link while the center answers with errors. A center that cannot be
 * reached keeps `RECONNECT_MAX_MS`, so the link returns soon after the network does.
 */
const FRESH_RETRY_MAX_MS = 30_000;
const UNAVAILABLE_RETRY_MS = 5 * 60_000;
const HANDSHAKE_TIMEOUT_MS = 10_000;
const ACK_DELAY_MS = 50;
const ACK_EVERY = 32;
const MAX_UNACKED_BYTES = 8 * 1024 * 1024;
/** Resume with a fresh ticket after this many failed resume-token connections. */
const TOKEN_ATTEMPTS = 2;
const DEFAULT_VERIFY_MS = 3000;
const HEARTBEAT_INTERVAL_MS = 20_000;
/** A periodic ping without its pong for this long drops the connection. */
const PONG_TIMEOUT_MS = 15_000;
const SHARE_RETRY_MS = 3000;
const SHARE_SUBSCRIBE = "share.subscribe";
const MAX_SESSIONS = 16;
/** A link to another DP closes after this long without sessions. */
const REMOTE_IDLE_MS = 60_000;

const consoleLogger: HubLinkLogger = {
  info: (fields, message) => console.info(message, formatDiagnosticFields(fields)),
  warn: (fields, message) => console.warn(message, formatDiagnosticFields(fields)),
};

function status(error: unknown): number | undefined {
  const value = (error as { status?: unknown } | null)?.status;
  return typeof value === "number" ? value : undefined;
}

function nullable(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function hubHost(value: unknown): value is HubHost {
  if (!record(value)) return false;
  return (
    typeof value.host_id === "string" &&
    !!value.host_id &&
    typeof value.name === "string" &&
    ["node_id", "server_id", "instance_id", "hostname", "platform", "app_version"].every((key) =>
      nullable(value[key] ?? null),
    ) &&
    nullable(value.offline_since ?? null) &&
    (value.state === "online" || value.state === "reconnecting" || value.state === "offline") &&
    (value.f === undefined ||
      (Array.isArray(value.f) && value.f.every((f) => typeof f === "string")))
  );
}

function normalizeHost(host: HubHost): HubHost {
  // A Host another DP serves keeps where it is served when that is a valid location.
  const route = hubRoute(host);
  return {
    host_id: host.host_id,
    node_id: host.node_id ?? null,
    server_id: host.server_id ?? null,
    instance_id: host.instance_id ?? null,
    name: host.name,
    hostname: host.hostname ?? null,
    platform: host.platform ?? null,
    app_version: host.app_version ?? null,
    state: host.state,
    offline_since: host.offline_since ?? null,
    f: host.f ?? [],
    ...(route
      ? {
          ...(typeof host.dp === "string" ? { dp: host.dp } : {}),
          hub_url: route.hubUrl,
          center: route.center,
        }
      : {}),
  };
}

function presenceState(presence: HubPresence): HubPresenceState {
  const host = presence.focusedHostId;
  if (!presence.appVisible || !host) return { visible: presence.appVisible };
  return {
    visible: true,
    focus: {
      host,
      ...(presence.focusedAgentId ? { agent: presence.focusedAgentId } : {}),
      ...(presence.focusedTerminalId ? { terminal: presence.focusedTerminalId } : {}),
    },
  };
}

function snapshotItems(payload: Uint8Array, key: string): unknown[] {
  const value = JSON.parse(new TextDecoder().decode(payload)) as Record<string, unknown> | null;
  const items = value?.[key];
  if (!Array.isArray(items)) throw new Error(`Invalid hub ${key} snapshot.`);
  return items;
}

function strings(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return keys.every((key) => typeof value[key] === "string");
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function groups(payload: Uint8Array): HubGroup[] {
  return snapshotItems(payload, "groups").filter(
    (group): group is HubGroup =>
      record(group) &&
      strings(group, ["groupId", "name", "slug", "status", "myRole"]) &&
      typeof group.memberVersion === "number",
  );
}

function shares(payload: Uint8Array): HubShare[] {
  return snapshotItems(payload, "shares").filter(
    (share): share is HubShare =>
      record(share) &&
      strings(share, [
        "shareId",
        "hostId",
        "nodeId",
        "hostName",
        "resourceKey",
        "displayName",
        "permission",
      ]) &&
      ((typeof share.groupId === "string" && typeof share.groupName === "string") ||
        (share.groupId === null && share.groupName === null)) &&
      (share.resourceKind === "workspace" ||
        share.resourceKind === "project" ||
        share.resourceKind === "node") &&
      (share.projectName === null || typeof share.projectName === "string") &&
      record(share.owner) &&
      strings(share.owner, ["userId"]) &&
      nullableString(share.owner.displayName) &&
      (share.owner.username === undefined || nullableString(share.owner.username)) &&
      (share.state === "online" || share.state === "reconnecting"),
  );
}

function nullableString(value: unknown): boolean {
  return value === null || typeof value === "string";
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * One persistent `ait-hub-v1` access link per process. Frames are numbered per direction and kept
 * until acknowledged; a dropped connection resumes the same link within the center's grace period
 * so open sessions continue without a new business hello or subscriptions.
 */
export class HubLink implements HubAccountConnection {
  private current: HubLinkState = "stopped";
  private socket: WebSocketLike | null = null;
  private detach: (() => void)[] = [];
  private generation = 0;
  private recoveryStartedAt: number | null = null;
  private welcomed = false;
  private link: LinkIdentity | null = null;
  /** The home DP's endpoints survive a reset of its logical link. */
  private homeRoute: HubRoute | null = null;
  private sent = 0;
  private unacked: { seq: number; frame: Uint8Array }[] = [];
  private readonly pendingOpens = new Map<string, PendingOpen>();
  /** Sessions whose `open` on this link carried `za`, so they may receive `z` frames. */
  private readonly inflating = new Set<string>();
  /** Frames waiting behind an inflating payload; empty while none is pending. */
  private inbound: Inbound[] = [];
  /** Changes when a link reset discards `inbound`, ending the loop that drains it. */
  private inboundEpoch = 0;
  /** Includes the space reserved for opens waiting for the first welcome. */
  private unackedBytes = 0;
  private recv = 0;
  private acked = 0;
  private failures = 0;
  private repeatedRetry: { reason: string; count: number } | null = null;
  private retryCount = 0;
  private tokenFailures = 0;
  private useTicket = false;
  /** Account Hosts from `hosts` frames, by host ID; null before the first full snapshot. */
  private hostMap: Map<string, HubHost> | null = null;
  private hostsVersion = 0;
  /** Latest visibility to report in `state` frames, and what this connection last sent. */
  private presenceState: HubPresenceState | null = null;
  private sentState: string | null = null;
  private groupSnapshot: HubGroup[] | null = null;
  private shareSnapshot: HubShare[] | null = null;
  /** Active `subscribeShares()` interests. */
  private shareInterest = 0;
  /** Logical link that has accepted, or is processing, `share.subscribe`. */
  private shareLink: string | null = null;
  private nextPing = 0;
  /** Disconnected on purpose by `pause()`; no reconnect until `start()`. */
  private paused = false;
  private readonly pings = new Map<number, (ok: boolean) => void>();
  private verification: Promise<boolean> | null = null;
  private readonly sessions = new Map<string, HubSession>();
  private readonly listeners = new Set<() => void>();
  private readonly desktopListeners = new Set<(signal: unknown) => void>();
  private readonly events = new Set<(event: HubAccountEvent) => void>();
  private readonly calls = new HubCalls();
  /** The account link that opened this link to another DP; null for the account link itself. */
  private readonly home: HubLink | null;
  /** Links to the other DPs that serve this account's Hosts, by their center (`redirect`). */
  private readonly remotes = new Map<string, HubLink>();
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private handshakeTimer: ReturnType<typeof setTimeout> | null = null;
  private ackTimer: ReturnType<typeof setTimeout> | null = null;
  private graceTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setTimeout> | null = null;
  private shareTimer: ReturnType<typeof setTimeout> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly logger: HubLinkLogger;
  private readonly sessionLink: HubSessionLink = {
    recoverLiveness: () => this.recoverLiveness(),
    send: (header, payload) => this.sendSessionFrame(header, payload),
    credit: (s, c) => {
      if (this.welcomed) this.write(this.generation, encodeHubFrame({ t: "credit", s, c }));
    },
    release: (id) => {
      this.sessions.delete(id);
      this.inflating.delete(id);
      const pending = this.pendingOpens.get(id);
      if (pending) {
        this.unackedBytes -= pending.bytes;
        this.pendingOpens.delete(id);
      }
      this.armIdle();
    },
    redirect: (session, target) => (this.home ?? this).redirectSession(session, target, this),
  };

  /** `home` is internal: the account link that opens this one to another DP. */
  constructor(
    private readonly options: HubLinkOptions,
    home?: HubLink,
  ) {
    this.logger = options.logger ?? consoleLogger;
    this.home = home ?? null;
  }

  get state(): HubLinkState {
    return this.current;
  }

  private get bulk(): boolean {
    return this.options.lane === "bulk";
  }

  /** Features the center must enable on this link. */
  private get required(): readonly string[] {
    return this.bulk ? HUB_BULK_FEATURES : HUB_FEATURES;
  }

  /**
   * `hello.f` of a new link: the required set, and on main links the optional features the
   * center's `hub_features` list: `redirect`, and `deflate` when this runtime can also inflate.
   * A center that lists neither gets the same hello as before them. Every connection of the link
   * repeats the set.
   */
  private announced(advertised: readonly string[] | undefined): readonly string[] {
    if (this.bulk) return this.required;
    const features = [...this.required];
    if (advertised?.includes(HUB_REDIRECT)) features.push(HUB_REDIRECT);
    if (advertised?.includes(HUB_DEFLATE) && hubInflateSupported()) features.push(HUB_DEFLATE);
    return features;
  }

  /**
   * The center enabled `redirect` on this link: `hosts` also lists Hosts other DPs serve, and
   * sessions to them open on links to those DPs.
   */
  get redirects(): boolean {
    return this.link?.redirect ?? false;
  }

  /** A download-only link (`lane: "bulk"`) with this link's transport; `ticket` issues bulk-lane tickets. */
  bulkLink(ticket: () => Promise<HubTicket>, idleMs?: number): HubLink {
    return new HubLink({ ...this.options, ticket, lane: "bulk", idleMs });
  }

  /** Center of the current link, or null before the first welcome. */
  get centerUrl(): string | null {
    return this.link?.centerUrl ?? null;
  }

  snapshot(): HubAccountSnapshot {
    return {
      state: this.current,
      linkId: this.link?.id ?? null,
      centerUrl: this.centerUrl,
      methods: this.link?.methods ?? [],
      userId: this.link?.userId ?? null,
      groups: this.groupSnapshot,
      shares: this.shareSnapshot,
    };
  }

  call<T = unknown>(method: string, params: unknown): Promise<T> {
    if (this.bulk)
      return Promise.reject(new HubCallError("unsupported", "Bulk links carry only downloads."));
    if (this.current !== "online")
      return Promise.reject(new HubCallError("offline", "Center is not connected."));
    if (!this.link?.methods.includes(method))
      return Promise.reject(new HubCallError("unsupported", "Center method is unavailable."));
    const id = this.options.randomUUID?.() ?? globalThis.crypto.randomUUID();
    let payload: Uint8Array;
    try {
      payload = new TextEncoder().encode(JSON.stringify(params));
    } catch {
      return Promise.reject(new HubCallError("invalid_params", "Invalid center parameters."));
    }
    return this.calls.request(id, payload, () =>
      this.sendSequenced({ t: "call", id, method }, payload),
    ) as Promise<T>;
  }

  /** Private signals delivered to the registered Desktop access link. */
  onDesktopSignal(listener: (signal: unknown) => void): () => void {
    this.desktopListeners.add(listener);
    return () => {
      this.desktopListeners.delete(listener);
    };
  }

  onEvent(listener: (event: HubAccountEvent) => void): () => void {
    this.events.add(listener);
    return () => {
      this.events.delete(listener);
    };
  }

  /** Account Hosts from `hosts` frames, or null before the first full snapshot. */
  get hosts(): readonly HubHost[] | null {
    return this.hostMap ? [...this.hostMap.values()] : null;
  }

  /** The account Host `hostId` as the latest `hosts` frames describe it. */
  hostFor(hostId: string): HubHost | undefined {
    return this.hostMap?.get(hostId);
  }

  /**
   * Report this endpoint's visibility and focus: a `state` frame when it changes and after every
   * attach or resume.
   */
  async reportPresence(presence: HubPresence): Promise<void> {
    // Visibility belongs to the main link; a bulk link would be rejected for it.
    if (this.bulk) return;
    this.presenceState = presenceState(presence);
    this.sendState();
  }

  private sendState(): void {
    const state = this.presenceState;
    if (!state || !this.welcomed) return;
    const encoded = JSON.stringify(state);
    if (encoded === this.sentState) return;
    this.sentState = encoded;
    this.write(this.generation, encodeHubFrame({ t: "state", ...state }));
  }

  /**
   * Online with a full `hosts` snapshot: new sessions can be routed to Hosts. Bulk links never
   * receive `hosts` and are ready once online.
   */
  get ready(): boolean {
    return this.current === "online" && (this.bulk || this.hostMap !== null);
  }

  /** `hostId` while it has a serve endpoint (online or reconnecting) to open sessions to. */
  serveFor(hostId: string): (HubHost & { node_id: string }) | undefined {
    const host = this.hostMap?.get(hostId);
    return host?.node_id && host.state !== "offline"
      ? { ...host, node_id: host.node_id }
      : undefined;
  }

  /** Groups of the account from the latest `groups` snapshot of this link, or null. */
  get groups(): readonly HubGroup[] | null {
    return this.groupSnapshot;
  }

  /** Workspaces, projects and nodes shared with this account from the latest `share_presence`, or null. */
  get shares(): readonly HubShare[] | null {
    return this.shareSnapshot;
  }

  /**
   * Receive `groups` and `share_presence` snapshots while the returned disposer is not called.
   * The subscription belongs to the logical link, so it is renewed after every fresh link.
   */
  subscribeShares(): () => void {
    this.shareInterest += 1;
    this.syncShares();
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      this.shareInterest -= 1;
      if (!this.shareInterest) this.clearTimer("share");
    };
  }

  private syncShares(): void {
    const link = this.link;
    if (
      this.bulk ||
      !this.shareInterest ||
      this.current !== "online" ||
      !link ||
      this.shareLink === link.id ||
      this.shareTimer
    )
      return;
    this.shareLink = link.id;
    this.call(SHARE_SUBSCRIBE, {}).catch((error: unknown) => {
      // A reset link already forgot this attempt; its successor subscribes again.
      if (this.shareLink !== link.id) return;
      this.shareLink = null;
      this.logger.warn(
        { link: link.id, reason: error instanceof Error ? error.message : String(error) },
        "[Hub] share subscription failed",
      );
      this.shareTimer = setTimeout(() => {
        this.shareTimer = null;
        this.syncShares();
      }, SHARE_RETRY_MS);
    });
  }

  /** Observe state, presence, group and share snapshot changes. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  start(): void {
    if (this.paused) {
      // Resume within the grace period; connect() starts a new link after it.
      this.paused = false;
      for (const remote of this.remotes.values()) remote.start();
      void this.connect();
      return;
    }
    if (this.current !== "stopped") return;
    this.setState("connecting");
    this.armIdle();
    void this.connect();
  }

  /**
   * Close only the physical connection, e.g. while a mobile app is in the background. The link,
   * its resume token and sessions stay; `start()` resumes it within the grace period and
   * creates a new link after it.
   */
  pause(): void {
    if (this.current === "stopped" || this.paused) return;
    this.paused = true;
    for (const remote of this.remotes.values()) remote.pause();
    this.drop(this.generation, "paused");
  }

  /** Close the connection and end every session; the next start creates a new link. */
  stop(): void {
    if (this.current === "stopped") return;
    // Links to other DPs belong to this one; their sessions end with it.
    const remotes = Array.from(this.remotes.values());
    this.remotes.clear();
    for (const remote of remotes) remote.stop();
    if (this.welcomed) {
      // Release the peer's resources now instead of after the grace period.
      for (const session of this.sessions.values()) {
        try {
          if (session.opened) this.sendSequenced({ t: "close", s: session.id, code: "closed" });
        } catch {
          /* A full send buffer cannot be flushed anyway; the center expires the link. */
        }
      }
    }
    this.generation += 1;
    this.recoveryStartedAt = null;
    this.repeatedRetry = null;
    this.retryCount = 0;
    this.paused = false;
    this.homeRoute = null;
    this.closeSocket();
    this.clearTimer("retry");
    this.resetLink("stopped", false);
    this.clearTimer("idle");
    this.setState("stopped");
  }

  /** With `idleMs`, stop once no session has been open for that long. */
  private armIdle(): void {
    const idleMs = this.options.idleMs;
    if (idleMs === undefined || this.sessions.size || this.current === "stopped") return;
    this.clearTimer("idle");
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (!this.sessions.size) this.stop();
    }, idleMs);
  }

  /** A connection attempt is in progress, or the link is online awaiting its first `hosts`. */
  get pending(): boolean {
    return (
      !this.ready &&
      (this.current === "connecting" ||
        this.current === "reconnecting" ||
        this.current === "online")
    );
  }

  /** Resolve true once the link is ready; false at the timeout or when no attempt is pending. */
  whenReady(timeoutMs: number): Promise<boolean> {
    if (this.ready) return Promise.resolve(true);
    if (!this.pending) return Promise.resolve(false);
    return new Promise((resolve) => {
      const done = (value: boolean) => {
        clearTimeout(timer);
        remove();
        resolve(value);
      };
      const timer = setTimeout(() => done(false), timeoutMs);
      const remove = this.subscribe(() => {
        if (this.ready) done(true);
        else if (!this.pending) done(false);
      });
    });
  }

  /**
   * Probe this connection and the links to other DPs after returning to the foreground.
   * The result describes this connection; each remote recovers independently.
   */
  verify(timeoutMs = DEFAULT_VERIFY_MS): Promise<boolean> {
    for (const remote of this.remotes.values()) void remote.verifySocket(timeoutMs);
    return this.verifySocket(timeoutMs);
  }

  /** An unanswered ping drops this socket. A pending reconnect skips its backoff. */
  private verifySocket(timeoutMs = DEFAULT_VERIFY_MS): Promise<boolean> {
    if (this.current === "stopped") return Promise.resolve(false);
    if (this.verification) return this.verification;
    if (!this.welcomed || !this.socket) {
      if (this.retryTimer) {
        this.clearTimer("retry");
        void this.connect();
      }
      return Promise.resolve(false);
    }
    const socket = this.socket;
    const generation = this.generation;
    const n = ++this.nextPing;
    this.clearTimer("heartbeat");
    const verification = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        this.pings.delete(n);
        resolve(false);
        this.drop(generation, "verify_timeout");
      }, timeoutMs);
      this.pings.set(n, (ok) => {
        clearTimeout(timer);
        this.pings.delete(n);
        resolve(ok);
      });
      try {
        socket.send(encodeHubFrame({ t: "ping", n }));
      } catch {
        this.drop(generation, "send_failed");
      }
    });
    this.verification = verification;
    void verification.then((ok) => {
      if (this.verification === verification) this.verification = null;
      if (ok && generation === this.generation) this.scheduleHeartbeat();
    });
    return verification;
  }

  /** Recover only the current link; a new link cannot preserve its sessions. */
  private async recoverLiveness(): Promise<boolean> {
    const link = this.link;
    if (!link || (await this.verifySocket()) || this.link !== link) return false;
    if (this.welcomed) return true;
    // drop() has armed the grace timer. Its expiry, stop(), or a rejection resets
    // the identity and notifies this waiter, so recovery cannot wait indefinitely.
    return new Promise((resolve) => {
      const remove = this.subscribe(() => {
        if (this.link !== link || this.welcomed) {
          remove();
          resolve(this.link === link && this.welcomed);
        }
      });
    });
  }

  private scheduleHeartbeat(): void {
    this.clearTimer("heartbeat");
    if (!this.welcomed) return;
    this.heartbeatTimer = setTimeout(() => {
      this.heartbeatTimer = null;
      void this.verifySocket(PONG_TIMEOUT_MS);
    }, this.link?.pingMs ?? HEARTBEAT_INTERVAL_MS);
  }

  /**
   * Create a session to `nodeId`'s serve endpoint; its first send opens it. With `share`, the
   * session is a guest session to a resource another account shares (see `shares`).
   */
  openSession(
    nodeId: string,
    options: { share?: string; kind?: "rpc" | "download"; manualCredit?: boolean } = {},
  ): HubSession {
    if (this.current === "stopped") throw new Error("Hub link is stopped.");
    if (this.bulk && options.kind !== "download")
      throw new HubCallError("unsupported", "Bulk links carry only downloads.");
    // A Host another DP serves is reached through a link to that DP.
    const route = this.routeFor(nodeId);
    const remote = route && this.linkTo(route);
    if (remote && remote !== this) return remote.openSession(nodeId, options);
    if (this.sessions.size >= MAX_SESSIONS) throw new Error("Too many hub sessions.");
    this.clearTimer("idle");
    const id = (this.options.randomUUID ?? (() => crypto.randomUUID()))();
    const session = new HubSession(this.sessionLink, id, nodeId, {
      share: options.share,
      kind: options.kind,
      manualCredit: options.manualCredit,
      // The largest window lets any single message up to the payload limit fit it.
      window: HUB_MAX_WINDOW,
    });
    this.sessions.set(id, session);
    return session;
  }

  /** The DP serving `nodeId` when the account link's `hosts` place it on another DP. */
  private routeFor(nodeId: string): HubRoute | null {
    if (this.home || this.bulk || !this.link?.redirect || !this.hostMap) return null;
    for (const host of this.hostMap.values())
      if (host.node_id === nodeId && host.state !== "offline") return hubRoute(host);
    return null;
  }

  /**
   * The link of the account link's center that serves `route`: this link for its own DP,
   * otherwise a link to that DP, created and started on first use. Its tickets come from the
   * account's center, like this link's, and stay valid on every DP of the center.
   */
  private linkTo(route: HubRoute): HubLink {
    if (this.homeRoute && sameHubRoute(this.homeRoute, route)) return this;
    const existing = this.remotes.get(route.center);
    if (existing && existing.state !== "stopped") return existing;
    const ticket = async (): Promise<HubTicket> => ({
      ...(await this.options.ticket()),
      centerUrl: route.center,
    });
    const link = new HubLink(
      { ...this.options, ticket, lane: "main", idleMs: REMOTE_IDLE_MS, hubUrl: route.hubUrl },
      this,
    );
    this.remotes.set(route.center, link);
    // It stops itself when idle; the next session to that DP opens a new one.
    const remove = link.subscribe(() => {
      if (link.state !== "stopped") return;
      remove();
      if (this.remotes.get(route.center) === link) this.remotes.delete(route.center);
    });
    this.logger.info(
      { link: this.link?.id, center: route.center },
      "[Hub] opening a link to another DP",
    );
    link.start();
    if (this.paused) link.pause();
    return link;
  }

  /**
   * Move `session`, whose open the DP of `from` refused with `redirect`, to the link of the DP
   * now serving its target. Null when there is none other than `from`, or it cannot take it.
   */
  private redirectSession(
    session: HubSession,
    target: HubRedirectTarget,
    from: HubLink,
  ): HubSessionLink | null {
    if (this.bulk || this.current === "stopped") return null;
    const link = this.linkTo(target);
    if (link === from) return null;
    this.logger.info(
      { link: from.link?.id, session: session.id, center: target.center, epoch: target.epoch },
      "[Hub] session redirected",
    );
    return link.adopt(session);
  }

  /** Take over a session another link of this account opened; null when this link cannot. */
  private adopt(session: HubSession): HubSessionLink | null {
    if (
      this.current === "stopped" ||
      this.sessions.size >= MAX_SESSIONS ||
      this.sessions.has(session.id)
    )
      return null;
    this.clearTimer("idle");
    this.sessions.set(session.id, session);
    return this.sessionLink;
  }

  /**
   * Open a download session (`k:"download"`) carrying a daemon-issued download token. The
   * Host answers with the relay download messages: `download.headers`, binary chunks and
   * `download.end`; the caller acknowledges with `download.complete` and the Host closes with
   * `done`. Credit is granted only through `session.consumed()` (after writing to disk).
   */
  openDownload(nodeId: string, token: string, options: { share?: string } = {}): HubSession {
    const session = this.openSession(nodeId, {
      ...options,
      kind: "download",
      manualCredit: true,
    });
    session.send(JSON.stringify({ token }));
    return session;
  }

  private setState(next: HubLinkState): void {
    if (this.current === next) return;
    this.current = next;
    this.emit();
  }

  private emit(): void {
    this.syncShares();
    for (const listener of this.listeners) listener();
  }

  private clearTimer(
    name: "retry" | "handshake" | "ack" | "grace" | "heartbeat" | "share" | "idle",
  ): void {
    const key = `${name}Timer` as const;
    const timer = this[key];
    if (timer) clearTimeout(timer);
    this[key] = null;
  }

  private async connect(): Promise<void> {
    this.clearTimer("retry");
    const generation = ++this.generation;
    if (this.link?.lostAt != null && Date.now() - this.link.lostAt >= this.link.graceMs)
      this.resetLink("grace_expired");
    const link = this.link;
    this.setState(link ? "reconnecting" : "connecting");
    let centerUrl: string;
    let credential: string;
    let features: readonly string[];
    if (link?.token && !this.useTicket) {
      centerUrl = link.centerUrl;
      credential = link.token;
      features = link.features;
    } else {
      try {
        const ticket = await this.options.ticket();
        if (generation !== this.generation) return;
        if (!/^[0-9a-f]{64}$/i.test(ticket.ticket)) throw new Error("Invalid hub ticket.");
        // A ticket from another center can never resume this link.
        if (this.link && ticket.centerUrl !== this.link.centerUrl) this.resetLink("center_changed");
        centerUrl = ticket.centerUrl;
        credential = ticket.ticket;
        features = this.link?.features ?? this.announced(ticket.features);
      } catch (error) {
        if (generation === this.generation) this.retry(error);
        return;
      }
    }
    const url = new URL(this.options.hubUrl ?? `${centerUrl}${HUB_PATH}`);
    if (!this.options.hubUrl) url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    if (!this.home) this.homeRoute = hubRoute({ center: centerUrl, hub_url: url.href });
    let socket: WebSocketLike;
    try {
      socket = this.options.webSocketFactory(
        url.toString(),
        this.options.authentication === "subprotocol"
          ? { protocols: [`ait.ticket.${credential}`] }
          : { headers: { Authorization: `Bearer ${credential}` } },
      );
    } catch (error) {
      this.retry(error);
      return;
    }
    try {
      socket.binaryType = "arraybuffer";
    } catch {
      /* Some runtimes expose a read-only binaryType and already deliver ArrayBuffers. */
    }
    this.socket = socket;
    this.welcomed = false;
    this.acked = this.recv;
    this.detach = [
      bindWsHandler(socket, "open", () => {
        if (generation !== this.generation) return;
        const resume = this.link ? { link: this.link.id, recv: this.recv } : null;
        this.write(generation, encodeHubFrame({ t: "hello", v: 1, resume, f: [...features] }));
      }),
      bindWsHandler(socket, "message", (...args) => {
        if (generation !== this.generation) return;
        const message = extractWebSocketMessage(
          args[0],
          typeof args[1] === "boolean" ? args[1] : undefined,
        );
        this.receive(generation, message.data, message.isBinary, centerUrl, features);
      }),
      bindWsHandler(socket, "close", () => this.drop(generation, "closed")),
      bindWsHandler(socket, "error", () => this.drop(generation, "error")),
    ];
    this.handshakeTimer = setTimeout(
      () => this.drop(generation, "handshake_timeout"),
      HANDSHAKE_TIMEOUT_MS,
    );
  }

  private write(generation: number, frame: Uint8Array): void {
    try {
      this.socket?.send(frame);
    } catch {
      this.drop(generation, "send_failed");
    }
  }

  private receive(
    generation: number,
    data: string | ArrayBuffer,
    binary: boolean,
    centerUrl: string,
    features: readonly string[],
  ): void {
    let header: HubInboundHeader;
    let payload: Uint8Array;
    try {
      if (!binary || typeof data === "string") throw new Error("Hub frames must be binary.");
      ({ header, payload } = decodeHubFrame(data));
    } catch {
      this.drop(generation, "invalid_frame");
      return;
    }
    if (header.t === "error") {
      this.serverError(header.code);
      return;
    }
    if (header.t === "credit") {
      if (this.welcomed) this.sessions.get(header.s)?.receiveCredit(header.c);
      return;
    }
    if (!this.welcomed) {
      if (header.t === "welcome") this.welcome(generation, header, centerUrl, features);
      else this.drop(generation, "unexpected_frame");
      return;
    }
    switch (header.t) {
      case "welcome":
        this.drop(generation, "unexpected_frame");
        return;
      case "ack":
        this.release(header.a);
        return;
      case "pong":
        this.pings.get(header.n)?.(true);
        return;
      case "open":
      case "accept":
      case "msg":
      case "close":
      case "groups":
      case "share_presence":
      case "desktop":
      case "hosts":
      case "reply":
      case "event":
        break;
      default:
        return;
    }
    this.scheduleAck(generation);
    // Duplicates can follow a resume; frames already delivered are dropped.
    if (header.seq <= this.recv) return;
    this.recv = header.seq;
    const inflated = this.inflate(header, payload);
    if (!inflated && !this.inbound.length) {
      this.dispatch(generation, header, payload);
      return;
    }
    // Inflating is asynchronous: this frame and every later one wait their turn.
    this.inbound.push({ generation, header, payload, inflated });
    if (this.inbound.length === 1) void this.drainInbound();
  }

  /** Start inflating a `z` payload of a session; null for frames that need no inflating. */
  private inflate(
    header: HubSequencedHeader,
    payload: Uint8Array,
  ): Promise<Uint8Array | Error> | null {
    if ((header.t !== "accept" && header.t !== "msg") || header.z !== true || !header.s)
      return null;
    // A frame for no session is dropped anyway.
    if (!this.sessions.has(header.s)) return null;
    if (!this.inflating.has(header.s))
      return Promise.resolve(new HubInflateError("Compressed hub message without za."));
    return inflateHubPayload(payload, this.link?.inflateLimit ?? HUB_MAX_PAYLOAD).catch(
      (error: unknown) =>
        error instanceof Error ? error : new HubInflateError("Invalid compressed hub payload."),
    );
  }

  /** Handle held frames in arrival order as their payloads finish inflating. */
  private async drainInbound(): Promise<void> {
    const epoch = this.inboundEpoch;
    while (this.inbound.length) {
      const item = this.inbound[0];
      const inflated = item.inflated ? await item.inflated : null;
      // A link reset discarded the queue and failed its sessions.
      if (epoch !== this.inboundEpoch) return;
      this.inbound.shift();
      this.dispatch(item.generation, item.header, item.payload, inflated);
      if (epoch !== this.inboundEpoch) return;
    }
  }

  /**
   * Handle one new sequenced frame. `inflated` is the inflated payload, or why it could not be
   * inflated, for a `z` frame of a known session.
   */
  private dispatch(
    generation: number,
    header: HubSequencedHeader,
    payload: Uint8Array,
    inflated: Uint8Array | Error | null = null,
  ): void {
    if (header.t === "reply") {
      this.calls.reply(header.id, payload);
      return;
    }
    if (header.t === "desktop") {
      let signal: unknown;
      try {
        signal = JSON.parse(new TextDecoder().decode(payload));
      } catch {
        this.drop(generation, "invalid_desktop");
        return;
      }
      // A failing consumer is not a malformed frame: it must not close the shared account link.
      for (const listener of this.desktopListeners) {
        try {
          listener(signal);
        } catch (error) {
          consoleLogger.warn({ error: String(error) }, "desktop signal listener failed");
        }
      }
      return;
    }
    if (header.t === "event") {
      try {
        const event: HubAccountEvent = {
          subscriptionId: header.sub,
          cursor: header.cursor,
          hostId: header.host_id,
          eventId: header.event_id,
          resourceId: header.resource_id,
          method: header.method,
          params: JSON.parse(new TextDecoder().decode(payload)),
        };
        for (const listener of this.events) listener(event);
      } catch {
        // A malformed or unconsumed event must be recovered using the business cursor.
        this.drop(generation, "invalid_event");
      }
      return;
    }
    if (header.t === "hosts") {
      this.hostsReceived(header.ver, header.full === true, payload);
      return;
    }
    if (header.t === "groups" || header.t === "share_presence") {
      this.snapshotReceived(header.t, payload);
      return;
    }
    // Broadcasts carry no session; the access side does not consume them yet.
    if (header.t === "open" || (header.t === "msg" && !header.s)) return;
    const session = header.s ? this.sessions.get(header.s) : undefined;
    if (!session) return;
    if ((header.t === "accept" || header.t === "msg") && header.z === true) {
      // An invalid compressed message ends only its session, like any invalid session message.
      if (inflated instanceof Uint8Array) session.receive(header, inflated, payload.byteLength);
      else session.abort(inflated ?? new HubInflateError("Unexpected compressed hub message."));
      return;
    }
    session.receive(header, payload);
  }

  /**
   * Apply a full `hosts` snapshot or a delta. A delta whose version does not follow the local
   * one is dropped, and later deltas with it, until the next full snapshot.
   */
  private hostsReceived(version: number, full: boolean, payload: Uint8Array): void {
    let next: Map<string, HubHost>;
    try {
      const value = JSON.parse(new TextDecoder().decode(payload)) as Record<string, unknown>;
      if (full) {
        if (!Array.isArray(value?.hosts)) throw new Error("Invalid hub hosts.");
        next = new Map(
          value.hosts.filter(hubHost).map((host) => [host.host_id, normalizeHost(host)]),
        );
      } else {
        if (!this.hostMap || version !== this.hostsVersion + 1) {
          this.logger.warn(
            { link: this.link?.id, version, local: this.hostsVersion },
            "[Hub] hosts delta out of order ignored",
          );
          // Every later delta is out of order too until a full snapshot resets the version.
          this.hostsVersion = Number.MAX_SAFE_INTEGER;
          return;
        }
        const upsert = Array.isArray(value?.upsert) ? value.upsert.filter(hubHost) : [];
        const remove = Array.isArray(value?.remove)
          ? value.remove.filter((id): id is string => typeof id === "string")
          : [];
        next = new Map(this.hostMap);
        for (const id of remove) next.delete(id);
        for (const host of upsert) next.set(host.host_id, normalizeHost(host));
      }
    } catch {
      this.logger.warn({ link: this.link?.id }, "[Hub] invalid hosts ignored");
      return;
    }
    this.hostMap = next;
    this.hostsVersion = version;
    this.emit();
  }

  /** Newer snapshots replace older ones; malformed ones are ignored. */
  private snapshotReceived(kind: "groups" | "share_presence", payload: Uint8Array): void {
    let changed: boolean;
    try {
      if (kind === "groups") {
        const next = groups(payload);
        changed = !same(next, this.groupSnapshot);
        if (changed) this.groupSnapshot = next;
      } else {
        const next = shares(payload);
        changed = !same(next, this.shareSnapshot);
        if (changed) this.shareSnapshot = next;
      }
    } catch {
      this.logger.warn({ link: this.link?.id, kind }, "[Hub] invalid snapshot ignored");
      return;
    }
    if (changed) this.emit();
  }

  private welcome(
    generation: number,
    welcome: HubWelcome,
    centerUrl: string,
    features: readonly string[],
  ): void {
    this.clearTimer("handshake");
    if (!welcome.resumed) {
      // A new link replaces the old one: its sessions and sequence numbers are gone.
      if (this.link) this.resetLink("link_reset");
      if (!welcome.resume_token) {
        this.drop(generation, "invalid_welcome");
        return;
      }
      // Without every announced feature there are no Hosts, leases or presence to rely on.
      const missing = this.required.filter((feature) => !welcome.f?.includes(feature));
      if (missing.length) {
        this.logger.warn({ link: welcome.link, missing }, "[Hub] center lacks required features");
        this.drop(generation, "missing_features");
        return;
      }
      this.link = {
        id: welcome.link,
        token: welcome.resume_token,
        centerUrl,
        nodeId: welcome.node_id,
        graceMs: welcome.grace_seconds * 1000,
        lostAt: null,
        methods: welcome.center_methods ?? [],
        pingMs:
          Number.isSafeInteger(welcome.ping_seconds) && welcome.ping_seconds > 0
            ? welcome.ping_seconds * 1000
            : HEARTBEAT_INTERVAL_MS,
        features,
        // Optional: without it, Hosts other DPs serve are listed offline, as on older centers.
        redirect: features.includes(HUB_REDIRECT) && welcome.f?.includes(HUB_REDIRECT) === true,
        userId: welcome.user_id ?? null,
        // Optional: without it, sessions carry uncompressed payloads only, as on older centers.
        deflate: features.includes(HUB_DEFLATE) && welcome.f?.includes(HUB_DEFLATE) === true,
        inflateLimit:
          Number.isSafeInteger(welcome.max_payload) && welcome.max_payload > 0
            ? Math.min(welcome.max_payload, HUB_MAX_PAYLOAD)
            : HUB_MAX_PAYLOAD,
      };
    } else if (!this.link || this.link.id !== welcome.link || welcome.recv > this.sent) {
      this.serverError("invalid_resume");
      return;
    } else {
      this.link.lostAt = null;
      this.link.methods = welcome.center_methods ?? [];
    }
    this.sentState = null;
    this.failures = 0;
    this.tokenFailures = 0;
    this.useTicket = false;
    this.clearTimer("grace");
    for (const { header, payload, bytes } of this.pendingOpens.values()) {
      this.unackedBytes -= bytes;
      this.sendSequenced(this.negotiate(header), payload);
    }
    this.pendingOpens.clear();
    // Frames pumped by this release join the buffer so the replay below sends them in order.
    this.release(welcome.recv);
    this.welcomed = true;
    for (const item of this.unacked) this.write(generation, item.frame);
    if (generation !== this.generation) return;
    // Link frames are not replayed: repeat the latest credit and visibility.
    if (welcome.resumed) for (const session of this.sessions.values()) session.resendCredit();
    this.sendState();
    if (generation !== this.generation) return;
    this.logger.info(
      {
        link: welcome.link,
        generation,
        resumed: welcome.resumed,
        resent: this.unacked.length,
        recoveryMs: this.recoveryStartedAt === null ? 0 : Date.now() - this.recoveryStartedAt,
        retryCount: this.retryCount,
      },
      "[Hub] link online",
    );
    this.setState("online");
    this.recoveryStartedAt = null;
    this.repeatedRetry = null;
    this.retryCount = 0;
    this.scheduleHeartbeat();
  }

  /** Drop frames the center has acknowledged; flow-controlled sessions may send again. */
  private release(acknowledged: number): void {
    let released = false;
    while (this.unacked.length && this.unacked[0].seq <= acknowledged) {
      this.unackedBytes -= this.unacked.shift()!.frame.byteLength;
      released = true;
    }
    if (released) for (const session of this.sessions.values()) session.pump();
  }

  private scheduleAck(generation: number): void {
    // Coalesce acknowledgements: one per short burst, or sooner under sustained traffic.
    if (this.recv - this.acked >= ACK_EVERY) {
      this.flushAck(generation);
      return;
    }
    this.ackTimer ??= setTimeout(() => {
      this.ackTimer = null;
      this.flushAck(generation);
    }, ACK_DELAY_MS);
  }

  private flushAck(generation: number): void {
    if (generation !== this.generation || !this.welcomed || this.recv <= this.acked) return;
    this.acked = this.recv;
    this.write(generation, encodeHubFrame({ t: "ack", a: this.recv }));
  }

  private sendSessionFrame(header: HubSessionHeader, payload?: Uint8Array): void {
    if (this.home && !this.link) {
      // Before the first welcome the peer cannot have seen the open. Hold it without assigning a
      // sequence so cancellation can remove it, and there is nothing for a close to release there.
      if (header.t === "close") return;
      if (header.t === "open") {
        const bytes = this.encodeSequenced(header, this.pendingOpens.size + 1, payload).byteLength;
        this.pendingOpens.set(header.s, { header, payload, bytes });
        this.unackedBytes += bytes;
        return;
      }
    }
    this.sendSequenced(header.t === "open" ? this.negotiate(header) : header, payload);
  }

  /**
   * With `deflate` enabled, an `rpc` session's `open` (guest sessions included) carries `za`, and
   * the session may then receive `z` frames. Download sessions never do. An `open` sent before
   * the link's first welcome cannot know yet and goes without it.
   */
  private negotiate(open: Extract<HubSessionHeader, { t: "open" }>): HubSessionHeader {
    if (!this.link?.deflate || (open.k ?? "rpc") !== "rpc") return open;
    this.inflating.add(open.s);
    return { ...open, za: true };
  }

  private encodeSequenced(
    header: HubSessionHeader | { t: "call"; id: string; method: string },
    seq: number,
    payload?: Uint8Array,
  ): Uint8Array {
    if (this.current === "stopped") throw new Error("Hub link is stopped.");
    const length = payload?.byteLength ?? 0;
    if (this.unackedBytes + length > MAX_UNACKED_BYTES) throw new HubBufferFullError();
    const frame = encodeHubFrame({ ...header, seq } as HubOutboundHeader, payload);
    if (this.unackedBytes + frame.byteLength > MAX_UNACKED_BYTES) throw new HubBufferFullError();
    return frame;
  }

  private sendSequenced(
    header: HubSessionHeader | { t: "call"; id: string; method: string },
    payload?: Uint8Array,
  ): void {
    const seq = this.sent + 1;
    const frame = this.encodeSequenced(header, seq, payload);
    this.sent = seq;
    this.unacked.push({ seq, frame });
    this.unackedBytes += frame.byteLength;
    // While reconnecting, frames wait in the buffer and are resent after the welcome.
    if (this.welcomed) this.write(this.generation, frame);
  }

  private closeSocket(): void {
    const socket = this.socket;
    this.socket = null;
    this.welcomed = false;
    for (const remove of this.detach) remove();
    this.detach = [];
    this.clearTimer("handshake");
    this.clearTimer("ack");
    this.clearTimer("heartbeat");
    this.verification = null;
    for (const resolve of this.pings.values()) resolve(false);
    try {
      if (socket) closeWebSocket(socket);
    } catch {
      /* Already closed. */
    }
  }

  /** The physical connection ended; resume within grace, otherwise start a new link. */
  private drop(generation: number, reason: string): void {
    if (generation !== this.generation || this.current === "stopped") return;
    const welcomed = this.welcomed;
    this.recoveryStartedAt ??= Date.now();
    this.generation += 1;
    this.closeSocket();
    const link = this.link;
    if (link) {
      if (!welcomed && link.token && !this.useTicket && ++this.tokenFailures >= TOKEN_ATTEMPTS)
        this.useTicket = true;
      if (link.lostAt === null) {
        link.lostAt = Date.now();
        this.graceTimer = setTimeout(() => {
          this.graceTimer = null;
          if (this.link === link && link.lostAt !== null) {
            this.resetLink("grace_expired");
            if (this.current === "reconnecting")
              this.setState(this.paused ? "unavailable" : "connecting");
          }
        }, link.graceMs);
      }
    }
    this.logger.info(
      { link: link?.id, generation, source: "transport", reason, welcomed },
      "[Hub] connection lost",
    );
    // The first reconnect after a live connection is immediate; later ones back off.
    this.retry(reason, welcomed ? 0 : undefined);
  }

  /** Error frames end the link on the center: reconnect with a fresh ticket. */
  private serverError(code: string): void {
    this.recoveryStartedAt ??= Date.now();
    this.logger.warn(
      { link: this.link?.id, generation: this.generation, source: "center", code },
      "[Hub] center rejected the link",
    );
    this.generation += 1;
    this.closeSocket();
    this.resetLink(code);
    const resumeFailure = code === "resume_expired" || code === "invalid_resume";
    this.retry(code, resumeFailure ? 0 : undefined, true);
  }

  /** `rejected`: the center answered with an error frame; HTTP statuses count the same. */
  private retry(reason: unknown, delay?: number, rejected = false): void {
    this.clearTimer("retry");
    if (this.current === "stopped") return;
    if (this.paused) {
      this.setState(this.link ? "reconnecting" : "unavailable");
      return;
    }
    // Sessions opened on a link to another DP before it ever connected fail at once, and the
    // caller retries; frames queued for them are dropped with them.
    if (this.home && !this.link && this.sessions.size) this.resetLink("unreachable");
    const unavailable = status(reason) === 404;
    this.retryCount++;
    const answered = rejected || status(reason) !== undefined;
    const wait =
      delay ??
      (unavailable
        ? UNAVAILABLE_RETRY_MS
        : Math.min(
            this.link || !answered ? RECONNECT_MAX_MS : FRESH_RETRY_MAX_MS,
            RECONNECT_BASE_MS * 2 ** Math.min(this.failures++, 10),
          ) *
          (0.8 + Math.random() * 0.4));
    const reasonText = reason instanceof Error ? reason.message : String(reason);
    const repetition = this.repeatedRetry?.reason === reasonText ? ++this.repeatedRetry.count : 1;
    if (repetition === 1) this.repeatedRetry = { reason: reasonText, count: 1 };
    // Repeated outages are summarized at powers of two and with the final recovery record.
    if (delay === undefined && Number.isInteger(Math.log2(repetition)))
      this.logger.warn(
        {
          link: this.link?.id,
          generation: this.generation,
          reason: reasonText,
          repetitions: repetition,
          retryMs: Math.round(wait),
        },
        "[Hub] connection attempt failed",
      );
    this.setState(this.link ? "reconnecting" : delay === 0 ? "connecting" : "unavailable");
    this.retryTimer = setTimeout(() => void this.connect(), wait);
  }

  /** Forget the link: fail its sessions and restart sequence numbers. */
  private resetLink(reason: string, notify = true): void {
    const sessions = [...this.sessions.values()];
    this.sessions.clear();
    this.link = null;
    this.sent = this.recv = this.acked = this.unackedBytes = 0;
    this.unacked = [];
    this.pendingOpens.clear();
    this.inflating.clear();
    // Frames still inflating belonged to the sessions failed below; none is delivered.
    this.inbound = [];
    this.inboundEpoch += 1;
    this.hostMap = null;
    this.hostsVersion = 0;
    this.groupSnapshot = null;
    this.shareSnapshot = null;
    this.shareLink = null;
    this.clearTimer("share");
    this.useTicket = false;
    this.tokenFailures = 0;
    this.clearTimer("grace");
    const error = new Error(`Hub link reset (${reason}).`);
    this.calls.reset(reason);
    for (const session of sessions) session.fail(error);
    this.armIdle();
    if (notify) this.emit();
  }
}
