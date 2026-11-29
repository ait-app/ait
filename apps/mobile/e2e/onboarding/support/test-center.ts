/**
 * Test center: a local stand-in for the online service ("center") that the onboarding E2E needs
 * and that is not part of this repository. Everything else in that journey is real: the web
 * client bundle in console mode, and the `aitd` binary.
 *
 * It does four things on one origin, as the service gateway does (ADR-188):
 *
 * 1. Reverse-proxies every path it does not own to the console-mode Metro, so the client is
 *    same-origin with `/api` (`browser-account.web.ts` uses `${window.location.origin}/api`).
 * 2. Serves the service-owned pages the journey visits: `/login` and `/auth/device`
 *    (`pages.ts`). Their markup and their `/__test-center/*` backend are invented here; only
 *    their observable contract with the client comes from this repository.
 * 3. Implements the `/api/v1/*` HTTP endpoints the web client and the daemon call.
 * 4. Relays `ait-hub-v1` between the browser's access link and the daemon's serve link.
 *
 * Each behavior names the client or daemon code it was derived from. Deliberate simplifications
 * relative to a production center are listed in `apps/mobile/e2e/README.md`.
 */
import { randomBytes, randomUUID } from "node:crypto";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import net from "node:net";
import type { Duplex } from "node:stream";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { DEVICE_PAGE, LOGIN_PAGE } from "./pages";

/** `HUB_PATH` in packages/client/src/hub/frame.ts; `endpoint(&center, "v1/hub")` in crates/relay. */
const HUB_PATH = "/api/v1/hub";
/**
 * `HUB_CENTER_FEATURES` (packages/client/src/hub/frame.ts) is what the client requires in every
 * `hub_features`; the daemon requires `wire::FEATURES` (crates/relay/src/hub/wire.rs), a subset.
 * The optional `peer` and `redirect` are left out, so neither side announces them.
 */
const HUB_FEATURES = ["lease", "hosts", "state", "credit", "download", "bulk"];
/** `HUB_MAX_HEADER` and `HUB_MAX_PAYLOAD` / `MAX_HEADER` and `MAX_PAYLOAD` on the two peers. */
const MAX_HEADER = 4 * 1024;
const MAX_PAYLOAD = 1024 * 1024;
/** `IDLE_TIMEOUT` in crates/relay/src/hub/mod.rs: "The center pings every 20 seconds". */
const SERVE_PING_MS = 20_000;
/** `VERIFICATION_URI` in crates/host-link/src/lib.rs; `authorize()` accepts no other value. */
const VERIFICATION_URI = "https://aitapp.cn/auth/device";
/** `authorize()` in bins/daemon/src/device/http.rs accepts 5..=60 seconds only. */
const DEVICE_POLL_SECONDS = 5;
const USER_SESSION_SECONDS = 24 * 60 * 60;

interface User {
  id: string;
  email: string;
  password: string;
  displayName: string;
}

interface Machine {
  server_id: string;
  display_name: string;
  platform: string;
  app_version: string;
}

/** One Host of an account, created when its device authorization is approved. */
interface Host {
  hostId: string;
  nodeId: string;
  grantId: string;
  userId: string;
  machine: Machine;
  hostname: string | null;
  instanceId: string | null;
  offlineSince: string | null;
  link: Link | null;
  features: string[];
  refreshToken: string;
  /** Token responses by `request_id`, so a retried poll or refresh gets the same pair. */
  receipts: Map<string, object>;
}

interface DeviceRequest {
  deviceCode: string;
  userCode: string;
  machine: Machine;
  expiresAt: number;
  host: Host | null;
}

interface NodeSession {
  id: string;
  registrationId: string;
  kind: "access" | "serve";
  userId: string;
  nodeId: string;
  host: Host | null;
  instanceId: string | null;
}

interface Ticket {
  session: NodeSession;
}

/** One welcomed hub link. Sequence numbers are per link and direction. */
interface Link {
  id: string;
  kind: "access" | "serve";
  socket: WebSocket;
  session: NodeSession;
  sent: number;
  received: number;
  /** Version of the last `hosts` snapshot sent on an access link. */
  hostsVersion: number;
}

interface HubSession {
  access: Link;
  serve: Link;
}

export interface TestCenter {
  /** Browser origin of the client and the service pages. */
  origin: string;
  /** API base for `AIT_CENTER_URL`. */
  apiUrl: string;
  close(): Promise<void>;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message = code,
  ) {
    super(message);
  }
}

function hex(bytes: number): string {
  return randomBytes(bytes).toString("hex");
}

function base64url(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

/**
 * A JWT-shaped token. The web client reads `exp` and `sub` from the payload without verifying
 * the signature (`createAccount` in browser-account.web.ts, `accountSubject` in
 * packages/client/src/account-session.ts); the daemon only checks the character set
 * (`decode_tokens` in bins/daemon/src/device/http.rs).
 */
function issueToken(subject: string, lifetimeSeconds: number): string {
  const now = Math.floor(Date.now() / 1000);
  return [
    base64url({ alg: "none", typ: "JWT" }),
    base64url({ sub: subject, iat: now, exp: now + lifetimeSeconds, jti: hex(8) }),
    hex(16),
  ].join(".");
}

function encodeFrame(header: object, payload?: Uint8Array): Buffer {
  const json = Buffer.from(JSON.stringify(header));
  const frame = Buffer.alloc(2 + json.byteLength + (payload?.byteLength ?? 0));
  frame.writeUInt16BE(json.byteLength, 0);
  json.copy(frame, 2);
  if (payload) frame.set(payload, 2 + json.byteLength);
  return frame;
}

/** `header_len:u16 BE | JSON header | payload`, one Binary message each (both frame codecs). */
function decodeFrame(data: Buffer): { header: Record<string, unknown>; payload: Buffer } | null {
  if (data.byteLength < 2) return null;
  const length = data.readUInt16BE(0);
  if (length > MAX_HEADER || data.byteLength < 2 + length) return null;
  if (data.byteLength - 2 - length > MAX_PAYLOAD) return null;
  try {
    const header: unknown = JSON.parse(data.subarray(2, 2 + length).toString("utf8"));
    if (!header || typeof header !== "object" || Array.isArray(header)) return null;
    return { header: header as Record<string, unknown>, payload: data.subarray(2 + length) };
  } catch {
    return null;
  }
}

function toBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  return Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
}

function json(payload: object): Buffer {
  return Buffer.from(JSON.stringify(payload));
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  if (chunks.length === 0) return {};
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  } catch {
    throw new HttpError(400, "bad_request", "The request body is not JSON.");
  }
}

function text(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim())
    throw new HttpError(400, "bad_request", `${field} is required.`);
  return value.trim();
}

export async function startTestCenter(options: { metroPort: number }): Promise<TestCenter> {
  const users = new Map<string, User>();
  /** Signed-in web sessions: user access token -> user. */
  const userTokens = new Map<string, User>();
  const deviceRequests = new Map<string, DeviceRequest>();
  const hosts = new Map<string, Host>();
  /** Machine access tokens: token -> Host. */
  const machineTokens = new Map<string, Host>();
  const nodeSessions = new Map<string, NodeSession>();
  const tickets = new Map<string, Ticket>();
  const resumeTokens = new Set<string>();
  const accessLinks = new Set<Link>();
  const hubSessions = new Map<string, HubSession>();
  const sockets = new Set<Duplex>();
  let origin = "";

  // --- Accounts and bearer credentials --------------------------------------------------------

  function bearer(request: IncomingMessage): string | null {
    const match = /^Bearer (.+)$/.exec(request.headers.authorization ?? "");
    return match ? match[1] : null;
  }

  function requireUser(request: IncomingMessage): User {
    const user = userTokens.get(bearer(request) ?? "");
    if (!user) throw new HttpError(401, "unauthorized", "Sign in again.");
    return user;
  }

  // --- Hosts frame ----------------------------------------------------------------------------

  /** `HubHost` in packages/client/src/hub/frame.ts, validated by `hubHost()` in hub/link.ts. */
  function hostEntry(host: Host): object {
    return {
      host_id: host.hostId,
      node_id: host.nodeId,
      server_id: host.machine.server_id,
      instance_id: host.link ? host.instanceId : null,
      name: host.machine.display_name,
      hostname: host.hostname,
      platform: host.machine.platform,
      app_version: host.machine.app_version,
      state: host.link ? "online" : "offline",
      offline_since: host.link ? null : host.offlineSince,
      f: host.link ? host.features : [],
    };
  }

  /**
   * Always a full snapshot: `hostsReceived()` accepts one at any version, so the stand-in never
   * needs the delta form.
   */
  function sendHosts(link: Link): void {
    const list = [...hosts.values()].filter((host) => host.userId === link.session.userId);
    link.hostsVersion += 1;
    sendSequenced(
      link,
      { t: "hosts", ver: link.hostsVersion, full: true },
      json({ hosts: list.map(hostEntry) }),
    );
  }

  function publishHosts(userId: string): void {
    for (const link of accessLinks) if (link.session.userId === userId) sendHosts(link);
  }

  // --- Hub relay ------------------------------------------------------------------------------

  function send(link: Link, header: object, payload?: Uint8Array): void {
    if (link.socket.readyState === link.socket.OPEN) link.socket.send(encodeFrame(header, payload));
  }

  function sendSequenced(link: Link, header: object, payload?: Uint8Array): void {
    link.sent += 1;
    send(link, { ...header, seq: link.sent }, payload);
  }

  /** End `id` towards the side that did not close it. */
  function closeSession(id: string, from: Link, code: string): void {
    const session = hubSessions.get(id);
    if (!session || (session.access !== from && session.serve !== from)) return;
    hubSessions.delete(id);
    sendSequenced(session.access === from ? session.serve : session.access, {
      t: "close",
      s: id,
      code,
    });
  }

  function dropLink(link: Link): void {
    for (const [id, session] of hubSessions)
      if (session.access === link || session.serve === link) closeSession(id, link, "peer_gone");
    if (link.kind === "access") {
      accessLinks.delete(link);
      return;
    }
    const host = link.session.host;
    if (host?.link === link) {
      host.link = null;
      host.offlineSince = new Date().toISOString();
      publishHosts(host.userId);
    }
  }

  /**
   * Frames of an access link (`HubOutboundHeader` in packages/client/src/hub/frame.ts). Session
   * frames are forwarded to the target Host's serve link in the shape `Inbound` in
   * crates/relay/src/hub/wire.rs expects; `w` and `credit` pass through, so flow control stays
   * end to end between the two real peers.
   */
  function accessFrame(link: Link, header: Record<string, unknown>, payload: Buffer): void {
    const id = typeof header.s === "string" ? header.s : "";
    switch (header.t) {
      case "ping":
        send(link, { t: "pong", n: header.n });
        return;
      case "credit": {
        const session = hubSessions.get(id);
        if (session?.access === link) send(session.serve, { t: "credit", s: id, c: header.c });
        return;
      }
      case "open": {
        const node = (header.to as { node?: unknown } | undefined)?.node;
        const host = [...hosts.values()].find(
          (candidate) => candidate.nodeId === node && candidate.userId === link.session.userId,
        );
        // Guest sessions (`share`) need the sharing service, which the stand-in does not have.
        if (!id || !host?.link || header.share !== undefined) {
          sendSequenced(link, {
            t: "close",
            s: id,
            code: host?.link ? "unsupported" : "peer_gone",
          });
          return;
        }
        hubSessions.set(id, { access: link, serve: host.link });
        sendSequenced(
          host.link,
          {
            t: "open",
            s: id,
            ...(header.k === undefined ? {} : { k: header.k }),
            ...(header.w === undefined ? {} : { w: header.w }),
          },
          payload,
        );
        return;
      }
      case "msg": {
        const session = hubSessions.get(id);
        if (session?.access === link)
          sendSequenced(session.serve, { t: "msg", s: id, pt: header.pt }, payload);
        return;
      }
      case "close":
        closeSession(id, link, typeof header.code === "string" ? header.code : "closed");
        return;
      case "call":
        // `HubCalls.reply()` in packages/client/src/hub/calls.ts: `{result}` or `{error}`.
        if (header.method === "share.subscribe") {
          // An account without groups or incoming shares; `groups()`/`shares()` in hub/link.ts.
          sendSequenced(link, { t: "reply", id: header.id }, json({ result: {} }));
          sendSequenced(link, { t: "groups" }, json({ groups: [] }));
          sendSequenced(link, { t: "share_presence" }, json({ shares: [] }));
          return;
        }
        sendSequenced(
          link,
          { t: "reply", id: header.id },
          json({ error: { code: "unsupported", message: "The test center has no such method." } }),
        );
        return;
      default:
        // `ack` needs no action (nothing is retained for replay); `state` is presence only.
        return;
    }
  }

  /** Frames of a serve link (`Outbound` in crates/relay/src/hub/wire.rs). */
  function serveFrame(link: Link, header: Record<string, unknown>, payload: Buffer): void {
    const id = typeof header.s === "string" ? header.s : "";
    const session = hubSessions.get(id);
    switch (header.t) {
      case "accept":
        if (session?.serve === link)
          sendSequenced(
            session.access,
            { t: "accept", s: id, ...(header.w === undefined ? {} : { w: header.w }) },
            payload,
          );
        return;
      case "msg":
        if (session?.serve === link)
          sendSequenced(session.access, { t: "msg", s: id, pt: header.pt }, payload);
        return;
      case "credit":
        if (session?.serve === link) send(session.access, { t: "credit", s: id, c: header.c });
        return;
      case "close":
        closeSession(id, link, typeof header.code === "string" ? header.code : "closed");
        return;
      case "open":
        // Peer sessions between sibling Hosts need `peer`, which is not enabled.
        sendSequenced(link, { t: "close", s: id, code: "unsupported" });
        return;
      case "call":
        // `Calls::reply()` in crates/relay/src/hub/calls.rs: `{result}` or `{error:{code}}`.
        sendSequenced(
          link,
          { t: "reply", id: header.id },
          json({ error: { code: "unsupported" } }),
        );
        return;
      default:
        return;
    }
  }

  function welcome(socket: WebSocket, session: NodeSession, features: string[]): Link {
    const link: Link = {
      id: randomUUID(),
      kind: session.kind,
      socket,
      session,
      sent: 0,
      received: 0,
      hostsVersion: 0,
    };
    const resumeToken = hex(32);
    resumeTokens.add(resumeToken);
    // `HubWelcome` in packages/client/src/hub/frame.ts and `Inbound::Welcome` in
    // crates/relay/src/hub/wire.rs. A zero grace period tells both peers that this link cannot
    // be resumed, so each starts a new link with a fresh ticket after a lost connection.
    send(link, {
      t: "welcome",
      v: 1,
      link: link.id,
      resumed: false,
      recv: 0,
      resume_token: resumeToken,
      node_id: session.nodeId,
      grace_seconds: 0,
      ping_seconds: 20,
      max_payload: MAX_PAYLOAD,
      center_methods: session.kind === "access" ? ["share.subscribe"] : [],
      f: features,
      win: MAX_PAYLOAD,
    });
    return link;
  }

  /** `session` is null for a resume token, which no link of this center accepts. */
  function attach(socket: WebSocket, session: NodeSession | null): void {
    let link: Link | null = null;
    let ping: ReturnType<typeof setInterval> | null = null;
    socket.on("message", (data: RawData, binary: boolean) => {
      const frame = binary ? decodeFrame(toBuffer(data)) : null;
      if (!frame) {
        socket.close(1002);
        return;
      }
      const { header, payload } = frame;
      if (!link) {
        if (header.t !== "hello" || header.v !== 1) {
          socket.close(1002);
          return;
        }
        if (!session || header.resume) {
          // Both peers start a new link on this code: `serverError()` in hub/link.ts, and
          // `Failure::Rejected` in crates/relay/src/hub/mod.rs.
          socket.send(encodeFrame({ t: "error", code: "resume_expired" }));
          socket.close();
          return;
        }
        const offered = Array.isArray(header.f) ? header.f : [];
        const features = HUB_FEATURES.filter((feature) => offered.includes(feature));
        link = welcome(socket, session, features);
        if (link.kind === "access") {
          accessLinks.add(link);
          sendHosts(link);
          return;
        }
        const host = session.host;
        if (!host) return;
        if (host.link) {
          // Another process took the node's serve link; `REPLACED_BACKOFF` in hub/mod.rs.
          send(host.link, { t: "error", code: "replaced" });
          host.link.socket.close();
          dropLink(host.link);
        }
        host.link = link;
        host.instanceId = session.instanceId;
        host.features = features;
        host.offlineSince = null;
        ping = setInterval(() => socket.ping(), SERVE_PING_MS);
        publishHosts(host.userId);
        return;
      }
      if (typeof header.seq === "number") {
        // A replayed duplicate; the first copy was already handled.
        if (header.seq <= link.received) return;
        link.received = header.seq;
        send(link, { t: "ack", a: link.received });
      }
      if (link.kind === "access") accessFrame(link, header, payload);
      else serveFrame(link, header, payload);
    });
    socket.on("close", () => {
      if (ping) clearInterval(ping);
      if (link) dropLink(link);
    });
    socket.on("error", () => socket.terminate());
  }

  const hub = new WebSocketServer({ noServer: true, maxPayload: 2 + MAX_HEADER + MAX_PAYLOAD });

  /**
   * Browsers send the one-use credential as the `ait.ticket.<credential>` subprotocol
   * (`authentication: "subprotocol"` in browser-account.web.ts) and must come from this origin
   * (ADR-132); the daemon sends `Authorization: Bearer` (`Dialer::dial` in
   * crates/relay/src/transport.rs).
   */
  function upgradeHub(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const refuse = (status: number, reason: string) => {
      socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\n\r\n`);
    };
    const offered = String(request.headers["sec-websocket-protocol"] ?? "")
      .split(",")
      .map((value) => value.trim())
      .find((value) => value.startsWith("ait.ticket."));
    if (offered && request.headers.origin !== origin) {
      refuse(403, "Forbidden");
      return;
    }
    const credential = offered ? offered.slice("ait.ticket.".length) : bearer(request);
    const ticket = credential ? tickets.get(credential) : undefined;
    const resume = Boolean(credential && resumeTokens.has(credential));
    if (!credential || (!ticket && !resume)) {
      refuse(401, "Unauthorized");
      return;
    }
    tickets.delete(credential);
    if (ticket && nodeSessions.get(ticket.session.id) !== ticket.session) {
      refuse(401, "Unauthorized");
      return;
    }
    // A resume attempt is upgraded only to be answered with `error{resume_expired}`.
    hub.handleUpgrade(request, socket, head, (websocket) =>
      attach(websocket, ticket?.session ?? null),
    );
  }

  // --- HTTP API -------------------------------------------------------------------------------

  function issueTicket(session: NodeSession): string {
    const ticket = hex(32);
    tickets.set(ticket, { session });
    return ticket;
  }

  /**
   * `decode_tokens()` in bins/daemon/src/device/http.rs: a Bearer access token valid for at most
   * 16 minutes, an `ait_refresh_` + 64 hex refresh token, and the four binding IDs.
   */
  function machineTokenPair(host: Host, requestId: string): object {
    const existing = host.receipts.get(requestId);
    if (existing) return existing;
    const accessToken = issueToken(host.grantId, 15 * 60);
    machineTokens.set(accessToken, host);
    host.refreshToken = `ait_refresh_${hex(32)}`;
    const response = {
      token_type: "Bearer",
      access_token: accessToken,
      expires_in: 15 * 60,
      access_expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
      refresh_token: host.refreshToken,
      refresh_expires_at: new Date(Date.now() + 30 * 24 * 60 * 60_000).toISOString(),
      node_id: host.nodeId,
      host_id: host.hostId,
      server_id: host.machine.server_id,
      grant_id: host.grantId,
    };
    host.receipts.set(requestId, response);
    return response;
  }

  function findSession(request: IncomingMessage, id: string): NodeSession {
    const token = bearer(request) ?? "";
    const session = nodeSessions.get(id);
    const user = userTokens.get(token);
    const host = machineTokens.get(token);
    if (!user && !host) throw new HttpError(401, "unauthorized");
    // Both peers register again on this code: `nodeRejected()` in account-session.ts and
    // `Error::SessionExpired` in bins/daemon/src/device/http.rs.
    if (!session || (user ? session.userId !== user.id || session.host : session.host !== host))
      throw new HttpError(404, "node_session_expired");
    return session;
  }

  function endSession(session: NodeSession): void {
    nodeSessions.delete(session.id);
    for (const link of accessLinks) if (link.session === session) link.socket.close();
    if (session.host?.link?.session === session) session.host.link.socket.close();
  }

  async function api(request: IncomingMessage, path: string): Promise<[number, object | null]> {
    const method = request.method ?? "GET";
    const route = `${method} ${path}`;
    const body = method === "GET" ? {} : await readBody(request);

    // --- Web account session (browser-account.web.ts) ---
    if (route === "GET /v1/me") {
      const user = requireUser(request);
      // `LoginUser` in account-session.ts; `expires_at: null` is an account without an expiry.
      return [200, { email: user.email, display_name: user.displayName, expires_at: null }];
    }
    if (route === "POST /v1/auth/logout") {
      userTokens.delete(bearer(request) ?? "");
      return [204, null];
    }

    // --- Device authorization (bins/daemon/src/device/http.rs, crates/host-link) ---
    if (route === "POST /v1/auth/device/authorize") {
      const machine = body.machine as Machine | undefined;
      if (body.client_id !== "ait-daemon" || !machine?.server_id || !machine.display_name)
        throw new HttpError(400, "bad_request");
      const code = hex(6).toUpperCase();
      const pending: DeviceRequest = {
        deviceCode: hex(32),
        userCode: `${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8)}`,
        machine,
        expiresAt: Date.now() + 600_000,
        host: null,
      };
      deviceRequests.set(pending.deviceCode, pending);
      return [
        200,
        {
          device_code: pending.deviceCode,
          user_code: pending.userCode,
          verification_uri: VERIFICATION_URI,
          expires_in: 600,
          interval: DEVICE_POLL_SECONDS,
        },
      ];
    }
    if (route === "POST /v1/auth/device/approve") {
      // `authorizeHost()` in account-session.ts approves with the signed-in account.
      const user = requireUser(request);
      const pending = findDeviceRequest(text(body.user_code, "user_code"));
      if (pending.host) return [200, { host_id: pending.host.hostId }];
      // A new Host per approval: machines are never merged by name (headless-daemon.md).
      const host: Host = {
        hostId: randomUUID(),
        nodeId: randomUUID(),
        grantId: randomUUID(),
        userId: user.id,
        machine: pending.machine,
        hostname: null,
        instanceId: null,
        offlineSince: null,
        link: null,
        features: [],
        refreshToken: "",
        receipts: new Map(),
      };
      hosts.set(host.hostId, host);
      pending.host = host;
      publishHosts(user.id);
      return [200, { host_id: host.hostId }];
    }
    if (route === "POST /v1/auth/device/token") {
      const pending = deviceRequests.get(text(body.device_code, "device_code"));
      if (!pending) throw new HttpError(400, "access_denied");
      if (!pending.host) {
        if (pending.expiresAt <= Date.now()) throw new HttpError(400, "expired_token");
        throw new HttpError(400, "authorization_pending");
      }
      return [200, machineTokenPair(pending.host, text(body.request_id, "request_id"))];
    }
    if (route === "POST /v1/auth/device/refresh") {
      const requestId = text(body.request_id, "request_id");
      const refreshToken = text(body.refresh_token, "refresh_token");
      for (const host of hosts.values()) {
        const receipt = host.receipts.get(requestId);
        if (receipt) return [200, receipt];
        if (host.refreshToken === refreshToken) return [200, machineTokenPair(host, requestId)];
      }
      throw new HttpError(401, "refresh_reuse");
    }
    if (route === "POST /v1/auth/device/revoke") {
      for (const host of hosts.values()) {
        if (host.refreshToken !== body.refresh_token) continue;
        host.refreshToken = "";
        for (const [token, owner] of machineTokens) if (owner === host) machineTokens.delete(token);
        for (const session of nodeSessions.values()) if (session.host === host) endSession(session);
      }
      return [200, {}];
    }

    // --- Node sessions and hub tickets (account-session.ts, bins/daemon/src/device/http.rs) ---
    if (route === "POST /v1/nodes/register") {
      const token = bearer(request) ?? "";
      const user = userTokens.get(token);
      const host = machineTokens.get(token);
      if (!user && !host) throw new HttpError(401, "unauthorized", "Sign in again.");
      const registrationId = text(body.registration_id, "registration_id");
      let session = [...nodeSessions.values()].find(
        (candidate) => candidate.registrationId === registrationId,
      );
      if (!session) {
        const runtime = body.runtime as { instance_id?: string } | null | undefined;
        if (host && typeof body.hostname === "string") host.hostname = body.hostname;
        session = {
          id: randomUUID(),
          registrationId,
          kind: host ? "serve" : "access",
          userId: host ? host.userId : user!.id,
          // A browser is a pure access node: it has no Host (`runtime: null` in `tick()`).
          nodeId: host ? host.nodeId : randomUUID(),
          host: host ?? null,
          instanceId: runtime?.instance_id ?? null,
        };
        nodeSessions.set(session.id, session);
      }
      // `RegistrationHub` in account-session.ts / `registration_ticket()` in device/http.rs: the
      // registration also carries the link's first ticket.
      const hubFields = {
        hub_features: HUB_FEATURES,
        hub_ticket: issueTicket(session),
        hub_path: "/v1/hub",
        hub_expires_in_seconds: 30,
        hub_ep: session.kind,
      };
      if (!host)
        return [
          200,
          {
            node_id: session.nodeId,
            node_session_id: session.id,
            host_id: null,
            control_required: false,
            ...hubFields,
          },
        ];
      return [
        200,
        {
          node_id: host.nodeId,
          host_id: host.hostId,
          server_id: host.machine.server_id,
          node_session_id: session.id,
          // `register()` in device/http.rs accepts a 10..=120 s lease with a shorter renewal.
          lease_duration_seconds: 60,
          renew_after_seconds: 20,
          ...hubFields,
        },
      ];
    }
    const sessionRoute = /^\/v1\/node-sessions\/([0-9a-f-]{36})(\/renew|\/hub-tickets)?$/.exec(
      path,
    );
    if (sessionRoute) {
      const session = findSession(request, sessionRoute[1]);
      if (method === "DELETE" && !sessionRoute[2]) {
        endSession(session);
        return [204, null];
      }
      if (method === "POST" && sessionRoute[2] === "/renew") {
        // `renew()` in device/http.rs accepts a deadline at most 120 s ahead.
        return [200, { lease_until: new Date(Date.now() + 60_000).toISOString() }];
      }
      if (method === "POST" && sessionRoute[2] === "/hub-tickets") {
        if (body.ep !== session.kind) throw new HttpError(403, "forbidden");
        // No bulk lane: downloads then run on the main link, as both peers allow.
        if (body.lane === "bulk") throw new HttpError(503, "bulk_unavailable");
        // `hubTicket()` in account-session.ts / `serve_ticket()` in device/http.rs.
        return [
          200,
          {
            hub_ticket: issueTicket(session),
            hub_path: "/v1/hub",
            protocol: "ait-hub-v1",
            hub_features: HUB_FEATURES,
          },
        ];
      }
    }
    throw new HttpError(404, "not_found", `The test center does not implement ${route}.`);
  }

  function findDeviceRequest(userCode: string): DeviceRequest {
    const pending = [...deviceRequests.values()].find(
      (candidate) => candidate.userCode === userCode.toUpperCase(),
    );
    if (!pending || pending.expiresAt <= Date.now())
      throw new HttpError(404, "unknown_code", "This code is not valid. Check it and try again.");
    return pending;
  }

  /** Backend of the stand-in pages only; nothing in this repository calls these paths. */
  async function pageBackend(
    request: IncomingMessage,
    path: string,
  ): Promise<[number, object | null]> {
    const body = request.method === "POST" ? await readBody(request) : {};
    if (request.method === "POST" && path === "/signup") {
      const email = text(body.email, "Email").toLowerCase();
      if (users.has(email))
        throw new HttpError(409, "account_exists", "An account with this email already exists.");
      users.set(email, {
        id: randomUUID(),
        email,
        password: text(body.password, "Password"),
        displayName: text(body.display_name, "Name"),
      });
      return [201, { email }];
    }
    if (request.method === "POST" && path === "/signin") {
      const user = users.get(text(body.email, "Email").toLowerCase());
      if (!user || user.password !== body.password)
        throw new HttpError(401, "invalid_credentials", "Wrong email or password.");
      const token = issueToken(user.id, USER_SESSION_SECONDS);
      userTokens.set(token, user);
      return [200, { access_token: token }];
    }
    if (request.method === "POST" && path === "/device") {
      requireUser(request);
      const pending = findDeviceRequest(text(body.user_code, "Code"));
      return [200, { name: pending.machine.display_name, platform: pending.machine.platform }];
    }
    throw new HttpError(404, "not_found");
  }

  // --- Metro reverse proxy --------------------------------------------------------------------

  function proxyToMetro(request: IncomingMessage, response: ServerResponse): void {
    const upstream = http.request(
      {
        host: "127.0.0.1",
        port: options.metroPort,
        method: request.method,
        path: request.url,
        headers: { ...request.headers, host: `localhost:${options.metroPort}` },
      },
      (metro) => {
        response.writeHead(metro.statusCode ?? 502, metro.headers);
        metro.pipe(response);
      },
    );
    upstream.on("error", () => {
      if (!response.headersSent) response.writeHead(502);
      response.end();
    });
    request.pipe(upstream);
  }

  /** Metro's own WebSockets (hot reloading) pass through untouched. */
  function proxyUpgradeToMetro(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const upstream = net.connect(options.metroPort, "127.0.0.1", () => {
      const headers = { ...request.headers, host: `localhost:${options.metroPort}` };
      const lines = Object.entries(headers).flatMap(([name, value]) =>
        (Array.isArray(value) ? value : [value ?? ""]).map((item) => `${name}: ${item}`),
      );
      upstream.write(`${request.method} ${request.url} HTTP/1.1\r\n${lines.join("\r\n")}\r\n\r\n`);
      upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    sockets.add(upstream);
    upstream.on("close", () => sockets.delete(upstream));
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
  }

  // --- Server ---------------------------------------------------------------------------------

  function reply(response: ServerResponse, status: number, body: object | null): void {
    if (body === null) {
      response.writeHead(status).end();
      return;
    }
    response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    response.end(JSON.stringify(body));
  }

  function page(response: ServerResponse, html: string): void {
    response.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    });
    response.end(html);
  }

  const server = http.createServer((request, response) => {
    const { pathname } = new URL(request.url ?? "/", origin);
    // The gateway owns these paths (ADR-188); everything else belongs to the client.
    if (pathname === "/login") return page(response, LOGIN_PAGE);
    if (pathname === "/auth/device") return page(response, DEVICE_PAGE);
    const handler = pathname.startsWith("/api/")
      ? api(request, pathname.slice("/api".length))
      : pathname.startsWith("/__test-center/")
        ? pageBackend(request, pathname.slice("/__test-center".length))
        : null;
    if (!handler) return proxyToMetro(request, response);
    handler.then(
      ([status, body]) => reply(response, status, body),
      (error: unknown) => {
        // `HttpCenter::request()` and `AccountSessionManager.http()` both read `error.code`.
        const failure =
          error instanceof HttpError ? error : new HttpError(500, "internal_error", String(error));
        reply(response, failure.status, {
          error: { code: failure.code, message: failure.message },
        });
      },
    );
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  server.on("upgrade", (request, socket, head) => {
    const { pathname } = new URL(request.url ?? "/", origin);
    if (pathname === HUB_PATH) upgradeHub(request, socket, head);
    else if (pathname.startsWith("/api/")) socket.destroy();
    else proxyUpgradeToMetro(request, socket, head);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test center did not bind a port");
  // Loopback HTTP is what both peers accept without TLS: `normalizeCenter()` in
  // account-session.ts and `center_url()` in crates/relay/src/lib.rs.
  origin = `http://127.0.0.1:${address.port}`;

  return {
    origin,
    apiUrl: `${origin}/api`,
    close: async () => {
      for (const client of hub.clients) client.terminate();
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
