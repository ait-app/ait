import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import type { HubAccountConnection } from "@ait/client/internal/hub";
import { revokePushNotifications, startPushNotifications } from "../index.native";
import { startAccountPushNotifications, revokeAccountPushNotifications } from "./account";
import { refreshPushRegistrations } from "./subscriptions";

const mocks = vi.hoisted(() => ({
  platform: { OS: "ios" },
  appState: { currentState: "active", addEventListener: vi.fn() },
  getItem: vi.fn(),
  setItem: vi.fn(),
  removeItem: vi.fn(),
  permissions: vi.fn(),
  request: vi.fn(),
  deviceToken: vi.fn(),
  channel: vi.fn(),
  tokenListener: vi.fn(),
  environment: vi.fn(),
  releaseType: vi.fn(),
}));

vi.mock("react-native", () => ({ Platform: mocks.platform, AppState: mocks.appState }));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: mocks.getItem, setItem: mocks.setItem, removeItem: mocks.removeItem },
}));
vi.mock("expo-application", () => ({
  applicationId: "dev.ait.mobile",
  getIosPushNotificationServiceEnvironmentAsync: mocks.environment,
  getIosApplicationReleaseTypeAsync: mocks.releaseType,
  ApplicationReleaseType: { UNKNOWN: 0, SIMULATOR: 1, DEVELOPMENT: 3, APP_STORE: 5 },
}));
vi.mock("expo-notifications", () => ({
  PermissionStatus: { GRANTED: "granted" },
  IosAuthorizationStatus: { PROVISIONAL: 3, EPHEMERAL: 4 },
  AndroidImportance: { DEFAULT: 3 },
  getPermissionsAsync: mocks.permissions,
  requestPermissionsAsync: mocks.request,
  getDevicePushTokenAsync: mocks.deviceToken,
  setNotificationChannelAsync: mocks.channel,
  addPushTokenListener: mocks.tokenListener,
}));

function client() {
  return {
    isConnected: true,
    registerPushToken: vi.fn((_token: string) => {}),
    unregisterPushToken: vi.fn(async (_token: string) => {}),
    subscribeConnectionStatus: vi.fn(() => vi.fn()),
  };
}
const cleanups: (() => void)[] = [];
function start() {
  const host = client();
  cleanups.push(
    startPushNotifications({ client: host as unknown as DaemonClient, serverId: "host" }),
  );
  return host;
}
const granted = { status: "granted", granted: true, canAskAgain: true };

describe("native push registration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.platform.OS = "ios";
    mocks.appState.currentState = "active";
    mocks.appState.addEventListener.mockReturnValue({ remove: vi.fn() });
    mocks.tokenListener.mockReturnValue({ remove: vi.fn() });
    mocks.getItem.mockResolvedValue(null);
    mocks.setItem.mockResolvedValue(undefined);
    mocks.removeItem.mockResolvedValue(undefined);
    mocks.permissions.mockResolvedValue({
      status: "undetermined",
      granted: false,
      canAskAgain: true,
    });
    mocks.request.mockResolvedValue(granted);
    mocks.deviceToken.mockResolvedValue({ type: "ios", data: "native-device" });
    mocks.environment.mockResolvedValue("production");
    mocks.releaseType.mockResolvedValue(0);
    mocks.channel.mockResolvedValue(null);
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    cleanups.splice(0).forEach((stop) => stop());
    vi.restoreAllMocks();
  });

  it("requests system permission even with a broken cache and registers APNs without an Expo project", async () => {
    mocks.getItem.mockRejectedValue(new Error("test storage failure"));
    mocks.setItem.mockRejectedValue(new Error("test storage failure"));
    const host = start();
    await vi.waitFor(() => expect(host.registerPushToken).toHaveBeenCalledTimes(1));
    expect(mocks.request).toHaveBeenCalledWith({
      ios: { allowAlert: true, allowBadge: true, allowSound: true },
    });
    expect(JSON.parse(host.registerPushToken.mock.calls[0][0])).toEqual({
      provider: "apns",
      token: "native-device",
      bundleId: "dev.ait.mobile",
      environment: "production",
    });
  });

  it("creates the Android channel before requesting permission and registers a native FCM token", async () => {
    mocks.platform.OS = "android";
    const host = start();
    await vi.waitFor(() => expect(host.registerPushToken).toHaveBeenCalledOnce());
    expect(mocks.channel.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.request.mock.invocationCallOrder[0],
    );
    expect(JSON.parse(host.registerPushToken.mock.calls[0][0])).toEqual({
      provider: "fcm",
      token: "native-device",
    });
    expect(mocks.environment).not.toHaveBeenCalled();
  });

  it("registers an App Store APNs token without an embedded provisioning profile", async () => {
    mocks.environment.mockResolvedValue(null);
    mocks.releaseType.mockResolvedValue(5);
    const host = start();
    await vi.waitFor(() => expect(host.registerPushToken).toHaveBeenCalledOnce());
    expect(JSON.parse(host.registerPushToken.mock.calls[0][0])).toMatchObject({
      provider: "apns",
      environment: "production",
    });
  });

  it("preserves the provisioning profile's development APNs environment", async () => {
    mocks.environment.mockResolvedValue("development");
    const host = start();
    await vi.waitFor(() => expect(host.registerPushToken).toHaveBeenCalledOnce());
    expect(JSON.parse(host.registerPushToken.mock.calls[0][0]).environment).toBe("development");
    expect(mocks.releaseType).not.toHaveBeenCalled();
  });

  it.each([0, 1, 3])("does not guess an APNs environment for release type %s", async (type) => {
    mocks.environment.mockResolvedValue(null);
    mocks.releaseType.mockResolvedValue(type);
    const host = start();
    await vi.waitFor(() =>
      expect(console.warn).toHaveBeenCalledWith(
        "[PushNotifications] APNs entitlement or application ID is unavailable",
      ),
    );
    expect(host.registerPushToken).not.toHaveBeenCalled();
  });

  it("waits until foreground to request permission and recovers when returning from system settings", async () => {
    mocks.appState.currentState = "background";
    const host = start();
    expect(mocks.request).not.toHaveBeenCalled();
    mocks.appState.currentState = "active";
    const listener = mocks.appState.addEventListener.mock.calls[0][1];
    listener("active");
    await vi.waitFor(() => expect(host.registerPushToken).toHaveBeenCalledOnce());
    mocks.deviceToken.mockResolvedValue({ type: "ios", data: "rotated-device" });
    listener("active");
    await vi.waitFor(() => expect(host.registerPushToken).toHaveBeenCalledTimes(2));
    expect(host.unregisterPushToken).toHaveBeenCalledTimes(1);
  });

  it("honors denied permission and refreshes registration after explicitly enabling permission", async () => {
    mocks.permissions.mockResolvedValue({ status: "denied", granted: false, canAskAgain: false });
    const host = start();
    await vi.waitFor(() => expect(mocks.removeItem).toHaveBeenCalled());
    expect(mocks.request).not.toHaveBeenCalled();
    expect(host.registerPushToken).not.toHaveBeenCalled();
    mocks.permissions.mockResolvedValue(granted);
    refreshPushRegistrations();
    await vi.waitFor(() => expect(host.registerPushToken).toHaveBeenCalledOnce());
  });

  it("shares one permission prompt across hosts, accepts provisional permission, and stops cleanly", async () => {
    const first = start();
    const second = start();
    await vi.waitFor(() => expect(second.registerPushToken).toHaveBeenCalledOnce());
    expect(first.registerPushToken).toHaveBeenCalledOnce();
    expect(mocks.request).toHaveBeenCalledOnce();
    cleanups.splice(0).forEach((stop) => stop());
    mocks.request.mockClear();
    mocks.permissions.mockResolvedValue({
      status: "undetermined",
      granted: false,
      canAskAgain: true,
      ios: { status: 3 },
    });
    const provisional = start();
    await vi.waitFor(() => expect(provisional.registerPushToken).toHaveBeenCalledOnce());
    expect(mocks.request).not.toHaveBeenCalled();
    cleanups.splice(0).forEach((stop) => stop());
    refreshPushRegistrations();
    expect(provisional.registerPushToken).toHaveBeenCalledOnce();
  });

  it("uses the rotated native token directly without recursively requesting another token", async () => {
    const host = start();
    await vi.waitFor(() => expect(host.registerPushToken).toHaveBeenCalledOnce());
    mocks.deviceToken.mockClear();
    const changed = mocks.tokenListener.mock.calls[0][0];
    changed({ type: "ios", data: "rotated-native-token" });
    await vi.waitFor(() => expect(host.registerPushToken).toHaveBeenCalledTimes(2));
    expect(mocks.deviceToken).not.toHaveBeenCalled();
    expect(JSON.parse(host.registerPushToken.mock.calls[1][0]).token).toBe("rotated-native-token");
  });
});

describe("native push registration recovery", () => {
  const cachedToken = JSON.stringify({ provider: "fcm", token: "cached-device" });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.platform.OS = "android";
    mocks.appState.currentState = "active";
    mocks.appState.addEventListener.mockReturnValue({ remove: vi.fn() });
    mocks.tokenListener.mockReturnValue({ remove: vi.fn() });
    mocks.getItem.mockResolvedValue(null);
    mocks.setItem.mockResolvedValue(undefined);
    mocks.removeItem.mockResolvedValue(undefined);
    mocks.permissions.mockResolvedValue(granted);
    mocks.deviceToken.mockResolvedValue({ type: "android", data: "native-device" });
    mocks.channel.mockResolvedValue(null);
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    cleanups.splice(0).forEach((stop) => stop());
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("falls back to the cached token when the native lookup fails or is empty", async () => {
    mocks.getItem.mockResolvedValue(cachedToken);
    mocks.deviceToken.mockRejectedValueOnce(new Error("FCM unavailable"));
    const host = start();
    await vi.waitFor(() => expect(host.registerPushToken).toHaveBeenCalledWith(cachedToken));

    mocks.deviceToken.mockResolvedValueOnce({ type: "android", data: "   " });
    refreshPushRegistrations();
    await vi.waitFor(() => expect(host.registerPushToken).toHaveBeenCalledTimes(2));
    expect(host.registerPushToken).toHaveBeenLastCalledWith(cachedToken);
    expect(host.unregisterPushToken).not.toHaveBeenCalled();
  });

  it("retries a failed token lookup while the app stays active", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    mocks.deviceToken.mockRejectedValueOnce(new Error("FCM unavailable"));
    const host = start();
    await vi.waitFor(() =>
      expect(console.warn).toHaveBeenCalledWith(
        "[PushNotifications] Registration failed; retrying while active",
      ),
    );
    expect(host.registerPushToken).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(30_000); // virtual time
    await vi.waitFor(() => expect(host.registerPushToken).toHaveBeenCalledOnce());
  });

  it("retries a registration the daemon rejected", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const host = start();
    host.registerPushToken.mockImplementationOnce(() => Promise.reject(new Error("daemon busy")));
    await vi.waitFor(() => expect(host.registerPushToken).toHaveBeenCalledOnce());

    await vi.advanceTimersByTimeAsync(30_000); // virtual time
    await vi.waitFor(() => expect(host.registerPushToken).toHaveBeenCalledTimes(2));
  });

  it("registers again when the daemon reconnects", async () => {
    const host = start();
    const onStatus = (
      host.subscribeConnectionStatus.mock.calls[0] as unknown as [
        (state: { status: string }) => void,
      ]
    )[0];
    onStatus({ status: "connected" });
    await vi.waitFor(() => expect(host.registerPushToken).toHaveBeenCalledOnce());

    onStatus({ status: "disconnected" });
    onStatus({ status: "connected" });
    expect(host.registerPushToken).toHaveBeenCalledTimes(2);
  });

  it("applies a token rotation that arrives during a lookup", async () => {
    const lookup = Promise.withResolvers<{ type: string; data: string }>();
    mocks.deviceToken.mockReturnValueOnce(lookup.promise);
    const host = start();
    const changed = mocks.tokenListener.mock.calls[0][0];
    changed({ type: "android", data: "rotated-device" });
    lookup.resolve({ type: "android", data: "native-device" });

    await vi.waitFor(() => expect(host.registerPushToken).toHaveBeenCalledTimes(2));
    expect(JSON.parse(host.registerPushToken.mock.calls[1][0]).token).toBe("rotated-device");
    expect(host.unregisterPushToken).toHaveBeenCalledWith(
      JSON.stringify({ provider: "fcm", token: "native-device" }),
    );
  });
});

describe("native push revocation", () => {
  const cachedToken = JSON.stringify({ provider: "fcm", token: "cached-device" });
  const revokingClient = (revocation: boolean) => ({
    isConnected: true,
    getLastServerInfoMessage: () => ({ features: { pushTokenRevocation: revocation } }),
    unregisterPushToken: vi.fn(async (_token: string) => {}),
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getItem.mockResolvedValue(cachedToken);
    mocks.removeItem.mockResolvedValue(undefined);
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it("unregisters the cached token from a daemon that supports revocation", async () => {
    const host = revokingClient(true);
    await revokePushNotifications({ client: host as unknown as DaemonClient, serverId: "host" });
    expect(host.unregisterPushToken).toHaveBeenCalledWith(cachedToken);
    expect(mocks.removeItem).toHaveBeenCalledWith("@ait:native-push-token:host");
  });

  it("forgets the token locally when the daemon cannot revoke it", async () => {
    const legacy = revokingClient(false);
    await revokePushNotifications({ client: legacy as unknown as DaemonClient, serverId: "host" });
    expect(legacy.unregisterPushToken).not.toHaveBeenCalled();

    const failing = revokingClient(true);
    failing.unregisterPushToken.mockRejectedValueOnce(new Error("offline"));
    await revokePushNotifications({ client: failing as unknown as DaemonClient, serverId: "host" });
    expect(console.warn).toHaveBeenCalledWith("[PushNotifications] Failed to revoke push token");
    expect(mocks.removeItem).toHaveBeenCalledTimes(2);
  });

  it("reports a local removal failure without throwing", async () => {
    mocks.removeItem.mockRejectedValueOnce(new Error("storage locked"));
    await expect(
      revokePushNotifications({ client: null, serverId: "host" }),
    ).resolves.toBeUndefined();
    expect(console.warn).toHaveBeenCalledWith(
      "[PushNotifications] Failed to remove local push subscription",
    );
  });
});

// Account registration uses the same native token/permission lifecycle, once for all Hosts.
describe("account push registration", () => {
  it("registers without a daemon connection and revokes before account logout", async () => {
    vi.clearAllMocks();
    mocks.platform.OS = "android";
    mocks.appState.currentState = "active";
    mocks.appState.addEventListener.mockReturnValue({ remove: vi.fn() });
    mocks.tokenListener.mockReturnValue({ remove: vi.fn() });
    mocks.getItem.mockResolvedValue(null);
    mocks.setItem.mockResolvedValue(undefined);
    mocks.removeItem.mockResolvedValue(undefined);
    mocks.permissions.mockResolvedValue(granted);
    mocks.deviceToken.mockResolvedValue({ type: "android", data: "account-device" });
    mocks.channel.mockResolvedValue(null);
    const call = vi.fn(async () => ({}));
    const connection = {
      call,
      subscribe: () => () => {},
      snapshot: () => ({ state: "online", methods: ["push.register", "push.unregister.request"] }),
    };
    const stop = startAccountPushNotifications({
      connection: connection as unknown as HubAccountConnection,
      key: "https://center",
    });
    try {
      await vi.waitFor(() =>
        expect(call).toHaveBeenCalledWith("push.register", {
          token: JSON.stringify({ provider: "fcm", token: "account-device" }),
        }),
      );
      await revokeAccountPushNotifications();
      expect(call).toHaveBeenLastCalledWith("push.unregister.request", {
        token: JSON.stringify({ provider: "fcm", token: "account-device" }),
      });
      expect(mocks.removeItem).toHaveBeenCalledWith(
        "@ait:native-push-token:account:https://center",
      );
    } finally {
      stop();
    }
  });
});
