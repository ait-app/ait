import { HubWebSocket, REGISTRATION_HUB, RESUME_TOKEN } from "../../../../packages/client/test/hub";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The center's answer to the requests besides login: registration and access tickets. */
function center(url: string, node: object = {}): Response {
  if (url.endsWith("/v1/nodes/register"))
    return Response.json({
      node_id: "node",
      node_session_id: "session",
      host_id: null,
      control_required: false,
      ...REGISTRATION_HUB,
      ...node,
    });
  if (url.endsWith("/hub-tickets"))
    return Response.json({
      hub_ticket: "d".repeat(64),
      hub_path: "/v1/hub",
      protocol: "ait-hub-v1",
      hub_features: REGISTRATION_HUB.hub_features,
    });
  return Response.json({});
}

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(async (_key: string, _value: string) => {}),
  remove: vi.fn(async () => {}),
  getInstallation: vi.fn(async () => "11111111-1111-4111-8111-111111111111"),
  setInstallation: vi.fn(async () => {}),
  appState: vi.fn(),
  authSession: vi.fn(),
  dismissAuthSession: vi.fn(),
  platform: "android",
  currentState: "active",
}));
vi.mock("expo-secure-store", () => ({
  getItemAsync: (key: string) =>
    key.startsWith("ait.device.") ? Promise.resolve("ab".repeat(32)) : mocks.get(key),
  setItemAsync: mocks.set,
  deleteItemAsync: mocks.remove,
}));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: mocks.getInstallation, setItem: mocks.setInstallation },
}));
vi.mock("expo-crypto", () => ({
  randomUUID: () => "22222222-2222-4222-8222-222222222222",
  getRandomValues: (bytes: Uint8Array) => bytes.fill(0xab),
  digestStringAsync: vi.fn(async () => "test+challenge/value="),
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  CryptoEncoding: { BASE64: "base64" },
}));
vi.mock("expo-web-browser", () => ({
  openAuthSessionAsync: mocks.authSession,
  dismissAuthSession: mocks.dismissAuthSession,
}));
vi.mock("expo/fetch", () => ({ fetch: (...args: Parameters<typeof fetch>) => fetch(...args) }));
vi.mock("react-native", () => ({
  AppState: {
    get currentState() {
      return mocks.currentState;
    },
    addEventListener: mocks.appState,
  },
  Platform: {
    get OS() {
      return mocks.platform;
    },
  },
}));
vi.mock("@/utils/app-version", () => ({ resolveAppVersion: () => "0.0.14" }));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.useFakeTimers();
  HubWebSocket.reset();
  vi.stubGlobal("WebSocket", HubWebSocket);
  mocks.platform = "android";
  mocks.currentState = "active";
  mocks.get.mockResolvedValue(null);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("native mobile account storage and lifecycle", () => {
  it.each(["android", "ios"])(
    "renews a restored %s login on foreground and saves the new session in SecureStore",
    async (platform) => {
      mocks.platform = platform;
      mocks.currentState = "background";
      const origin = "https://center.test/api";
      const now = Math.floor(Date.now() / 1000);
      const token = (exp: number) => {
        const payload = btoa(
          JSON.stringify({ sub: "subject", oidc_session: "session", exp }),
        ).replace(/=+$/, "");
        return `header.${payload}.signature`;
      };
      const initial = token(now + 300);
      const renewed = token(now + 864_000);
      mocks.get.mockResolvedValue(
        JSON.stringify({
          center: origin,
          name: "Me",
          token: initial,
          expiresAt: (now + 300) * 1000,
        }),
      );
      const http = vi.fn(async (url: string, _options?: RequestInit) => {
        if (url === `${origin}/v1/auth/providers`)
          return Response.json({
            authing_enabled: true,
            native_login_enabled: true,
            session_refresh_enabled: true,
          });
        if (url === `${origin}/v1/auth/refresh`)
          return Response.json({
            access_token: renewed,
            expires_in: 864_000,
            user: { id: "user", display_name: "Me", email: "me@example.test" },
          });
        return center(url);
      });
      vi.stubGlobal("fetch", http);
      const { getNativeAccount } = await import("./native-account.native");
      const manager = await getNativeAccount();
      expect(http).not.toHaveBeenCalled();
      const onState = mocks.appState.mock.calls[0]![1];
      onState("active");
      await vi.advanceTimersByTimeAsync(10); // virtual time
      expect(http).toHaveBeenCalledWith(
        `${origin}/v1/auth/refresh`,
        expect.objectContaining({
          method: "POST",
          headers: expect.objectContaining({ Authorization: `Bearer ${initial}` }),
        }),
      );
      const [key, value] = mocks.set.mock.lastCall!;
      const saved = JSON.parse(value);
      expect(key).toBe("ait.account.session.v1");
      expect(saved).toMatchObject({
        token: renewed,
        center: origin,
        nodeSessionId: "session",
      });
      expect(saved.expiresAt).toBeGreaterThan((now + 300) * 1000);
      expect(JSON.stringify(mocks.setInstallation.mock.calls)).not.toContain(renewed);
      expect(manager.snapshot()).toMatchObject({ status: "online", accountId: "subject" });
      await manager.shutdown();
      expect(mocks.remove).not.toHaveBeenCalled();
    },
  );

  it("moves to a new persisted mobile installation when its key no longer matches", async () => {
    mocks.get.mockResolvedValue(
      JSON.stringify({
        center: "https://center.test/api",
        token: "saved-jwt",
        expiresAt: Date.now() + 3600000,
        name: "Me",
      }),
    );
    const ids: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, options?: RequestInit) => {
        if (url.endsWith("/register")) {
          ids.push(JSON.parse(String(options?.body)).installation_id);
          if (ids.length === 1)
            return Response.json({ error: { code: "device_key_mismatch" } }, { status: 403 });
        }
        return center(url);
      }),
    );
    const { getNativeAccount } = await import("./native-account.native");
    const manager = await getNativeAccount();
    await vi.advanceTimersByTimeAsync(3); // virtual time
    expect(ids).toEqual([
      "11111111-1111-4111-8111-111111111111",
      "22222222-2222-4222-8222-222222222222",
    ]);
    expect(mocks.setInstallation).toHaveBeenCalledWith("@ait:account-installation-v1", ids[1]);
    expect(manager.snapshot().deviceReplaced).toBe(true);
    await manager.shutdown();
  });

  it.each(["android", "ios"])(
    "replaces a silent %s hub connection immediately after foreground verification",
    async (platform) => {
      mocks.platform = platform;
      mocks.get.mockResolvedValue(
        JSON.stringify({
          center: "https://center.test/api",
          token: "saved-jwt",
          expiresAt: Date.now() + 3_600_000,
          name: "Me",
        }),
      );
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => center(url)),
      );
      const { getNativeAccount } = await import("./native-account.native");
      const manager = await getNativeAccount();
      await vi.advanceTimersByTimeAsync(10);
      const old = HubWebSocket.instances[0]!;
      old.answerPings = false;
      const onState = mocks.appState.mock.calls[0]![1];
      onState("background");
      await vi.advanceTimersByTimeAsync(10_000);
      onState("active");
      await vi.advanceTimersByTimeAsync(3_010);
      expect(old.close).toHaveBeenCalledOnce();
      expect(HubWebSocket.instances).toHaveLength(2);
      expect(manager.snapshot()).toMatchObject({ status: "online", stale: false });
      expect(mocks.remove).not.toHaveBeenCalled();
      await manager.shutdown();
    },
  );

  it("completes iOS hosted login after backgrounding and stores only the exchanged AIT session", async () => {
    mocks.platform = "ios";
    const code = "c".repeat(64);
    const expiresAt = new Date(Date.now() + 7 * 86400_000).toISOString();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/v1/auth/providers"))
          return Response.json({ authing_enabled: true, native_login_enabled: true });
        if (url.endsWith("/v1/auth/client/exchange"))
          return Response.json({
            access_token: "ait-session-token",
            expires_in: 3600,
            user: { email: "me@example.test", display_name: "Me", expires_at: expiresAt },
          });
        return center(url);
      }),
    );
    const { getNativeAccount } = await import("./native-account.native");
    const manager = await getNativeAccount();
    const onState = mocks.appState.mock.calls[0]![1];
    mocks.authSession.mockImplementationOnce(async (url: string, redirectUri: string) => {
      const authorization = new URL(url);
      expect(authorization.origin).toBe("https://center.test");
      expect(authorization.pathname).toBe("/api/v1/auth/authorize");
      expect(authorization.searchParams.get("redirect_uri")).toBe("ait://auth/callback");
      expect(authorization.searchParams.get("code_challenge")).toBe("test-challenge_value");
      onState("inactive");
      onState("background");
      expect(manager.snapshot().loginPending).toBe(true);
      return {
        type: "success",
        url: `${redirectUri}?state=${authorization.searchParams.get("state")}&code=${code}`,
      };
    });
    const snapshot = await manager.loginWithBrowser("https://center.test/api");
    expect(snapshot).toMatchObject({
      name: "Me",
      accountExpiresAt: expiresAt,
      loginPending: false,
    });
    const exchange = vi
      .mocked(globalThis.fetch)
      .mock.calls.find(([url]) => String(url).endsWith("/v1/auth/client/exchange"));
    expect(JSON.parse(String(exchange?.[1]?.body))).toEqual({
      code,
      code_verifier: "ab".repeat(32),
    });
    expect(mocks.set).toHaveBeenCalledWith(
      "ait.account.session.v1",
      expect.stringContaining("ait-session-token"),
    );
    expect(JSON.stringify(mocks.set.mock.calls)).not.toContain(code);
    expect(JSON.stringify(mocks.set.mock.calls)).not.toContain("ab".repeat(32));
    expect(mocks.dismissAuthSession).not.toHaveBeenCalled();
    onState("active");
    await vi.advanceTimersByTimeAsync(0);
    const registration = vi
      .mocked(globalThis.fetch)
      .mock.calls.find(([url]) => String(url).endsWith("/v1/nodes/register"));
    expect(JSON.parse(String(registration?.[1]?.body))).toMatchObject({
      platform: "ios",
      display_name: "Ait iOS",
    });
    await manager.logout();
  });
  it.each(["android", "ios"])(
    "retains the restored %s connection for two background minutes, then pauses until foregrounded",
    async (platform) => {
      mocks.platform = platform;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => center(url)),
      );
      const native = await import("./native-account.native");
      const manager = await native.getNativeAccount();
      expect(await native.getNativeAccount()).toBe(manager);
      await manager.restore({
        center: "https://center.test/api",
        token: "private-jwt",
        expiresAt: Date.now() + 3600_000,
        name: "Me",
      });
      await vi.advanceTimersByTimeAsync(0);
      const registration = vi
        .mocked(globalThis.fetch)
        .mock.calls.find(([url]) => String(url).endsWith("/v1/nodes/register"));
      expect(JSON.parse(String(registration?.[1]?.body))).toMatchObject({
        display_name: platform === "ios" ? "Ait iOS" : "Ait Android",
        platform,
        runtime: null,
      });
      expect(mocks.set).toHaveBeenCalledWith(
        "ait.account.session.v1",
        expect.stringContaining("private-jwt"),
      );
      expect(mocks.setInstallation).not.toHaveBeenCalled();
      expect(mocks.appState).toHaveBeenCalledOnce();
      const close = vi.fn();
      native.registerNativeAccountTransport(close);
      const onState = mocks.appState.mock.calls[0]![1];
      onState("background");
      await vi.advanceTimersByTimeAsync(119_999);
      expect(close).not.toHaveBeenCalled();
      expect(manager.snapshot().stale).toBe(false);
      expect(HubWebSocket.instances[0]).toMatchObject({
        url: "wss://center.test/api/v1/hub",
        options: { headers: { Authorization: `Bearer ${"e".repeat(64)}` } },
      });
      await vi.advanceTimersByTimeAsync(1);
      expect(close).toHaveBeenCalledOnce();
      expect(manager.snapshot().stale).toBe(true);
      const requestCount = vi.mocked(globalThis.fetch).mock.calls.length;
      onState("background");
      await vi.advanceTimersByTimeAsync(120_000);
      expect(globalThis.fetch).toHaveBeenCalledTimes(requestCount);
      expect(close).toHaveBeenCalledOnce();
      onState("active");
      await vi.advanceTimersByTimeAsync(0);
      expect(manager.snapshot()).toMatchObject({ status: "online", stale: false });
      expect(close).toHaveBeenCalledOnce();
      await manager.logout();
      expect(mocks.remove).toHaveBeenLastCalledWith("ait.account.session.v1");
    },
  );

  describe.each(["android", "ios"])("%s background connection grace period", (platform) => {
    beforeEach(() => {
      mocks.platform = platform;
    });

    it("keeps connections across inactive transitions and cancels disconnection on a quick return", async () => {
      const native = await import("./native-account.native");
      const manager = await native.getNativeAccount();
      const close = vi.fn();
      native.registerNativeAccountTransport(close);
      const onState = mocks.appState.mock.calls[0]![1];

      onState("inactive");
      await vi.advanceTimersByTimeAsync(120_000);
      expect(close).not.toHaveBeenCalled();
      onState("active");
      onState("background");
      await vi.advanceTimersByTimeAsync(119_999);
      onState("inactive");
      onState("active");
      await vi.advanceTimersByTimeAsync(120_000);
      expect(close).not.toHaveBeenCalled();

      // A later app switch gets its own full window; the cancelled timer
      // cannot close this connection in the middle of that window.
      onState("background");
      await vi.advanceTimersByTimeAsync(119_999);
      expect(close).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(close).toHaveBeenCalledOnce();
      onState("active");
      await manager.shutdown();
    });

    it("does not extend the deadline on repeated background or inactive events", async () => {
      const native = await import("./native-account.native");
      const manager = await native.getNativeAccount();
      const close = vi.fn();
      native.registerNativeAccountTransport(close);
      const onState = mocks.appState.mock.calls[0]![1];

      onState("background");
      await vi.advanceTimersByTimeAsync(60_000);
      onState("background");
      onState("inactive");
      await vi.advanceTimersByTimeAsync(59_999);
      expect(close).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(close).toHaveBeenCalledOnce();
      onState("active");
      await manager.shutdown();
    });

    it("still closes connections immediately on explicit logout during the grace period", async () => {
      const native = await import("./native-account.native");
      const manager = await native.getNativeAccount();
      const close = vi.fn();
      native.registerNativeAccountTransport(close);
      const onState = mocks.appState.mock.calls[0]![1];
      onState("background");
      await manager.logout();
      expect(close).toHaveBeenCalledOnce();
      onState("active");
    });

    it("does not suspend a cold inactive launch", async () => {
      mocks.currentState = "inactive";
      const native = await import("./native-account.native");
      const close = vi.fn();
      native.registerNativeAccountTransport(close);
      const manager = await native.getNativeAccount();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(close).not.toHaveBeenCalled();
      await manager.shutdown();
    });

    it("resumes if the app foregrounds while saved credentials are loading", async () => {
      mocks.currentState = "background";
      mocks.get.mockImplementationOnce(async () => {
        mocks.currentState = "active";
        return JSON.stringify({
          center: "https://center.test/api",
          token: "saved-jwt",
          expiresAt: Date.now() + 3_600_000,
          name: "Me",
        });
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => center(url)),
      );
      const native = await import("./native-account.native");
      const manager = await native.getNativeAccount();
      await vi.advanceTimersByTimeAsync(0);
      expect(manager.snapshot()).toMatchObject({ status: "online", stale: false });
      expect(mocks.appState).toHaveBeenCalledOnce();
      await manager.shutdown();
    });
  });

  it.each(["android", "ios"])(
    "restores a saved %s session after a process restart and retries an offline startup",
    async (platform) => {
      mocks.platform = platform;
      const saved = JSON.stringify({
        center: "https://center.test/api",
        token: "saved-jwt",
        expiresAt: Date.now() + 3_600_000,
        name: "Me",
        nodeSessionId: "previous-session",
      });
      mocks.get.mockResolvedValue(saved);
      let offline = true;
      const http = vi.fn(async (url: string) => {
        if (offline) throw new TypeError("Network request failed");
        return center(url, { node_session_id: "new-session" });
      });
      vi.stubGlobal("fetch", http);
      const { getNativeAccount } = await import("./native-account.native");
      const manager = await getNativeAccount();
      await vi.advanceTimersByTimeAsync(1);
      expect(manager.snapshot()).toMatchObject({ status: "error", name: "Me" });
      expect(mocks.remove).not.toHaveBeenCalled();
      expect(http.mock.calls[0]?.[0]).toBe(
        "https://center.test/api/v1/node-sessions/previous-session",
      );

      offline = false;
      await vi.advanceTimersByTimeAsync(6_000);
      expect(manager.snapshot()).toMatchObject({ status: "online", name: "Me" });
      expect(http.mock.calls.some(([url]) => url.includes("/auth/"))).toBe(false);
      expect(mocks.remove).not.toHaveBeenCalled();
      expect(mocks.set).toHaveBeenCalledWith(
        "ait.account.session.v1",
        expect.stringContaining('"nodeSessionId":"new-session"'),
      );
      await manager.shutdown();
      expect(mocks.remove).not.toHaveBeenCalled();
    },
  );

  it.each([
    "bad-json",
    JSON.stringify({ token: "expired", expiresAt: 0 }),
    JSON.stringify({
      token: "secret",
      center: "invalid-url",
      name: "Me",
      expiresAt: Date.now() + 60000,
    }),
  ])("discards corrupt or expired credentials without authenticating: %s", async (saved) => {
    mocks.get.mockResolvedValue(saved);
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const { getNativeAccount } = await import("./native-account.native");
    expect((await getNativeAccount()).snapshot().status).toBe("logged_out");
    expect(mocks.remove).toHaveBeenCalledWith("ait.account.session.v1");
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("native mobile hub link", () => {
  it("runs one hub link while signed in, keeps it resumable in the background and stops it on sign-out", async () => {
    mocks.get.mockResolvedValue(
      JSON.stringify({
        center: "https://center.test/api",
        token: "saved-jwt",
        expiresAt: Date.now() + 3_600_000,
        name: "Me",
      }),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => center(url)),
    );
    const { getNativeAccount, getNativeHubLink } = await import("./native-account.native");
    const pending = getNativeHubLink();
    const manager = await getNativeAccount();
    const link = await pending;
    expect(link).toBe(getNativeHubLink());
    await vi.advanceTimersByTimeAsync(10);
    const hubSockets = HubWebSocket.instances;
    expect(hubSockets).toHaveLength(1);
    expect(hubSockets[0]).toMatchObject({
      url: "wss://center.test/api/v1/hub",
      options: { headers: { Authorization: `Bearer ${"e".repeat(64)}` } },
    });
    expect(hubSockets[0]!.frames("hello")[0]).toMatchObject({
      f: ["lease", "hosts", "state", "credit", "download"],
    });
    expect((link as { state: string }).state).toBe("online");

    const onState = mocks.appState.mock.calls[0]![1];
    onState("background");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(hubSockets[0]!.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    // Only the socket closes; the link and its resume token stay for the foreground.
    expect(hubSockets[0]!.close).toHaveBeenCalled();
    expect((link as { state: string }).state).toBe("reconnecting");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(hubSockets).toHaveLength(1);

    onState("active");
    await vi.advanceTimersByTimeAsync(10);
    expect(hubSockets).toHaveLength(2);
    expect(hubSockets[1]).toMatchObject({
      options: { headers: { Authorization: `Bearer ${RESUME_TOKEN}` } },
    });
    expect(hubSockets[1]!.frames("hello")[0]).toMatchObject({ resume: { link: "link-1" } });
    await manager.logout();
    expect(hubSockets[1]!.close).toHaveBeenCalled();
    expect((link as { state: string }).state).toBe("stopped");
  });
});

describe("native mobile hub link without an account", () => {
  it("reports no hub link when the account cannot be restored", async () => {
    mocks.getInstallation.mockRejectedValueOnce(new Error("storage unavailable"));
    const { getNativeAccount, getNativeHubLink } = await import("./native-account.native");
    await expect(getNativeHubLink()).resolves.toBeNull();
    // A later call retries the restore instead of caching the failure.
    await expect(getNativeAccount()).resolves.toBeDefined();
  });
});

describe("native mobile account registry", () => {
  it("replaces a malformed installation id with a new one", async () => {
    mocks.getInstallation.mockResolvedValueOnce("not-a-uuid");
    const { getNativeAccount } = await import("./native-account.native");
    const manager = await getNativeAccount();
    expect(mocks.setInstallation).toHaveBeenCalledWith(
      expect.any(String),
      "22222222-2222-4222-8222-222222222222",
    );
    await manager.shutdown();
  });

  it("publishes account changes to subscribers until they unsubscribe", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => center(url)),
    );
    const native = await import("./native-account.native");
    const listener = vi.fn();
    const unsubscribe = native.subscribeNativeAccount(listener);
    const manager = await native.getNativeAccount();
    await manager.restore({
      center: "https://center.test/api",
      token: "private-jwt",
      expiresAt: Date.now() + 3600_000,
      name: "Me",
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(listener).toHaveBeenLastCalledWith(expect.objectContaining({ name: "Me" }));

    unsubscribe();
    listener.mockClear();
    await manager.logout();
    expect(listener).not.toHaveBeenCalled();
  });

  it("limits relay transports and forgets released ones", async () => {
    const native = await import("./native-account.native");
    const releases = Array.from({ length: 16 }, () =>
      native.registerNativeAccountTransport(() => {}),
    );
    expect(() => native.registerNativeAccountTransport(() => {})).toThrow(
      "Too many account relay connections.",
    );
    releases[0]!();
    expect(() => native.registerNativeAccountTransport(() => {})).not.toThrow();
  });
});
