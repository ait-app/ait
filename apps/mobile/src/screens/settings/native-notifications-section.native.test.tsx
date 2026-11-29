/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { NativeNotificationsSection } from "./native-notifications-section.native";
import { NativeNotificationsSection as WebNotificationsSection } from "./native-notifications-section";

interface Permission {
  granted: boolean;
  canAskAgain: boolean;
}

const mocks = vi.hoisted(() => ({
  getPermissionsAsync: vi.fn(),
  ensurePermission: vi.fn(),
  refreshPushRegistrations: vi.fn(),
  sendOsNotification: vi.fn(),
  openSettings: vi.fn(),
  appStateListeners: [] as ((state: string) => void)[],
  removeAppStateListener: vi.fn(),
}));

vi.mock("react-native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-native")>()),
  AppState: {
    addEventListener: (_type: string, listener: (state: string) => void) => {
      mocks.appStateListeners.push(listener);
      return { remove: mocks.removeAppStateListener };
    },
  },
  Linking: { openSettings: mocks.openSettings },
}));
vi.mock("expo-notifications", () => ({ getPermissionsAsync: mocks.getPermissionsAsync }));
vi.mock("@/push-notifications/internal/permissions", () => ({
  ensureNativeNotificationPermission: mocks.ensurePermission,
  isPushPermissionGranted: (permission: Permission) => permission.granted,
}));
vi.mock("@/push-notifications/internal/subscriptions", () => ({
  refreshPushRegistrations: mocks.refreshPushRegistrations,
}));
vi.mock("@/utils/os-notifications", () => ({ sendOsNotification: mocks.sendOsNotification }));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
  }: React.PropsWithChildren<{ onPress?: () => void; disabled?: boolean }>) => (
    <button disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));

const GRANTED: Permission = { granted: true, canAskAgain: true };
const ASKABLE: Permission = { granted: false, canAskAgain: true };
const BLOCKED: Permission = { granted: false, canAskAgain: false };

function button(view: ReturnType<typeof render>, name: string): HTMLButtonElement {
  return view.getByRole("button", { name }) as HTMLButtonElement;
}

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.appStateListeners = [];
  mocks.getPermissionsAsync.mockResolvedValue(ASKABLE);
  mocks.ensurePermission.mockResolvedValue(undefined);
  mocks.openSettings.mockResolvedValue(undefined);
  mocks.sendOsNotification.mockResolvedValue(true);
  await i18n.changeLanguage("en");
});
afterEach(() => cleanup());

describe("NativeNotificationsSection", () => {
  it("keeps both actions locked until the permission has been read", async () => {
    let answer!: (permission: Permission) => void;
    mocks.getPermissionsAsync.mockReturnValue(
      new Promise<Permission>((resolve) => {
        answer = resolve;
      }),
    );
    const view = render(<NativeNotificationsSection />);
    expect(button(view, "Open Settings").disabled).toBe(true);
    expect(button(view, "Send").disabled).toBe(true);

    await act(async () => answer(ASKABLE));
    expect(button(view, "Request").disabled).toBe(false);
  });

  it("shows a granted permission and lets a test notification be sent", async () => {
    mocks.getPermissionsAsync.mockResolvedValue(GRANTED);
    const view = render(<NativeNotificationsSection />);
    await waitFor(() =>
      expect(view.getByText("Notifications are allowed by the OS.")).toBeTruthy(),
    );
    expect(button(view, "Granted").disabled).toBe(true);

    fireEvent.click(button(view, "Send"));
    await waitFor(() => expect(view.getByText("Test notification sent")).toBeTruthy());
    expect(mocks.sendOsNotification).toHaveBeenCalledExactlyOnceWith({
      title: "Test notification",
      body: "Send a notification using these settings",
    });
    expect(button(view, "Send").disabled).toBe(false);
  });

  it("says so when the operating system did not take the test notification", async () => {
    mocks.getPermissionsAsync.mockResolvedValue(GRANTED);
    mocks.sendOsNotification.mockResolvedValue(false);
    const view = render(<NativeNotificationsSection />);
    await waitFor(() => expect(button(view, "Send").disabled).toBe(false));
    fireEvent.click(button(view, "Send"));
    await waitFor(() => expect(view.getByText("Unable to send test notification")).toBeTruthy());
  });

  it("asks for permission, then re-reads it and refreshes push registrations", async () => {
    const view = render(<NativeNotificationsSection />);
    await waitFor(() => expect(button(view, "Request").disabled).toBe(false));
    expect(view.getByText("Allow notification access before testing")).toBeTruthy();
    expect(button(view, "Send").disabled).toBe(true);

    mocks.getPermissionsAsync.mockResolvedValue(GRANTED);
    fireEvent.click(button(view, "Request"));
    await waitFor(() => expect(button(view, "Granted")).toBeTruthy());
    expect(mocks.ensurePermission).toHaveBeenCalledOnce();
    expect(mocks.refreshPushRegistrations).toHaveBeenCalledOnce();
    expect(mocks.openSettings).not.toHaveBeenCalled();
    expect(button(view, "Send").disabled).toBe(false);
  });

  it("sends the user to system settings once the OS will not ask again", async () => {
    mocks.getPermissionsAsync.mockResolvedValue(BLOCKED);
    const view = render(<NativeNotificationsSection />);
    await waitFor(() => expect(button(view, "Open Settings").disabled).toBe(false));
    fireEvent.click(button(view, "Open Settings"));
    await waitFor(() => expect(mocks.openSettings).toHaveBeenCalledOnce());
    expect(mocks.ensurePermission).not.toHaveBeenCalled();
    expect(mocks.refreshPushRegistrations).not.toHaveBeenCalled();
    await waitFor(() => expect(button(view, "Open Settings").disabled).toBe(false));
  });

  it("picks up a permission changed in system settings when the app returns to the foreground", async () => {
    mocks.getPermissionsAsync.mockResolvedValue(BLOCKED);
    const view = render(<NativeNotificationsSection />);
    await waitFor(() => expect(button(view, "Open Settings").disabled).toBe(false));

    mocks.getPermissionsAsync.mockResolvedValue(GRANTED);
    act(() => mocks.appStateListeners.forEach((listener) => listener("background")));
    expect(mocks.getPermissionsAsync).toHaveBeenCalledOnce();
    act(() => mocks.appStateListeners.forEach((listener) => listener("active")));
    await waitFor(() => expect(button(view, "Granted")).toBeTruthy());
  });

  it("reports a permission that cannot be read", async () => {
    mocks.getPermissionsAsync.mockRejectedValue(new Error("module missing"));
    const view = render(<NativeNotificationsSection />);
    await waitFor(() =>
      expect(view.getByText("Unable to read notification permission.")).toBeTruthy(),
    );
  });

  it("reports a permission request that failed and unlocks the button again", async () => {
    mocks.ensurePermission.mockRejectedValue(new Error("denied by policy"));
    const view = render(<NativeNotificationsSection />);
    await waitFor(() => expect(button(view, "Request").disabled).toBe(false));
    fireEvent.click(button(view, "Request"));
    await waitFor(() =>
      expect(view.getByText("Unable to read notification permission.")).toBeTruthy(),
    );
    await waitFor(() => expect(button(view, "Request").disabled).toBe(false));
  });

  it("stops listening and ignores a late permission answer after it unmounts", async () => {
    let answer!: (permission: Permission) => void;
    mocks.getPermissionsAsync.mockReturnValue(
      new Promise<Permission>((resolve) => {
        answer = resolve;
      }),
    );
    const failed = vi.spyOn(console, "error").mockImplementation(() => {});
    const view = render(<NativeNotificationsSection />);
    view.unmount();
    expect(mocks.removeAppStateListener).toHaveBeenCalledOnce();
    await act(async () => answer(GRANTED));
    expect(failed).not.toHaveBeenCalled();
    failed.mockRestore();
  });
});

describe("NativeNotificationsSection outside native", () => {
  it("renders nothing", () => {
    const view = render(<WebNotificationsSection />);
    expect(view.container.innerHTML).toBe("");
  });
});
