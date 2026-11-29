/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  DesktopPermissionState,
  DesktopPermissionStatus,
} from "@/desktop/permissions/desktop-permissions";
import { DesktopPermissionRow } from "./desktop-permission-row";

const labels = { granted: "Granted", request: "Request", requesting: "Requesting…" };

function renderRow(status: DesktopPermissionStatus | null, isRequesting = false) {
  const onRequest = vi.fn();
  render(
    <DesktopPermissionRow
      title="Microphone"
      status={status}
      isRequesting={isRequesting}
      labels={labels}
      showBorder
      onRequest={onRequest}
    />,
  );
  return onRequest;
}

afterEach(cleanup);

describe("DesktopPermissionRow", () => {
  it("offers a request button until the status is known", () => {
    const onRequest = renderRow(null);

    expect(screen.getByText("Microphone")).toBeTruthy();
    fireEvent.click(screen.getByText("Request"));

    expect(onRequest).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Granted")).toBeNull();
  });

  it("replaces the button with a granted pill and hides the detail", () => {
    renderRow({ state: "granted", detail: "Microphone access is allowed." });

    expect(screen.getByText("Granted")).toBeTruthy();
    expect(screen.queryByText("Request")).toBeNull();
    expect(screen.queryByText("Microphone access is allowed.")).toBeNull();
  });

  it("blocks a second request while one is pending", () => {
    const onRequest = renderRow({ state: "prompt", detail: "Not granted yet." }, true);

    fireEvent.click(screen.getByText("Requesting…"));

    expect(onRequest).not.toHaveBeenCalled();
    expect(screen.queryByText("Not granted yet.")).toBeNull();
  });

  it.each<[DesktopPermissionState, boolean]>([
    ["denied", true],
    ["unavailable", true],
    ["unknown", true],
    ["prompt", false],
    ["not-granted", false],
  ])("shows the detail for a %s permission: %s", (state, visible) => {
    renderRow({ state, detail: "Open System Settings to change this." });

    expect(screen.queryByText("Open System Settings to change this.") !== null).toBe(visible);
  });

  it("omits an empty detail", () => {
    renderRow({ state: "denied", detail: "   " });

    expect(screen.getByText("Request").closest('[role="button"]')).toBeTruthy();
    expect(document.body.textContent).toBe("MicrophoneRequest");
  });
});
