/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";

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
