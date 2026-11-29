// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { QuittingOverlay } from "./quitting-overlay";

const desktop = vi.hoisted(() => ({
  isElectron: true,
  handlers: new Map<string, () => void>(),
  unlisten: vi.fn(),
  listen: vi.fn(),
}));

vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  getIsElectronRuntime: () => desktop.isElectron,
}));
vi.mock("@/desktop/electron/events", () => ({ listenToDesktopEvent: desktop.listen }));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <span data-testid="spinner" />,
}));

beforeEach(async () => {
  vi.stubGlobal("React", React);
  desktop.isElectron = true;
  desktop.handlers.clear();
  desktop.listen.mockImplementation(async (event: string, handler: () => void) => {
    desktop.handlers.set(event, handler);
    return desktop.unlisten;
  });
  await i18n.changeLanguage("en");
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

async function settleSubscription() {
  await act(async () => {
    await Promise.resolve();
  });
}

describe("QuittingOverlay", () => {
  it("covers the app once the desktop shell announces it is quitting", async () => {
    render(<QuittingOverlay />);
    await settleSubscription();
    expect(screen.queryByText("Quitting Ait...")).toBeNull();

    act(() => desktop.handlers.get("quitting")?.());
    expect(screen.getByText("Quitting Ait...")).toBeTruthy();
    expect(screen.getByText("Stopping the local daemon.")).toBeTruthy();
    expect(screen.getByTestId("spinner")).toBeTruthy();
  });

  it("stops listening when it unmounts", async () => {
    const view = render(<QuittingOverlay />);
    await settleSubscription();
    expect(desktop.unlisten).not.toHaveBeenCalled();
    view.unmount();
    expect(desktop.unlisten).toHaveBeenCalledTimes(1);
  });

  it("releases a subscription that only resolves after it unmounted, and ignores its events", async () => {
    let resolveListen!: (unlisten: () => void) => void;
    desktop.listen.mockImplementation(
      (event: string, handler: () => void) =>
        new Promise((resolve) => {
          desktop.handlers.set(event, handler);
          resolveListen = resolve;
        }),
    );
    const view = render(<QuittingOverlay />);
    view.unmount();
    expect(desktop.unlisten).not.toHaveBeenCalled();

    desktop.handlers.get("quitting")?.();
    resolveListen(desktop.unlisten);
    await settleSubscription();
    expect(desktop.unlisten).toHaveBeenCalledTimes(1);
  });

  it("does not subscribe outside the desktop app", async () => {
    desktop.isElectron = false;
    const view = render(<QuittingOverlay />);
    await settleSubscription();
    expect(desktop.listen).not.toHaveBeenCalled();
    expect(view.container.textContent).toBe("");
  });
});
