import Module from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface MockNotificationOptions {
  body?: string;
  data?: Record<string, unknown>;
  icon?: string;
}

interface MockNotificationInstance {
  title: string;
  options?: MockNotificationOptions;
  clickListeners: Array<(event: Event) => void>;
  addEventListener: (event: string, listener: (event: Event) => void) => void;
  close: ReturnType<typeof vi.fn>;
}

interface GlobalSnapshot {
  Notification: unknown;
  CustomEvent: unknown;
  dispatchEvent: unknown;
  focus: unknown;
  location: unknown;
}

const originalGlobals: GlobalSnapshot = {
  Notification: (globalThis as { Notification?: unknown }).Notification,
  CustomEvent: (globalThis as { CustomEvent?: unknown }).CustomEvent,
  dispatchEvent: (globalThis as { dispatchEvent?: unknown }).dispatchEvent,
  focus: (globalThis as { focus?: unknown }).focus,
  location: (globalThis as { location?: unknown }).location,
};
const NOTIFICATION_ICON_URI =
  "http://localhost:8081/packages/app/assets/images/notification-icon.png";
const scheduleNativeNotification = vi.fn(async (_request: unknown) => "notification-id");

async function loadModuleForPlatform(
  platform: "web" | "ios" | "android",
  options?: {
    appState?: "active" | "background";
    nativePermission?: boolean;
    desktopHost?: {
      notification?: {
        sendNotification?: (payload: {
          title: string;
          body?: string;
          data?: Record<string, unknown>;
        }) => Promise<boolean>;
      };
    } | null;
  },
) {
  vi.resetModules();
  vi.doMock("react-native", () => ({
    Platform: { OS: platform },
    AppState: { currentState: options?.appState ?? "active" },
  }));
  vi.doMock("expo-notifications", () => ({
    scheduleNotificationAsync: scheduleNativeNotification,
  }));
  vi.doMock("@/push-notifications/internal/permissions", () => ({
    ensureNativeNotificationPermission: async () => options?.nativePermission ?? true,
  }));
  vi.doMock("@/desktop/host", () => ({
    getDesktopHost: () => options?.desktopHost ?? null,
  }));
  vi.doMock("expo-asset", () => ({
    Asset: {
      fromModule: vi.fn(() => ({ uri: NOTIFICATION_ICON_URI })),
    },
  }));
  return import("./os-notifications");
}

function restoreGlobals(): void {
  (globalThis as { Notification?: unknown }).Notification = originalGlobals.Notification;
  (globalThis as { CustomEvent?: unknown }).CustomEvent = originalGlobals.CustomEvent;
  (globalThis as { dispatchEvent?: unknown }).dispatchEvent = originalGlobals.dispatchEvent;
  (globalThis as { focus?: unknown }).focus = originalGlobals.focus;
  (globalThis as { location?: unknown }).location = originalGlobals.location;
}

describe("sendOsNotification", () => {
  beforeEach(() => {
    scheduleNativeNotification.mockClear();
    class MockCustomEvent<T = unknown> {
      type: string;
      detail: T;
      cancelable: boolean;
      defaultPrevented = false;

      constructor(type: string, init?: { detail?: T; cancelable?: boolean }) {
        this.type = type;
        this.detail = (init?.detail ?? null) as T;
        this.cancelable = init?.cancelable ?? false;
      }

      preventDefault(): void {
        if (this.cancelable) {
          this.defaultPrevented = true;
        }
      }
    }

    (globalThis as { CustomEvent?: unknown }).CustomEvent = MockCustomEvent;
    (globalThis as { focus?: unknown }).focus = vi.fn();
  });

  afterEach(() => {
    vi.doUnmock("react-native");
    vi.doUnmock("expo-notifications");
    vi.doUnmock("@/push-notifications/internal/permissions");
    vi.restoreAllMocks();
    vi.resetModules();
    restoreGlobals();
  });

  it.each(["ios", "android"] as const)(
    "presents an active %s completion as a local notification",
    async (platform) => {
      const { sendOsNotification } = await loadModuleForPlatform(platform);
      const data = { serverId: "host", workspaceId: "workspace", agentId: "agent" };
      expect(await sendOsNotification({ title: "Agent finished", body: "Done", data })).toBe(true);
      expect(scheduleNativeNotification).toHaveBeenCalledWith({
        content: { title: "Agent finished", body: "Done", data, sound: "default" },
        trigger: null,
      });
    },
  );

  it("leaves background delivery to APNs/FCM and honors denied permission", async () => {
    const background = await loadModuleForPlatform("ios", { appState: "background" });
    expect(await background.sendOsNotification({ title: "Done" })).toBe(false);
    const denied = await loadModuleForPlatform("ios", { nativePermission: false });
    expect(await denied.sendOsNotification({ title: "Done" })).toBe(false);
    expect(scheduleNativeNotification).not.toHaveBeenCalled();
  });

  it("schedules a native test without undefined optional content fields", async () => {
    const { sendOsNotification } = await loadModuleForPlatform("ios");
    expect(await sendOsNotification({ title: "Test notification" })).toBe(true);
    expect(scheduleNativeNotification.mock.calls[0]?.[0]).toStrictEqual({
      content: { title: "Test notification", data: {}, sound: "default" },
      trigger: null,
    });
  });

  it("dispatches a click event that the app can handle", async () => {
    const created: MockNotificationInstance[] = [];

    class MockNotification implements MockNotificationInstance {
      static permission = "granted";
      static requestPermission = vi.fn(async () => "granted");
      clickListeners: Array<(event: Event) => void> = [];
      close = vi.fn();

      constructor(
        public title: string,
        public options?: MockNotificationOptions,
      ) {
        created.push(this);
      }

      addEventListener(event: string, listener: (event: Event) => void): void {
        if (event === "click") {
          this.clickListeners.push(listener);
        }
      }
    }

    const dispatchEvent = vi.fn((event: unknown) => {
      void event;
      return false;
    });
    const assign = vi.fn();

    (globalThis as { Notification?: unknown }).Notification = MockNotification;
    (globalThis as { dispatchEvent?: unknown }).dispatchEvent = dispatchEvent;
    (globalThis as { location?: unknown }).location = { assign };

    const { sendOsNotification, WEB_NOTIFICATION_CLICK_EVENT } = await loadModuleForPlatform("web");

    const sent = await sendOsNotification({
      title: "Agent finished",
      body: "Done",
      data: { serverId: "srv-1", agentId: "agent-1" },
    });

    expect(sent).toBe(true);
    expect(created).toHaveLength(1);

    const clicked = created[0];
    expect(clicked.clickListeners).toHaveLength(1);
    clicked.clickListeners[0]?.({} as Event);

    expect(dispatchEvent).toHaveBeenCalledTimes(1);
    const event = dispatchEvent.mock.calls[0]?.[0] as {
      type?: string;
      detail?: { data?: Record<string, unknown> };
    };
    expect(event?.type).toBe(WEB_NOTIFICATION_CLICK_EVENT);
    expect(event?.detail).toEqual({
      data: { serverId: "srv-1", agentId: "agent-1" },
    });
    expect(assign).not.toHaveBeenCalled();
  });

  it("falls back to route navigation when no listener handles the click", async () => {
    const created: MockNotificationInstance[] = [];

    class MockNotification implements MockNotificationInstance {
      static permission = "granted";
      static requestPermission = vi.fn(async () => "granted");
      clickListeners: Array<(event: Event) => void> = [];
      close = vi.fn();

      constructor(
        public title: string,
        public options?: MockNotificationOptions,
      ) {
        created.push(this);
      }

      addEventListener(event: string, listener: (event: Event) => void): void {
        if (event === "click") {
          this.clickListeners.push(listener);
        }
      }
    }

    const dispatchEvent = vi.fn((event: unknown) => {
      void event;
      return true;
    });
    const assign = vi.fn();

    (globalThis as { Notification?: unknown }).Notification = MockNotification;
    (globalThis as { dispatchEvent?: unknown }).dispatchEvent = dispatchEvent;
    (globalThis as { location?: unknown }).location = { assign };

    const { sendOsNotification } = await loadModuleForPlatform("web");

    await sendOsNotification({
      title: "Agent finished",
      data: {
        serverId: "srv with space",
        workspaceId: "workspace-1",
        agentId: "agent/1",
      },
    });

    const clicked = created[0];
    expect(clicked.clickListeners).toHaveLength(1);
    clicked.clickListeners[0]?.({} as Event);

    expect(assign).toHaveBeenCalledWith(
      "/h/srv%20with%20space/workspace/workspace-1?open=agent%3Aagent%2F1",
    );
  });

  it("returns false when the Notification API is unavailable", async () => {
    (globalThis as { Notification?: unknown }).Notification = undefined;
    const { sendOsNotification } = await loadModuleForPlatform("web");
    const sent = await sendOsNotification({
      title: "Agent finished",
      body: "Done",
      data: { serverId: "srv-1", agentId: "agent-1" },
    });

    expect(sent).toBe(false);
  });

  it("does not attach a click handler when there is no route target", async () => {
    const created: MockNotificationInstance[] = [];

    class MockNotification implements MockNotificationInstance {
      static permission = "granted";
      static requestPermission = vi.fn(async () => "granted");
      clickListeners: Array<(event: Event) => void> = [];
      close = vi.fn();

      constructor(
        public title: string,
        public options?: MockNotificationOptions,
      ) {
        created.push(this);
      }

      addEventListener(event: string, listener: (event: Event) => void): void {
        if (event === "click") {
          this.clickListeners.push(listener);
        }
      }
    }

    (globalThis as { Notification?: unknown }).Notification = MockNotification;
    (globalThis as { dispatchEvent?: unknown }).dispatchEvent = vi.fn();
    (globalThis as { location?: unknown }).location = { assign: vi.fn() };

    const { sendOsNotification } = await loadModuleForPlatform("web");

    const sent = await sendOsNotification({
      title: "Paseo notification test",
      body: "If you can see this, desktop notifications work.",
    });

    expect(sent).toBe(true);
    expect(created).toHaveLength(1);
    expect(created[0]?.clickListeners).toHaveLength(0);
  });

  it("treats a rejected permission request as denied and asks again next time", async () => {
    const created: unknown[] = [];
    const requestPermission = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error("requires user gesture"))
      .mockResolvedValueOnce("granted");

    class MockNotification {
      static permission = "default";
      static requestPermission = requestPermission;
      constructor() {
        created.push(this);
      }
      addEventListener(): void {}
    }

    (globalThis as { Notification?: unknown }).Notification = MockNotification;
    const { sendOsNotification } = await loadModuleForPlatform("web");

    await expect(sendOsNotification({ title: "first" })).resolves.toBe(false);
    await expect(sendOsNotification({ title: "second" })).resolves.toBe(true);
    expect(requestPermission).toHaveBeenCalledTimes(2);
    expect(created).toHaveLength(1);
  });

  it("uses the desktop notification bridge when available", async () => {
    const sendNotification = vi.fn(async () => true);

    const { sendOsNotification } = await loadModuleForPlatform("web", {
      desktopHost: {
        notification: {
          sendNotification,
        },
      },
    });

    const sent = await sendOsNotification({
      title: "Paseo notification test",
      body: "If you can see this, desktop notifications work.",
      data: { serverId: "srv-1" },
    });

    expect(sent).toBe(true);
    expect(sendNotification).toHaveBeenCalledWith({
      title: "Paseo notification test",
      body: "If you can see this, desktop notifications work.",
      data: { serverId: "srv-1" },
    });
  });
});

describe("notification permission and delivery edge cases", () => {
  afterEach(() => {
    vi.doUnmock("react-native");
    vi.doUnmock("expo-notifications");
    vi.doUnmock("@/push-notifications/internal/permissions");
    vi.restoreAllMocks();
    vi.resetModules();
    restoreGlobals();
    scheduleNativeNotification.mockReset();
    scheduleNativeNotification.mockResolvedValue("notification-id");
  });

  function installNotification(permission: string, requestPermission?: () => Promise<string>) {
    const created: Array<{
      title: string;
      options?: MockNotificationOptions;
      listeners: Array<() => void>;
    }> = [];
    class MockNotification {
      static permission = permission;
      static requestPermission = requestPermission;
      listeners: Array<() => void> = [];
      constructor(
        public title: string,
        public options?: MockNotificationOptions,
      ) {
        created.push(this);
      }
      addEventListener(_type: string, listener: () => void): void {
        this.listeners.push(listener);
      }
    }
    (globalThis as { Notification?: unknown }).Notification = MockNotification;
    return created;
  }

  it("reports web permission from the Notification API", async () => {
    (globalThis as { Notification?: unknown }).Notification = undefined;
    let module = await loadModuleForPlatform("web");
    await expect(module.ensureOsNotificationPermission()).resolves.toBe(false);

    installNotification("denied");
    module = await loadModuleForPlatform("web");
    await expect(module.ensureOsNotificationPermission()).resolves.toBe(false);

    installNotification("granted");
    module = await loadModuleForPlatform("web");
    await expect(module.ensureOsNotificationPermission()).resolves.toBe(true);
  });

  it("asks the native permission module on native platforms", async () => {
    const module = await loadModuleForPlatform("android", { nativePermission: false });
    await expect(module.ensureOsNotificationPermission()).resolves.toBe(false);
  });

  it("shares one pending browser permission prompt between callers", async () => {
    let answer!: (permission: string) => void;
    const requestPermission = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          answer = resolve;
        }),
    );
    installNotification("default", requestPermission);
    const module = await loadModuleForPlatform("web");

    const first = module.ensureOsNotificationPermission();
    await Promise.resolve();
    const second = module.ensureOsNotificationPermission();
    await vi.waitFor(() => expect(requestPermission).toHaveBeenCalledTimes(1));
    answer("granted");

    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(true);
    expect(requestPermission).toHaveBeenCalledTimes(1);
  });

  it("treats a browser without a permission prompt as denied", async () => {
    installNotification("default");
    const module = await loadModuleForPlatform("web");
    await expect(module.ensureOsNotificationPermission()).resolves.toBe(false);
  });

  it("reuses the resolved notification icon", async () => {
    // Metro turns the icon's `require` into an asset id; Node would parse the PNG as JavaScript.
    const loaders = (Module as unknown as { _extensions: Record<string, unknown> })._extensions;
    loaders[".png"] = (asset: { exports: unknown }) => {
      asset.exports = 1;
    };
    try {
      const created = installNotification("granted");
      const module = await loadModuleForPlatform("web");
      const { Asset } = await import("expo-asset");

      await module.sendOsNotification({ title: "one" });
      await module.sendOsNotification({ title: "two" });

      // The icon is resolved on the first notification and reused afterwards.
      expect(created.map((notification) => notification.options?.icon)).toEqual([
        NOTIFICATION_ICON_URI,
        NOTIFICATION_ICON_URI,
      ]);
      expect(Asset.fromModule).toHaveBeenCalledOnce();
    } finally {
      delete loaders[".png"];
      // Drop the loaded icon too, so later cases take the unresolved-icon path again.
      const requireFromHere = Module.createRequire(import.meta.url);
      delete requireFromHere.cache[
        requireFromHere.resolve("../../assets/images/notification-icon.png")
      ];
    }
  });

  it("navigates through location.href when the click cannot be dispatched", async () => {
    const created = installNotification("granted");
    (globalThis as { dispatchEvent?: unknown }).dispatchEvent = undefined;
    const location = { href: "/" };
    (globalThis as { location?: unknown }).location = location;
    const module = await loadModuleForPlatform("web");

    await module.sendOsNotification({ title: "Done", data: { serverId: "srv-1" } });
    created[0]?.listeners[0]?.();

    expect(location.href).not.toBe("/");
    expect(location.href).toContain("srv-1");
  });

  it("ignores a click when there is no location to navigate", async () => {
    const created = installNotification("granted");
    (globalThis as { dispatchEvent?: unknown }).dispatchEvent = undefined;
    (globalThis as { location?: unknown }).location = undefined;
    const module = await loadModuleForPlatform("web");

    await module.sendOsNotification({ title: "Done", data: { serverId: "srv-1" } });
    expect(() => created[0]?.listeners[0]?.()).not.toThrow();
  });

  it("does not post a native notification when the app leaves the foreground meanwhile", async () => {
    const appState = { currentState: "active" };
    vi.resetModules();
    vi.doMock("react-native", () => ({ Platform: { OS: "ios" }, AppState: appState }));
    vi.doMock("expo-notifications", () => ({
      scheduleNotificationAsync: scheduleNativeNotification,
    }));
    vi.doMock("@/push-notifications/internal/permissions", () => ({
      ensureNativeNotificationPermission: async () => {
        appState.currentState = "background";
        return true;
      },
    }));
    const module = await import("./os-notifications");

    await expect(module.sendOsNotification({ title: "Done" })).resolves.toBe(false);
    expect(scheduleNativeNotification).not.toHaveBeenCalled();
  });

  it("reports a failed native notification as not delivered", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    scheduleNativeNotification.mockRejectedValueOnce(new Error("no channel"));
    const module = await loadModuleForPlatform("android");

    await expect(module.sendOsNotification({ title: "Done" })).resolves.toBe(false);
    expect(warn).toHaveBeenCalledWith("[Notifications] Local notification failed");
  });
});
