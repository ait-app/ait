// @vitest-environment jsdom
import { HubWebSocket, REGISTRATION_HUB } from "../../../../packages/client/test/hub";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/utils/app-version", () => ({ resolveAppVersion: () => "test" }));
const token = () =>
  `header.${btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 }))}.signature`;
const oidcToken = (seconds: number, session = "login", sub = "user") => {
  const claims = { exp: Math.floor(Date.now() / 1000) + seconds, oidc_session: session, sub };
  return `header.${btoa(JSON.stringify(claims)).replace(/=+$/, "")}.signature`;
};
let manager: import("@ait/client/internal/account-session").AccountSessionManager | undefined;
let request: ReturnType<typeof vi.fn>;
// Each test imports a fresh module that listens on the shared jsdom window; drop those
// listeners afterwards so an earlier test's account never reacts to a later test's events.
const windowListeners: [string, EventListenerOrEventListenerObject | null][] = [];
const addWindowListener = window.addEventListener.bind(window);

async function defaultResponse(url: string) {
  if (url.endsWith("/v1/me"))
    return Response.json({ id: "center-user", email: "web@example.test" });
  if (url.endsWith("/v1/nodes/register"))
    return Response.json({
      node_id: "node",
      node_session_id: "session",
      host_id: null,
      control_required: false,
      ...REGISTRATION_HUB,
    });
  return new Response(null, { status: 204 });
}

beforeEach(() => {
  vi.spyOn(window, "addEventListener").mockImplementation((type, listener, options) => {
    windowListeners.push([type, listener]);
    addWindowListener(type, listener, options);
  });
  vi.resetModules();
  vi.useFakeTimers();
  localStorage.clear();
  sessionStorage.clear();
  vi.stubEnv("EXPO_PUBLIC_AIT_CONSOLE", "1");
  request = vi.fn(defaultResponse);
  vi.stubGlobal("fetch", request);
  HubWebSocket.reset();
  vi.stubGlobal("WebSocket", HubWebSocket);
});
afterEach(async () => {
  await manager?.shutdown();
  manager = undefined;
  for (const [type, listener] of windowListeners.splice(0)) {
    if (listener) window.removeEventListener(type, listener);
  }
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("browser console account", () => {
  it("rotates the browser lease, signer and saved session together after a key mismatch", async () => {
    localStorage.setItem("ait.access-token", token());
    const ids: string[] = [];
    const signer = vi.fn((id: string) => ({
      kind: "web",
      sign: async () => ({
        publicKey: new TextEncoder().encode(id),
        signature: new Uint8Array([1]),
      }),
    }));
    vi.doMock("./device-key.web", () => ({ browserDeviceSigner: signer }));
    request.mockImplementation(async (url: string, options?: RequestInit) => {
      if (url.endsWith("/register")) {
        ids.push(JSON.parse(String(options?.body)).installation_id);
        if (ids.length === 1)
          return Response.json({ error: { code: "device_key_mismatch" } }, { status: 403 });
      }
      return defaultResponse(url);
    });
    try {
      const { getBrowserAccount } = await import("./browser-account.web");
      manager = await getBrowserAccount();
      await vi.advanceTimersByTimeAsync(3); // virtual time
      expect(ids).toHaveLength(2);
      expect(ids[1]).not.toBe(ids[0]);
      expect(signer.mock.calls.map(([id]) => id)).toEqual(ids);
      expect(sessionStorage.getItem("ait.browser.installation")).toBe(ids[1]);
      expect(localStorage.getItem("ait.browser.node-session." + ids[1])).toBe("session");
      expect(manager.snapshot().deviceReplaced).toBe(true);
    } finally {
      vi.doUnmock("./device-key.web");
    }
  });

  it("reuses the website login and registers a client-only node with the same-origin service", async () => {
    const saved = token();
    localStorage.setItem("ait.access-token", saved);
    const { getBrowserAccount } = await import("./browser-account.web");
    manager = await getBrowserAccount();
    await vi.advanceTimersByTimeAsync(1);
    expect(manager.snapshot()).toMatchObject({
      status: "online",
      center: `${location.origin}/api`,
      name: "web@example.test",
      centerUserId: "center-user",
      hostOnline: false,
    });
    const registration = request.mock.calls.find(([url]) => url.endsWith("/v1/nodes/register"));
    expect(JSON.parse(registration![1].body)).toMatchObject({ runtime: null, platform: "web" });
    expect(registration![1].headers.Authorization).toBe(`Bearer ${saved}`);
    expect(localStorage.getItem("ait.access-token")).toBe(saved);
    expect(HubWebSocket.instances[0]).toMatchObject({
      url: `${location.origin.replace(/^http/, "ws")}/api/v1/hub`,
      options: { protocols: [`ait.ticket.${"e".repeat(64)}`] },
    });
  });
  it("does not register or discover before sign-in", async () => {
    manager = await (await import("./browser-account.web")).getBrowserAccount();
    expect(manager.snapshot()).toMatchObject({
      status: "logged_out",
      center: `${location.origin}/api`,
    });
    expect(request).not.toHaveBeenCalled();
    await expect(manager.loginWithBrowser("https://another.test/api")).rejects.toThrow(
      "this website",
    );
  });
  it("clears a rejected credential without attempting node registration", async () => {
    localStorage.setItem("ait.access-token", token());
    request.mockResolvedValueOnce(new Response(null, { status: 401 }));
    manager = await (await import("./browser-account.web")).getBrowserAccount();
    expect(manager.snapshot().status).toBe("logged_out");
    expect(localStorage.getItem("ait.access-token")).toBeNull();
    expect(request).toHaveBeenCalledTimes(1);
  });
  it("preserves credentials on network failure and allows retry", async () => {
    const saved = token();
    localStorage.setItem("ait.access-token", saved);
    request.mockRejectedValueOnce(new TypeError("offline"));
    const { getBrowserAccount } = await import("./browser-account.web");
    await expect(getBrowserAccount()).rejects.toThrow("offline");
    expect(localStorage.getItem("ait.access-token")).toBe(saved);
    manager = await getBrowserAccount();
    expect(manager.snapshot().status).toBe("connecting");
  });
  it("an old tab logout closes its transports but cannot erase a newer login", async () => {
    const saved = token();
    localStorage.setItem("ait.access-token", saved);
    const { getBrowserAccount, registerBrowserAccountTransport } =
      await import("./browser-account.web");
    manager = await getBrowserAccount();
    const close = vi.fn();
    registerBrowserAccountTransport(close);
    localStorage.setItem("ait.access-token", "newer-login");
    await manager.logout();
    expect(close).toHaveBeenCalled();
    expect(localStorage.getItem("ait.access-token")).toBe("newer-login");
    expect(request).toHaveBeenCalledWith(
      `${location.origin}/api/v1/auth/logout`,
      expect.objectContaining({ headers: { Authorization: `Bearer ${saved}` }, keepalive: true }),
    );
  });
});

describe("browser console account startup", () => {
  it("is offered only inside the AIT console build", async () => {
    const { supportsBrowserAccount } = await import("./browser-account.web");
    expect(supportsBrowserAccount()).toBe(true);
    vi.stubEnv("EXPO_PUBLIC_AIT_CONSOLE", "0");
    expect(supportsBrowserAccount()).toBe(false);
  });

  it("refuses a saved login replaced by another tab while it was being checked", async () => {
    localStorage.setItem("ait.access-token", token());
    request.mockImplementationOnce(async () => {
      localStorage.setItem("ait.access-token", "other-tab-login");
      return Response.json({ email: "web@example.test" });
    });
    const { getBrowserAccount } = await import("./browser-account.web");
    await expect(getBrowserAccount()).rejects.toThrow("The account changed. Reload the page.");
  });

  it("checks the new token if another tab renewed the login during startup", async () => {
    const renewed = oidcToken(864000);
    localStorage.setItem("ait.access-token", oidcToken(3600));
    request.mockImplementationOnce(async () => {
      localStorage.setItem("ait.access-token", renewed);
      return new Response(null, { status: 401 });
    });
    manager = await (await import("./browser-account.web")).getBrowserAccount();
    expect(request).toHaveBeenCalledWith(
      `${location.origin}/api/v1/me`,
      expect.objectContaining({ headers: { Authorization: `Bearer ${renewed}` } }),
    );
    expect(manager.snapshot().status).toBe("connecting");
    expect(localStorage.getItem("ait.access-token")).toBe(renewed);
  });

  it("keeps the saved login when the account service is unavailable", async () => {
    const saved = token();
    localStorage.setItem("ait.access-token", saved);
    request.mockResolvedValueOnce(new Response(null, { status: 503 }));
    const { getBrowserAccount, getBrowserHubLink } = await import("./browser-account.web");
    await expect(getBrowserAccount()).rejects.toThrow(
      "Could not reach the account service. Try again.",
    );
    expect(localStorage.getItem("ait.access-token")).toBe(saved);
    request.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(getBrowserHubLink()).resolves.toBeNull();
  });

  it.each([
    ["expired", `header.${btoa(JSON.stringify({ exp: 1 }))}.signature`],
    ["malformed", "header.%%%.signature"],
    ["payload-less", "opaque-token"],
  ])("signs out of an %s saved login", async (_label, saved) => {
    localStorage.setItem("ait.access-token", saved);
    manager = await (await import("./browser-account.web")).getBrowserAccount();
    expect(manager.snapshot().status).toBe("logged_out");
    expect(localStorage.getItem("ait.access-token")).toBeNull();
  });

  it("shares one Hub link once the account is ready", async () => {
    const { getBrowserAccount, getBrowserHubLink } = await import("./browser-account.web");
    const pending = getBrowserHubLink();
    expect(pending).toBeInstanceOf(Promise);
    const hub = await pending;
    expect(hub).not.toBeNull();
    manager = await getBrowserAccount();
    expect(getBrowserHubLink()).toBe(hub);
  });
});

describe("browser console account renewal", () => {
  async function renew(duringRequest?: () => void) {
    const renewed = oidcToken(864000);
    localStorage.setItem("ait.access-token", oidcToken(3600));
    request.mockImplementation(async (url: string) => {
      if (url.endsWith("/v1/auth/providers"))
        return Response.json({ authing_enabled: true, session_refresh_enabled: true });
      if (url.endsWith("/v1/auth/refresh")) {
        duringRequest?.();
        return Response.json({
          access_token: renewed,
          expires_in: 864000,
          user: { id: "center-user", email: "web@example.test", expires_at: null },
        });
      }
      return defaultResponse(url);
    });
    manager = await (await import("./browser-account.web")).getBrowserAccount();
    await vi.advanceTimersByTimeAsync(1); // virtual time
    expect(request.mock.calls.filter(([url]) => url.endsWith("/v1/auth/refresh"))).toHaveLength(1);
    return renewed;
  }

  it("persists the new bearer, retains the browser node and signs out with the new bearer", async () => {
    const renewed = await renew();
    const node = "ait.browser.node-session." + sessionStorage.getItem("ait.browser.installation");
    expect(localStorage.getItem("ait.access-token")).toBe(renewed);
    expect(localStorage.getItem(node)).toBe("session");
    expect(request.mock.calls.filter(([url]) => url.endsWith("/v1/nodes/register"))).toHaveLength(
      1,
    );
    await manager!.logout();
    expect(localStorage.getItem("ait.access-token")).toBeNull();
    expect(localStorage.getItem(node)).toBeNull();
    expect(request).toHaveBeenCalledWith(
      `${location.origin}/api/v1/auth/logout`,
      expect.objectContaining({ headers: { Authorization: `Bearer ${renewed}` } }),
    );
  });

  it("leaves another login alone when renewal finishes and when signing out", async () => {
    const other = oidcToken(4800, "new-login");
    const renewed = await renew(() => localStorage.setItem("ait.access-token", other));
    expect(localStorage.getItem("ait.access-token")).toBe(other);
    await manager!.logout();
    expect(localStorage.getItem("ait.access-token")).toBe(other);
    expect(request).toHaveBeenCalledWith(
      `${location.origin}/api/v1/auth/logout`,
      expect.objectContaining({ headers: { Authorization: `Bearer ${renewed}` } }),
    );
  });

  it("does not restore a login cleared during renewal", async () => {
    await renew(() => localStorage.removeItem("ait.access-token"));
    expect(localStorage.getItem("ait.access-token")).toBeNull();
  });

  it("uses a later renewal already saved by another tab before its storage event", async () => {
    const latest = oidcToken(950400);
    await renew(() => localStorage.setItem("ait.access-token", latest));
    expect(localStorage.getItem("ait.access-token")).toBe(latest);
    await manager!.logout();
    expect(request).toHaveBeenCalledWith(
      `${location.origin}/api/v1/auth/logout`,
      expect.objectContaining({ headers: { Authorization: `Bearer ${latest}` } }),
    );
  });

  it("recovers a sleeping tab before local expiry can revoke another tab's renewal", async () => {
    localStorage.setItem("ait.access-token", oidcToken(10));
    request.mockImplementation(async (url: string) =>
      url.endsWith("/auth/providers")
        ? Response.json({ session_refresh_enabled: false })
        : defaultResponse(url),
    );
    manager = await (await import("./browser-account.web")).getBrowserAccount();
    await vi.advanceTimersByTimeAsync(1); // virtual time
    const renewed = oidcToken(864000);
    // Simulate the timer running before the queued storage event on wake-up.
    localStorage.setItem("ait.access-token", renewed);
    await vi.advanceTimersByTimeAsync(12_000); // virtual time
    expect(localStorage.getItem("ait.access-token")).toBe(renewed);
    expect(request.mock.calls.some(([url]) => url.endsWith("/auth/logout"))).toBe(false);
    expect(manager.snapshot().status).toBe("online");
    expect(request).toHaveBeenCalledWith(
      `${location.origin}/api/v1/node-sessions/session/renew`,
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: `Bearer ${renewed}` }),
      }),
    );
  });

  it("retries a temporary storage failure while keeping the Hub online", async () => {
    let blocked = false;
    const write = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (blocked && key === "ait.access-token") throw new Error("storage unavailable");
      write.call(this, key, value);
    });
    const renewed = await renew(() => {
      blocked = true;
    });
    expect(localStorage.getItem("ait.access-token")).not.toBe(renewed);
    blocked = false;
    await vi.advanceTimersByTimeAsync(8_000); // virtual time
    expect(localStorage.getItem("ait.access-token")).toBe(renewed);
    expect(manager!.snapshot().status).toBe("online");
    expect(request.mock.calls.filter(([url]) => url.endsWith("/v1/auth/refresh"))).toHaveLength(1);
  });

  it("adopts another tab's renewal without disconnecting or reverting to an older token", async () => {
    const old = oidcToken(864000);
    const renewed = oidcToken(950400);
    localStorage.setItem("ait.access-token", old);
    manager = await (await import("./browser-account.web")).getBrowserAccount();
    await vi.advanceTimersByTimeAsync(1); // virtual time
    const suspend = vi.spyOn(manager, "suspend");
    for (const value of [renewed, old]) {
      localStorage.setItem("ait.access-token", value);
      window.dispatchEvent(new StorageEvent("storage", { key: "ait.access-token" }));
    }
    expect(suspend).not.toHaveBeenCalled();
    expect(localStorage.getItem("ait.access-token")).toBe(renewed);
    await manager.logout();
    expect(request).toHaveBeenCalledWith(
      `${location.origin}/api/v1/node-sessions/session`,
      expect.objectContaining({
        method: "DELETE",
        headers: expect.objectContaining({ Authorization: `Bearer ${renewed}` }),
      }),
    );
  });

  it.each([
    ["another login by the same user", "other", "user"],
    ["a different user", "login", "other"],
    ["a logout", "", ""],
  ])("disconnects on %s in another tab", async (_case, session, subject) => {
    localStorage.setItem("ait.access-token", oidcToken(864000));
    manager = await (await import("./browser-account.web")).getBrowserAccount();
    const suspend = vi.spyOn(manager, "suspend");
    const reload = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, reload } as Location);
    const replacement = session ? oidcToken(950400, session, subject) : null;
    if (replacement) localStorage.setItem("ait.access-token", replacement);
    else localStorage.removeItem("ait.access-token");
    window.dispatchEvent(new StorageEvent("storage", { key: "ait.access-token" }));
    await vi.advanceTimersByTimeAsync(1); // virtual time
    expect(suspend).toHaveBeenCalledOnce();
    expect(reload).toHaveBeenCalledOnce();
    expect(localStorage.getItem("ait.access-token")).toBe(replacement);
  });
});

describe("browser console account lifecycle", () => {
  it("publishes account changes to subscribers until they unsubscribe", async () => {
    localStorage.setItem("ait.access-token", token());
    const { getBrowserAccount, subscribeBrowserAccount } = await import("./browser-account.web");
    const listener = vi.fn();
    const unsubscribe = subscribeBrowserAccount(listener);
    manager = await getBrowserAccount();
    await vi.advanceTimersByTimeAsync(1);
    expect(listener).toHaveBeenLastCalledWith(
      expect.objectContaining({ center: `${location.origin}/api` }),
    );

    unsubscribe();
    listener.mockClear();
    await manager.logout();
    expect(listener).not.toHaveBeenCalled();
  });

  it("limits relay transports and forgets released ones", async () => {
    const { registerBrowserAccountTransport } = await import("./browser-account.web");
    const releases = Array.from({ length: 16 }, () => registerBrowserAccountTransport(() => {}));
    expect(() => registerBrowserAccountTransport(() => {})).toThrow(
      "Too many account relay connections.",
    );
    releases[0]!();
    expect(() => registerBrowserAccountTransport(() => {})).not.toThrow();
  });

  it("refreshes when the page comes back online or regains focus", async () => {
    localStorage.setItem("ait.access-token", token());
    manager = await (await import("./browser-account.web")).getBrowserAccount();
    const refresh = vi.spyOn(manager, "refresh").mockResolvedValue(undefined as never);

    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("focus"));
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("ignores unrelated storage changes", async () => {
    localStorage.setItem("ait.access-token", token());
    manager = await (await import("./browser-account.web")).getBrowserAccount();
    const suspend = vi.spyOn(manager, "suspend");

    window.dispatchEvent(new StorageEvent("storage", { key: "unrelated" }));
    window.dispatchEvent(new StorageEvent("storage", { key: "ait.access-token" }));
    expect(suspend).not.toHaveBeenCalled();
  });

  it("reloads a page restored from the back-forward cache, and only that page", async () => {
    localStorage.setItem("ait.access-token", token());
    manager = await (await import("./browser-account.web")).getBrowserAccount();
    const reload = vi.fn();
    const location = window.location;
    vi.spyOn(window, "location", "get").mockReturnValue({ ...location, reload } as Location);

    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));
    expect(reload).not.toHaveBeenCalled();

    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    expect(reload).toHaveBeenCalledOnce();
  });

  it("shuts the account down when the page is hidden for good", async () => {
    localStorage.setItem("ait.access-token", token());
    manager = await (await import("./browser-account.web")).getBrowserAccount();
    const shutdown = vi.spyOn(manager, "shutdown");

    window.dispatchEvent(new Event("pagehide"));
    expect(shutdown).toHaveBeenCalledTimes(1);
  });
});
