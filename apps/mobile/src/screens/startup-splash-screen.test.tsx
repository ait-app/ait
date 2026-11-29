// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { StartupSplashScreen } from "./startup-splash-screen";

const h = vi.hoisted(() => ({
  getDesktopDaemonLogs: vi.fn(),
  setStringAsync: vi.fn(async () => true),
  openExternalUrl: vi.fn(async () => {}),
}));

vi.mock("expo-clipboard", () => ({ setStringAsync: h.setStringAsync }));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: h.openExternalUrl }));
vi.mock("@/desktop/daemon/desktop-daemon", () => ({
  getDesktopDaemonLogs: h.getDesktopDaemonLogs,
}));
vi.mock("@/components/desktop/titlebar-drag-region", () => ({ TitlebarDragRegion: () => null }));
vi.mock("@/components/icons/ait-logo", () => ({
  AitLogo: ({ variant }: { variant?: string }) => (
    <span data-testid="ait-logo" data-variant={variant ?? "mark"} />
  ),
}));

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (reason: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const retry = vi.fn();

beforeEach(async () => {
  await i18n.changeLanguage("en");
  h.getDesktopDaemonLogs.mockResolvedValue({
    logPath: "/logs/daemon.log",
    contents: "boot failed",
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("StartupSplashScreen", () => {
  it("shows only the logo while startup is in progress", () => {
    const view = render(<StartupSplashScreen bootstrapState={{ splashError: null, retry }} />);
    expect(view.getByTestId("startup-splash")).toBeTruthy();
    expect(view.getByTestId("ait-logo").dataset.variant).toBe("stacked");
    expect(view.queryByText("Something went wrong")).toBeNull();
    expect(h.getDesktopDaemonLogs).not.toHaveBeenCalled();
  });

  it("shows the logo without a bootstrap state", () => {
    const view = render(<StartupSplashScreen />);
    expect(view.getByTestId("startup-splash")).toBeTruthy();
  });

  it("shows the startup error with the daemon log and its location", async () => {
    const logs = deferred<{ logPath: string; contents: string }>();
    h.getDesktopDaemonLogs.mockReturnValue(logs.promise);
    const view = render(
      <StartupSplashScreen bootstrapState={{ splashError: "daemon exited (1)", retry }} />,
    );
    expect(view.getByText("Something went wrong")).toBeTruthy();
    expect(view.getByText("daemon exited (1)")).toBeTruthy();
    expect(view.getByText("Loading daemon logs...")).toBeTruthy();
    expect(view.queryByTestId("startup-splash")).toBeNull();

    await act(async () => {
      logs.resolve({ logPath: "/logs/daemon.log", contents: "boot failed" });
    });
    expect(view.getByText("/logs/daemon.log")).toBeTruthy();
    expect(view.getByText("boot failed")).toBeTruthy();

    fireEvent.click(view.getByRole("button", { name: "Copy logs" }));
    expect(h.setStringAsync).toHaveBeenCalledWith("/logs/daemon.log\n\nboot failed");
  });

  it("explains why the logs could not be read and copies that explanation", async () => {
    const logs = deferred<{ logPath: string; contents: string }>();
    h.getDesktopDaemonLogs.mockReturnValue(logs.promise);
    const view = render(
      <StartupSplashScreen bootstrapState={{ splashError: "daemon exited (1)", retry }} />,
    );
    await act(async () => {
      logs.reject(new Error("permission denied"));
    });
    expect(view.getByText("Unable to load daemon logs: permission denied")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Copy logs" }));
    expect(h.setStringAsync).toHaveBeenCalledWith("Unable to load daemon logs: permission denied");
  });

  it("says so when the daemon wrote no logs", async () => {
    h.getDesktopDaemonLogs.mockResolvedValue({ logPath: "", contents: "" });
    const view = render(
      <StartupSplashScreen bootstrapState={{ splashError: "daemon exited (1)", retry }} />,
    );
    expect(await view.findByText("No daemon logs available.")).toBeTruthy();
  });

  it("offers retrying, reporting the issue and the docs", async () => {
    const view = render(
      <StartupSplashScreen bootstrapState={{ splashError: "daemon exited (1)", retry }} />,
    );
    await view.findByText("boot failed");
    fireEvent.click(view.getByRole("button", { name: "Retry" }));
    expect(retry).toHaveBeenCalledTimes(1);
    fireEvent.click(view.getByRole("button", { name: "Open GitHub issue" }));
    expect(h.openExternalUrl).toHaveBeenLastCalledWith("https://github.com/ait-app/ait/issues/new");
    fireEvent.click(view.getByRole("button", { name: "Docs" }));
    expect(h.openExternalUrl).toHaveBeenLastCalledWith(
      "https://github.com/ait-app/ait/blob/main/docs/README.md",
    );
  });

  it("returns to the splash and forgets the logs once the error clears", async () => {
    const view = render(
      <StartupSplashScreen bootstrapState={{ splashError: "daemon exited (1)", retry }} />,
    );
    await view.findByText("boot failed");
    view.rerender(<StartupSplashScreen bootstrapState={{ splashError: null, retry }} />);
    expect(view.getByTestId("startup-splash")).toBeTruthy();

    const logs = deferred<{ logPath: string; contents: string }>();
    h.getDesktopDaemonLogs.mockReturnValue(logs.promise);
    view.rerender(<StartupSplashScreen bootstrapState={{ splashError: "again", retry }} />);
    expect(view.queryByText("boot failed")).toBeNull();
    expect(view.getByText("Loading daemon logs...")).toBeTruthy();
  });

  it("ignores logs that arrive after the error screen was left", async () => {
    const logs = deferred<{ logPath: string; contents: string }>();
    h.getDesktopDaemonLogs.mockReturnValue(logs.promise);
    const view = render(
      <StartupSplashScreen bootstrapState={{ splashError: "daemon exited (1)", retry }} />,
    );
    view.rerender(<StartupSplashScreen bootstrapState={{ splashError: null, retry }} />);
    await act(async () => {
      logs.resolve({ logPath: "/logs/daemon.log", contents: "late" });
    });
    h.getDesktopDaemonLogs.mockReturnValue(new Promise(() => {}));
    view.rerender(<StartupSplashScreen bootstrapState={{ splashError: "again", retry }} />);
    expect(view.queryByText("late")).toBeNull();
    expect(view.queryByText("/logs/daemon.log")).toBeNull();
  });

  it("ignores a log failure that arrives after the error screen was left", async () => {
    const logs = deferred<{ logPath: string; contents: string }>();
    h.getDesktopDaemonLogs.mockReturnValue(logs.promise);
    const view = render(
      <StartupSplashScreen bootstrapState={{ splashError: "daemon exited (1)", retry }} />,
    );
    view.rerender(<StartupSplashScreen bootstrapState={{ splashError: null, retry }} />);
    await act(async () => {
      logs.reject(new Error("late failure"));
    });
    h.getDesktopDaemonLogs.mockReturnValue(new Promise(() => {}));
    view.rerender(<StartupSplashScreen bootstrapState={{ splashError: "again", retry }} />);
    expect(view.queryByText(/late failure/)).toBeNull();
  });
});
