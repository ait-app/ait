import { describe, expect, it, vi } from "vitest";
import type { DesktopHostBridge } from "@/desktop/host";
import { i18n } from "@/i18n/i18next";
import {
  createDesktopPermissions,
  type DesktopPermissionEnvironment,
  type NavigatorLike,
  type NotificationConstructorLike,
} from "./desktop-permissions";

interface FakeEnvironmentInput {
  isWeb?: boolean;
  desktopHost?: DesktopHostBridge | null;
  notification?: NotificationConstructorLike | null;
  navigator?: NavigatorLike | null;
}

function fakeEnvironment(input: FakeEnvironmentInput = {}): DesktopPermissionEnvironment {
  return {
    isWeb: input.isWeb ?? true,
    getDesktopHost: () => input.desktopHost ?? null,
    getNotification: () => input.notification ?? null,
    getNavigator: () => input.navigator ?? null,
  };
}

describe("desktop-permissions", () => {
  it("shows section only in desktop web runtime", () => {
    expect(
      createDesktopPermissions(
        fakeEnvironment({ isWeb: false }),
      ).shouldShowDesktopPermissionSection(),
    ).toBe(false);

    expect(
      createDesktopPermissions(
        fakeEnvironment({ isWeb: true, desktopHost: null }),
      ).shouldShowDesktopPermissionSection(),
    ).toBe(false);

    expect(
      createDesktopPermissions(
        fakeEnvironment({ isWeb: true, desktopHost: {} as DesktopHostBridge }),
      ).shouldShowDesktopPermissionSection(),
    ).toBe(true);
  });

  it("reads notification and microphone status", async () => {
    const permissions = createDesktopPermissions(
      fakeEnvironment({
        notification: { permission: "default" },
        navigator: {
          permissions: {
            query: vi.fn(async () => ({ state: "granted" })),
          },
          mediaDevices: {
            getUserMedia: vi.fn(),
          },
        },
      }),
    );

    const snapshot = await permissions.getDesktopPermissionSnapshot();

    expect(snapshot.notifications.state).toBe("prompt");
    expect(snapshot.microphone.state).toBe("granted");
    expect(snapshot.checkedAt).toBeTypeOf("number");
  });

  it("queries microphone permission with correct Permissions instance binding", async () => {
    const permissionsApi = {
      query(this: unknown, _descriptor: { name: string }) {
        if (this !== permissionsApi) {
          throw new TypeError("Can only call Permissions.query on instances of Permissions");
        }
        return Promise.resolve({ state: "granted" as const });
      },
    };

    const permissions = createDesktopPermissions(
      fakeEnvironment({
        navigator: {
          permissions: permissionsApi,
          mediaDevices: { getUserMedia: vi.fn() },
        },
      }),
    );

    const snapshot = await permissions.getDesktopPermissionSnapshot();

    expect(snapshot.microphone.state).toBe("granted");
  });

  it("returns a fallback message when runtime blocks Permissions.query", async () => {
    const permissions = createDesktopPermissions(
      fakeEnvironment({
        navigator: {
          permissions: {
            query: vi.fn(async () => {
              throw new TypeError("Can only call Permissions.query on instances of Permissions");
            }),
          },
          mediaDevices: { getUserMedia: vi.fn() },
        },
      }),
    );

    const snapshot = await permissions.getDesktopPermissionSnapshot();

    expect(snapshot.microphone.state).toBe("unknown");
    expect(snapshot.microphone.detail).toContain(
      "Microphone status API is unavailable in this runtime.",
    );
  });

  it("requests notification permission via the browser Notification API", async () => {
    const fakeNotification: NotificationConstructorLike = {
      permission: "default",
      requestPermission: vi.fn(async () => "granted"),
    };

    const permissions = createDesktopPermissions(
      fakeEnvironment({ notification: fakeNotification }),
    );
    const result = await permissions.requestDesktopPermission({ kind: "notifications" });

    expect(result.state).toBe("granted");
    expect(fakeNotification.requestPermission).toHaveBeenCalledTimes(1);
  });

  it("reads browser Notification permission when available", async () => {
    const permissions = createDesktopPermissions(
      fakeEnvironment({
        notification: { permission: "denied" },
        navigator: {},
      }),
    );

    const snapshot = await permissions.getDesktopPermissionSnapshot();

    expect(snapshot.notifications.state).toBe("denied");
  });

  it("requests microphone permission and stops acquired tracks", async () => {
    const stop = vi.fn();
    const getUserMedia = vi.fn(async () => ({
      getTracks: () => [{ stop }],
    }));
    const permissions = createDesktopPermissions(
      fakeEnvironment({
        navigator: {
          permissions: {
            query: vi.fn(async () => ({ state: "granted" })),
          },
          mediaDevices: { getUserMedia },
        },
      }),
    );

    const result = await permissions.requestDesktopPermission({ kind: "microphone" });

    expect(result.state).toBe("granted");
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("maps microphone request denial to denied status", async () => {
    const permissions = createDesktopPermissions(
      fakeEnvironment({
        navigator: {
          mediaDevices: {
            getUserMedia: vi.fn(async () => {
              throw { name: "NotAllowedError", message: "denied" };
            }),
          },
        },
      }),
    );

    const result = await permissions.requestDesktopPermission({ kind: "microphone" });

    expect(result.state).toBe("denied");
  });

  it("uses the active app language for local status details", async () => {
    await i18n.changeLanguage("zh-CN");
    try {
      const permissions = createDesktopPermissions(
        fakeEnvironment({
          notification: { permission: "granted" },
          navigator: {
            permissions: {
              query: vi.fn(async () => ({ state: "prompt" })),
            },
            mediaDevices: { getUserMedia: vi.fn() },
          },
        }),
      );

      const snapshot = await permissions.getDesktopPermissionSnapshot();

      expect(snapshot.notifications.detail).toBe("系统已允许通知。");
      expect(snapshot.microphone.detail).toBe("麦克风权限尚未授予。");
    } finally {
      await i18n.changeLanguage("en");
    }
  });

  it("reports permissions as unavailable outside the web runtime", async () => {
    const permissions = createDesktopPermissions(fakeEnvironment({ isWeb: false }));

    const snapshot = await permissions.getDesktopPermissionSnapshot();

    expect(snapshot.notifications).toEqual({
      state: "unavailable",
      detail: i18n.t("desktop.permissions.notifications.webOnly"),
    });
    expect(snapshot.microphone).toEqual({
      state: "unavailable",
      detail: i18n.t("desktop.permissions.microphone.webOnly"),
    });
    await expect(permissions.requestDesktopPermission({ kind: "notifications" })).resolves.toEqual({
      state: "unavailable",
      detail: i18n.t("desktop.permissions.notifications.requestsWebOnly"),
    });
    await expect(permissions.requestDesktopPermission({ kind: "microphone" })).resolves.toEqual({
      state: "unavailable",
      detail: i18n.t("desktop.permissions.microphone.requestsWebOnly"),
    });
  });

  it("prefers the desktop host's own notification support check", async () => {
    const supported = createDesktopPermissions(
      fakeEnvironment({
        desktopHost: { notification: { isSupported: async () => true } },
        notification: { permission: "denied" },
      }),
    );
    const unsupported = createDesktopPermissions(
      fakeEnvironment({ desktopHost: { notification: { isSupported: async () => false } } }),
    );
    const broken = createDesktopPermissions(
      fakeEnvironment({
        desktopHost: {
          notification: {
            isSupported: async () => {
              throw new Error("ipc closed");
            },
          },
        },
        notification: { permission: "denied" },
      }),
    );

    expect((await supported.getDesktopPermissionSnapshot()).notifications).toEqual({
      state: "granted",
      detail: i18n.t("desktop.permissions.notifications.supported"),
    });
    expect((await unsupported.getDesktopPermissionSnapshot()).notifications).toEqual({
      state: "unavailable",
      detail: i18n.t("desktop.permissions.notifications.unsupported"),
    });
    expect((await broken.getDesktopPermissionSnapshot()).notifications.state).toBe("denied");
  });

  it("describes notification states it cannot classify or read", async () => {
    const odd = createDesktopPermissions(
      fakeEnvironment({ notification: { permission: "maybe" } }),
    );
    const missing = createDesktopPermissions(fakeEnvironment());

    expect((await odd.getDesktopPermissionSnapshot()).notifications).toEqual({
      state: "unknown",
      detail: i18n.t("desktop.permissions.notifications.unexpectedState", { state: "maybe" }),
    });
    expect((await missing.getDesktopPermissionSnapshot()).notifications).toEqual({
      state: "unavailable",
      detail: i18n.t("desktop.permissions.notifications.apiUnavailable"),
    });
    await expect(missing.requestDesktopPermission({ kind: "notifications" })).resolves.toEqual({
      state: "unavailable",
      detail: i18n.t("desktop.permissions.notifications.requestUnavailable"),
    });
  });

  it("reports a notification prompt that failed", async () => {
    const permissions = createDesktopPermissions(
      fakeEnvironment({
        notification: {
          requestPermission: async () => {
            throw new Error("prompt blocked");
          },
        },
      }),
    );

    await expect(permissions.requestDesktopPermission({ kind: "notifications" })).resolves.toEqual({
      state: "unknown",
      detail: i18n.t("desktop.permissions.notifications.requestFailed", {
        message: "prompt blocked",
      }),
    });
  });

  it.each([
    ["denied", "denied", "desktop.permissions.microphone.denied"],
    ["prompt", "prompt", "desktop.permissions.microphone.notGranted"],
  ])("maps a %s microphone permission", async (reported, state, detailKey) => {
    const permissions = createDesktopPermissions(
      fakeEnvironment({ navigator: { permissions: { query: async () => ({ state: reported }) } } }),
    );

    expect((await permissions.getDesktopPermissionSnapshot()).microphone).toEqual({
      state,
      detail: i18n.t(detailKey),
    });
  });

  it("explains microphone states it cannot determine", async () => {
    const micStatus = async (navigator: NavigatorLike | null) =>
      (
        await createDesktopPermissions(
          fakeEnvironment({ navigator }),
        ).getDesktopPermissionSnapshot()
      ).microphone;

    expect(await micStatus(null)).toEqual({
      state: "unavailable",
      detail: i18n.t("desktop.permissions.microphone.navigatorUnavailable"),
    });
    expect(await micStatus({ permissions: { query: async () => ({ state: "paused" }) } })).toEqual({
      state: "unknown",
      detail: i18n.t("desktop.permissions.microphone.unexpectedState", { state: "paused" }),
    });
    expect(await micStatus({ permissions: { query: async () => ({}) } })).toEqual({
      state: "unknown",
      detail: i18n.t("desktop.permissions.microphone.unexpectedState", { state: "unknown" }),
    });
    expect(
      await micStatus({
        permissions: {
          query: async () => {
            throw new Error("query exploded");
          },
        },
      }),
    ).toEqual({
      state: "unknown",
      detail: i18n.t("desktop.permissions.microphone.queryFailed", { message: "query exploded" }),
    });
    expect(await micStatus({})).toEqual({
      state: "unavailable",
      detail: i18n.t("desktop.permissions.microphone.captureUnavailable"),
    });
    expect(await micStatus({ mediaDevices: { getUserMedia: vi.fn() } })).toEqual({
      state: "unknown",
      detail: i18n.t("desktop.permissions.microphone.permissionApiUnavailable"),
    });
  });

  it("explains why a microphone request could not be made or failed", async () => {
    const request = (navigator: NavigatorLike | null) =>
      createDesktopPermissions(fakeEnvironment({ navigator })).requestDesktopPermission({
        kind: "microphone",
      });
    const failingWith = (error: unknown): NavigatorLike => ({
      mediaDevices: {
        getUserMedia: async () => {
          throw error;
        },
      },
    });

    await expect(request(null)).resolves.toEqual({
      state: "unavailable",
      detail: i18n.t("desktop.permissions.microphone.captureApiUnavailable"),
    });
    await expect(request(failingWith({ name: "DevicesNotFoundError" }))).resolves.toEqual({
      state: "unavailable",
      detail: i18n.t("desktop.permissions.microphone.noDevice"),
    });
    await expect(request(failingWith({ name: "PermissionDeniedError" }))).resolves.toEqual({
      state: "denied",
      detail: i18n.t("desktop.permissions.microphone.requestDenied"),
    });
    await expect(request(failingWith(new Error("device busy")))).resolves.toEqual({
      state: "unknown",
      detail: i18n.t("desktop.permissions.microphone.requestFailed", { message: "device busy" }),
    });
    await expect(request(failingWith("device busy"))).resolves.toMatchObject({ state: "unknown" });
  });
});
