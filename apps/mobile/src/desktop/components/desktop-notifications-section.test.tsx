/** @vitest-environment jsdom */
import React, { type ComponentProps } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Switch } from "@/components/ui/switch";
import { i18n } from "@/i18n/i18next";

const mocks = vi.hoisted(() => ({
  sendOsNotification: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/utils/os-notifications", () => ({ sendOsNotification: mocks.sendOsNotification }));
vi.mock("@/contexts/toast-context", () => {
  const toast = { show: vi.fn(), error: mocks.toastError };
  return { useToast: () => toast };
});
vi.mock("@/components/ui/switch", () => ({
  Switch: ({
    value,
    onValueChange,
    disabled,
    accessibilityLabel,
    testID,
  }: ComponentProps<typeof Switch>) => (
    <button
      role="switch"
      aria-label={accessibilityLabel}
      aria-checked={value}
      data-testid={testID}
      disabled={disabled}
      onClick={() => onValueChange?.(!value)}
    />
  ),
}));

import { DesktopNotificationsSection } from "./desktop-notifications-section";

type Invocation = [command: string, args: Record<string, unknown> | undefined];

let invocations: Invocation[];
let saveFailure: Error | null;
let isSupported: ReturnType<typeof vi.fn<() => Promise<boolean>>>;
let requestPermission: ReturnType<typeof vi.fn<() => Promise<string>>>;
let webPermission: string;

function installDesktop(): void {
  invocations = [];
  saveFailure = null;
  isSupported = vi.fn(async () => true);
  const settings = {
    releaseChannel: "stable",
    notifications: { enabled: true, playSound: true },
    daemon: { manageBuiltInDaemon: true, keepRunningAfterQuit: false, listen: "127.0.0.1:0" },
  };
  window.paseoDesktop = {
    platform: "darwin",
    notification: { isSupported },
    invoke: async (command, args) => {
      invocations.push([command, args]);
      if (command === "get_desktop_settings") return settings;
      if (command === "patch_desktop_settings") {
        if (saveFailure) throw saveFailure;
        Object.assign(settings, args);
        return settings;
      }
      throw new Error(`Unexpected desktop command ${command}`);
    },
  };
}

function renderSection() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <DesktopNotificationsSection />
    </QueryClientProvider>,
  );
}

function button(label: string): HTMLElement {
  const element = screen.getByText(label).closest('[role="button"]');
  if (!(element instanceof HTMLElement)) throw new Error(`Expected a button labelled ${label}`);
  return element;
}

function isDisabled(element: HTMLElement): boolean {
  return element.getAttribute("aria-disabled") === "true";
}

beforeEach(() => {
  installDesktop();
  webPermission = "default";
  requestPermission = vi.fn(async () => {
    webPermission = "granted";
    return webPermission;
  });
  vi.stubGlobal("Notification", {
    get permission() {
      return webPermission;
    },
    requestPermission,
  });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  mocks.sendOsNotification.mockReset().mockResolvedValue(true);
  mocks.toastError.mockReset();
});

afterEach(() => {
  cleanup();
  delete window.paseoDesktop;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("DesktopNotificationsSection", () => {
  it("is hidden outside the desktop app", () => {
    delete window.paseoDesktop;

    const { container } = renderSection();

    expect(container.innerHTML).toBe("");
  });

  it("shows notifications as granted and delivers a test notification", async () => {
    renderSection();

    await screen.findByText("settings.permissions.actions.granted");
    expect(screen.queryByText("settings.permissions.actions.request")).toBeNull();
    expect(screen.getByText("settings.notifications.testHint")).toBeTruthy();
    await waitFor(() => expect(isDisabled(button("settings.notifications.send"))).toBe(false));

    fireEvent.click(button("settings.notifications.send"));

    const success = await screen.findByTestId("desktop-notifications-test-success");
    expect(success.textContent).toContain("settings.notifications.sentTitle");
    expect(mocks.sendOsNotification).toHaveBeenCalledWith({
      title: "desktop.permissions.testNotification.title",
      body: "desktop.permissions.testNotification.body",
    });
    expect(screen.queryByTestId("desktop-notifications-test-error")).toBeNull();
  });

  it("disables sending while a test notification is in flight", async () => {
    let deliver!: (sent: boolean) => void;
    mocks.sendOsNotification.mockReturnValue(
      new Promise<boolean>((resolve) => {
        deliver = resolve;
      }),
    );
    renderSection();
    await screen.findByText("settings.permissions.actions.granted");
    await waitFor(() => expect(isDisabled(button("settings.notifications.send"))).toBe(false));

    fireEvent.click(button("settings.notifications.send"));

    expect(isDisabled(button("settings.notifications.sending"))).toBe(true);
    deliver(false);
    const error = await screen.findByTestId("desktop-notifications-test-error");
    expect(error.textContent).toContain("desktop.permissions.testNotification.notDelivered");
    expect(screen.getByText("settings.notifications.send")).toBeTruthy();
  });

  it("explains a test notification that failed to send", async () => {
    mocks.sendOsNotification.mockRejectedValue(new Error("bridge closed"));
    renderSection();
    await screen.findByText("settings.permissions.actions.granted");
    await waitFor(() => expect(isDisabled(button("settings.notifications.send"))).toBe(false));

    fireEvent.click(button("settings.notifications.send"));

    const error = await screen.findByTestId("desktop-notifications-test-error");
    expect(error.textContent).toContain("settings.notifications.sendFailedTitle");
    expect(error.textContent).toContain("desktop.permissions.testNotification.failed");
  });

  it("requests permission before a test notification can be sent", async () => {
    isSupported.mockRejectedValue(new Error("not implemented"));
    renderSection();

    const request = await screen.findByText("settings.permissions.actions.request");
    expect(screen.getByText("settings.notifications.permissionRequired")).toBeTruthy();
    expect(isDisabled(button("settings.notifications.send"))).toBe(true);

    fireEvent.click(request);

    await screen.findByText("settings.permissions.actions.granted");
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(screen.getByText("settings.notifications.testHint")).toBeTruthy();
  });

  it("shows why notifications are blocked and re-checks on refresh", async () => {
    isSupported.mockRejectedValue(new Error("not implemented"));
    webPermission = "denied";
    renderSection();

    await screen.findByText(i18n.t("desktop.permissions.notifications.denied"));

    isSupported.mockReset().mockResolvedValue(true);
    fireEvent.click(screen.getByLabelText("settings.notifications.refreshAccessibility"));

    await screen.findByText("settings.permissions.actions.granted");
    expect(screen.queryByText(i18n.t("desktop.permissions.notifications.denied"))).toBeNull();
    expect(screen.getByText("settings.permissions.refresh")).toBeTruthy();
  });

  it("saves the notification sound preference", async () => {
    renderSection();
    const playSound = await screen.findByTestId("desktop-notifications-play-sound-switch");
    await waitFor(() =>
      expect(invocations.map(([command]) => command)).toContain("get_desktop_settings"),
    );
    await waitFor(() => expect(playSound.getAttribute("aria-checked")).toBe("true"));

    fireEvent.click(playSound);

    await waitFor(() =>
      expect(invocations.at(-1)).toEqual([
        "patch_desktop_settings",
        { notifications: { playSound: false } },
      ]),
    );
    await waitFor(() => expect(playSound.getAttribute("aria-checked")).toBe("false"));
  });

  it("saves turning notifications off and blocks the test notification", async () => {
    renderSection();
    const enabled = await screen.findByTestId("desktop-notifications-enabled-switch");
    await waitFor(() =>
      expect(invocations.map(([command]) => command)).toContain("get_desktop_settings"),
    );
    await waitFor(() => expect(enabled.getAttribute("aria-checked")).toBe("true"));
    await screen.findByText("settings.notifications.testHint");

    fireEvent.click(enabled);

    await waitFor(() =>
      expect(invocations.at(-1)).toEqual([
        "patch_desktop_settings",
        { notifications: { enabled: false } },
      ]),
    );
    await waitFor(() => expect(enabled.getAttribute("aria-checked")).toBe("false"));
    await screen.findByText("settings.notifications.testDisabledHint");
    expect(isDisabled(button("settings.notifications.send"))).toBe(true);
  });

  it("restores the notification switch when saving fails", async () => {
    renderSection();
    const enabled = await screen.findByTestId("desktop-notifications-enabled-switch");
    await waitFor(() =>
      expect(invocations.map(([command]) => command)).toContain("get_desktop_settings"),
    );
    saveFailure = new Error("disk full");

    fireEvent.click(enabled);

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(i18n.t("desktop.settings.saveFailed")),
    );
    await waitFor(() => expect(enabled.getAttribute("aria-checked")).toBe("true"));
  });

  it("restores the sound preference when saving fails", async () => {
    renderSection();
    const playSound = await screen.findByTestId("desktop-notifications-play-sound-switch");
    await waitFor(() =>
      expect(invocations.map(([command]) => command)).toContain("get_desktop_settings"),
    );
    saveFailure = new Error("disk full");

    fireEvent.click(playSound);

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(i18n.t("desktop.settings.saveFailed")),
    );
    await waitFor(() => expect(playSound.getAttribute("aria-checked")).toBe("true"));
  });
});
