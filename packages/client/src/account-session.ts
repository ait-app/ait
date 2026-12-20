import { DeviceAuthorizationSchema, type DeviceAuthorization } from "@ait/protocol/publication";
import {
  HUB_CENTER_FEATURES,
  HUB_PATH,
  HUB_PROTOCOL,
  type HubHost,
  type HubLane,
} from "./hub/frame.js";
import type { HubLink, HubTicket } from "./hub/link.js";
import type { HubSession } from "./hub/session.js";
import {
  accountLoginError,
  parseAccountCallback,
  type AccountBrowserLogin,
} from "./account-browser-login.js";

/** API base includes the management gateway prefix; all relay URLs derive from it. */
export const DEFAULT_ACCOUNT_CENTER = "https://aitapp.cn/api";
export const GLOBAL_ACCOUNT_CENTER = "https://hub.ait-app.com/api";
export type AccountRegion = "cn" | "global";
export type AccountEntry = { mode: "auto" | AccountRegion } | { mode: "custom"; center: string };
export interface SavedAccountEntry {
  choice: AccountEntry;
  lastRegion?: AccountRegion;
}

const ACCOUNT_CENTERS: Record<AccountRegion, string> = {
  cn: DEFAULT_ACCOUNT_CENTER,
  global: GLOBAL_ACCOUNT_CENTER,
};

/** One Host of the account, built from the Hub link's `hosts` frames. */
export interface AccountHost {
  host_id: string;
  node_id: string | null;
  server_id: string | null;
  instance_id: string | null;
  name: string;
  hostname?: string | null;
  platform: string | null;
  app_version?: string | null;
  relay_modes: string[];
  online: boolean;
  status: string;
  last_seen_at?: string | null;
  offline_since?: string | null;
  /** Current access-link presence; independent of the legacy Relay route. */
  hub_online?: boolean;
}

interface LoginResponse {
  access_token: string;
  expires_in: number;
  user: LoginUser;
}

interface LoginUser {
  id?: string;
  display_name?: string | null;
  email?: string | null;
  phone_number?: string | null;
  expires_at?: string | null;
}

/** Account details safe to display outside the platform credential owner. */
export interface AccountInfo {
  loginName: string;
  expiresAt: string | null;
}

interface NodeSession {
  node_id: string;
  node_session_id: string;
  host_id: string | null;
  control_required: boolean;
}

/** Hub fields of a registration. */
interface RegistrationHub {
  hub_features?: unknown;
  hub_ticket?: unknown;
  hub_path?: unknown;
  hub_expires_in_seconds?: unknown;
  hub_ep?: unknown;
}

export interface SavedAccount {
  centerUserId?: string;
  center: string;
  token: string;
  expiresAt: number;
  name: string;
  nodeSessionId?: string;
  accountExpiresAt?: string | null;
}

export interface AccountSnapshot {
  /** One notification per successful device replacement, shared across app surfaces. */
  deviceReplaced?: boolean;
  status: "logged_out" | "connecting" | "online" | "error";
  center: string;
  name: string;
  hostOnline: boolean;
  hosts: AccountHost[];
  stale: boolean;
  /** Hosts the Hub link currently reports online; empty while the list is stale. */
  confirmedHostIds?: string[];
  error: string | null;
  selected: AccountHost | null;
  /** Compatibility snapshot field; daemon publication is now independent of the account client. */
  synchronizedHosts?: string[];
  accountExpiresAt?: string | null;
  loginPending?: boolean;
  entry?: AccountEntry;
  /** Stable subject of the signed-in account; scopes hosts persisted from this account. */
  accountId?: string;
  /** The center's user ID on share receipts can differ from the login subject. */
  centerUserId?: string;
}

export interface AccountDevice {
  id: string;
  display_name: string;
  platform: string;
  fingerprint?: string;
  host_id: string | null;
  current: boolean;
}

export interface DeviceSigner {
  kind: "web" | "desktop" | "mobile";
  sign(message: Uint8Array): Promise<{ publicKey: Uint8Array; signature: Uint8Array }>;
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export interface AccountDependencies {
  deviceSigner?: DeviceSigner;
  /** Persist a fresh installation and return its independent signing key. */
  replaceDevice?(id: string): Promise<DeviceSigner>;
  installationId: string;
  deviceName: string;
  platform: string;
  randomUUID(): string;
  appVersion: string;
  save(account: SavedAccount | null): Promise<void>;
  savedEntry?: SavedAccountEntry;
  saveEntry?(entry: SavedAccountEntry): Promise<void>;
  notify(snapshot: AccountSnapshot): void;
  closeTransports(): void;
  fetch?: typeof fetch;
  browserLogin?: AccountBrowserLogin;
  /** Opens a service page in the browser; services may require it to confirm account deletion. */
  openUrl?(url: string): Promise<unknown>;
}

export interface AccountRuntime {
  serverId: string;
  instanceId: string;
  name: string;
  platform: string;
}

export class AccountError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly serverTime?: number,
  ) {
    super(message);
  }
}

export function normalizeCenter(value: string): string {
  const url = new URL(value.trim() || DEFAULT_ACCOUNT_CENTER);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("The service URL must use HTTPS. HTTP is allowed only for local development.");
  }
  const center = url.toString().replace(/\/+$/, "");
  // Migrate former official endpoints, including saved accounts and relay hosts.
  return center === "https://dash.ait-app.com:8443/api" || center === "https://aitapp.cn:8443/api"
    ? DEFAULT_ACCOUNT_CENTER
    : center;
}

export function officialAccountRegion(center: string): AccountRegion | null {
  if (center === DEFAULT_ACCOUNT_CENTER) return "cn";
  if (center === GLOBAL_ACCOUNT_CENTER) return "global";
  return null;
}

/** Both official entries share accounts and Host IDs. Self-hosted services use their own URL. */
export function accountServiceCenter(center: string): string {
  const normalized = normalizeCenter(center);
  return officialAccountRegion(normalized) ? DEFAULT_ACCOUNT_CENTER : normalized;
}

export function sameAccountService(left: string | null | undefined, right: string): boolean {
  return !!left && accountServiceCenter(left) === accountServiceCenter(right);
}

function parseAccountEntry(value: unknown): AccountEntry {
  if (value && typeof value === "object" && "mode" in value) {
    if (value.mode === "auto" || value.mode === "cn" || value.mode === "global")
      return { mode: value.mode };
    if (
      value.mode === "custom" &&
      "center" in value &&
      typeof value.center === "string" &&
      value.center.trim()
    ) {
      const center = normalizeCenter(value.center);
      const region = officialAccountRegion(center);
      return region ? { mode: region } : { mode: "custom", center };
    }
  }
  throw new Error("Invalid account service entry.");
}

export function readSavedAccountEntry(value: unknown): SavedAccountEntry | undefined {
  if (!value || typeof value !== "object" || !("choice" in value)) return undefined;
  try {
    const choice = parseAccountEntry(value.choice);
    const region = "lastRegion" in value ? value.lastRegion : undefined;
    return region === "cn" || region === "global" ? { choice, lastRegion: region } : { choice };
  } catch {
    return undefined;
  }
}

/** A hub ticket requested during startup may wait this long for this device's registration. */
const NODE_READY_WAIT_MS = 10_000;
/** Use a registration's hub ticket only while comfortably inside its lifetime. */
const TICKET_MARGIN_MS = 5000;
/** A bulk link without download sessions for this long is closed. */
const BULK_IDLE_MS = 60_000;
/** A download waits this long for a new bulk link before opening on the main link. */
const BULK_CONNECT_WAIT_MS = 5000;
/** After a bulk link fails to connect, downloads use the main link for this long. */
const BULK_RETRY_MS = 60_000;

/**
 * Require every feature of `HUB_CENTER_FEATURES` in an HTTP response's `hub_features`. This client
 * works only with centers that advertise them; the center stays compatible with older clients.
 */
function requireHubFeatures(value: unknown): string[] {
  const advertised = Array.isArray(value)
    ? value.filter((feature): feature is string => typeof feature === "string")
    : [];
  const missing = HUB_CENTER_FEATURES.filter((feature) => !advertised.includes(feature));
  if (missing.length)
    throw new Error(
      `The account service is too old for this app (missing Hub features: ${missing.join(", ")}). Update the service.`,
    );
  return advertised;
}

/** Map a `hosts` frame entry onto the Host shape the apps consume. */
function accountHost(host: HubHost): AccountHost {
  const online = host.state !== "offline";
  return {
    host_id: host.host_id,
    node_id: host.node_id,
    server_id: host.server_id,
    instance_id: online ? host.instance_id : null,
    name: host.name,
    hostname: host.hostname,
    platform: host.platform,
    app_version: host.app_version,
    relay_modes: [],
    online,
    status: "active",
    last_seen_at: null,
    offline_since: online ? null : host.offline_since,
    hub_online: online,
  };
}

function hubTicket(grant: { hub_ticket?: unknown; hub_path?: unknown; protocol?: unknown }) {
  if (
    grant.protocol !== HUB_PROTOCOL ||
    grant.hub_path !== HUB_PATH ||
    typeof grant.hub_ticket !== "string" ||
    !/^[0-9a-f]{64}$/i.test(grant.hub_ticket)
  )
    throw new Error("The service returned an invalid hub ticket.");
  return grant.hub_ticket;
}

/** Unverified hints for scheduling and identity continuity. The center checks every bearer. */
function loginClaims(
  token: string,
): { sub?: unknown; oidc_session?: unknown; exp?: unknown } | undefined {
  try {
    const payload = token.split(".")[1];
    if (!payload) return undefined;
    const padded = payload.replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(padded.padEnd(Math.ceil(padded.length / 4) * 4, "=")));
  } catch {
    return undefined;
  }
}

export function accountSubject(token: string): string | undefined {
  const sub = loginClaims(token)?.sub;
  return typeof sub === "string" && sub ? sub : undefined;
}

export function oidcLogin(token: string) {
  const { sub, oidc_session, exp } = loginClaims(token) ?? {};
  if (
    typeof sub !== "string" ||
    !sub ||
    typeof oidc_session !== "string" ||
    !oidc_session ||
    typeof exp !== "number" ||
    !Number.isSafeInteger(exp * 1000) ||
    exp <= 0
  )
    return;
  return { subject: sub, session: oidc_session, expiresAt: exp * 1000 };
}

// Match the console's renewal window. The center coalesces exchanges for one minute.
const LOGIN_RENEW_WINDOW = 7 * 24 * 60 * 60_000;
const LOGIN_RENEW_COOLDOWN = 60_000;

function nextLoginCheck(remaining: number, fresh: boolean): number {
  // A delayed approval or a restore during cooldown can leave < 60s on the bearer.
  // A reissue with no extension needs another chance before that deadline.
  const delay =
    fresh && remaining > LOGIN_RENEW_COOLDOWN + 5_000
      ? LOGIN_RENEW_COOLDOWN
      : Math.max(5_000, remaining / 2);
  return Date.now() + delay;
}

function retryDelay(failures: number): number {
  return Math.min(30_000, 1000 * 2 ** Math.min(failures, 5)) * (0.8 + Math.random() * 0.4);
}

/** Platform-owned account authority; runtime connectors receive short-lived tickets only. */
export class AccountSessionManager {
  private browserLogin: AbortController | null = null;
  private account: SavedAccount | null = null;
  private suspended = false;
  private node: NodeSession | null = null;
  private registrationId: string;
  private device: Pick<AccountDependencies, "installationId" | "deviceSigner">;
  private replacement: "none" | "pending" | "replaced" = "none";
  private proofClockOffset = 0;
  private generation = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;
  private tickRequested = false;
  private requests = new Set<AbortController>();
  private nodeWaiters = new Set<() => void>();
  private nextRenew = 0;
  private nextLoginRenew = 0;
  private loginFailures = 0;
  private retrySaveAt = Number.POSITIVE_INFINITY;
  private renewNodeAuth = false;
  private nextRegistration = 0;
  private registrationFailures = 0;
  private leaseRecoveryAttempted = false;
  private closing = false;
  private hub: HubLink | null = null;
  private unsubscribeHub: (() => void) | null = null;
  /** Download-only link (`lane: "bulk"`), created by the first download. */
  private bulk: HubLink | null = null;
  private unsubscribeBulk: (() => void) | null = null;
  private bulkRetryAt = 0;
  /** One-use access ticket issued with the registration, for the link's first connection. */
  private registeredTicket: {
    ticket: string;
    expiresAt: number;
    node: NodeSession;
    features: readonly string[];
  } | null = null;
  private state: AccountSnapshot = {
    status: "logged_out",
    center: DEFAULT_ACCOUNT_CENTER,
    name: "",
    hostOnline: false,
    hosts: [],
    stale: true,
    error: null,
    selected: null,
  };

  private entry: SavedAccountEntry;
  private entryRecommendation: { expires: number; result: Promise<AccountRegion | null> } | null =
    null;

  constructor(private readonly deps: AccountDependencies) {
    this.entry = deps.savedEntry ?? { choice: { mode: "auto" } };
    this.device = deps;
    this.registrationId = deps.randomUUID();
  }

  /** The account's Host list and this device's node lease come from the Hub link. */
  attachHub(hub: HubLink): void {
    this.unsubscribeHub?.();
    this.closeBulk();
    this.hub = hub;
    this.unsubscribeHub = hub.subscribe(() => {
      // The bulk link lives only as long as the main link.
      if (hub.state === "stopped") this.closeBulk();
      // A welcomed link holds the lease: the node session is evidently valid again.
      if (this.leaseByHub()) this.leaseRecoveryAttempted = false;
      this.update({});
    });
  }

  /**
   * The link to this account's center exists (online or within its grace period), so the center
   * renews this device's node lease (`lease`). Without one, e.g. while the link cannot connect,
   * HTTP renewal keeps the node session alive.
   */
  private leaseByHub(): boolean {
    return Boolean(this.account && this.hub?.centerUrl === this.account.center);
  }

  /** Host list built from `hosts` frames; stale until the link has a full snapshot. */
  snapshot(): AccountSnapshot {
    const hub = this.hub;
    const ready = Boolean(
      this.account && !this.suspended && hub?.ready && hub.centerUrl === this.state.center,
    );
    const node = this.node;
    const current = this.account && hub?.centerUrl === this.account.center;
    const hosts = (current ? (hub.hosts ?? []) : [])
      .filter((host) => host.host_id !== node?.host_id && host.node_id !== node?.node_id)
      .map(accountHost)
      .sort((left, right) => left.host_id.localeCompare(right.host_id));
    const selected = hosts.find((host) => host.host_id === this.state.selected?.host_id) ?? null;
    return {
      ...this.state,
      entry: this.entry.choice,
      ...(ready ? { status: "online" as const, error: null } : {}),
      stale: !ready,
      confirmedHostIds: ready
        ? hosts.filter((host) => host.online).map((host) => host.host_id)
        : [],
      hosts,
      selected,
      synchronizedHosts: [],
      ...(this.account ? { accountId: accountSubject(this.account.token) } : {}),
      ...(this.account?.centerUserId ? { centerUserId: this.account.centerUserId } : {}),
    };
  }

  private update(patch: Partial<AccountSnapshot>): void {
    this.state = { ...this.state, ...patch };
    // Registration, sign-out and suspension all publish a snapshot; waiters re-check then.
    if (this.node || !this.account || this.suspended) {
      for (const release of this.nodeWaiters) release();
    }
    this.deps.notify(this.snapshot());
  }

  /** Resolve once this device is registered, signed out or suspended, or after the timeout. */
  private waitForNode(timeoutMs: number): Promise<void> {
    return new Promise((resolve) => {
      const release = () => {
        clearTimeout(timer);
        this.nodeWaiters.delete(release);
        resolve();
      };
      const timer = setTimeout(release, timeoutMs);
      this.nodeWaiters.add(release);
    });
  }

  private async loginMethods(center: string): Promise<{ hosted: boolean }> {
    if (!this.deps.browserLogin) return { hosted: false };
    try {
      const options = await this.http<{
        authing_enabled?: boolean;
        native_login_enabled?: boolean;
      }>(normalizeCenter(center), null, "/v1/auth/providers", "GET");
      return { hosted: options.authing_enabled === true && options.native_login_enabled === true };
    } catch (error) {
      if (error instanceof AccountError && error.status === 404) return { hosted: false };
      throw error;
    }
  }

  /** Discovery sends an unauthenticated request to the installed official endpoints only. */
  recommendEntry(): Promise<AccountRegion | null> {
    if (this.entryRecommendation && this.entryRecommendation.expires > Date.now())
      return this.entryRecommendation.result;
    const requests = new Set<AbortController>();
    const result = Promise.any(
      Object.values(ACCOUNT_CENTERS).map(async (center) => {
        const result = await this.http<{ recommended_region?: unknown }>(
          center,
          null,
          "/v1/client/bootstrap",
          "GET",
          undefined,
          requests,
          1500,
        );
        const region = result?.recommended_region;
        if (region === "cn" || region === "global") return region;
        throw new Error("No entry recommendation.");
      }),
    )
      .catch(() => null)
      .finally(() => {
        for (const request of requests) request.abort();
      });
    this.entryRecommendation = { expires: Date.now() + 60_000, result };
    return result;
  }

  private async automaticCenters(): Promise<string[]> {
    const region = (await this.recommendEntry()) ?? this.entry.lastRegion ?? "cn";
    return [ACCOUNT_CENTERS[region], ACCOUNT_CENTERS[region === "cn" ? "global" : "cn"]];
  }

  /** Resolve the automatic fallback before starting the browser authorization. */
  async loginWithSelectedEntry(): Promise<AccountSnapshot> {
    const choice = this.entry.choice;
    if (choice.mode !== "auto")
      return this.loginWithBrowser(
        choice.mode === "custom" ? choice.center : ACCOUNT_CENTERS[choice.mode],
      );
    const centers = await this.automaticCenters();
    for (const center of centers) {
      const supported = await this.loginMethods(center).catch(() => ({ hosted: false }));
      if (supported.hosted) return this.startBrowserLogin(center);
    }
    throw new Error(
      "Could not reach the official Ait sign-in service. Try again or choose a service entry.",
    );
  }

  /** Change an official entry without clearing the account credentials. */
  async changeEntry(value: unknown): Promise<void> {
    const choice = parseAccountEntry(value);
    const account = this.account;
    const generation = this.generation;
    let center: string | undefined;
    if (account && officialAccountRegion(account.center) && choice.mode !== "custom") {
      center =
        choice.mode === "auto" ? (await this.automaticCenters())[0] : ACCOUNT_CENTERS[choice.mode];
      if (center !== account.center) {
        // Verify the other gateway shares this session before disconnecting the running link.
        try {
          await this.http(center, account.token, "/v1/me", "GET");
        } catch (error) {
          if (choice.mode !== "auto") throw error;
          center = account.center;
        }
      }
    }
    if (this.generation !== generation) throw new Error("The account changed. Try again.");
    const region = center ? officialAccountRegion(center) : null;
    const previousEntry = this.entry;
    const entry = { ...previousEntry, choice, ...(region ? { lastRegion: region } : {}) };
    await this.deps.saveEntry?.(entry);
    this.entry = entry;
    if (!account || !center || center === account.center) {
      this.update({});
      return;
    }
    if (this.generation !== generation) throw new Error("The account changed. Try again.");
    const next = { ...account, center };
    delete next.nodeSessionId;
    await this.disconnectAccount(false, center);
    try {
      await this.deps.save(next);
    } catch (error) {
      this.entry = previousEntry;
      await this.deps.saveEntry?.(previousEntry).catch(() => undefined);
      await this.restore({ ...next, center: account.center });
      throw error;
    }
    await this.restore(next);
  }

  cancelLogin(): void {
    this.browserLogin?.abort();
  }

  async loginWithBrowser(center: string): Promise<AccountSnapshot> {
    center = normalizeCenter(center);
    const browser = this.deps.browserLogin;
    if (!browser || !(await this.loginMethods(center)).hosted)
      throw new Error(
        "This service does not support client browser sign-in. Update the service or choose another service URL.",
      );
    return this.startBrowserLogin(center);
  }

  private async startBrowserLogin(center: string): Promise<AccountSnapshot> {
    const browser = this.deps.browserLogin;
    if (!browser) throw new Error("Browser sign-in is unavailable.");
    await this.logout();
    const attempt = new AbortController();
    this.browserLogin = attempt;
    this.update({ loginPending: true, center });
    const requests = new Set<AbortController>();
    attempt.signal.addEventListener(
      "abort",
      () => {
        for (const request of requests) request.abort();
      },
      { once: true },
    );
    const timeout = setTimeout(() => attempt.abort(), 10 * 60_000);
    try {
      const state = browser.randomSecret();
      const verifier = browser.randomSecret();
      const challenge = await browser.challenge(verifier);
      if (attempt.signal.aborted) throw new Error("Sign-in cancelled.");
      const response = await browser.open(
        (redirectUri) => {
          const url = new URL(`${center}/v1/auth/authorize`);
          url.searchParams.set("redirect_uri", redirectUri);
          url.searchParams.set("state", state);
          url.searchParams.set("code_challenge", challenge);
          return url.toString();
        },
        state,
        attempt.signal,
      );
      if (attempt.signal.aborted) throw new Error("Sign-in cancelled.");
      const callback = parseAccountCallback(response.url, response.redirectUri, state);
      if (!callback) throw new Error("The sign-in callback is invalid. Start sign-in again.");
      const error = callback.searchParams.get("error");
      if (error) throw new AccountError(accountLoginError(error), 401, error);
      const result = await this.http<LoginResponse>(
        center,
        null,
        "/v1/auth/client/exchange",
        "POST",
        {
          code: callback.searchParams.get("code"),
          code_verifier: verifier,
        },
        requests,
      );
      if (attempt.signal.aborted) throw new Error("Sign-in cancelled.");
      const snapshot = await this.acceptLogin(center, result);
      if (attempt.signal.aborted) {
        await this.logout();
        throw new Error("Sign-in cancelled.");
      }
      return { ...snapshot, loginPending: false };
    } catch (error) {
      if (attempt.signal.aborted) throw new Error("Sign-in cancelled or timed out. Try again.");
      throw error;
    } finally {
      clearTimeout(timeout);
      if (this.browserLogin === attempt) {
        this.browserLogin = null;
        this.update({ loginPending: false });
      }
    }
  }

  private async acceptLogin(center: string, result: LoginResponse): Promise<AccountSnapshot> {
    const contact = [result.user?.email, result.user?.phone_number].find(
      (value): value is string => typeof value === "string" && value.trim().length > 0,
    );
    if (
      !result.access_token ||
      !Number.isFinite(result.expires_in) ||
      result.expires_in <= 0 ||
      !contact
    )
      throw new Error("The service returned an invalid login session.");
    this.account = {
      center,
      token: result.access_token,
      ...(typeof result.user.id === "string" ? { centerUserId: result.user.id } : {}),
      expiresAt: Date.now() + result.expires_in * 1000,
      name:
        typeof result.user.display_name === "string" && result.user.display_name.trim()
          ? result.user.display_name.trim()
          : contact,
      accountExpiresAt: result.user.expires_at ?? null,
    };
    this.nextLoginRenew = nextLoginCheck(result.expires_in * 1000, true);
    await this.deps.save(this.account);
    const region = officialAccountRegion(center);
    if (region) {
      this.entry = { ...this.entry, lastRegion: region };
      await this.deps.saveEntry?.(this.entry).catch(() => undefined);
    }
    this.update({
      status: "connecting",
      center,
      name: this.account.name,
      accountExpiresAt: this.account.accountExpiresAt,
      error: null,
    });
    this.schedule(0);
    return this.snapshot();
  }

  async restore(account: SavedAccount): Promise<void> {
    if (this.account || account.expiresAt <= Date.now()) {
      return;
    }
    this.account = { ...account, center: normalizeCenter(account.center) };
    if (!this.deps.savedEntry && this.entry.choice.mode === "auto") {
      const region = officialAccountRegion(this.account.center);
      if (region) this.entry = { ...this.entry, lastRegion: region };
      else this.entry = { choice: { mode: "custom", center: this.account.center } };
    }
    this.update({
      status: "connecting",
      center: this.account.center,
      name: account.name,
      accountExpiresAt: account.accountExpiresAt ?? null,
    });
    // A previous process activation is released before registering this process.
    // If the request cannot reach the center, normal registration waits for its lease.
    if (account.nodeSessionId) {
      await this.api(`/v1/node-sessions/${account.nodeSessionId}`, "DELETE").catch(() => undefined);
    }
    this.schedule(0);
  }

  async logout(): Promise<void> {
    await this.disconnectAccount(true);
  }

  /**
   * Resolves `false` when the service requires confirmation in the browser. The session then
   * stays signed in; the service revokes it once the user confirms there.
   */
  async deleteAccount(): Promise<boolean> {
    const account = this.account;
    const generation = this.generation;
    if (!account || this.suspended || this.closing) throw new Error("Sign in first.");
    const changed = () => this.account !== account || this.generation !== generation;
    try {
      await this.api("/v1/me", "DELETE");
    } catch (error) {
      // Accounts linked to the identity provider are deleted only after fresh browser sign-in.
      if (
        !(error instanceof AccountError && error.code === "browser_confirmation_required") ||
        !this.deps.openUrl
      )
        throw error;
      if (changed()) throw new Error("The account changed. Refresh and try again.");
      await this.deps.openUrl(`${account.center}/v1/auth/delete/authorize`);
      return false;
    }
    if (changed()) throw new Error("The account changed. Refresh and try again.");
    // The center revokes this account’s machine grants; this client only clears its own session.
    await this.logout();
    return true;
  }

  private async disconnectAccount(forgetAccount: boolean, releaseCenter?: string): Promise<void> {
    this.cancelLogin();
    this.generation += 1;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const request of this.requests) request.abort();
    this.closeBulk();
    this.bulkRetryAt = 0;
    this.deps.closeTransports();
    const account = this.account;
    const node = this.node;
    this.account = null;
    this.proofClockOffset = 0;
    this.replacement = "none";
    this.node = null;
    this.registeredTicket = null;
    this.registrationId = this.deps.randomUUID();
    this.nextRenew = this.nextRegistration = 0;
    this.nextLoginRenew = this.loginFailures = 0;
    this.retrySaveAt = Number.POSITIVE_INFINITY;
    this.renewNodeAuth = false;
    this.registrationFailures = 0;
    this.leaseRecoveryAttempted = false;
    await this.running?.catch(() => undefined);
    if (account && node) {
      await this.http(
        releaseCenter ?? account.center,
        account.token,
        `/v1/node-sessions/${node.node_session_id}`,
        "DELETE",
      ).catch(() => undefined);
    }
    if (forgetAccount) await this.deps.save(null);
    this.update({
      status: "logged_out",
      deviceReplaced: false,
      name: "",
      accountExpiresAt: null,
      hostOnline: false,
      stale: true,
      error: null,
      selected: null,
    });
    this.schedule(0);
  }

  async shutdown(): Promise<void> {
    this.closing = true;
    // Credentials were persisted at login/registration. Never erase and rewrite them on exit:
    // interruption or a failed write would otherwise turn closing the app into signing out.
    // restore() already handles releasing the saved activation, even if it was closed here.
    await this.disconnectAccount(false);
  }

  async select(hostId: string | null): Promise<AccountSnapshot> {
    if (hostId === null) {
      this.update({ selected: null });
      return this.snapshot();
    }
    if (!this.account || !this.node)
      throw new Error("Sign in and wait for this device to register.");
    const host = this.snapshot().hosts.find((host) => host.host_id === hostId);
    if (!host || !host.online || !host.server_id || !host.instance_id)
      throw new Error("The target host is offline. Refresh the host list.");
    if (this.state.selected?.host_id !== hostId) {
      this.update({ selected: host });
    }
    return this.snapshot();
  }

  refresh(): void {
    this.nextRegistration = 0;
    this.nextRenew = 0;
    this.schedule(0);
  }

  async listDevices(): Promise<AccountDevice[]> {
    const generation = this.generation;
    const devices = await this.api<Omit<AccountDevice, "current">[]>("/v1/nodes");
    if (generation !== this.generation) throw new Error("Account changed.");
    return devices
      .filter((device) => !device.host_id)
      .map((device) => ({ ...device, current: device.id === this.node?.node_id }));
  }

  async revokeDevice(id: string): Promise<void> {
    if (!this.node || id === this.node.node_id || !/^[0-9a-f-]{36}$/i.test(id))
      throw new Error("Invalid device.");
    await this.api(`/v1/nodes/${id}`, "DELETE");
  }

  async getAccountInfo(): Promise<AccountInfo> {
    const account = this.account;
    const generation = this.generation;
    if (!account || this.suspended || this.closing) throw new Error("Sign in first.");
    const user = await this.api<LoginUser>("/v1/me");
    if (this.account !== account || this.generation !== generation)
      throw new Error("The account changed. Refresh and try again.");
    const loginName = [user.email, user.phone_number, user.display_name].find(
      (value): value is string => typeof value === "string" && value.trim().length > 0,
    );
    if (
      !loginName ||
      (user.expires_at !== null && !Number.isFinite(Date.parse(user.expires_at ?? "")))
    )
      throw new Error("The service returned invalid account information.");
    const expiresAt = user.expires_at ?? null;
    // Sign-in only saw the expiry of that moment. Keep the saved account and the snapshot on the
    // service's answer, so every view of the account's Pro agrees and a restart starts from it.
    if (account.accountExpiresAt !== expiresAt) {
      account.accountExpiresAt = expiresAt;
      void this.saveActiveAccount(account);
      this.update({ accountExpiresAt: expiresAt });
    }
    return { loginName: loginName.trim(), expiresAt };
  }

  private shareAccount(center: string, shareId: string) {
    const account = this.account;
    const generation = this.generation;
    if (!account || this.suspended || this.closing) throw new Error("Sign in first.");
    if (!sameAccountService(center, account.center))
      throw new Error("The account service changed. Refresh and try again.");
    if (shareId.length !== 36 || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(shareId))
      throw new Error("Invalid share ID.");

    return { account, generation };
  }

  /** Direct shares keep accepted recipients at the center, not on the publishing Host. */
  async soleShareRecipient(center: string, shareId: string): Promise<string | null> {
    const { account, generation } = this.shareAccount(center, shareId);
    const result = await this.api<{ recipients?: { user_id?: unknown }[] }>(
      `/v1/shares/${shareId}/recipients`,
    );
    if (this.account !== account || this.generation !== generation)
      throw new Error("The account changed. Refresh and try again.");
    const recipients = result?.recipients;
    if (!Array.isArray(recipients) || recipients.length !== 1) return null;
    const id = recipients[0]?.user_id;
    return typeof id === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)
      ? id
      : null;
  }

  /** Issue a one-time link using the signed-in owner's account. */
  async createShareInvitation(center: string, shareId: string, recipient: string): Promise<string> {
    const { account, generation } = this.shareAccount(center, shareId);
    const contact = recipient.trim();
    if (!contact || contact === "@" || contact.length > 320)
      throw new Error("Enter an email address or username.");
    const invitee =
      contact.includes("@") && !contact.startsWith("@")
        ? { email: contact }
        : { username: contact.replace(/^@/, "") };
    const issued = await this.api<{ token?: unknown }>(
      `/v1/shares/${shareId}/invitations`,
      "POST",
      invitee,
    );
    if (this.account !== account || this.generation !== generation)
      throw new Error("The account changed. Refresh and try again.");
    if (typeof issued?.token !== "string" || !/^[0-9a-f]{64}$/.test(issued.token))
      throw new Error("The service returned an invalid invitation.");
    const url = new URL("/dash/share-invite", account.center);
    url.hash = issued.token;
    return url.href;
  }

  /** Approve one machine authorization. The daemon consumes and maintains its own credentials. */
  async authorizeHost(runtime: AccountRuntime): Promise<DeviceAuthorization> {
    for (const value of [runtime.serverId, runtime.instanceId, runtime.name, runtime.platform]) {
      if (typeof value !== "string" || !value.trim() || value.length > 320)
        throw new Error("Invalid host identity.");
    }
    const account = this.account;
    const generation = this.generation;
    if (!account || this.suspended || this.closing) throw new Error("Sign in first.");
    if (!officialAccountRegion(account.center))
      throw new Error(
        "This daemon uses the official account service. Sign in there to authorize it.",
      );
    const current = () => {
      if (this.account !== account || this.generation !== generation)
        throw new Error("The account changed. Try again.");
    };
    const started = Date.now();
    const codes = await this.http<{
      device_code: string;
      user_code: string;
      expires_in: number;
      interval: number;
    }>(account.center, null, "/v1/auth/device/authorize", "POST", {
      client_id: "ait-daemon",
      machine: {
        server_id: runtime.serverId,
        display_name: runtime.name,
        platform: runtime.platform,
        app_version: this.deps.appVersion,
      },
    });
    current();
    if (!Number.isInteger(codes.expires_in) || codes.expires_in < 1 || codes.expires_in > 600)
      throw new Error("The service returned an invalid machine authorization.");
    const authorization = DeviceAuthorizationSchema.parse({
      kind: "device_code",
      device_code: codes.device_code,
      user_code: codes.user_code,
      request_id: this.deps.randomUUID(),
      expires_at: new Date(started + codes.expires_in * 1000).toISOString(),
      interval: codes.interval,
    });
    await this.api("/v1/auth/device/approve", "POST", { user_code: codes.user_code });
    current();
    return authorization;
  }

  /**
   * Open a download as a Hub session (`k:"download"`), which carries the download messages. It
   * runs on a separate bulk link, so download data never queues ahead of RPC responses; while no
   * bulk link can connect it opens on the main link. Online downloads have no other route: this
   * rejects when the account, the link or the Host cannot carry one.
   */
  async openHubDownload(
    hostId: string,
    token: string,
    expectedCenter: string,
  ): Promise<HubSession> {
    const hub = this.hub;
    if (!hub || this.suspended || !this.account)
      throw new Error("Sign in and wait for this device to register.");
    if (!sameAccountService(expectedCenter, this.account.center))
      throw new Error("Sign in to the online service used by this host.");
    if (hub.pending) await hub.whenReady(NODE_READY_WAIT_MS / 2);
    if (!hub.ready || hub.centerUrl !== this.account.center)
      throw new Error("The online service is not connected. Try again.");
    const host = hub.hostFor(hostId);
    if (!host?.node_id || host.state !== "online") throw new Error("The host is offline.");
    if (!host.f.includes("download"))
      throw new Error("Update the host to download files through the online service.");
    const generation = this.generation;
    // A Host another DP serves is reached through the link to that DP, which the main link
    // opens; the bulk link only reaches Hosts of this DP.
    const bulk = host.center ? null : await this.bulkLink(hub);
    if (generation !== this.generation || this.hub !== hub)
      throw new Error("Connection cancelled.");
    if (bulk) {
      try {
        return bulk.openDownload(host.node_id, token);
      } catch {
        /* E.g. every bulk session is in use: the main link still carries downloads. */
      }
    }
    return hub.openDownload(host.node_id, token);
  }

  /**
   * The bulk link, created and connected on first use; concurrent downloads share it. Resolves
   * null when it cannot connect, and downloads use the main link for a while.
   */
  private async bulkLink(hub: HubLink): Promise<HubLink | null> {
    let link = this.bulk;
    if (!link) {
      if (Date.now() < this.bulkRetryAt) return null;
      link = hub.bulkLink(() => this.openHubTicket("bulk"), BULK_IDLE_MS);
      const created = link;
      this.bulk = created;
      // It stops itself when idle; the next download creates a new one.
      this.unsubscribeBulk = created.subscribe(() => {
        if (created.state === "stopped" && this.bulk === created) this.closeBulk();
      });
      created.start();
    }
    // A link welcomed once keeps its sessions while it resumes.
    if (!link.centerUrl) await link.whenReady(BULK_CONNECT_WAIT_MS);
    if (this.bulk !== link) return null;
    if (link.centerUrl && link.centerUrl === this.account?.center) return link;
    this.bulkRetryAt = Date.now() + BULK_RETRY_MS;
    this.closeBulk();
    return null;
  }

  /** Stop the bulk link and end its downloads. */
  private closeBulk(): void {
    const bulk = this.bulk;
    this.bulk = null;
    this.unsubscribeBulk?.();
    this.unsubscribeBulk = null;
    bulk?.stop();
  }

  /**
   * One-use access ticket for this device's hub link; waits briefly for registration. The first
   * main connection after a registration uses the ticket issued with it. Fails when the center
   * does not advertise every feature this client requires.
   */
  async openHubTicket(lane: HubLane = "main"): Promise<HubTicket> {
    if (!this.suspended && this.account && !this.node) await this.waitForNode(NODE_READY_WAIT_MS);
    if (this.suspended || !this.account || !this.node) {
      throw new Error("Sign in and wait for this device to register.");
    }
    const generation = this.generation;
    const center = this.account.center;
    const node = this.node;
    const registered = lane === "main" ? this.registeredTicket : null;
    if (lane === "main") this.registeredTicket = null;
    if (registered?.node === node && registered.expiresAt > Date.now())
      return { centerUrl: center, ticket: registered.ticket, features: registered.features };
    let grant: { hub_ticket: string; hub_path: string; protocol: string; hub_features?: unknown };
    try {
      grant = await this.api(
        `/v1/node-sessions/${node.node_session_id}/hub-tickets`,
        "POST",
        lane === "bulk" ? { ep: "access", lane } : { ep: "access" },
      );
    } catch (error) {
      // With `lease` nothing else renews the node session; its expiry surfaces here.
      if (generation === this.generation && this.node === node) this.nodeRejected(error);
      throw error;
    }
    if (generation !== this.generation) throw new Error("Connection cancelled.");
    const features = requireHubFeatures(grant.hub_features);
    return { centerUrl: center, ticket: hubTicket(grant), features };
  }

  // Serialize replacement with registration. Main and bulk can fail together,
  // and neither a generic 403 nor a second mismatch may create more devices.
  private requestReplacement(error: unknown): boolean {
    if (
      !(error instanceof AccountError) ||
      error.code !== "device_key_mismatch" ||
      error.status !== 403 ||
      this.replacement !== "none" ||
      !this.device.deviceSigner ||
      !this.deps.replaceDevice
    )
      return false;
    this.replacement = "pending";
    this.node = null;
    this.registeredTicket = null;
    this.nextRegistration = 0;
    this.registrationFailures = 0;
    this.deps.closeTransports();
    this.update({ status: "connecting", stale: true });
    this.schedule(0);
    return true;
  }

  /** Recover from a rejected node session outside the tick: register again or sign out. */
  private nodeRejected(error: unknown): void {
    if (!(error instanceof AccountError) || this.requestReplacement(error)) return;
    if (["node_session_expired", "registration_expired"].includes(error.code)) {
      this.node = null;
      this.registeredTicket = null;
      this.registrationId = this.deps.randomUUID();
      this.nextRegistration = 0;
      this.registrationFailures = 0;
      this.update({ stale: true });
      this.schedule(0);
    } else if (error.status === 401) {
      this.loginRejected(error);
    }
  }

  private loginRejected(error: AccountError): void {
    const generation = this.generation;
    const token = this.account?.token;
    // Never await disconnect from the tick it must drain.
    queueMicrotask(() => {
      if (generation !== this.generation || this.account?.token !== token) return;
      void this.expireLogin().then(() => {
        if (!this.account) this.update({ error: error.message });
      });
    });
  }

  /** Only an explicit sign-out should revoke a login shared by other tabs. */
  protected expireLogin(): Promise<void> {
    return this.disconnectAccount(true);
  }

  /** Stop network activity while a native client is backgrounded; keep its saved login. */
  suspend(): void {
    this.suspended = true;
    this.generation += 1;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const request of this.requests) request.abort();
    this.closeBulk();
    this.deps.closeTransports();
    this.update({ stale: true });
    this.schedule(0);
  }

  /** Revalidate the node lease and discover hosts when the app becomes active. */
  resume(): void {
    this.suspended = false;
    this.nextRenew = 0;
    this.refresh();
  }

  private schedule(delay: number): void {
    if (this.closing || !this.account || this.suspended) return;
    if (this.running) {
      if (delay === 0) this.tickRequested = true;
      return;
    }
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.running = this.tick().finally(() => {
        this.running = null;
        const delay = this.tickRequested ? 0 : 2000;
        this.tickRequested = false;
        this.schedule(delay);
      });
    }, delay);
    this.timer.unref?.();
  }

  /** Adopt a rotation already persisted by another tab of the same login. */
  adoptRenewedToken(token: string): boolean {
    if (!this.replaceLogin(token)) return false;
    this.retrySaveAt = Number.POSITIVE_INFINITY;
    this.schedule(0);
    return true;
  }

  private replaceLogin(token: string): boolean {
    const account = this.account;
    const current = account && oidcLogin(account.token);
    const next = oidcLogin(token);
    const now = Date.now();
    if (
      !account ||
      !current ||
      !next ||
      next.subject !== current.subject ||
      next.session !== current.session ||
      next.expiresAt < current.expiresAt ||
      next.expiresAt <= now
    )
      return false;
    if (next.expiresAt > current.expiresAt) {
      // A Hub lease alone cannot advance the node's bearer expiry.
      this.renewNodeAuth = true;
      this.nextRenew = 0;
    }
    account.token = token;
    account.expiresAt = next.expiresAt;
    this.loginFailures = 0;
    this.nextLoginRenew = nextLoginCheck(next.expiresAt - now, false);
    return true;
  }

  /** Runs inside the serialized registration tick, also on restore and foreground. */
  private async renewLogin(account: SavedAccount, generation: number): Promise<void> {
    const { token, center } = account;
    const active = () => generation === this.generation && account.token === token;
    let sentBearer = false;
    try {
      const providers = await this.http<{ session_refresh_enabled?: boolean }>(
        center,
        null,
        "/v1/auth/providers",
        "GET",
      );
      if (!active()) return;
      if (providers.session_refresh_enabled !== true) {
        this.nextLoginRenew = Number.POSITIVE_INFINITY;
        return;
      }
      sentBearer = true;
      const result = await this.http<LoginResponse>(center, token, "/v1/auth/refresh", "POST");
      if (!active()) return;
      if (
        !Number.isFinite(result.expires_in) ||
        result.expires_in <= 0 ||
        (account.centerUserId && result.user?.id !== account.centerUserId) ||
        !this.replaceLogin(result.access_token)
      )
        throw new Error("Invalid session renewal.");
      if (token !== result.access_token) this.retrySaveAt = 0;
    } catch (error) {
      if (!active()) return;
      if (error instanceof AccountError) {
        if (error.status === 404 || error.code === "session_refresh_unavailable") {
          this.nextLoginRenew = Number.POSITIVE_INFINITY;
          return;
        }
        if (sentBearer && error.status === 401 && error.code !== "authing_invalid_response")
          throw error;
      }
      // Transient failures must not interrupt registration or a still-valid node.
      this.nextLoginRenew =
        Date.now() +
        Math.min(retryDelay(this.loginFailures++), (account.expiresAt - Date.now()) / 2);
    }
  }

  private async saveActiveAccount(account: SavedAccount): Promise<void> {
    const { token } = account;
    this.retrySaveAt = Number.POSITIVE_INFINITY;
    try {
      await this.deps.save({ ...account });
    } catch {
      // Retry storage separately so a locked keychain doesn't block the node or rotate twice.
      if (account === this.account && account.token === token)
        this.retrySaveAt = Date.now() + 5_000;
    }
  }

  private async tick(): Promise<void> {
    if (!this.account || this.suspended || this.closing) return;
    const generation = this.generation;
    try {
      if (this.account.expiresAt <= Date.now())
        throw new AccountError("Your session has expired. Sign in again.", 401, "unauthorized");
      if (
        Date.now() >= this.nextLoginRenew &&
        this.account.expiresAt - Date.now() <= LOGIN_RENEW_WINDOW
      ) {
        if (oidcLogin(this.account.token)) {
          await this.renewLogin(this.account, generation);
          if (generation !== this.generation) return;
        } else this.nextLoginRenew = Number.POSITIVE_INFINITY;
      }
      if (Date.now() >= this.retrySaveAt) {
        await this.saveActiveAccount(this.account);
        if (generation !== this.generation) return;
      }
      if (!this.node) {
        if (Date.now() < this.nextRegistration) return;
        if (this.replacement === "pending" && this.deps.replaceDevice) {
          const installationId = this.deps.randomUUID();
          const deviceSigner = await this.deps.replaceDevice(installationId);
          this.device = { installationId, deviceSigner };
          this.registrationId = this.deps.randomUUID();
          if (this.account) this.replacement = "replaced";
          if (generation !== this.generation || !this.account) return;
        }
        const registeringToken = this.account.token;
        const registered = await this.api<NodeSession & RegistrationHub>(
          "/v1/nodes/register",
          "POST",
          {
            registration_id: this.registrationId,
            installation_id: this.device.installationId,
            display_name: this.deps.deviceName,
            platform: this.deps.platform,
            app_version: this.deps.appVersion,
            runtime: null,
          },
        );
        if (generation !== this.generation || !this.account) return;
        const { hub_features, hub_ticket, hub_path, hub_expires_in_seconds, hub_ep, ...node } =
          registered;
        const features = requireHubFeatures(hub_features);
        // The registration also issues the link's first access ticket.
        this.registeredTicket =
          hub_ep === "access" &&
          hub_path === HUB_PATH &&
          typeof hub_ticket === "string" &&
          /^[0-9a-f]{64}$/i.test(hub_ticket)
            ? {
                ticket: hub_ticket,
                expiresAt:
                  Date.now() +
                  (typeof hub_expires_in_seconds === "number" ? hub_expires_in_seconds : 30) *
                    1000 -
                  TICKET_MARGIN_MS,
                node,
                features,
              }
            : null;
        this.node = node;
        this.registrationFailures = 0;
        this.nextRegistration = 0;
        this.account.nodeSessionId = node.node_session_id;
        this.renewNodeAuth = this.account.token !== registeringToken;
        this.nextRenew = this.renewNodeAuth ? 0 : Date.now() + 20_000;
        await this.saveActiveAccount(this.account);
        if (generation !== this.generation) return;
        this.update({
          status: "online",
          error: null,
          deviceReplaced: this.replacement === "replaced",
        });
      }
      if (generation !== this.generation || !this.node) return;
      // The center renews this session while the link is attached or in grace (`lease`).
      if (Date.now() >= this.nextRenew && (this.renewNodeAuth || !this.leaseByHub())) {
        const token = this.account.token;
        await this.api(`/v1/node-sessions/${this.node.node_session_id}/renew`, "POST");
        if (generation !== this.generation || this.account.token !== token) return;
        this.renewNodeAuth = false;
        this.leaseRecoveryAttempted = false;
        this.nextRenew = Date.now() + 20_000;
      }
    } catch (error) {
      if (generation !== this.generation) return;
      if (!this.node && this.requestReplacement(error)) return;
      let registerImmediately = false;
      if (
        error instanceof AccountError &&
        ["node_session_expired", "registration_expired"].includes(error.code)
      ) {
        // An expired existing lease is expected after suspension. Register once
        // immediately; a failed registration still uses the normal backoff.
        registerImmediately = this.node !== null && !this.leaseRecoveryAttempted;
        this.leaseRecoveryAttempted = true;
        this.deps.closeTransports();
        if (generation !== this.generation) return;
        this.node = null;
        this.registrationId = this.deps.randomUUID();
      } else if (error instanceof AccountError && error.status === 401) {
        this.loginRejected(error);
      }
      if (registerImmediately) {
        this.nextRegistration = 0;
        this.registrationFailures = 0;
        this.schedule(0);
      } else if (!this.node && error instanceof AccountError && error.code === "node_limit") {
        // Only freeing a slot on the center helps. Wait for refresh(): focus, back online,
        // resume or the Refresh button, typically after removing a node in account settings.
        this.nextRegistration = Number.POSITIVE_INFINITY;
      } else if (!this.node) {
        this.nextRegistration = Date.now() + retryDelay(this.registrationFailures++);
      }
      this.update({
        status: "error",
        error: error instanceof Error ? error.message : "Failed to connect to the account service.",
        stale: true,
      });
    }
  }

  private async api<T = unknown>(path: string, method = "GET", body?: unknown): Promise<T> {
    const account = this.account;
    if (!account) throw new Error("Sign in first.");
    const generation = this.generation;
    const token = account.token;
    const send = () => this.http<T>(account.center, account.token, path, method, body);
    try {
      return await send();
    } catch (error) {
      // A ticket request can outlive the bearer it used.
      if (
        error instanceof AccountError &&
        error.status === 401 &&
        generation === this.generation &&
        account.token !== token
      )
        return send();
      if (
        !(error instanceof AccountError) ||
        error.status !== 403 ||
        error.code !== "device_proof_clock_skew" ||
        !error.serverTime ||
        !Number.isSafeInteger(error.serverTime) ||
        error.serverTime < 0 ||
        generation !== this.generation ||
        !this.device.deviceSigner ||
        !(path === "/v1/nodes/register" || path.endsWith("/hub-tickets"))
      )
        throw error;
      this.proofClockOffset = error.serverTime - Math.floor(Date.now() / 1000);
      // Re-sign the same operation once with a fresh nonce. Neither the system
      // clock nor account expiry calculations use the signing offset.
      return send();
    }
  }

  private async deviceProof(path: string, body: unknown): Promise<Record<string, string>> {
    const signer = this.device.deviceSigner;
    if (!signer) return {};
    const ticket = path.match(/^\/v1\/node-sessions\/([^/]+)\/hub-tickets$/);
    const payload = body as { registration_id?: string; lane?: string };
    const purpose =
      path === "/v1/nodes/register"
        ? ["register", this.device.installationId, payload.registration_id, this.deps.deviceName]
        : ticket
          ? ["ticket", ticket[1], payload.lane ?? "main"]
          : null;
    if (!purpose) return {};
    const at = Math.floor(Date.now() / 1000) + this.proofClockOffset;
    const nonce = this.deps.randomUUID();
    const message = ["ait-device-v1", ...purpose, signer.kind, at, nonce].join("\n");
    const { publicKey, signature } = await signer.sign(new TextEncoder().encode(message));
    return {
      "X-Ait-Device-Proof": [signer.kind, hex(publicKey), at, nonce, hex(signature)].join("."),
    };
  }

  private async http<T>(
    center: string,
    token: string | null,
    path: string,
    method: string,
    body?: unknown,
    requests = this.requests,
    timeoutMs = 5000,
  ): Promise<T> {
    const abort = new AbortController();
    requests.add(abort);
    const timer = setTimeout(() => abort.abort(), timeoutMs);
    try {
      const response = await (this.deps.fetch ?? fetch)(`${center}${path}`, {
        method,
        redirect: "error",
        signal: abort.signal,
        headers: {
          "Content-Type": "application/json",
          ...(this.device.deviceSigner ? await this.deviceProof(path, body) : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (response.status === 204) return undefined as T;
      // Gateways can answer with HTML or an empty body; keep the status for callers.
      const value = (await response.json().catch(() => ({}))) as {
        error?: { message?: string; code?: string; details?: { server_time?: number } };
      };
      if (!response.ok)
        throw new AccountError(
          value.error?.message ?? "Account service request failed.",
          response.status,
          value.error?.code ?? "request_failed",
          value.error?.details?.server_time,
        );
      return value as T;
    } finally {
      clearTimeout(timer);
      requests.delete(abort);
    }
  }
}
