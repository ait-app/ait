/** @vitest-environment jsdom */
import React, { type ComponentProps, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Switch } from "@/components/ui/switch";
import { i18n } from "@/i18n/i18next";

const mocks = vi.hoisted(() => ({
  toastShow: vi.fn(),
  toastError: vi.fn(),
  showAlert: vi.fn(),
  confirmDialog: vi.fn(),
  setStringAsync: vi.fn(),
  upsertConnectionFromListen: vi.fn(),
}));

vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({
    t: (key: string, values?: unknown) => `${key}${values ? JSON.stringify(values) : ""}`,
  }),
}));
vi.mock("@/contexts/toast-context", () => {
  const toast = { show: mocks.toastShow, error: mocks.toastError };
  return { useToast: () => toast };
});
vi.mock("@/utils/show-alert", () => ({ showAlert: mocks.showAlert }));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: mocks.confirmDialog }));
vi.mock("@/utils/app-version", () => ({ resolveAppVersion: () => "1.2.0" }));
vi.mock("expo-clipboard", () => ({ setStringAsync: mocks.setStringAsync }));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({ upsertConnectionFromListen: mocks.upsertConnectionFromListen }),
}));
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
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    visible,
    header,
    children,
    onClose,
    testID,
  }: {
    visible: boolean;
    header: { title: string };
    children: ReactNode;
    onClose: () => void;
    testID: string;
  }) =>
    visible ? (
      <div role="dialog" aria-label={header.title} data-testid={testID}>
        <button onClick={onClose}>dismiss-sheet</button>
        {children}
      </div>
    ) : null,
}));

import { LocalDaemonSection } from "./desktop-updates-section";

type Invocation = [command: string, args: Record<string, unknown> | undefined];

interface FakeDesktop {
  status: Record<string, unknown>;
  logs: Record<string, unknown>;
  settings: {
    releaseChannel: string;
    notifications: { playSound: boolean };
    daemon: { manageBuiltInDaemon: boolean; keepRunningAfterQuit: boolean; listen: string };
  };
  cliStatus: unknown;
  failures: Map<string, unknown>;
  invocations: Invocation[];
}

let desktop: FakeDesktop;

function runningStatus(patch: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    serverId: "srv-local",
    status: "running",
    listen: "127.0.0.1:7316",
    hostname: "workstation",
    pid: 4242,
    home: "/Users/dev/.ait",
    version: "1.2.0",
    desktopManaged: true,
    ownedByDesktop: true,
    startedAt: "2026-11-20T10:00:00.000Z",
    error: null,
    ...patch,
  };
}

function installDesktop(platform = "darwin"): void {
  desktop = {
    status: runningStatus(),
    logs: { logPath: "/Users/dev/.ait/daemon.log", contents: "daemon listening\n" },
    settings: {
      releaseChannel: "stable",
      notifications: { playSound: true },
      daemon: { manageBuiltInDaemon: true, keepRunningAfterQuit: false, listen: "127.0.0.1:0" },
    },
    cliStatus: "Daemon: running\nAgents: 3",
    failures: new Map(),
    invocations: [],
  };
  window.paseoDesktop = {
    platform,
    invoke: async (command, args) => {
      desktop.invocations.push([command, args]);
      if (desktop.failures.has(command)) throw desktop.failures.get(command);
      switch (command) {
        case "get_desktop_settings":
          return desktop.settings;
        case "patch_desktop_settings": {
          const patch = (args ?? {}) as Partial<FakeDesktop["settings"]>;
          desktop.settings = {
            ...desktop.settings,
            ...patch,
            daemon: { ...desktop.settings.daemon, ...patch.daemon },
          };
          return desktop.settings;
        }
        case "desktop_daemon_status":
          return desktop.status;
        case "desktop_daemon_logs":
          return desktop.logs;
        case "cli_daemon_status":
          return desktop.cliStatus;
        case "stop_desktop_daemon":
          desktop.status = runningStatus({ status: "stopped", pid: null, startedAt: null });
          return desktop.status;
        case "start_desktop_daemon":
          desktop.status = runningStatus();
          return desktop.status;
        default:
          throw new Error(`Unexpected desktop command ${command}`);
      }
    },
  };
}

function invocationsOf(command: string): Array<Record<string, unknown> | undefined> {
  return desktop.invocations.filter(([name]) => name === command).map(([, args]) => args);
}

function renderSection() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <LocalDaemonSection />
    </QueryClientProvider>,
  );
}

async function renderLoadedSection() {
  const view = renderSection();
  await screen.findByTestId("daemon-status-row");
  return view;
}

function button(label: string): HTMLElement {
  const element = screen.getByText(label).closest('[role="button"]');
  if (!(element instanceof HTMLElement)) throw new Error(`Expected a button labelled ${label}`);
  return element;
}

beforeEach(() => {
  installDesktop();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  mocks.toastShow.mockReset();
  mocks.toastError.mockReset();
  mocks.showAlert.mockReset();
  mocks.confirmDialog.mockReset().mockResolvedValue(true);
  mocks.setStringAsync.mockReset().mockResolvedValue(true);
  mocks.upsertConnectionFromListen.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  delete window.paseoDesktop;
  vi.restoreAllMocks();
});

describe("LocalDaemonSection", () => {
  it("is hidden where the desktop app has no built-in daemon", () => {
    installDesktop("win32");

    const { container } = renderSection();

    expect(container.innerHTML).toBe("");
    expect(invocationsOf("desktop_daemon_status")).toEqual([]);
  });

  it("shows the running daemon, its address, pid and log location", async () => {
    renderSection();
    expect(screen.queryByTestId("daemon-status-row")).toBeNull();
    expect(screen.getByTestId("host-page-daemon-lifecycle-card")).toBeTruthy();

    const row = await screen.findByTestId("daemon-status-row");

    expect(within(row).getByText("desktop.daemon.status.running")).toBeTruthy();
    expect(screen.getByTestId("daemon-status-listen").textContent).toBe("127.0.0.1:7316");
    expect(within(row).getByText('desktop.daemon.status.pid{"pid":4242}')).toBeTruthy();
    expect(screen.getByText("/Users/dev/.ait/daemon.log")).toBeTruthy();
    expect(screen.getByText("desktop.daemon.lifecycle.owned")).toBeTruthy();
    expect(screen.getByText("/Users/dev/.ait")).toBeTruthy();
    expect(screen.queryByText("desktop.daemon.versionMismatch")).toBeNull();
    expect(
      screen.getByLabelText("desktop.daemon.management.title").getAttribute("aria-checked"),
    ).toBe("true");
    expect((screen.getByTestId("server-listen-host") as HTMLInputElement).value).toBe("127.0.0.1");
  });

  it("describes a stopped daemon without lifecycle controls", async () => {
    desktop.status = runningStatus({
      status: "stopped",
      pid: null,
      listen: null,
      startedAt: null,
      version: null,
    });

    const row = await renderLoadedSection().then(() => screen.getByTestId("daemon-status-row"));

    expect(within(row).getByText("desktop.daemon.status.notRunning")).toBeTruthy();
    expect(within(row).getByText('desktop.daemon.status.pid{"pid":"—"}')).toBeTruthy();
    expect(screen.queryByTestId("daemon-status-listen")).toBeNull();
    expect(screen.queryByText("desktop.daemon.lifecycle.stop")).toBeNull();
  });

  it("surfaces the daemon's own error and an attached daemon on another version", async () => {
    desktop.status = runningStatus({
      status: "error",
      error: "port 7316 already in use",
      ownedByDesktop: false,
      version: "v1.1.0",
      listenOverride: "0.0.0.0:9000",
    });

    await renderLoadedSection();

    expect(screen.getByText("port 7316 already in use")).toBeTruthy();
    expect(screen.getByText("desktop.daemon.lifecycle.attached")).toBeTruthy();
    expect(screen.getByText("desktop.daemon.versionMismatch")).toBeTruthy();
    expect(screen.getByText(/desktop\.daemon\.listen\.override.*0\.0\.0\.0:9000/)).toBeTruthy();
  });

  it("reads the daemon again when the desktop says it replaced the process", async () => {
    const listeners = new Map<string, (value: unknown) => void>();
    const stop = vi.fn();
    window.paseoDesktop!.events = {
      on(event, listener) {
        listeners.set(event, listener);
        return stop;
      },
    };
    desktop.status = runningStatus({ version: "1.1.0" });
    const view = await renderLoadedSection();
    expect(screen.getByText("desktop.daemon.versionMismatch")).toBeTruthy();

    desktop.status = runningStatus({ pid: 5151 });
    act(() => listeners.get("desktop-daemon-status-changed")?.({}));

    const row = screen.getByTestId("daemon-status-row");
    await waitFor(() =>
      expect(within(row).getByText('desktop.daemon.status.pid{"pid":5151}')).toBeTruthy(),
    );
    expect(screen.queryByText("desktop.daemon.versionMismatch")).toBeNull();
    view.unmount();
    await waitFor(() => expect(stop).toHaveBeenCalledOnce());
  });

  it("drops a status read that began before the desktop replaced the daemon", async () => {
    const listeners = new Map<string, (value: unknown) => void>();
    window.paseoDesktop!.events = {
      on(event, listener) {
        listeners.set(event, listener);
        return () => {};
      },
    };
    desktop.status = runningStatus({ version: "1.1.0" });
    const invoke = window.paseoDesktop!.invoke!;
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let holdNext = true;
    window.paseoDesktop!.invoke = async (command, args) => {
      const result = await invoke(command, args);
      if (command === "desktop_daemon_status" && holdNext) {
        holdNext = false;
        await held;
      }
      return result;
    };
    renderSection();
    await waitFor(() => expect(invocationsOf("desktop_daemon_status")).toHaveLength(1));

    desktop.status = runningStatus({ pid: 5151 });
    act(() => listeners.get("desktop-daemon-status-changed")?.({}));
    release();

    const row = await screen.findByTestId("daemon-status-row");
    await waitFor(() =>
      expect(within(row).getByText('desktop.daemon.status.pid{"pid":5151}')).toBeTruthy(),
    );
    expect(screen.queryByText("desktop.daemon.versionMismatch")).toBeNull();
  });

  it("reports a failed status load once and disables the log viewer", async () => {
    desktop.failures.set("desktop_daemon_status", new Error("ipc channel closed"));

    await renderLoadedSection();

    expect(screen.getByText("ipc channel closed")).toBeTruthy();
    expect(mocks.toastError).toHaveBeenCalledTimes(1);
    expect(mocks.toastError).toHaveBeenCalledWith("desktop.daemon.loadFailed");
    expect(screen.getAllByText("desktop.daemon.logs.unavailable")).toHaveLength(1);
    expect(screen.queryByText("desktop.daemon.logs.copyPath")).toBeNull();
    fireEvent.click(button("desktop.daemon.logs.open"));
    expect(screen.queryByTestId("managed-daemon-logs-dialog")).toBeNull();
  });

  it("rejects malformed daemon status responses", async () => {
    desktop.status = "running" as unknown as Record<string, unknown>;

    await renderLoadedSection();

    expect(screen.getByText("Unexpected desktop daemon status response.")).toBeTruthy();
  });

  it("persists the keep-running preference", async () => {
    await renderLoadedSection();
    const keepRunning = screen.getByLabelText("desktop.daemon.keepRunning.title");
    expect(keepRunning.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(keepRunning);

    await waitFor(() =>
      expect(invocationsOf("patch_desktop_settings")).toEqual([
        { daemon: { keepRunningAfterQuit: true } },
      ]),
    );
    await waitFor(() => expect(keepRunning.getAttribute("aria-checked")).toBe("true"));
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("rolls back and reports a keep-running preference that could not be saved", async () => {
    await renderLoadedSection();
    desktop.failures.set("patch_desktop_settings", new Error("disk full"));
    const keepRunning = screen.getByLabelText("desktop.daemon.keepRunning.title");

    fireEvent.click(keepRunning);

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(i18n.t("desktop.settings.saveFailed")),
    );
    expect(mocks.toastError).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(keepRunning.getAttribute("aria-checked")).toBe("false"));
  });

  it("saves a new listen address from the listen rows", async () => {
    await renderLoadedSection();
    const port = screen.getByTestId("server-listen-port");

    fireEvent.change(port, { target: { value: "7400" } });
    fireEvent.blur(port);

    await waitFor(() =>
      expect(invocationsOf("patch_desktop_settings")).toEqual([
        { daemon: { listen: "127.0.0.1:7400" } },
      ]),
    );
  });

  it("locks settings controls and reports once when settings cannot be loaded", async () => {
    desktop.failures.set("get_desktop_settings", new Error("settings unreadable"));

    await renderLoadedSection();

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(i18n.t("desktop.settings.loadFailed")),
    );
    expect(screen.getByLabelText("desktop.daemon.keepRunning.title")).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("copies the log path and reports clipboard failures", async () => {
    await renderLoadedSection();

    fireEvent.click(button("desktop.daemon.logs.copyPath"));
    await waitFor(() =>
      expect(mocks.toastShow).toHaveBeenCalledWith("desktop.daemon.logs.copied", {
        variant: "success",
      }),
    );
    expect(mocks.setStringAsync).toHaveBeenCalledWith("/Users/dev/.ait/daemon.log");

    mocks.setStringAsync.mockRejectedValueOnce(new Error("clipboard denied"));
    fireEvent.click(button("desktop.daemon.logs.copyPath"));
    await waitFor(() =>
      expect(mocks.showAlert).toHaveBeenCalledWith(
        "common.errors.error",
        "desktop.daemon.logs.copyFailed",
      ),
    );
    expect(mocks.toastShow).toHaveBeenCalledTimes(1);
  });

  it("opens the daemon log and says so when it is empty", async () => {
    await renderLoadedSection();

    fireEvent.click(button("desktop.daemon.logs.open"));
    const dialog = screen.getByTestId("managed-daemon-logs-dialog");
    expect(dialog.getAttribute("aria-label")).toBe("desktop.daemon.logs.modalTitle");
    expect(within(dialog).getByText("/Users/dev/.ait/daemon.log")).toBeTruthy();
    expect(within(dialog).getByText(/daemon listening/)).toBeTruthy();

    fireEvent.click(within(dialog).getByText("dismiss-sheet"));
    expect(screen.queryByTestId("managed-daemon-logs-dialog")).toBeNull();
  });

  it("shows placeholders for a log without a path or contents", async () => {
    desktop.logs = { logPath: "", contents: "" };
    await renderLoadedSection();

    expect(screen.queryByText("desktop.daemon.logs.copyPath")).toBeNull();
    fireEvent.click(button("desktop.daemon.logs.open"));

    const dialog = screen.getByTestId("managed-daemon-logs-dialog");
    expect(within(dialog).getByText("desktop.daemon.logs.empty")).toBeTruthy();
  });

  it("shows the full CLI status and copies it", async () => {
    await renderLoadedSection();

    fireEvent.click(button("desktop.daemon.fullStatus.view"));
    const dialog = await screen.findByTestId("daemon-cli-status-dialog");
    expect(within(dialog).getByText(/Daemon: running/)).toBeTruthy();

    fireEvent.click(within(dialog).getByText("common.actions.copy"));
    await waitFor(() =>
      expect(mocks.toastShow).toHaveBeenCalledWith("desktop.daemon.fullStatus.copied", {
        variant: "success",
      }),
    );
    expect(mocks.setStringAsync).toHaveBeenCalledWith("Daemon: running\nAgents: 3");

    mocks.setStringAsync.mockRejectedValueOnce(new Error("clipboard denied"));
    fireEvent.click(within(dialog).getByText("common.actions.copy"));
    await waitFor(() =>
      expect(console.error).toHaveBeenCalledWith(
        "[Settings] Failed to copy daemon status",
        expect.any(Error),
      ),
    );
    expect(mocks.toastShow).toHaveBeenCalledTimes(1);

    fireEvent.click(within(dialog).getByText("common.actions.close"));
    expect(screen.queryByTestId("daemon-cli-status-dialog")).toBeNull();
  });

  it("explains inside the dialog why the CLI status could not be fetched", async () => {
    desktop.cliStatus = { unexpected: true };
    await renderLoadedSection();

    fireEvent.click(button("desktop.daemon.fullStatus.view"));

    const dialog = await screen.findByTestId("daemon-cli-status-dialog");
    expect(
      within(dialog).getByText(
        'desktop.daemon.fullStatus.fetchFailed{"message":"Unexpected CLI daemon status response."}',
      ),
    ).toBeTruthy();
    await waitFor(() => expect(screen.getByText("desktop.daemon.fullStatus.view")).toBeTruthy());
  });

  it("stops exactly the daemon the user confirmed", async () => {
    await renderLoadedSection();

    fireEvent.click(button("desktop.daemon.lifecycle.stop"));

    await waitFor(() =>
      expect(invocationsOf("stop_desktop_daemon")).toEqual([
        { reason: "manual_ipc", pid: 4242, startedAt: "2026-11-20T10:00:00.000Z" },
      ]),
    );
    expect(mocks.confirmDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        title: i18n.t("desktop.daemon.lifecycle.stopTitle"),
        confirmLabel: i18n.t("desktop.daemon.lifecycle.stop"),
        destructive: true,
      }),
    );
    const [{ message }] = mocks.confirmDialog.mock.calls[0] as [{ message: string }];
    expect(message).toContain("/Users/dev/.ait");
    expect(message).toContain("4242");
    await waitFor(() => expect(screen.getByText("desktop.daemon.status.notRunning")).toBeTruthy());
    expect(screen.queryByText("desktop.daemon.lifecycle.stop")).toBeNull();
  });

  it("leaves the daemon running when the stop is not confirmed", async () => {
    desktop.status = runningStatus({ ownedByDesktop: false });
    mocks.confirmDialog.mockResolvedValue(false);
    await renderLoadedSection();

    fireEvent.click(button("desktop.daemon.lifecycle.stop"));

    await waitFor(() => expect(mocks.confirmDialog).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText("desktop.daemon.lifecycle.stop")).toBeTruthy());
    expect(invocationsOf("stop_desktop_daemon")).toEqual([]);
    expect(screen.getByText("desktop.daemon.status.running")).toBeTruthy();
  });

  it("alerts when stopping the daemon fails", async () => {
    await renderLoadedSection();
    desktop.failures.set("stop_desktop_daemon", new Error("permission denied"));

    fireEvent.click(button("desktop.daemon.lifecycle.stop"));

    await waitFor(() =>
      expect(mocks.showAlert).toHaveBeenCalledWith(
        "desktop.daemon.lifecycle.stopFailed",
        "Error: permission denied",
      ),
    );
    await waitFor(() => expect(screen.getByText("desktop.daemon.lifecycle.stop")).toBeTruthy());
  });

  it("pauses daemon management and stops the owned daemon after confirmation", async () => {
    await renderLoadedSection();

    fireEvent.click(screen.getByLabelText("desktop.daemon.management.title"));

    await waitFor(() =>
      expect(invocationsOf("stop_desktop_daemon")).toEqual([{ reason: "settings" }]),
    );
    expect(invocationsOf("patch_desktop_settings")).toEqual([
      { daemon: { manageBuiltInDaemon: false } },
    ]);
    expect(mocks.confirmDialog).toHaveBeenCalledWith(
      expect.objectContaining({ confirmLabel: "desktop.daemon.management.pauseAndStop" }),
    );
    await waitFor(() =>
      expect(
        screen.getByLabelText("desktop.daemon.management.title").getAttribute("aria-checked"),
      ).toBe("false"),
    );
    expect(screen.getByLabelText("desktop.daemon.keepRunning.title")).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("resumes daemon management by starting the daemon and registering its host", async () => {
    desktop.settings.daemon.manageBuiltInDaemon = false;
    desktop.status = runningStatus({ status: "stopped", pid: null, startedAt: null });
    await renderLoadedSection();

    fireEvent.click(screen.getByLabelText("desktop.daemon.management.title"));

    await waitFor(() => expect(invocationsOf("start_desktop_daemon")).toHaveLength(1));
    expect(invocationsOf("patch_desktop_settings")).toEqual([
      { daemon: { manageBuiltInDaemon: true } },
    ]);
    await waitFor(() =>
      expect(mocks.upsertConnectionFromListen).toHaveBeenCalledWith({
        listenAddress: "127.0.0.1:7316",
        serverId: "srv-local",
        hostname: "workstation",
        desktopManaged: true,
      }),
    );
    await waitFor(() => expect(screen.getByText("desktop.daemon.status.running")).toBeTruthy());
    expect(mocks.confirmDialog).not.toHaveBeenCalled();
  });
});
