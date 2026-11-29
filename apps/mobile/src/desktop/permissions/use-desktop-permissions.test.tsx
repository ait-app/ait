/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  DesktopPermissionSnapshot,
  DesktopPermissionStatus,
} from "@/desktop/permissions/desktop-permissions";

const mocks = vi.hoisted(() => ({
  isDesktopApp: true,
  getDesktopPermissionSnapshot: vi.fn(),
  requestDesktopPermission: vi.fn(),
  sendOsNotification: vi.fn(),
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/desktop/permissions/desktop-permissions", () => ({
  shouldShowDesktopPermissionSection: () => mocks.isDesktopApp,
  getDesktopPermissionSnapshot: mocks.getDesktopPermissionSnapshot,
  requestDesktopPermission: mocks.requestDesktopPermission,
}));
vi.mock("@/utils/os-notifications", () => ({ sendOsNotification: mocks.sendOsNotification }));

import { useDesktopPermissions } from "./use-desktop-permissions";

const GRANTED: DesktopPermissionStatus = { state: "granted", detail: "Allowed." };
const PROMPT: DesktopPermissionStatus = { state: "prompt", detail: "Not granted yet." };

function snapshot(patch: Partial<DesktopPermissionSnapshot> = {}): DesktopPermissionSnapshot {
  return { checkedAt: 1, notifications: PROMPT, microphone: PROMPT, ...patch };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  mocks.isDesktopApp = true;
  mocks.getDesktopPermissionSnapshot.mockReset().mockResolvedValue(snapshot());
  mocks.requestDesktopPermission.mockReset().mockResolvedValue(GRANTED);
  mocks.sendOsNotification.mockReset().mockResolvedValue(true);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("useDesktopPermissions", () => {
  it("does nothing outside the desktop app", async () => {
    mocks.isDesktopApp = false;
    const { result } = renderHook(() => useDesktopPermissions());

    await act(async () => {
      await result.current.refreshPermissions();
      await result.current.requestPermission("microphone");
      await result.current.sendTestNotification();
    });

    expect(result.current).toMatchObject({
      isDesktopApp: false,
      snapshot: null,
      isRefreshing: false,
      requestingPermission: null,
      testNotificationState: { status: "idle" },
    });
    expect(mocks.getDesktopPermissionSnapshot).not.toHaveBeenCalled();
    expect(mocks.requestDesktopPermission).not.toHaveBeenCalled();
    expect(mocks.sendOsNotification).not.toHaveBeenCalled();
  });

  it("loads the permission snapshot on mount and reports progress", async () => {
    const pending = deferred<DesktopPermissionSnapshot>();
    mocks.getDesktopPermissionSnapshot.mockReturnValue(pending.promise);
    const { result } = renderHook(() => useDesktopPermissions());

    await waitFor(() => expect(result.current.isRefreshing).toBe(true));
    expect(result.current.snapshot).toBeNull();

    await act(async () => pending.resolve(snapshot({ microphone: GRANTED })));

    expect(result.current.isRefreshing).toBe(false);
    expect(result.current.snapshot?.microphone).toEqual(GRANTED);
  });

  it("keeps the previous snapshot when a refresh fails", async () => {
    const { result } = renderHook(() => useDesktopPermissions());
    await waitFor(() => expect(result.current.snapshot).not.toBeNull());
    mocks.getDesktopPermissionSnapshot.mockRejectedValueOnce(new Error("ipc closed"));

    await act(async () => {
      await result.current.refreshPermissions();
    });

    expect(result.current.snapshot).toEqual(snapshot());
    expect(result.current.isRefreshing).toBe(false);
    expect(console.error).toHaveBeenCalledWith(
      "[Settings] Failed to load desktop permission status",
      expect.any(Error),
    );
  });

  it("applies a requested permission immediately, then re-reads the real state", async () => {
    const reread = deferred<DesktopPermissionSnapshot>();
    const { result } = renderHook(() => useDesktopPermissions());
    await waitFor(() => expect(result.current.snapshot).not.toBeNull());
    mocks.getDesktopPermissionSnapshot.mockReturnValue(reread.promise);

    let request!: Promise<void>;
    act(() => {
      request = result.current.requestPermission("notifications");
    });
    expect(result.current.requestingPermission).toBe("notifications");
    await waitFor(() => expect(result.current.snapshot?.notifications).toEqual(GRANTED));
    expect(result.current.snapshot?.microphone).toEqual(PROMPT);
    expect(result.current.requestingPermission).toBeNull();

    await act(async () => {
      reread.resolve(snapshot({ notifications: GRANTED, microphone: GRANTED, checkedAt: 9 }));
      await request;
    });

    expect(mocks.requestDesktopPermission).toHaveBeenCalledWith({ kind: "notifications" });
    expect(result.current.snapshot).toEqual(
      snapshot({ notifications: GRANTED, microphone: GRANTED, checkedAt: 9 }),
    );
  });

  it("starts from placeholders when a permission is granted before any snapshot loaded", async () => {
    mocks.getDesktopPermissionSnapshot.mockReturnValue(new Promise(() => undefined));
    const { result } = renderHook(() => useDesktopPermissions());

    act(() => {
      void result.current.requestPermission("microphone");
    });

    await waitFor(() => expect(result.current.snapshot?.microphone).toEqual(GRANTED));
    expect(result.current.snapshot?.notifications).toEqual({
      state: "unknown",
      detail: "desktop.permissions.empty.notifications",
    });
  });

  it("logs a failed permission request and still refreshes", async () => {
    const { result } = renderHook(() => useDesktopPermissions());
    await waitFor(() => expect(result.current.snapshot).not.toBeNull());
    mocks.requestDesktopPermission.mockRejectedValue(new Error("prompt crashed"));
    mocks.getDesktopPermissionSnapshot.mockClear();

    await act(async () => {
      await result.current.requestPermission("microphone");
    });

    expect(console.error).toHaveBeenCalledWith(
      "[Settings] Failed to request microphone permission",
      expect.any(Error),
    );
    expect(result.current.requestingPermission).toBeNull();
    expect(mocks.getDesktopPermissionSnapshot).toHaveBeenCalledTimes(1);
    expect(result.current.snapshot).toEqual(snapshot());
  });

  it.each([
    [true, { status: "success" }],
    [false, { status: "error", message: "desktop.permissions.testNotification.notDelivered" }],
  ])("reports whether the test notification was delivered (%s)", async (sent, expected) => {
    mocks.sendOsNotification.mockResolvedValue(sent);
    const { result } = renderHook(() => useDesktopPermissions());

    await act(async () => {
      await result.current.sendTestNotification();
    });

    expect(result.current.testNotificationState).toEqual(expected);
  });

  it("reports a test notification that could not be sent", async () => {
    const pending = deferred<boolean>();
    mocks.sendOsNotification.mockReturnValue(pending.promise);
    const { result } = renderHook(() => useDesktopPermissions());

    let sending!: Promise<void>;
    act(() => {
      sending = result.current.sendTestNotification();
    });
    expect(result.current.testNotificationState).toEqual({ status: "sending" });

    await act(async () => {
      pending.reject(new Error("bridge closed"));
      await sending;
    });

    expect(result.current.testNotificationState).toEqual({
      status: "error",
      message: "desktop.permissions.testNotification.failed",
    });
  });

  it("drops results that arrive after the component unmounted", async () => {
    const refresh = deferred<DesktopPermissionSnapshot>();
    const request = deferred<DesktopPermissionStatus>();
    const send = deferred<boolean>();
    const failedSend = deferred<boolean>();
    mocks.getDesktopPermissionSnapshot.mockReturnValue(refresh.promise);
    mocks.requestDesktopPermission.mockReturnValue(request.promise);
    mocks.sendOsNotification
      .mockReturnValueOnce(send.promise)
      .mockReturnValueOnce(failedSend.promise);
    const { result, unmount } = renderHook(() => useDesktopPermissions());
    let work!: Promise<unknown>;
    act(() => {
      work = Promise.all([
        result.current.requestPermission("microphone"),
        result.current.sendTestNotification(),
        result.current.sendTestNotification(),
      ]);
    });
    const beforeUnmount = result.current;

    unmount();
    request.resolve(GRANTED);
    send.resolve(true);
    failedSend.reject(new Error("bridge closed"));
    refresh.resolve(snapshot({ microphone: GRANTED }));
    await work;

    expect(result.current).toBe(beforeUnmount);
    expect(result.current.snapshot).toBeNull();
    expect(result.current.testNotificationState).toEqual({ status: "sending" });
  });
});
