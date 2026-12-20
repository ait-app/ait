import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AccountSessionManager,
  accountSubject,
  normalizeCenter,
  DEFAULT_ACCOUNT_CENTER,
  GLOBAL_ACCOUNT_CENTER,
  readSavedAccountEntry,
  type AccountDependencies,
  type SavedAccount,
} from "./account-session.js";
import { createHash } from "node:crypto";
import { centerLink, hubFixture } from "../test/hub.js";
import { HUB_CENTER_FEATURES, HUB_FEATURES } from "./hub/frame.js";

afterEach(() => vi.useRealTimers());

describe("account deletion", () => {
  it("deletes the signed-in account before clearing credentials, connections and daemon leases", async () => {
    const f = fixture();
    await f.login();
    f.http.mockClear();
    vi.mocked(f.deps.save).mockClear();
    vi.mocked(f.deps.closeTransports).mockClear();
    let finish!: (response: Response) => void;
    f.http.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = f.manager.deleteAccount();
    expect(f.http).toHaveBeenCalledExactlyOnceWith(
      "https://aitapp.cn/api/v1/me",
      expect.objectContaining({
        method: "DELETE",
        headers: expect.objectContaining({ Authorization: "Bearer private-jwt" }),
      }),
    );
    expect(f.http.mock.calls[0]?.[1]?.body).toBeUndefined();
    expect(f.deps.save).not.toHaveBeenCalled();
    expect(f.deps.closeTransports).not.toHaveBeenCalled();
    expect(f.manager.snapshot().status).toBe("online");
    finish(new Response(null, { status: 204 }));
    await expect(pending).resolves.toBe(true);
    expect(f.deps.save).toHaveBeenLastCalledWith(null);
    expect(f.deps.closeTransports).toHaveBeenCalledOnce();
    expect(f.manager.snapshot()).toMatchObject({
      status: "logged_out",
      hosts: [],
      selected: null,
      synchronizedHosts: [],
    });
    f.http.mockClear();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.http).not.toHaveBeenCalled();
  });

  it("uses the signed-in custom service address", async () => {
    const f = fixture();
    await f.manager.restore({
      center: "https://custom.test/api",
      token: "saved-jwt",
      name: "Me",
      expiresAt: Date.now() + 60_000,
    });
    await f.manager.deleteAccount();
    expect(f.http).toHaveBeenCalledExactlyOnceWith(
      "https://custom.test/api/v1/me",
      expect.objectContaining({
        method: "DELETE",
        headers: expect.objectContaining({ Authorization: "Bearer saved-jwt" }),
      }),
    );
  });

  it.each(["server", "network"])("preserves the session after a %s failure", async (failure) => {
    const f = fixture();
    await f.login();
    const snapshot = f.manager.snapshot();
    vi.mocked(f.deps.save).mockClear();
    vi.mocked(f.deps.closeTransports).mockClear();
    if (failure === "server")
      f.http.mockResolvedValueOnce(
        Response.json(
          { error: { code: "unavailable", message: "Try again later" } },
          { status: 503 },
        ),
      );
    else f.http.mockRejectedValueOnce(new Error("Network unavailable"));
    await expect(f.manager.deleteAccount()).rejects.toThrow(
      failure === "server" ? "Try again later" : "Network unavailable",
    );
    expect(f.manager.snapshot()).toEqual(snapshot);
    expect(f.deps.save).not.toHaveBeenCalled();
    expect(f.deps.closeTransports).not.toHaveBeenCalled();
    await f.manager.logout();
  });

  it("opens browser confirmation when the service requires it and keeps the session", async () => {
    const f = fixture();
    const openUrl = vi.fn(async () => undefined);
    f.deps.openUrl = openUrl;
    await f.manager.restore({
      center: "https://custom.test/api",
      token: "saved-jwt",
      name: "Me",
      expiresAt: Date.now() + 60_000,
    });
    vi.mocked(f.deps.save).mockClear();
    vi.mocked(f.deps.closeTransports).mockClear();
    f.http.mockResolvedValueOnce(
      Response.json(
        { error: { code: "browser_confirmation_required", message: "Use the browser" } },
        { status: 403 },
      ),
    );
    await expect(f.manager.deleteAccount()).resolves.toBe(false);
    expect(openUrl).toHaveBeenCalledExactlyOnceWith(
      "https://custom.test/api/v1/auth/delete/authorize",
    );
    expect(f.deps.save).not.toHaveBeenCalled();
    expect(f.deps.closeTransports).not.toHaveBeenCalled();
    expect(f.manager.snapshot()).toMatchObject({ status: "connecting", name: "Me" });
    await f.manager.logout();
  });

  it("reports browser confirmation as an error when no browser is available", async () => {
    const f = fixture();
    await f.login();
    f.http.mockResolvedValueOnce(
      Response.json(
        { error: { code: "browser_confirmation_required", message: "Use the browser" } },
        { status: 403 },
      ),
    );
    await expect(f.manager.deleteAccount()).rejects.toThrow("Use the browser");
    expect(f.manager.snapshot().status).not.toBe("logged_out");
    await f.manager.logout();
  });

  it("requires a signed-in account and ignores a delayed response after an account switch", async () => {
    const f = fixture();
    await expect(f.manager.deleteAccount()).rejects.toThrow("Sign in first");
    expect(f.http).not.toHaveBeenCalled();
    await f.login();
    let finish!: (response: Response) => void;
    f.http.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = f.manager.deleteAccount();
    await f.manager.logout();
    await f.manager.restore({
      center: "https://other.test/api",
      token: "other-jwt",
      name: "Other",
      expiresAt: Date.now() + 60_000,
    });
    const rejected = expect(pending).rejects.toThrow("The account changed");
    finish(new Response(null, { status: 204 }));
    await rejected;
    expect(f.manager.snapshot()).toMatchObject({ status: "connecting", name: "Other" });
    await f.manager.logout();
  });
});

describe("account information", () => {
  it("reads the login identity and account expiry without exposing credentials", async () => {
    const f = fixture();
    await f.login();
    f.http.mockClear();
    f.http.mockResolvedValueOnce(
      Response.json({
        email: "me@example.test",
        display_name: "Nickname",
        expires_at: "2027-01-01T00:00:00Z",
        auth_subject: "private-subject",
      }),
    );
    expect(await f.manager.getAccountInfo()).toEqual({
      loginName: "me@example.test",
      expiresAt: "2027-01-01T00:00:00Z",
    });
    expect(f.http).toHaveBeenCalledExactlyOnceWith(
      "https://aitapp.cn/api/v1/me",
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: "Bearer private-jwt" }),
      }),
    );
    await f.manager.logout();
  });

  it("supports phone-only accounts with unlimited access", async () => {
    const f = fixture();
    await f.login();
    f.http.mockResolvedValueOnce(
      Response.json({
        phone_number: "+8613800000000",
        expires_at: null,
      }),
    );
    expect(await f.manager.getAccountInfo()).toEqual({
      loginName: "+8613800000000",
      expiresAt: null,
    });
    await f.manager.logout();
  });

  it("rejects information from a previous account after logout", async () => {
    const f = fixture();
    await f.login();
    let finish!: (value: Response) => void;
    f.http.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = f.manager.getAccountInfo();
    await f.manager.logout();
    const rejected = expect(pending).rejects.toThrow("The account changed");
    finish(Response.json({ email: "old@example.test", expires_at: null }));
    await rejected;
    await expect(f.manager.getAccountInfo()).rejects.toThrow("Sign in first");
  });

  it("keeps the saved account and the snapshot on the expiry the service reports", async () => {
    const f = fixture();
    await f.login();
    expect(f.manager.snapshot().accountExpiresAt).toBeNull();
    f.deps.save.mockClear();
    vi.mocked(f.deps.notify).mockClear();

    f.http.mockResolvedValueOnce(
      Response.json({ email: "me@example.test", expires_at: "2020-01-01T00:00:00Z" }),
    );
    await f.manager.getAccountInfo();
    expect(f.manager.snapshot().accountExpiresAt).toBe("2020-01-01T00:00:00Z");
    expect(f.deps.notify).toHaveBeenLastCalledWith(
      expect.objectContaining({ accountExpiresAt: "2020-01-01T00:00:00Z" }),
    );
    expect(f.deps.save).toHaveBeenLastCalledWith(
      expect.objectContaining({ accountExpiresAt: "2020-01-01T00:00:00Z" }),
    );

    // The same answer again changes nothing.
    f.deps.save.mockClear();
    vi.mocked(f.deps.notify).mockClear();
    f.http.mockResolvedValueOnce(
      Response.json({ email: "me@example.test", expires_at: "2020-01-01T00:00:00Z" }),
    );
    await f.manager.getAccountInfo();
    expect(f.deps.save).not.toHaveBeenCalled();
    expect(f.deps.notify).not.toHaveBeenCalled();
    await f.manager.logout();
  });

  it("rejects an invalid account expiry", async () => {
    const f = fixture();
    await f.login();
    f.http.mockResolvedValueOnce(
      Response.json({ email: "me@example.test", expires_at: "invalid" }),
    );
    await expect(f.manager.getAccountInfo()).rejects.toThrow("invalid account information");
    await f.manager.logout();
  });
});

describe("direct share invitations", () => {
  const share = "55555555-5555-4555-8555-555555555555";
  const center = "https://aitapp.cn/api";
  const token = "a".repeat(64);
  it("only offers device binding for exactly one accepted direct recipient", async () => {
    const f = fixture();
    await f.login();
    f.http.mockClear();
    const user_id = "88888888-8888-4888-8888-888888888888";
    for (const recipients of [[], [{ user_id }, { user_id: share }], [{}], [{ user_id: "bad" }]]) {
      f.http.mockResolvedValueOnce(Response.json({ recipients }));
      await expect(f.manager.soleShareRecipient(center, share)).resolves.toBeNull();
    }
    f.http.mockResolvedValueOnce(Response.json({ recipients: [{ user_id }] }));
    await expect(f.manager.soleShareRecipient(center, share)).resolves.toBe(user_id);
    expect(f.http).toHaveBeenLastCalledWith(
      `${center}/v1/shares/${share}/recipients`,
      expect.objectContaining({ method: "GET" }),
    );
    await expect(f.manager.soleShareRecipient(center, "../bad")).rejects.toThrow(
      "Invalid share ID",
    );
    await expect(f.manager.soleShareRecipient("https://other.test", share)).rejects.toThrow(
      "service changed",
    );
    expect(f.http).toHaveBeenCalledTimes(5);
    await f.manager.logout();
  });

  it.each([
    [" @alice ", { username: "alice" }],
    ["alice", { username: "alice" }],
    ["alice@example.test", { email: "alice@example.test" }],
  ])("issues a link for %s using the current account", async (recipient, invitee) => {
    const f = fixture();
    await f.login();
    f.http.mockClear();
    f.http.mockResolvedValueOnce(Response.json({ token }, { status: 201 }));
    await expect(f.manager.createShareInvitation(center, share, recipient)).resolves.toBe(
      `https://aitapp.cn/dash/share-invite#${token}`,
    );
    expect(f.http).toHaveBeenCalledExactlyOnceWith(
      `${center}/v1/shares/${share}/invitations`,
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify(invitee),
        headers: expect.objectContaining({ Authorization: "Bearer private-jwt" }),
      }),
    );
    await f.manager.logout();
  });

  it("uses the selected official endpoint when a saved share names the other one", async () => {
    const { manager, http } = fixture();
    await manager.restore({
      center: GLOBAL_ACCOUNT_CENTER,
      token: "saved-jwt",
      name: "Me",
      expiresAt: Date.now() + 60_000,
    });
    http.mockResolvedValueOnce(Response.json({ token }, { status: 201 }));

    await expect(manager.createShareInvitation(center, share, "alice")).resolves.toBe(
      `https://hub.ait-app.com/dash/share-invite#${token}`,
    );

    expect(http).toHaveBeenCalledExactlyOnceWith(
      `${GLOBAL_ACCOUNT_CENTER}/v1/shares/${share}/invitations`,
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: "Bearer saved-jwt" }),
      }),
    );
    await manager.logout();
  });

  it("checks the center and share ID, and rejects malformed issued tokens", async () => {
    const f = fixture();
    await f.login();
    f.http.mockClear();
    await expect(
      f.manager.createShareInvitation("https://other.test/api", share, "alice"),
    ).rejects.toThrow("account service changed");
    await expect(f.manager.createShareInvitation(center, "../other", "alice")).rejects.toThrow(
      "Invalid share ID",
    );
    expect(f.http).not.toHaveBeenCalled();

    f.http.mockResolvedValueOnce(Response.json({ token: "https://other.test" }));
    await expect(f.manager.createShareInvitation(center, share, "alice")).rejects.toThrow(
      "invalid invitation",
    );
    await f.manager.logout();
  });

  it("does not return a previously authorized link after sign-out", async () => {
    const f = fixture();
    await f.login();
    const reply = Promise.withResolvers<Response>();
    f.http.mockReturnValueOnce(reply.promise);
    const pending = f.manager.createShareInvitation(center, share, "alice");
    await f.manager.logout();
    reply.resolve(Response.json({ token }));
    await expect(pending).rejects.toThrow("The account changed");
  });
});

it("does not import Hosts from a link to a different account center", async () => {
  const f = fixture();
  const h = hubFixture();
  f.manager.attachHub(h.link);
  await f.login();
  await h.online();
  expect(f.manager.snapshot()).toMatchObject({ hosts: [], stale: true });
  h.link.stop();
  await f.manager.logout();
});

describe("account center domain migration", () => {
  it.each([
    "",
    "https://dash.ait-app.com:8443/api",
    " https://DASH.ait-app.com:8443/api/ ",
    "https://aitapp.cn:8443/api",
    " https://AITAPP.cn:8443/api/ ",
    "https://aitapp.cn/api",
    "https://aitapp.cn:443/api",
  ])("uses the new official endpoint for %j", (center) => {
    expect(normalizeCenter(center)).toBe("https://aitapp.cn/api");
  });

  it.each([
    "https://custom.test:9443/ait/api",
    "https://dash.ait-app.com/api",
    "https://dash.ait-app.com:8443/custom/api",
    "https://dash.ait-app.com.example.test:8443/api",
    "http://127.0.0.1:3000/api",
    "https://aitapp.cn:9443/api",
    "https://aitapp.cn:8443/custom/api",
    "https://aitapp.cn.example.test:8443/api",
  ])("preserves a custom service endpoint: %s", (center) => {
    expect(normalizeCenter(center)).toBe(center);
  });

  it.each([
    "http://aitapp.cn:8443/api",
    "https://user:password@aitapp.cn:8443/api",
    "https://aitapp.cn:8443/api?token=secret",
    "https://aitapp.cn:8443/api#fragment",
    "http://dash.ait-app.com:8443/api",
    "https://user:password@dash.ait-app.com:8443/api",
    "https://dash.ait-app.com:8443/api?token=secret",
    "https://dash.ait-app.com:8443/api#fragment",
  ])("still rejects invalid service URLs before migration: %s", (center) => {
    expect(() => normalizeCenter(center)).toThrow();
  });

  it.each(["https://dash.ait-app.com:8443/api", "https://aitapp.cn:8443/api"])(
    "restores %s and uses the new origin for API, saved state and relay",
    async (center) => {
      const { manager, http, deps } = fixture();
      const saved = {
        center,
        token: "saved-jwt",
        expiresAt: Date.now() + 60_000,
        name: "Me",
        nodeSessionId: "old",
      };
      await manager.restore(saved);
      expect(http.mock.calls[0]).toEqual([
        "https://aitapp.cn/api/v1/node-sessions/old",
        expect.objectContaining({ method: "DELETE" }),
      ]);
      await vi.advanceTimersByTimeAsync(1);
      expect(manager.snapshot()).toMatchObject({
        status: "online",
        center: "https://aitapp.cn/api",
      });
      expect(deps.save).toHaveBeenCalledWith(
        expect.objectContaining({
          center: "https://aitapp.cn/api",
          token: saved.token,
          expiresAt: saved.expiresAt,
        }),
      );
      expect(
        http.mock.calls.every(([url]) => String(url).startsWith("https://aitapp.cn/api/")),
      ).toBe(true);
      await manager.logout();
    },
  );
});

/** `hub_features` of the current center. */
const CENTER_FEATURES = [...HUB_CENTER_FEATURES];

/**
 * A signed-out manager whose center advertises every Hub feature, with an attached Hub link run
 * like the apps run it. With `autoHub` the center answers each new connection with a welcome and
 * a full `hosts` snapshot of `hosts`; otherwise tests drive `sockets` themselves.
 */
function fixture(autoHub = true) {
  vi.useFakeTimers();
  const host = {
    host_id: "remote",
    node_id: "other",
    server_id: "server",
    instance_id: "instance",
    name: "Workstation",
    hostname: "ws",
    platform: "linux",
    app_version: "1.0",
    state: "online",
    offline_since: null,
    f: [] as string[],
  };
  const hosts: object[] = [host];
  const center = { features: CENTER_FEATURES as unknown };
  let leaseExpired = false;
  let tickets = 0;
  const http = vi.fn(async (url: string | URL | Request, _options?: RequestInit) => {
    const path = String(url);
    const features = center.features === undefined ? {} : { hub_features: center.features };
    if (path.endsWith("/auth/providers"))
      return Response.json({ authing_enabled: true, native_login_enabled: true });
    if (path.endsWith("/auth/client/exchange"))
      return Response.json({
        access_token: "private-jwt",
        expires_in: 3600,
        user: { email: "me@example.test" },
      });
    if (path.endsWith("/nodes/register"))
      return Response.json({
        node_id: "client",
        node_session_id: "lease",
        host_id: null,
        control_required: false,
        ...features,
        hub_ticket: "e".repeat(64),
        hub_path: "/v1/hub",
        hub_expires_in_seconds: 30,
        hub_ep: "access",
      });
    // An expired lease surfaces on whichever request uses the node session first.
    if ((path.endsWith("/renew") || path.endsWith("/hub-tickets")) && leaseExpired) {
      leaseExpired = false;
      return Response.json({ error: { code: "node_session_expired" } }, { status: 401 });
    }
    if (path.endsWith("/hub-tickets"))
      return Response.json({
        hub_ticket: (++tickets).toString(16).padStart(64, "0"),
        hub_path: "/v1/hub",
        protocol: "ait-hub-v1",
        ...features,
      });
    return new Response(null, { status: 204 });
  });
  let hubPaused = false;
  const { link, sockets, socket, ...hub } = centerLink(
    () => manager.openHubTicket(),
    () => hosts,
  );
  hub.center.auto = autoHub;
  let sequence = 0;
  const deps: AccountDependencies = {
    installationId: "stable-mobile-installation",
    deviceName: "Phone",
    platform: "android",
    appVersion: "test",
    randomUUID: () => `uuid-${++sequence}`,
    fetch: http,
    browserLogin: {
      randomSecret: () => "b".repeat(64),
      challenge: async (value) => createHash("sha256").update(value).digest("base64url"),
      open: async (_build, state) => ({
        redirectUri: "ait://auth/callback",
        url: `ait://auth/callback?state=${state}&code=${"c".repeat(64)}`,
      }),
    },
    save: vi.fn(async () => undefined),
    // Like the apps: the link runs while signed in and only pauses in the background.
    notify: vi.fn((snapshot) => {
      if (snapshot.status === "logged_out") link.stop();
      else if (hubPaused) link.pause();
      else link.start();
    }),
    closeTransports: vi.fn(),
  };
  const manager = new AccountSessionManager(deps);
  manager.attachHub(link);
  const login = async () => {
    await manager.loginWithBrowser("");
    await vi.advanceTimersByTimeAsync(1);
  };
  const calls = (suffix: string) =>
    http.mock.calls.filter(([url]) => String(url).endsWith(suffix)).length;
  return {
    manager,
    http,
    deps,
    host,
    hosts,
    center,
    link,
    sockets,
    socket,
    login,
    calls,
    expireLease: () => {
      leaseExpired = true;
    },
    /** The native app moving to the background: the socket closes and the account suspends. */
    background() {
      hubPaused = true;
      link.pause();
      manager.suspend();
    },
    foreground() {
      hubPaused = false;
      manager.resume();
      link.start();
    },
  };
}

describe("Authing login renewal", () => {
  function setup() {
    const f = fixture();
    const now = Math.floor(Date.now() / 1000);
    const jwt = (seconds: number, session = "login", sub = "subject") => {
      const payload = { sub, oidc_session: session, exp: now + seconds };
      return `header.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.signature`;
    };
    const original = f.http.getMockImplementation()!;
    const initial = {
      center: DEFAULT_ACCOUNT_CENTER,
      centerUserId: "user",
      token: jwt(90),
      expiresAt: (now + 90) * 1000,
      name: "Me",
    };
    const user = { id: "user", email: "me@example.test" };
    const renewal = (token = jwt(3600)) =>
      Response.json({ access_token: token, expires_in: 3600, user });
    const refresh = vi.fn(async () => renewal());
    const providers = {
      authing_enabled: true,
      native_login_enabled: true,
      session_refresh_enabled: true,
    };
    f.http.mockImplementation(async (url, options) => {
      if (String(url).endsWith("/auth/providers")) return Response.json(providers);
      if (String(url).endsWith("/auth/client/exchange"))
        return Response.json({ access_token: initial.token, expires_in: 90, user });
      if (String(url).endsWith("/auth/refresh")) return refresh();
      return original(url, options);
    });
    return { ...f, jwt, initial, refresh, renewal, providers, save: vi.mocked(f.deps.save) };
  }

  it("extends an online Hub node once and keeps its login past the original expiry", async () => {
    const f = setup();
    await f.login();
    await vi.advanceTimersByTimeAsync(59_000); // virtual time
    expect(f.refresh).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(35_000); // virtual time
    expect(f.refresh).toHaveBeenCalledOnce();
    expect(f.calls("/renew")).toBe(1);
    expect(f.http).toHaveBeenCalledWith(
      `${DEFAULT_ACCOUNT_CENTER}/v1/node-sessions/lease/renew`,
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: `Bearer ${f.jwt(3600)}` }),
      }),
    );
    expect(f.calls("/nodes/register")).toBe(1);
    expect(f.manager.snapshot().status).toBe("online");
    expect(f.save).toHaveBeenLastCalledWith(
      expect.objectContaining({ token: f.jwt(3600), nodeSessionId: "lease" }),
    );
    await f.manager.logout();
  });

  it("retries a cooldown reissue before a short restored login expires", async () => {
    const f = setup();
    vi.setSystemTime(Date.now() + 40_000);
    f.refresh.mockResolvedValueOnce(f.renewal(f.initial.token));
    await f.manager.restore(f.initial);
    await vi.advanceTimersByTimeAsync(51_000); // virtual time
    expect(f.refresh).toHaveBeenCalledTimes(2);
    expect(f.calls("/renew")).toBe(1);
    expect(f.manager.snapshot().status).toBe("online");
    await f.manager.logout();
  });

  it("coalesces foreground checks and ignores an answer received after logout", async () => {
    const f = setup();
    let finish!: (res: Response) => void;
    f.refresh.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await f.manager.restore(f.initial);
    await vi.advanceTimersByTimeAsync(1); // virtual time
    f.manager.refresh();
    f.manager.refresh();
    expect(f.refresh).toHaveBeenCalledOnce();
    const logout = f.manager.logout();
    finish(f.renewal());
    await logout;
    expect(f.save).toHaveBeenCalledExactlyOnceWith(null);
    expect(f.calls("/nodes/register")).toBe(0);
  });

  it("keeps the existing login through an outage and retries a failed save without rotating twice", async () => {
    const f = setup();
    f.refresh.mockRejectedValueOnce(new Error("offline"));
    await f.manager.restore(f.initial);
    await vi.advanceTimersByTimeAsync(1); // virtual time
    expect(f.manager.snapshot().status).toBe("online");
    expect(f.save).toHaveBeenLastCalledWith(expect.objectContaining({ token: f.initial.token }));
    f.save.mockRejectedValueOnce(new Error("locked"));
    await vi.advanceTimersByTimeAsync(10_000); // virtual time
    expect(f.refresh).toHaveBeenCalledTimes(2);
    expect(f.save).toHaveBeenCalledTimes(3);
    expect(f.save).toHaveBeenLastCalledWith(expect.objectContaining({ token: f.jwt(3600) }));
    expect(f.calls("/renew")).toBe(1);
    await f.manager.logout();
  });

  it.each(["disabled", "unavailable"])(
    "keeps a valid %s login until its own expiry",
    async (reason) => {
      const f = setup();
      f.providers.session_refresh_enabled = reason !== "disabled";
      f.refresh.mockResolvedValueOnce(
        Response.json({ error: { code: "session_refresh_unavailable" } }, { status: 409 }),
      );
      await f.manager.restore(f.initial);
      await vi.advanceTimersByTimeAsync(85_000); // virtual time
      expect(f.manager.snapshot().status).toBe("online");
      expect(f.refresh).toHaveBeenCalledTimes(reason === "disabled" ? 0 : 1);
      await vi.advanceTimersByTimeAsync(10_000); // virtual time
      expect(f.save).toHaveBeenLastCalledWith(null);
      expect(f.manager.snapshot().status).toBe("logged_out");
    },
  );

  it("signs out on a revoked login before attempting device registration", async () => {
    const f = setup();
    f.refresh.mockResolvedValueOnce(
      Response.json({ error: { code: "unauthorized" } }, { status: 401 }),
    );
    await f.manager.restore(f.initial);
    await vi.advanceTimersByTimeAsync(1); // virtual time
    expect(f.save).toHaveBeenLastCalledWith(null);
    expect(f.calls("/nodes/register")).toBe(0);
    expect(f.manager.snapshot().status).toBe("logged_out");
  });

  it("ignores a different login and retries an expired ticket request with the adopted bearer", async () => {
    const f = setup();
    f.refresh.mockResolvedValueOnce(f.renewal(f.jwt(3600, "different")));
    await f.manager.restore(f.initial);
    await vi.advanceTimersByTimeAsync(1); // virtual time
    expect(f.save).toHaveBeenLastCalledWith(expect.objectContaining({ token: f.initial.token }));
    expect(f.manager.adoptRenewedToken(f.jwt(3600, "login", "other"))).toBe(false);
    f.http.mockImplementationOnce(async () => {
      f.manager.adoptRenewedToken(f.jwt(7200));
      return Response.json({ error: { code: "token_expired" } }, { status: 401 });
    });
    await f.manager.openHubTicket();
    expect(f.http).toHaveBeenLastCalledWith(
      expect.stringContaining("/hub-tickets"),
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: `Bearer ${f.jwt(7200)}` }),
      }),
    );
    expect(f.manager.adoptRenewedToken(f.jwt(3600))).toBe(false);
    await f.manager.logout();
  });
});

function browserFixture() {
  const context = fixture();
  const original = context.http.getMockImplementation()!;
  let count = 0;
  const open = vi.fn(async (build: (uri: string) => string) => {
    const redirectUri = "ait://auth/callback";
    const url = new URL(build(redirectUri));
    expect(url.searchParams.get("redirect_uri")).toBe(redirectUri);
    expect(url.searchParams.get("code_challenge")).toBe(
      createHash("sha256").update("b".repeat(64)).digest("base64url"),
    );
    return {
      redirectUri,
      url: `${redirectUri}?state=${url.searchParams.get("state")}&code=${"c".repeat(64)}`,
    };
  });
  context.deps.browserLogin = {
    randomSecret: () => (++count === 1 ? "a" : "b").repeat(64),
    challenge: async (value) => createHash("sha256").update(value).digest("base64url"),
    open,
  };
  context.http.mockImplementation((url, options) => {
    if (String(url).endsWith("/auth/providers"))
      return Promise.resolve(Response.json({ authing_enabled: true, native_login_enabled: true }));
    if (String(url).endsWith("/auth/client/exchange"))
      return Promise.resolve(
        Response.json({
          access_token: "browser-jwt",
          expires_in: 3600,
          user: {
            id: "center-user",
            email: "browser@example.test",
            expires_at: "2030-01-01T00:00:00Z",
          },
        }),
      );
    return original(url, options);
  });
  return { ...context, open };
}

describe("hosted account login", () => {
  it.each([
    { status: 404, options: {} },
    { status: 404, options: "<html>Not Found</html>" },
    { status: 200, options: {} },
    { status: 200, options: { authing_enabled: true, native_login_enabled: false } },
    { status: 200, options: { authing_enabled: false, native_login_enabled: true } },
  ])(
    "rejects unsupported services without a password fallback: %j",
    async ({ status, options }) => {
      const { manager, http, deps, open } = browserFixture();
      await manager.restore({
        center: "https://saved.test/api",
        token: "saved-token",
        expiresAt: Date.now() + 3600_000,
        name: "Saved account",
      });
      http.mockResolvedValueOnce(
        typeof options === "string"
          ? new Response(options, { status, headers: { "Content-Type": "text/html" } })
          : Response.json(options, { status }),
      );
      await expect(manager.loginWithBrowser("https://other.test/api")).rejects.toThrow(
        "Update the service or choose another service URL",
      );
      expect(http).toHaveBeenCalledExactlyOnceWith(
        "https://other.test/api/v1/auth/providers",
        expect.objectContaining({ method: "GET" }),
      );
      expect(open).not.toHaveBeenCalled();
      expect(deps.save).not.toHaveBeenCalled();
      expect(manager.snapshot()).toMatchObject({
        center: "https://saved.test/api",
        name: "Saved account",
      });
      await manager.logout();
    },
  );

  it("reports discovery failure and allows retrying browser login", async () => {
    const { manager, http, deps, open } = browserFixture();
    http.mockRejectedValueOnce(new TypeError("Network request failed"));
    await expect(manager.loginWithBrowser("")).rejects.toThrow("Network request failed");
    expect(open).not.toHaveBeenCalled();
    expect(deps.save).not.toHaveBeenCalled();
    await manager.loginWithBrowser("");
    expect(manager.snapshot().name).toBe("browser@example.test");
    expect(manager.snapshot().centerUserId).toBe("center-user");
    expect(http.mock.calls.some(([url]) => String(url).endsWith("/auth/login"))).toBe(false);
    await manager.logout();
  });

  it.each(["android", "ios", "darwin"])(
    "accepts a phone-only session on %s and discovers hosts",
    async (platform) => {
      const { manager, http, deps } = browserFixture();
      deps.platform = platform;
      const original = http.getMockImplementation()!;
      http.mockImplementation((url, options) =>
        String(url).endsWith("/auth/client/exchange")
          ? Promise.resolve(
              Response.json({
                access_token: "phone-jwt",
                expires_in: 3600,
                user: { email: null, phone_number: "+8613800138000", display_name: null },
              }),
            )
          : original(url, options),
      );
      await manager.loginWithBrowser("");
      await vi.advanceTimersByTimeAsync(1);
      expect(manager.snapshot()).toMatchObject({ name: "+8613800138000", status: "online" });
      expect(manager.snapshot().hosts).toHaveLength(1);
      expect(deps.save).toHaveBeenCalledWith(
        expect.objectContaining({ token: "phone-jwt", name: "+8613800138000" }),
      );
      await manager.logout();
    },
  );

  it.each([
    {},
    { email: null },
    { phone_number: {} },
    { phone_number: " " },
    { display_name: "Name only" },
  ])("rejects a session without a usable contact: %j", async (user) => {
    const { manager, http, deps } = browserFixture();
    const original = http.getMockImplementation()!;
    http.mockImplementation((url, options) =>
      String(url).endsWith("/auth/client/exchange")
        ? Promise.resolve(Response.json({ access_token: "jwt", expires_in: 3600, user }))
        : original(url, options),
    );
    await expect(manager.loginWithBrowser("")).rejects.toThrow("invalid login session");
    expect(vi.mocked(deps.save).mock.calls.every(([value]) => value === null)).toBe(true);
  });

  it("keeps the renewal explanation after an expired account is signed out", async () => {
    const { manager, http, deps } = browserFixture();
    const original = http.getMockImplementation()!;
    http.mockImplementation((url, options) =>
      String(url).endsWith("/nodes/register")
        ? Promise.resolve(
            Response.json(
              {
                error: {
                  code: "account_expired",
                  message: "Account expired; contact your administrator to renew access.",
                },
              },
              { status: 401 },
            ),
          )
        : original(url, options),
    );
    await manager.loginWithBrowser("");
    await vi.advanceTimersByTimeAsync(1);
    expect(manager.snapshot()).toMatchObject({
      status: "logged_out",
      error: expect.stringContaining("renew"),
    });
    expect(deps.save).toHaveBeenLastCalledWith(null);
  });
  it("works with the native AbortSignal without throwIfAborted", async () => {
    const { manager } = browserFixture();
    const PlatformAbortController = class extends AbortController {
      constructor() {
        super();
        Object.defineProperty(this.signal, "throwIfAborted", { value: undefined });
      }
    };
    vi.stubGlobal("AbortController", PlatformAbortController);
    try {
      await manager.loginWithBrowser("");
      expect(manager.snapshot().name).toBe("browser@example.test");
      await manager.logout();
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("exchanges native PKCE, persists only the AIT session and discovers hosts", async () => {
    const { manager, deps, http } = browserFixture();
    expect((await manager.loginWithBrowser("")).loginPending).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const exchange = http.mock.calls.find(([url]) => String(url).endsWith("/client/exchange"))!;
    expect(JSON.parse(String(exchange[1]?.body))).toEqual({
      code: "c".repeat(64),
      code_verifier: "b".repeat(64),
    });
    expect(manager.snapshot()).toMatchObject({
      status: "online",
      name: "browser@example.test",
      accountExpiresAt: "2030-01-01T00:00:00Z",
      loginPending: false,
    });
    expect(JSON.stringify(manager.snapshot())).not.toContain("browser-jwt");
    expect(JSON.stringify(vi.mocked(deps.save).mock.calls)).not.toContain("b".repeat(64));
    await manager.logout();
  });
  it("keeps browser login alive while Android backgrounds for the system browser", async () => {
    const { manager, open } = browserFixture();
    const original = open.getMockImplementation()!;
    open.mockImplementation(async (build) => {
      manager.suspend();
      const response = await original(build);
      manager.resume();
      return response;
    });
    await manager.loginWithBrowser("");
    expect(manager.snapshot().name).toBe("browser@example.test");
    await manager.logout();
  });
  it("rejects a foreign callback without exchanging it", async () => {
    const { manager, open, http } = browserFixture();
    open.mockResolvedValue({
      redirectUri: "ait://auth/callback",
      url: `ait://auth/callback?state=wrong&code=${"c".repeat(64)}`,
    });
    await expect(manager.loginWithBrowser("")).rejects.toThrow("callback is invalid");
    expect(http.mock.calls.some(([url]) => String(url).endsWith("/client/exchange"))).toBe(false);
    expect(manager.snapshot()).toMatchObject({ status: "logged_out", loginPending: false });
  });
  it.each(["cancel", "timeout"])(
    "ends browser login on %s before accepting credentials",
    async (reason) => {
      const { manager, deps } = browserFixture();
      deps.browserLogin!.open = async (_build, _state, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
        });
      const pending = manager.loginWithBrowser("");
      const failure = expect(pending).rejects.toThrow("cancelled");
      await vi.advanceTimersByTimeAsync(0);
      expect(manager.snapshot().loginPending).toBe(true);
      if (reason === "cancel") manager.cancelLogin();
      else await vi.advanceTimersByTimeAsync(10 * 60_000);
      await failure;
      expect(manager.snapshot()).toMatchObject({ status: "logged_out", loginPending: false });
    },
  );
});

describe("client-only account lifecycle", () => {
  it("keeps host transports open when another host is selected or deselected", async () => {
    const { manager, deps, login, host, hosts } = fixture();
    hosts.push({ ...host, host_id: "another", node_id: "another-node" });
    await login();
    vi.mocked(deps.closeTransports).mockClear();
    await manager.select("remote");
    await manager.select("another");
    await manager.select(null);
    expect(deps.closeTransports).not.toHaveBeenCalled();
    await manager.logout();
    expect(deps.closeTransports).toHaveBeenCalledOnce();
  });

  it("rejects saved hosts from another service before sending account credentials", async () => {
    const { manager, login, http } = fixture();
    await login();
    const count = http.mock.calls.length;
    await expect(
      manager.openHubDownload("remote", "token", "https://other.test/api"),
    ).rejects.toThrow("Sign in to the online service used by this host.");
    expect(http).toHaveBeenCalledTimes(count);
    await manager.logout();
  });

  it("registers Android without publishing a host and discovers hosts over the Hub link", async () => {
    const { manager, http, deps, login, calls } = fixture();
    await login();
    const registration = http.mock.calls.find(([url]) => String(url).endsWith("/nodes/register"))!;
    expect(JSON.parse(String(registration[1]?.body))).toMatchObject({
      runtime: null,
      platform: "android",
      display_name: "Phone",
      installation_id: "stable-mobile-installation",
    });
    expect(manager.snapshot()).toMatchObject({
      status: "online",
      hostOnline: false,
      hosts: [{ host_id: "remote", online: true, hub_online: true }],
      selected: null,
    });
    expect(http.mock.calls.some(([url]) => String(url).includes("relay-sessions"))).toBe(false);
    // The link holds the node lease; nothing renews it over HTTP.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls("/renew")).toBe(0);
    expect(JSON.stringify(manager.snapshot())).not.toContain("private-jwt");
    expect(JSON.stringify(vi.mocked(deps.save).mock.calls)).not.toContain(" secret ");
    await manager.logout();
  });

  it("closes transports on logout and refuses downloads afterwards", async () => {
    const { manager, deps, login } = fixture();
    await login();
    const center = manager.snapshot().center;
    await manager.logout();
    expect(deps.closeTransports).toHaveBeenCalled();
    expect(deps.save).toHaveBeenLastCalledWith(null);
    await expect(manager.openHubDownload("remote", "download-token", center)).rejects.toThrow(
      "Sign in and wait for this device to register.",
    );
  });

  it("lets a hub ticket requested during a cold restore wait for this device's registration", async () => {
    const { manager, calls } = fixture();
    const saved = {
      center: "https://aitapp.cn/api",
      token: "saved-jwt",
      expiresAt: Date.now() + 60_000,
      name: "Me",
    };
    await manager.restore(saved);
    // Saved hosts reconnect before the first registration tick has run.
    expect(calls("/nodes/register")).toBe(0);
    const ticket = manager.openHubTicket();
    await vi.advanceTimersByTimeAsync(1);
    await expect(ticket).resolves.toMatchObject({ centerUrl: saved.center });
    expect(calls("/nodes/register")).toBe(1);
    await manager.logout();
  });

  it("stops waiting for registration when the account signs out or the wait times out", async () => {
    const { manager, http } = fixture();
    const saved = {
      center: "https://aitapp.cn/api",
      token: "saved-jwt",
      expiresAt: Date.now() + 60_000,
      name: "Me",
    };
    const original = http.getMockImplementation()!;
    http.mockImplementation((url, options) =>
      String(url).endsWith("/nodes/register")
        ? Promise.resolve(Response.json({ error: { code: "unavailable" } }, { status: 503 }))
        : original(url, options),
    );
    await manager.restore(saved);
    const timedOut = manager.openHubTicket();
    const timedOutResult = expect(timedOut).rejects.toThrow("wait for this device to register");
    await vi.advanceTimersByTimeAsync(10_000);
    await timedOutResult;

    const signedOut = manager.openHubTicket();
    const signedOutResult = expect(signedOut).rejects.toThrow("wait for this device to register");
    await manager.logout();
    await signedOutResult;
  });

  it("stops network activity in background and re-registers an expired lease on resume", async () => {
    const { manager, http, deps, login, expireLease, background, foreground } = fixture();
    await login();
    await manager.select("remote");
    expect(manager.snapshot().stale).toBe(false);
    background();
    expect(manager.snapshot().stale).toBe(true);
    const count = http.mock.calls.length;
    // Longer than the link's grace period: the center no longer renews the lease.
    await vi.advanceTimersByTimeAsync(180_000);
    expect(http).toHaveBeenCalledTimes(count);
    await expect(
      manager.openHubDownload("remote", "download-token", manager.snapshot().center),
    ).rejects.toThrow("Sign in and wait for this device to register.");
    expect(deps.closeTransports).toHaveBeenCalled();
    expireLease();
    foreground();
    await vi.advanceTimersByTimeAsync(10);
    expect(http.mock.calls.filter(([url]) => String(url).endsWith("/nodes/register"))).toHaveLength(
      2,
    );
    // The link reconnects after its retry delay with the new registration's ticket.
    await vi.advanceTimersByTimeAsync(1000);
    expect(manager.snapshot()).toMatchObject({
      status: "online",
      stale: false,
      selected: { host_id: "remote" },
    });
    await manager.logout();
  });

  it("keeps registration backoff when recovery of an expired lease fails", async () => {
    const { manager, http, login, expireLease, background, foreground } = fixture();
    await login();
    background();
    await vi.advanceTimersByTimeAsync(180_000);
    const original = http.getMockImplementation()!;
    http.mockImplementation((url, options) =>
      String(url).endsWith("/nodes/register")
        ? Promise.resolve(
            Response.json({ error: { code: "registration_expired" } }, { status: 409 }),
          )
        : original(url, options),
    );
    expireLease();
    foreground();
    await vi.advanceTimersByTimeAsync(10);
    const registrations = () =>
      http.mock.calls.filter(([url]) => String(url).endsWith("/nodes/register"));
    expect(registrations()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(500);
    expect(registrations()).toHaveLength(2);
    expect(manager.snapshot().status).toBe("error");
    await manager.shutdown();
  });

  it("waits for a refresh instead of retrying a full node quota", async () => {
    const { manager, http, login } = fixture();
    const original = http.getMockImplementation()!;
    let full = true;
    http.mockImplementation((url, options) =>
      String(url).endsWith("/nodes/register") && full
        ? Promise.resolve(
            Response.json(
              { error: { code: "node_limit", message: "Account node limit reached" } },
              { status: 409 },
            ),
          )
        : original(url, options),
    );
    const registrations = () =>
      http.mock.calls.filter(([url]) => String(url).endsWith("/nodes/register"));
    await login();
    expect(registrations()).toHaveLength(1);
    expect(manager.snapshot()).toMatchObject({
      status: "error",
      error: "Account node limit reached",
    });
    await vi.advanceTimersByTimeAsync(10 * 60_000); // virtual time
    expect(registrations()).toHaveLength(1);
    // The user removed a node elsewhere and came back to the app.
    full = false;
    manager.refresh();
    await vi.advanceTimersByTimeAsync(1); // virtual time
    expect(registrations()).toHaveLength(2);
    expect(manager.snapshot().status).toBe("online");
    await manager.logout();
  });

  it("restores a valid saved account and releases the previous activation before registering", async () => {
    const { manager, http } = fixture();
    await manager.restore({
      center: "https://example.test/api",
      token: "saved-jwt",
      expiresAt: Date.now() + 60_000,
      name: "Me",
      nodeSessionId: "old",
    });
    expect(http.mock.calls[0]).toEqual([
      "https://example.test/api/v1/node-sessions/old",
      expect.objectContaining({ method: "DELETE" }),
    ]);
    await vi.advanceTimersByTimeAsync(1);
    expect(manager.snapshot().status).toBe("online");
    await manager.logout();
  });
});

describe("account persistence across restarts", () => {
  it("keeps a fourteen-day login across shutdown and an overnight restart without extending it", async () => {
    const { manager, deps, http, login } = fixture();
    let persisted: SavedAccount | null = null;
    vi.mocked(deps.save).mockImplementation(async (value) => {
      persisted = value ? { ...value } : null;
    });
    const original = http.getMockImplementation()!;
    http.mockImplementation((url, options) =>
      String(url).endsWith("/auth/client/exchange")
        ? Promise.resolve(
            Response.json({
              access_token: "private-jwt",
              expires_in: 14 * 86400,
              user: { email: "me@example.test" },
            }),
          )
        : original(url, options),
    );
    await login();
    const beforeShutdown = persisted;
    expect(beforeShutdown).toMatchObject({ token: "private-jwt", nodeSessionId: "lease" });
    vi.mocked(deps.save).mockClear();

    await manager.shutdown();
    await manager.shutdown();
    expect(deps.save).not.toHaveBeenCalled();
    expect(persisted).toEqual(beforeShutdown);
    expect(http.mock.calls).toContainEqual([
      expect.stringContaining("/node-sessions/lease"),
      expect.objectContaining({ method: "DELETE" }),
    ]);
    const requestsAfterShutdown = http.mock.calls.length;
    await vi.advanceTimersByTimeAsync(86400_000);
    expect(http).toHaveBeenCalledTimes(requestsAfterShutdown);

    const restarted = new AccountSessionManager(deps);
    await restarted.restore(persisted!);
    await vi.advanceTimersByTimeAsync(1);
    expect(restarted.snapshot()).toMatchObject({ status: "online", name: "me@example.test" });
    expect(persisted).toEqual(beforeShutdown);
    expect(
      http.mock.calls.filter(([url]) => String(url).endsWith("/auth/client/exchange")),
    ).toHaveLength(1);
    await restarted.logout();
    expect(persisted).toBeNull();
  });

  it("can close without touching credentials when storage becomes unavailable", async () => {
    const { manager, deps, login } = fixture();
    await login();
    vi.mocked(deps.save).mockClear().mockRejectedValue(new Error("Secure storage unavailable"));
    await expect(manager.shutdown()).resolves.toBeUndefined();
    expect(deps.save).not.toHaveBeenCalled();
    expect(deps.closeTransports).toHaveBeenCalled();
  });

  it("does not restore expired credentials or prolong their validity on shutdown", async () => {
    const { manager, deps, http } = fixture();
    await manager.restore({
      center: "https://example.test/api",
      token: "expired-jwt",
      expiresAt: Date.now(),
      name: "Me",
    });
    await vi.advanceTimersByTimeAsync(1);
    expect(manager.snapshot().status).toBe("logged_out");
    await manager.shutdown();
    expect(http).not.toHaveBeenCalled();
    expect(deps.save).not.toHaveBeenCalled();
  });
});

it.each(["disconnect", "suspend", "logout"])(
  "invalidates confirmed Hosts on %s until the link has a full snapshot again",
  async (action) => {
    const { manager, login, socket } = fixture();
    await login();
    expect(manager.snapshot()).toMatchObject({
      status: "online",
      stale: false,
      confirmedHostIds: ["remote"],
    });
    manager.snapshot().confirmedHostIds!.push("untrusted");
    expect(manager.snapshot().confirmedHostIds).toEqual(["remote"]);
    if (action === "disconnect") socket().drop();
    else if (action === "suspend") manager.suspend();
    else await manager.logout();
    expect(manager.snapshot()).toMatchObject({ stale: true, confirmedHostIds: [] });
    await manager.logout();
  },
);

describe("device proofs", () => {
  const signer = (key: number) => ({
    kind: "mobile" as const,
    sign: async () => ({ publicKey: new Uint8Array([key]), signature: new Uint8Array([1]) }),
  });
  const failure = (code: string, server_time?: number) =>
    Response.json({ error: { code, details: { server_time } } }, { status: 403 });
  const proof = (options?: RequestInit) =>
    new Headers(options?.headers).get("X-Ait-Device-Proof")!.split(".");

  it("re-signs registration with a fresh nonce and keeps the correction for main and bulk", async () => {
    const { deps, login, http, manager } = fixture();
    deps.deviceSigner = signer(1);
    const original = http.getMockImplementation()!;
    const serverTime = Math.floor(Date.now() / 1000) - 901;
    let skew = true;
    http.mockImplementation(async (url, options) => {
      if (String(url).endsWith("/register") && skew) {
        skew = false;
        return failure("device_proof_clock_skew", serverTime);
      }
      return original(url, options);
    });
    await login();
    await manager.openHubTicket();
    await manager.openHubTicket("bulk");
    const signed = http.mock.calls
      .filter(([url]) => /\/(register|hub-tickets)$/.test(String(url)))
      .map(([, options]) => proof(options));
    expect(signed.map((p) => Number(p[2]))).toEqual([
      serverTime + 901,
      serverTime,
      serverTime,
      serverTime,
    ]);
    expect(new Set(signed.map((p) => p[3])).size).toBe(4);
    await manager.logout();
  });

  it("corrects a ticket once and does not retry missing clock details or a generic refusal", async () => {
    const { deps, login, http, manager, calls } = fixture();
    deps.deviceSigner = signer(1);
    await login();
    const serverTime = Math.floor(Date.now() / 1000) + 600;
    http.mockImplementation(async () => failure("device_proof_clock_skew", serverTime));
    await expect(manager.openHubTicket()).rejects.toMatchObject({
      code: "device_proof_clock_skew",
    });
    expect(calls("/hub-tickets")).toBe(2);
    expect(Number(proof(http.mock.lastCall?.[1])[2])).toBe(serverTime);
    for (const code of ["device_proof_clock_skew", "forbidden"]) {
      http.mockImplementation(async () => failure(code));
      await expect(manager.openHubTicket()).rejects.toMatchObject({ code });
    }
    expect(calls("/hub-tickets")).toBe(4);
    await manager.logout();
  });

  it.each(["/register", "/hub-tickets"])(
    "replaces only the local installation after a key mismatch on %s",
    async (endpoint) => {
      const { deps, login, http, manager } = fixture();
      deps.deviceSigner = signer(1);
      deps.replaceDevice = vi.fn(async () => signer(2));
      const original = http.getMockImplementation()!;
      let mismatch = true;
      http.mockImplementation(async (url, options) => {
        if (mismatch && String(url).endsWith(endpoint)) {
          mismatch = false;
          return failure("device_key_mismatch");
        }
        return original(url, options);
      });
      await login();
      if (endpoint === "/hub-tickets")
        await expect(manager.openHubTicket()).rejects.toMatchObject({
          code: "device_key_mismatch",
        });
      await vi.advanceTimersByTimeAsync(2); // virtual time
      const requests = http.mock.calls.filter(([url]) => String(url).endsWith("/register"));
      expect(requests).toHaveLength(2);
      const [first, second] = requests.map(([, options]) => JSON.parse(String(options?.body)));
      expect(second.installation_id).not.toBe(first.installation_id);
      expect(second.registration_id).not.toBe(first.registration_id);
      expect(deps.replaceDevice).toHaveBeenCalledExactlyOnceWith(second.installation_id);
      expect(requests.map(([, options]) => proof(options)[1])).toEqual(["01", "02"]);
      expect(manager.snapshot()).toMatchObject({ status: "online", deviceReplaced: true });
      expect(http.mock.calls.some(([, options]) => options?.method === "DELETE")).toBe(false);
      await manager.logout();
    },
  );

  it("does not keep creating devices on repeated mismatches", async () => {
    const { deps, login, http, manager, calls } = fixture();
    deps.deviceSigner = signer(1);
    deps.replaceDevice = vi.fn(async () => signer(2));
    const original = http.getMockImplementation()!;
    http.mockImplementation(async (url, options) =>
      String(url).endsWith("/register") ? failure("device_key_mismatch") : original(url, options),
    );
    await login();
    await vi.advanceTimersByTimeAsync(2); // virtual time
    expect(calls("/register")).toBe(2);
    expect(deps.replaceDevice).toHaveBeenCalledOnce();
    expect(manager.snapshot().status).toBe("error");
    await manager.logout();
  });
});

describe("hub tickets", () => {
  const hubGrant = {
    hub_ticket: "c".repeat(64),
    hub_path: "/v1/hub",
    protocol: "ait-hub-v1",
    hub_features: CENTER_FEATURES,
  };
  function ticketFixture(grant: object = hubGrant) {
    const context = fixture();
    const original = context.http.getMockImplementation()!;
    context.http.mockImplementation((url, options) =>
      String(url).endsWith("/hub-tickets")
        ? Promise.resolve(Response.json(grant))
        : original(url, options),
    );
    return context;
  }

  const hubCalls = (http: ReturnType<typeof fixture>["http"]) =>
    http.mock.calls.filter(([url]) => String(url).endsWith("/hub-tickets"));

  it("issues an access ticket for this device's node session", async () => {
    const { manager, http, login } = ticketFixture();
    await expect(manager.openHubTicket()).rejects.toThrow("Sign in");
    await login();
    await expect(manager.openHubTicket()).resolves.toEqual({
      centerUrl: "https://aitapp.cn/api",
      ticket: "c".repeat(64),
      features: CENTER_FEATURES,
    });
    const [url, options] = hubCalls(http)[0]!;
    expect(url).toBe("https://aitapp.cn/api/v1/node-sessions/lease/hub-tickets");
    expect(options).toMatchObject({
      method: "POST",
      body: JSON.stringify({ ep: "access" }),
      headers: { Authorization: "Bearer private-jwt" },
    });
    await manager.logout();
  });

  it("rejects a grant for another protocol", async () => {
    const { manager, login } = ticketFixture({ ...hubGrant, protocol: "ait-hub-v2" });
    await login();
    await expect(manager.openHubTicket()).rejects.toThrow("invalid hub ticket");
    await manager.logout();
  });

  it.each([
    [undefined, "lease, hosts, state, credit, download, bulk"],
    [["lease", "hosts", "state", "credit", "download"], "bulk"],
  ])("rejects a grant from a center advertising %j", async (features, missing) => {
    const { manager, login } = ticketFixture({ ...hubGrant, hub_features: features });
    await login();
    await expect(manager.openHubTicket()).rejects.toThrow(
      `The account service is too old for this app (missing Hub features: ${missing}).`,
    );
    await manager.logout();
  });
});

describe("accountSubject", () => {
  it("reads the token subject and ignores malformed tokens", () => {
    const payload = btoa(JSON.stringify({ sub: "user-1", exp: 1 }))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    expect(accountSubject(`header.${payload}.signature`)).toBe("user-1");
    expect(accountSubject("not-a-jwt")).toBeUndefined();
    expect(accountSubject("a.!!!.c")).toBeUndefined();
  });
});

describe("daemon authorization handoff", () => {
  const runtime = {
    serverId: "00000000-0000-4000-8000-000000000001",
    instanceId: "instance",
    name: "SHLP",
    platform: "darwin",
  };
  function approvalFixture() {
    const context = fixture();
    context.deps.randomUUID = () => "00000000-0000-4000-8000-000000000002";
    const original = context.http.getMockImplementation()!;
    context.http.mockImplementation((url, options) =>
      String(url).endsWith("/auth/device/authorize")
        ? Promise.resolve(
            Response.json({
              device_code: "a".repeat(64),
              user_code: "ABCD-0123-ABCD",
              expires_in: 600,
              interval: 5,
            }),
          )
        : original(url, options),
    );
    return context;
  }

  it("approves a machine once and delegates token consumption, registration and renewal to the daemon", async () => {
    const { manager, http, login } = approvalFixture();
    await login();
    const handoff = await manager.authorizeHost(runtime);
    expect(handoff).toMatchObject({
      kind: "device_code",
      device_code: "a".repeat(64),
      user_code: "ABCD-0123-ABCD",
      interval: 5,
    });
    const calls = http.mock.calls;
    const authorization = calls.find(([url]) => String(url).endsWith("/auth/device/authorize"))!;
    expect(JSON.parse(String(authorization[1]?.body))).toEqual({
      client_id: "ait-daemon",
      machine: {
        server_id: runtime.serverId,
        display_name: "SHLP",
        platform: "darwin",
        app_version: "test",
      },
    });
    expect(authorization[1]?.headers).not.toHaveProperty("Authorization");
    expect(calls.find(([url]) => String(url).endsWith("/auth/device/approve"))?.[1]).toMatchObject({
      body: JSON.stringify({ user_code: handoff.user_code }),
      headers: { Authorization: "Bearer private-jwt" },
    });
    await vi.advanceTimersByTimeAsync(30_000);
    for (const [url, options] of http.mock.calls) {
      if (String(url).endsWith("/nodes/register"))
        expect(JSON.parse(String(options?.body)).runtime).toBeNull();
      expect(String(url)).not.toMatch(/device\/token|device\/refresh|control-tickets/);
      if (String(url).endsWith("/renew"))
        expect(String(url)).toContain("/node-sessions/lease/renew");
    }
    await manager.shutdown();
    expect(JSON.stringify(manager.snapshot())).not.toContain(handoff.device_code);
  });

  it("uses the overseas official entry to authorize a local daemon", async () => {
    const { manager, http } = approvalFixture();
    await manager.loginWithBrowser(GLOBAL_ACCOUNT_CENTER);

    await expect(manager.authorizeHost(runtime)).resolves.toMatchObject({ kind: "device_code" });

    expect(http).toHaveBeenCalledWith(
      `${GLOBAL_ACCOUNT_CENTER}/v1/auth/device/approve`,
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: "Bearer private-jwt" }),
      }),
    );
    await manager.logout();
  });

  it("requires a signed-in official account and rejects invalid machine identity", async () => {
    const { manager, login, http } = approvalFixture();
    await expect(manager.authorizeHost(runtime)).rejects.toThrow("Sign in");
    await login();
    await expect(manager.authorizeHost({ ...runtime, serverId: "" })).rejects.toThrow(
      "Invalid host",
    );
    await manager.logout();
    await manager.restore({
      center: "https://custom.test/api",
      token: "custom-jwt",
      name: "Other",
      expiresAt: Date.now() + 60_000,
    });
    http.mockClear();
    await expect(manager.authorizeHost(runtime)).rejects.toThrow("official account service");
    expect(http).not.toHaveBeenCalled();
    await manager.logout();
  });

  it("does not approve or return a delayed authorization after sign-out", async () => {
    const { manager, login, http } = approvalFixture();
    await login();
    let finish!: (response: Response) => void;
    http.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const handoff = manager.authorizeHost(runtime);
    const rejected = expect(handoff).rejects.toThrow("account changed");
    await manager.logout();
    finish(
      Response.json({
        device_code: "a".repeat(64),
        user_code: "ABCD-0123-ABCD",
        expires_in: 600,
        interval: 5,
      }),
    );
    await rejected;
    expect(http.mock.calls.some(([url]) => String(url).endsWith("/auth/device/approve"))).toBe(
      false,
    );
  });
});

describe("hub features", () => {
  const FEATURES = [...HUB_FEATURES];
  const hubHost = {
    host_id: "remote",
    node_id: "other",
    server_id: "server",
    instance_id: "instance",
    name: "Workstation",
    hostname: "ws",
    platform: "linux",
    app_version: "1.0",
    state: "online",
    offline_since: null,
    f: ["credit", "download"],
  };

  /** A center whose connections the test answers itself. */
  function featureFixture() {
    const f = fixture(false);
    return {
      ...f,
      /** Sign in and complete the link's handshake. */
      async online(welcome: Record<string, unknown> = {}) {
        await f.login();
        await vi.advanceTimersByTimeAsync(0);
        const socket = f.socket();
        socket.open();
        socket.welcome(welcome);
        return socket;
      },
    };
  }

  it.each([
    [undefined, "lease, hosts, state, credit, download, bulk"],
    [["lease", "hosts", "state", "credit", "download"], "bulk"],
    [["lease", "hosts", "credit", "download", "bulk"], "state"],
  ])("fails registration clearly when the center advertises %j", async (features, missing) => {
    const f = featureFixture();
    f.center.features = features;
    await f.login();
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.manager.snapshot()).toMatchObject({
      status: "error",
      error: `The account service is too old for this app (missing Hub features: ${missing}). Update the service.`,
    });
    // No Hub link, status channel or HTTP renewal stands in for the missing features.
    expect(f.sockets).toEqual([]);
    expect(f.calls("/channel-tickets")).toBe(0);
    expect(f.calls("/renew")).toBe(0);
    await f.manager.logout();
  });

  it("uses the registration ticket first and announces every feature", async () => {
    const f = featureFixture();
    const socket = await f.online();
    expect(f.calls("/hub-tickets")).toBe(0);
    expect(socket.options?.headers?.Authorization).toBe(`Bearer ${"e".repeat(64)}`);
    expect(socket.frames("hello")).toEqual([{ t: "hello", v: 1, resume: null, f: FEATURES }]);
    // Reconnects after the link is lost use hub-tickets as before.
    socket.receive({ t: "error", code: "resume_expired" });
    await vi.advanceTimersByTimeAsync(0);
    expect(f.calls("/hub-tickets")).toBe(1);
    f.link.stop();
    await f.manager.logout();
  });

  it("stops HTTP renewal while the link holds the lease and resumes it without one", async () => {
    const f = featureFixture();
    await f.online();
    const renewed = f.calls("/renew");
    await vi.advanceTimersByTimeAsync(65_000);
    expect(f.calls("/renew")).toBe(renewed);
    f.link.stop();
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.calls("/renew")).toBeGreaterThan(renewed);
    await f.manager.logout();
  });

  it("builds Hosts from hosts frames", async () => {
    const f = featureFixture();
    const socket = await f.online();
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.manager.snapshot()).toMatchObject({ stale: true, hosts: [] });
    const own = { ...hubHost, host_id: "own", node_id: "client" };
    const offline = {
      ...hubHost,
      host_id: "sleeping",
      node_id: "sleeping-node",
      state: "offline",
      offline_since: "2026-01-01T00:00:00Z",
      f: [],
    };
    socket.receive(
      { t: "hosts", seq: 1, ver: 1, full: true },
      JSON.stringify({ hosts: [hubHost, own, offline] }),
    );
    const snapshot = f.manager.snapshot();
    expect(snapshot).toMatchObject({
      status: "online",
      stale: false,
      confirmedHostIds: ["remote"],
    });
    expect(snapshot.hosts).toEqual([
      {
        host_id: "remote",
        node_id: "other",
        server_id: "server",
        instance_id: "instance",
        name: "Workstation",
        hostname: "ws",
        platform: "linux",
        app_version: "1.0",
        relay_modes: [],
        online: true,
        status: "active",
        last_seen_at: null,
        offline_since: null,
        hub_online: true,
      },
      expect.objectContaining({
        host_id: "sleeping",
        online: false,
        hub_online: false,
        instance_id: null,
        offline_since: "2026-01-01T00:00:00Z",
      }),
    ]);
    await expect(f.manager.select("remote")).resolves.toMatchObject({
      selected: { host_id: "remote" },
    });
    await expect(f.manager.select("sleeping")).rejects.toThrow("offline");
    socket.receive(
      { t: "hosts", seq: 2, ver: 2 },
      JSON.stringify({ upsert: [{ ...hubHost, state: "reconnecting" }] }),
    );
    expect(f.manager.snapshot().hosts[0]).toMatchObject({ online: true, hub_online: true });
    f.link.stop();
    await f.manager.logout();
  });

  it("registers again when the hub ticket reveals an expired node session", async () => {
    const f = featureFixture();
    await f.online();
    const original = f.http.getMockImplementation()!;
    f.http.mockImplementation(async (url, options) =>
      String(url).endsWith("/hub-tickets")
        ? Response.json({ error: { code: "node_session_expired" } }, { status: 401 })
        : original(url, options),
    );
    const registered = f.calls("/nodes/register");
    f.socket().receive({ t: "error", code: "revoked" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.calls("/nodes/register")).toBeGreaterThan(registered);
    expect(f.manager.snapshot().status).not.toBe("logged_out");
    f.link.stop();
    await f.manager.logout();
  });

  describe("Hosts another DP serves", () => {
    const CENTER = "https://aitapp.cn/api";
    const JP_HUB = "wss://hub.jp.test/api/v1/hub";
    const elsewhere = {
      ...hubHost,
      dp: "jp-dp",
      hub_url: JP_HUB,
      center: "https://hub.jp.test/api",
    };
    const tickets = (f: ReturnType<typeof featureFixture>) =>
      f.http.mock.calls
        .filter(([url]) => String(url).endsWith("/hub-tickets"))
        .map(([, options]) => JSON.parse(String(options?.body)));

    it("announces redirect from the first ticket on when the center lists it", async () => {
      const f = featureFixture();
      f.center.features = [...CENTER_FEATURES, "redirect"];
      const socket = await f.online();
      expect(socket.frames("hello")).toEqual([
        { t: "hello", v: 1, resume: null, f: [...FEATURES, "redirect"] },
      ]);
      expect(f.link.redirects).toBe(true);
      // Hosts other DPs serve are online for the apps; where they are stays in the link.
      socket.receive(
        { t: "hosts", seq: 1, ver: 1, full: true },
        JSON.stringify({ hosts: [elsewhere] }),
      );
      expect(f.manager.snapshot().hosts).toEqual([
        expect.objectContaining({ host_id: "remote", online: true, hub_online: true }),
      ]);
      f.link.stop();
      await f.manager.logout();
    });

    it("opens their downloads on the link to that DP instead of this DP's bulk link", async () => {
      const f = featureFixture();
      f.center.features = [...CENTER_FEATURES, "redirect"];
      const main = await f.online({ ping_seconds: 3600 });
      main.receive(
        { t: "hosts", seq: 1, ver: 1, full: true },
        JSON.stringify({ hosts: [elsewhere] }),
      );
      const session = await f.manager.openHubDownload("remote", "token", CENTER);
      await vi.advanceTimersByTimeAsync(1);
      const remote = f.socket();
      expect(remote.url).toBe(JP_HUB);
      remote.open();
      remote.welcome({ link: "jp-link", ping_seconds: 3600 });
      expect(remote.frames("open")).toEqual([
        { t: "open", seq: 1, s: session.id, to: { node: "other" }, k: "download", w: 1024 * 1024 },
      ]);
      expect(main.frames("open")).toEqual([]);
      // A main-lane ticket of the account's center; no bulk link.
      expect(tickets(f)).toEqual([{ ep: "access" }]);
      f.link.stop();
      await f.manager.logout();
    });
  });

  describe("bulk downloads", () => {
    const CENTER = "https://aitapp.cn/api";
    const BULK = ["credit", "download"];

    /** Signed in with the main link online and `remote` listed. */
    async function bulkFixture() {
      const f = featureFixture();
      const main = await f.online({ ping_seconds: 3600 });
      main.receive(
        { t: "hosts", seq: 1, ver: 1, full: true },
        JSON.stringify({ hosts: [hubHost] }),
      );
      const tickets = () =>
        f.http.mock.calls
          .filter(([url]) => String(url).endsWith("/hub-tickets"))
          .map(([, options]) => JSON.parse(String(options?.body)));
      return { ...f, main, tickets };
    }

    /** Open a download and complete the handshake of the bulk link it creates. */
    async function bulkDownload(f: Awaited<ReturnType<typeof bulkFixture>>, token = "token") {
      const pending = f.manager.openHubDownload("remote", token, CENTER);
      await vi.advanceTimersByTimeAsync(1);
      const bulk = f.socket();
      expect(bulk).not.toBe(f.main);
      bulk.open();
      bulk.welcome({ link: "bulk-1", f: BULK, ping_seconds: 3600 });
      return { bulk, session: await pending };
    }

    it("opens downloads on a bulk link and keeps RPC sessions on the main link", async () => {
      const f = await bulkFixture();
      expect(f.tickets()).toEqual([]);
      const first = f.manager.openHubDownload("remote", "token-1", CENTER);
      const second = f.manager.openHubDownload("remote", "token-2", CENTER);
      await vi.advanceTimersByTimeAsync(1);
      // Concurrent first downloads share one bulk link.
      expect(f.tickets()).toEqual([{ ep: "access", lane: "bulk" }]);
      expect(f.sockets).toHaveLength(2);
      const bulk = f.socket();
      expect(bulk.options?.headers?.Authorization).toBe(`Bearer ${"1".padStart(64, "0")}`);
      bulk.open();
      expect(bulk.frames("hello")).toEqual([{ t: "hello", v: 1, resume: null, f: BULK }]);
      bulk.welcome({ link: "bulk-1", f: BULK, ping_seconds: 3600 });
      const [a, b] = await Promise.all([first, second]);
      expect(bulk.frames("open")).toEqual([
        { t: "open", seq: 1, s: a.id, to: { node: "other" }, k: "download", w: 1024 * 1024 },
        { t: "open", seq: 2, s: b.id, to: { node: "other" }, k: "download", w: 1024 * 1024 },
      ]);
      const rpc = f.link.openSession("other");
      rpc.send("hello");
      expect(f.main.frames("open")).toEqual([
        { t: "open", seq: 1, s: rpc.id, to: { node: "other" }, w: 1024 * 1024 },
      ]);
      expect(bulk.frames().map((frame) => frame.t)).toEqual(["hello", "open", "open"]);
      // Later downloads reuse the link.
      await f.manager.openHubDownload("remote", "token-3", CENTER);
      expect(f.tickets()).toHaveLength(1);
      expect(bulk.frames("open")).toHaveLength(3);
      f.link.stop();
      await f.manager.logout();
    });

    it("closes the bulk link a minute after its last download and reopens it on demand", async () => {
      const f = await bulkFixture();
      const { bulk, session } = await bulkDownload(f);
      bulk.receive({ t: "accept", seq: 1, s: session.id, w: 65_536 });
      bulk.receive({ t: "close", seq: 2, s: session.id, code: "done" });
      await vi.advanceTimersByTimeAsync(59_000);
      expect(bulk.close).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(bulk.close).toHaveBeenCalled();
      expect(f.main.close).not.toHaveBeenCalled();
      const next = await bulkDownload(f);
      expect(next.bulk).not.toBe(bulk);
      expect(next.bulk.frames("open")).toEqual([expect.objectContaining({ s: next.session.id })]);
      expect(f.tickets()).toEqual([
        { ep: "access", lane: "bulk" },
        { ep: "access", lane: "bulk" },
      ]);
      f.link.stop();
      await f.manager.logout();
    });

    it.each(["ticket", "socket"])(
      "opens the download on the main link when the bulk %s fails",
      async (failure) => {
        const f = await bulkFixture();
        const original = f.http.getMockImplementation()!;
        if (failure === "ticket")
          f.http.mockImplementation(async (url, options) =>
            String(options?.body).includes("bulk")
              ? Response.json({ error: { code: "unavailable" } }, { status: 503 })
              : original(url, options),
          );
        const pending = f.manager.openHubDownload("remote", "token", CENTER);
        await vi.advanceTimersByTimeAsync(1);
        if (failure === "socket") f.socket().fail();
        const session = await pending;
        expect(f.main.frames("open")).toEqual([
          {
            t: "open",
            seq: 1,
            s: session.id,
            to: { node: "other" },
            k: "download",
            w: 1024 * 1024,
          },
        ]);
        // Downloads keep using the main link for a while instead of waiting on bulk again.
        const sockets = f.sockets.length;
        await f.manager.openHubDownload("remote", "token", CENTER);
        expect(f.tickets()).toHaveLength(1);
        expect(f.sockets).toHaveLength(sockets);
        expect(f.main.frames("open")).toHaveLength(2);
        f.link.stop();
        await f.manager.logout();
      },
    );

    it("refuses downloads from a Host without `download`", async () => {
      const f = await bulkFixture();
      f.main.receive(
        { t: "hosts", seq: 2, ver: 2 },
        JSON.stringify({ upsert: [{ ...hubHost, f: ["credit"] }] }),
      );
      await expect(f.manager.openHubDownload("remote", "token", CENTER)).rejects.toThrow(
        "Update the host to download files through the online service.",
      );
      expect(f.tickets()).toEqual([]);
      expect(f.sockets).toHaveLength(1);
      f.link.stop();
      await f.manager.logout();
    });

    it.each(["suspend", "logout", "stop"])("closes the bulk link on %s", async (action) => {
      const f = await bulkFixture();
      const { bulk, session } = await bulkDownload(f);
      const closed = vi.fn();
      session.onClose(closed);
      if (action === "suspend") f.manager.suspend();
      else if (action === "logout") await f.manager.logout();
      else f.link.stop();
      expect(bulk.close).toHaveBeenCalled();
      expect(closed).toHaveBeenCalled();
      // The bulk link does not reconnect.
      await vi.advanceTimersByTimeAsync(10_000);
      expect(f.tickets().filter((ticket) => ticket.lane)).toHaveLength(1);
      expect(bulk.close).toHaveBeenCalledOnce();
      f.link.stop();
      await f.manager.logout();
    });
  });
});

describe("official service entry", () => {
  it("uses a credential-free IP recommendation for both parts of browser sign-in", async () => {
    const { manager, http, open } = browserFixture();
    const original = http.getMockImplementation()!;
    http.mockImplementation((url, options) =>
      String(url).endsWith("/client/bootstrap")
        ? Promise.resolve(
            Response.json({ recommended_region: "global", url: "https://other.test" }),
          )
        : original(url, options),
    );

    expect(await manager.recommendEntry()).toBe("global");
    await manager.loginWithSelectedEntry();

    expect(open.mock.calls[0]?.[0]("ait://auth/callback")).toMatch(
      /^https:\/\/hub\.ait-app\.com\/api\/v1\/auth\/authorize\?/,
    );
    expect(http).toHaveBeenCalledWith(
      `${GLOBAL_ACCOUNT_CENTER}/v1/auth/client/exchange`,
      expect.objectContaining({ method: "POST" }),
    );
    expect(
      http.mock.calls.filter(([url]) => String(url).endsWith("/client/bootstrap")),
    ).toHaveLength(2);
    expect(
      http.mock.calls.every(([, options]) => !new Headers(options?.headers).has("Authorization")),
    ).toBe(true);
    expect(manager.snapshot().center).toBe(GLOBAL_ACCOUNT_CENTER);
    await manager.logout();
  });

  it("tries the other official entry if the recommended gateway cannot start login", async () => {
    const { manager, http } = browserFixture();
    const original = http.getMockImplementation()!;
    http.mockImplementation((url, options) => {
      if (String(url).endsWith("/client/bootstrap"))
        return Promise.resolve(Response.json({ recommended_region: "global" }));
      if (url === `${GLOBAL_ACCOUNT_CENTER}/v1/auth/providers`)
        return Promise.reject(new Error("Offline"));
      return original(url, options);
    });

    await manager.loginWithSelectedEntry();

    expect(manager.snapshot().center).toBe(DEFAULT_ACCOUNT_CENTER);
    expect(http).toHaveBeenCalledWith(
      `${DEFAULT_ACCOUNT_CENTER}/v1/auth/client/exchange`,
      expect.objectContaining({ method: "POST" }),
    );
    await manager.logout();
  });

  it("skips IP discovery for a manual choice and persists it independently of sign-out", async () => {
    const { manager, http, deps } = browserFixture();
    deps.saveEntry = vi.fn(async () => undefined);

    await manager.changeEntry({ mode: "global" });
    await manager.loginWithSelectedEntry();
    await manager.logout();

    expect(http.mock.calls.some(([url]) => String(url).endsWith("/client/bootstrap"))).toBe(false);
    expect(manager.snapshot().entry).toEqual({ mode: "global" });
    expect(deps.saveEntry).toHaveBeenLastCalledWith({
      choice: { mode: "global" },
      lastRegion: "global",
    });
  });

  it("switches an existing official session and keeps saved Host connections usable", async () => {
    const { manager, http, login, deps } = fixture();
    await login();
    vi.mocked(deps.save).mockClear();

    await manager.changeEntry({ mode: "global" });
    await vi.advanceTimersByTimeAsync(1);

    expect(manager.snapshot()).toMatchObject({ center: GLOBAL_ACCOUNT_CENTER, status: "online" });
    expect(deps.save).not.toHaveBeenCalledWith(null);
    expect(deps.save).toHaveBeenLastCalledWith(
      expect.objectContaining({ center: GLOBAL_ACCOUNT_CENTER, token: "private-jwt" }),
    );
    expect(http).toHaveBeenCalledWith(
      `${GLOBAL_ACCOUNT_CENTER}/v1/me`,
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: "Bearer private-jwt" }),
      }),
    );
    // A Host saved under the other official entry gets past the service check; the fixture's
    // Host offers no Hub downloads.
    await expect(
      manager.openHubDownload("remote", "download-token", DEFAULT_ACCOUNT_CENTER),
    ).rejects.toThrow("Update the host to download files through the online service.");
    await manager.logout();
  });

  it("preserves a working session if the other official endpoint rejects it", async () => {
    const { manager, http, login, deps } = fixture();
    await login();
    vi.mocked(deps.save).mockClear();
    http.mockResolvedValueOnce(new Response(null, { status: 401 }));

    await expect(manager.changeEntry({ mode: "global" })).rejects.toThrow();

    expect(manager.snapshot()).toMatchObject({
      center: DEFAULT_ACCOUNT_CENTER,
      status: "online",
      entry: { mode: "auto" },
    });
    expect(deps.save).not.toHaveBeenCalled();
    await manager.logout();
  });

  it("validates saved custom choices without merging them into the official service", () => {
    expect(
      readSavedAccountEntry({ choice: { mode: "custom", center: " https://custom.test/api/ " } }),
    ).toEqual({ choice: { mode: "custom", center: "https://custom.test/api" } });
    expect(
      readSavedAccountEntry({ choice: { mode: "custom", center: "http://example.test/api" } }),
    ).toBeUndefined();
  });
});
