/** @vitest-environment jsdom */
import React, { type ComponentProps } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import type { Switch } from "@/components/ui/switch";

vi.mock("@/components/ui/switch", () => ({
  Switch: ({
    value,
    onValueChange,
    disabled,
    accessibilityLabel,
  }: ComponentProps<typeof Switch>) => (
    <button
      role="switch"
      aria-label={accessibilityLabel}
      aria-checked={value}
      disabled={disabled}
      onClick={() => onValueChange?.(!value)}
    />
  ),
}));

const remoteAccess = vi.hoisted(() => ({
  unattendedAccess: false,
  updateSettings: vi.fn(async () => {}),
}));
vi.mock("@/desktop/settings/desktop-settings", () => ({
  useDesktopSettings: () => ({
    settings: { remoteDesktop: { unattendedAccess: remoteAccess.unattendedAccess } },
    updateSettings: remoteAccess.updateSettings,
  }),
}));

vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { DesktopPermissionsSection } from "./desktop-permissions-section";

let microphoneState: string;
let query: ReturnType<typeof vi.fn<(descriptor: { name: string }) => Promise<{ state: string }>>>;
let getUserMedia: ReturnType<typeof vi.fn>;
let stopTrack: ReturnType<typeof vi.fn>;

beforeEach(() => {
  window.paseoDesktop = { platform: "darwin" };
  remoteAccess.unattendedAccess = false;
  remoteAccess.updateSettings.mockClear();
  microphoneState = "prompt";
  stopTrack = vi.fn();
  query = vi.fn(async () => ({ state: microphoneState }));
  getUserMedia = vi.fn(async () => {
    microphoneState = "granted";
    return { getTracks: () => [{ stop: stopTrack }, {}] };
  });
  vi.stubGlobal("navigator", {
    userAgent: "jsdom",
    permissions: { query },
    mediaDevices: { getUserMedia },
  });
});

afterEach(() => {
  cleanup();
  delete window.paseoDesktop;
  vi.unstubAllGlobals();
});

describe("DesktopPermissionsSection", () => {
  it.each(["darwin", "linux"])(
    "changes unattended access on the local %s desktop",
    async (platform) => {
      window.paseoDesktop = { platform };
      const view = render(<DesktopPermissionsSection />);
      const toggle = screen.getByRole("switch", { name: "remoteDesktop.unattendedAccess" });
      expect(toggle.getAttribute("aria-checked")).toBe("false");
      fireEvent.click(toggle);
      expect(remoteAccess.updateSettings).toHaveBeenLastCalledWith({
        remoteDesktop: { unattendedAccess: true },
      });
      remoteAccess.unattendedAccess = true;
      view.rerender(<DesktopPermissionsSection />);
      expect(toggle.getAttribute("aria-checked")).toBe("true");
      fireEvent.click(toggle);
      expect(remoteAccess.updateSettings).toHaveBeenLastCalledWith({
        remoteDesktop: { unattendedAccess: false },
      });
      await screen.findByText("settings.permissions.refresh");
    },
  );

  it("omits unattended access on unsupported desktop platforms", async () => {
    window.paseoDesktop = { platform: "win32" };
    render(<DesktopPermissionsSection />);
    expect(screen.queryByRole("switch", { name: "remoteDesktop.unattendedAccess" })).toBeNull();
    await screen.findByText("settings.permissions.refresh");
  });

  it("is hidden outside the desktop app", () => {
    delete window.paseoDesktop;

    const { container } = render(<DesktopPermissionsSection />);

    expect(container.innerHTML).toBe("");
    expect(query).not.toHaveBeenCalled();
  });

  it("requests microphone access and releases the probe stream", async () => {
    render(<DesktopPermissionsSection />);
    expect(screen.getByText("settings.permissions.microphone")).toBeTruthy();
    await waitFor(() => expect(query).toHaveBeenCalledWith({ name: "microphone" }));
    await screen.findByText("settings.permissions.refresh");

    fireEvent.click(screen.getByText("settings.permissions.actions.request"));

    await screen.findByText("settings.permissions.actions.granted");
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("settings.permissions.actions.request")).toBeNull();
  });

  it("explains a denied microphone and picks up a change on refresh", async () => {
    microphoneState = "denied";
    render(<DesktopPermissionsSection />);

    await screen.findByText(i18n.t("desktop.permissions.microphone.denied"));
    expect(screen.getByText("settings.permissions.actions.request")).toBeTruthy();

    microphoneState = "granted";
    fireEvent.click(screen.getByLabelText("settings.permissions.refreshAccessibility"));

    await screen.findByText("settings.permissions.actions.granted");
    expect(screen.queryByText(i18n.t("desktop.permissions.microphone.denied"))).toBeNull();
  });

  it("reports that the user refused the microphone prompt", async () => {
    getUserMedia.mockRejectedValue(Object.assign(new Error("denied"), { name: "NotAllowedError" }));
    query.mockRejectedValue(new TypeError("Illegal invocation"));
    render(<DesktopPermissionsSection />);
    await screen.findByText(i18n.t("desktop.permissions.microphone.statusApiUnavailable"));

    fireEvent.click(screen.getByText("settings.permissions.actions.request"));

    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(1));
    await screen.findByText("settings.permissions.refresh");
    expect(screen.getByText("settings.permissions.actions.request")).toBeTruthy();
  });
});
