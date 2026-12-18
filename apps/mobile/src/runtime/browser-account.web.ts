import {
  AccountSessionManager,
  oidcLogin,
  type AccountSnapshot,
  type SavedAccount,
} from "@ait/client/internal/account-session";
import { browserDeviceSigner } from "./device-key.web";
import { acquireBrowserInstallation } from "./browser-installation";
import appPackage from "../../package.json";
import { HubLink } from "@ait/client/internal/hub";
import { defaultWebSocketFactory } from "@ait/client/internal/daemon-client-websocket-transport";

const TOKEN_KEY = "ait.access-token";
const listeners = new Set<(state: AccountSnapshot) => void>();
const transports = new Set<() => void>();
let ready: Promise<AccountSessionManager> | undefined;
let hub: HubLink | null = null;

export function supportsBrowserAccount(): boolean {
  return process.env.EXPO_PUBLIC_AIT_CONSOLE === "1";
}

function read(storage: Storage, key: string): string | null {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

/** Only renewals of this tab's login can replace its bearer. Prefer storage on ties. */
function latestToken(token: string, stored: string | null): string | undefined {
  if (!stored) return;
  if (stored === token) return token;
  const current = oidcLogin(token);
  const other = oidcLogin(stored);
  if (!current || !other || current.session !== other.session || current.subject !== other.subject)
    return;
  return current.expiresAt > other.expiresAt ? token : stored;
}

/** Same-origin console owns sign-in; credentials never travel in a URL or postMessage. */
async function createAccount(): Promise<AccountSessionManager> {
  const center = `${window.location.origin}/api`;
  let lease = await acquireBrowserInstallation();
  try {
    const { installationId } = lease;
    const nodeKey = () => `ait.browser.node-session.${lease.installationId}`;
    let token = read(window.localStorage, TOKEN_KEY);
    class BrowserAccount extends AccountSessionManager {
      override snapshot(): AccountSnapshot {
        return { ...super.snapshot(), center };
      }
      override async loginWithBrowser(value: string): Promise<AccountSnapshot> {
        if (value && value.replace(/\/+$/, "") !== center)
          throw new Error("Use this website's online service to sign in.");
        window.location.assign("/login?client=1");
        return this.snapshot();
      }
      protected override async expireLogin(): Promise<void> {
        // A sleeping tab may wake before another tab's storage event arrives.
        const rejected = token;
        if (syncToken() && token !== rejected) return;
        await super.expireLogin();
      }
      override async logout(): Promise<void> {
        syncToken();
        await super.logout();
        hub?.stop();
        const bearer = token;
        token = null;
        if (bearer) {
          await fetch(`${center}/v1/auth/logout`, {
            method: "POST",
            headers: { Authorization: `Bearer ${bearer}` },
            credentials: "omit",
            // The website gate navigates away as soon as logout is published.
            keepalive: true,
            signal: AbortSignal.timeout(10_000),
          }).catch(() => undefined);
        }
      }
    }
    const manager = new BrowserAccount({
      installationId,
      deviceSigner: browserDeviceSigner(installationId),
      replaceDevice: async (id) => {
        const signer = browserDeviceSigner(id);
        if (!signer) throw new Error("Device signing is unavailable.");
        const previous = lease;
        lease = await acquireBrowserInstallation({ previous: previous.installationId, next: id });
        previous.release();
        return signer;
      },
      deviceName: "AIT Web",
      platform: "web",
      randomUUID: () => crypto.randomUUID(),
      appVersion: appPackage.version,
      // Same-origin page; a popup opened after the confirmation dialog would be blocked.
      openUrl: async (url) => window.location.assign(url),
      save: async (account) => {
        if (account) {
          token = account.token;
          if (!syncToken(true)) return;
        }
        try {
          if (account?.nodeSessionId) localStorage.setItem(nodeKey(), account.nodeSessionId);
          if (!account) {
            localStorage.removeItem(nodeKey());
            if (token && read(localStorage, TOKEN_KEY) === token)
              localStorage.removeItem(TOKEN_KEY);
          }
        } catch {
          // An active in-memory session remains usable when storage becomes unavailable.
        }
      },
      notify: () => {
        if (manager.snapshot().status === "logged_out") hub?.stop();
        else hub?.start();
        for (const listener of listeners) listener(manager.snapshot());
      },
      closeTransports: () => {
        for (const close of Array.from(transports)) close();
      },
    });
    // A renewal and another tab's storage event can arrive in either order.
    function syncToken(persist = false): boolean {
      let stored: string | null;
      try {
        stored = localStorage.getItem(TOKEN_KEY);
      } catch (error) {
        if (persist) throw error;
        return true;
      }
      if (stored === token) return true;
      if (!token || !stored) return false;
      const latest = latestToken(token, stored);
      if (!latest) return false;
      if (latest === stored) {
        if (!manager.adoptRenewedToken(stored)) return false;
        token = stored;
      } else {
        try {
          localStorage.setItem(TOKEN_KEY, token);
        } catch (error) {
          if (persist) throw error;
        }
      }
      return true;
    }
    hub = new HubLink({
      ticket: () => manager.openHubTicket(),
      webSocketFactory: defaultWebSocketFactory,
      authentication: "subprotocol",
    });
    manager.attachHub(hub);
    while (token) {
      const response = await fetch(`${center}/v1/me`, {
        headers: { Authorization: `Bearer ${token}` },
        credentials: "omit",
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
      });
      const stored = read(localStorage, TOKEN_KEY);
      if (stored !== token) {
        if (!stored || latestToken(token, stored) !== stored)
          throw new Error("The account changed. Reload the page.");
        // Check the renewed bearer, even if the original just expired.
        token = stored;
        continue;
      }
      if (response.status === 401 || response.status === 403) {
        if (read(localStorage, TOKEN_KEY) === token) localStorage.removeItem(TOKEN_KEY);
        localStorage.removeItem(nodeKey());
        token = null;
      } else {
        if (!response.ok) throw new Error("Could not reach the account service. Try again.");
        const user = (await response.json()) as {
          id?: string;
          email?: string | null;
          phone_number?: string | null;
          display_name?: string | null;
          expires_at?: string | null;
        };
        // The server has already validated the JWT. Read exp only to schedule local expiry.
        const payload = token.split(".")[1];
        let exp: unknown;
        try {
          exp = payload
            ? JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/"))).exp
            : undefined;
        } catch {
          // Malformed saved data requires a fresh sign-in, never a broken startup loop.
        }
        if (typeof exp !== "number" || !Number.isFinite(exp) || exp * 1000 <= Date.now()) {
          if (read(localStorage, TOKEN_KEY) === token) localStorage.removeItem(TOKEN_KEY);
          token = null;
        } else {
          const saved: SavedAccount = {
            ...(typeof user.id === "string" ? { centerUserId: user.id } : {}),
            center,
            token,
            expiresAt: exp * 1000,
            name: user.display_name || user.email || user.phone_number || "AIT",
            accountExpiresAt: user.expires_at,
            nodeSessionId: read(localStorage, nodeKey()) ?? undefined,
          };
          await manager.restore(saved);
        }
      }
      break;
    }
    if (!syncToken()) {
      await manager.shutdown();
      throw new Error("The account changed. Reload the page.");
    }
    // A different console login/explicit logout invalidates this tab's old authority.
    window.addEventListener("storage", (event) => {
      if ((event.key === TOKEN_KEY || event.key === null) && !syncToken()) {
        manager.suspend();
        hub?.stop();
        void manager.shutdown().finally(() => window.location.reload());
      }
    });
    window.addEventListener("online", () => manager.refresh());
    window.addEventListener("focus", () => manager.refresh());
    window.addEventListener("pagehide", () => {
      hub?.stop();
      void manager.shutdown();
      lease.release();
    });
    window.addEventListener("pageshow", (event) => {
      if (event.persisted) window.location.reload();
    });
    return manager;
  } catch (error) {
    hub?.stop();
    hub = null;
    lease.release();
    throw error;
  }
}

export function getBrowserHubLink(): HubLink | Promise<HubLink | null> {
  return (
    hub ??
    getBrowserAccount().then(
      () => hub,
      () => null,
    )
  );
}

export function getBrowserAccount(): Promise<AccountSessionManager> {
  ready ??= createAccount().catch((error) => {
    ready = undefined;
    throw error;
  });
  return ready;
}
export function subscribeBrowserAccount(listener: (state: AccountSnapshot) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function registerBrowserAccountTransport(close: () => void): () => void {
  if (transports.size >= 16) throw new Error("Too many account relay connections.");
  transports.add(close);
  return () => {
    transports.delete(close);
  };
}
