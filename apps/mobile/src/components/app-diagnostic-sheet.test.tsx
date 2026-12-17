/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n/i18next";
import { AppDiagnosticHost } from "@/components/app-diagnostic-host";
import { AppDiagnosticSheet } from "@/components/app-diagnostic-sheet";
import { useAppDiagnosticStore } from "@/diagnostics/store";

interface FakeClient {
  getLastServerInfoMessage: ReturnType<typeof vi.fn>;
  measureLatency: ReturnType<typeof vi.fn>;
  collectDiagnostics: ReturnType<typeof vi.fn>;
}

const mocks = vi.hoisted(() => ({
  hosts: [] as Array<{ serverId: string; label: string; connections: unknown[] }>,
  snapshots: new Map<string, unknown>(),
  collectDesktop: vi.fn(),
  exportReport: vi.fn(),
  setStringAsync: vi.fn(),
  toast: { copied: vi.fn(), error: vi.fn() },
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => mocks.hosts,
  getHostRuntimeStore: () => ({
    getSnapshot: (serverId: string) => mocks.snapshots.get(serverId) ?? null,
  }),
}));
vi.mock("@/diagnostics/desktop-diagnostic-report", () => ({
  collectDesktopDiagnosticSections: mocks.collectDesktop,
}));
vi.mock("@/diagnostics/export-diagnostic-report", () => ({
  exportDiagnosticReport: mocks.exportReport,
}));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => mocks.toast }));
vi.mock("expo-clipboard", () => ({ setStringAsync: mocks.setStringAsync }));
vi.mock("@/desktop/host", () => ({ isElectronRuntime: () => false }));
vi.mock("@/utils/app-version", () => ({ resolveAppVersion: () => "9.9.9" }));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => false,
}));

function host(serverId: string, label: string) {
  return { serverId, label, connections: [] };
}

function onlineClient(overrides: Partial<FakeClient> = {}): FakeClient {
  return {
    getLastServerInfoMessage: vi.fn(() => ({
      serverId: "srv",
      hostname: "studio.lan",
      version: "0.3.1",
      features: { daemonDiagnostics: true },
    })),
    measureLatency: vi.fn().mockResolvedValue(12.4),
    collectDiagnostics: vi.fn().mockResolvedValue({ diagnostic: "Daemon report\n  Agents: 3" }),
    ...overrides,
  };
}

function connect(serverId: string, client: FakeClient) {
  mocks.snapshots.set(serverId, {
    connectionStatus: "online",
    client,
    activeConnection: null,
    activeConnectionId: null,
    probeByConnectionId: new Map(),
    lastOnlineAt: null,
    lastError: null,
    agentDirectoryStatus: "ready",
  });
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function sheetText(): string {
  return screen.getByTestId("app-diagnostic-sheet").textContent ?? "";
}

async function reportText(): Promise<string> {
  await waitFor(() => expect(sheetText()).toContain("Ait app diagnostics"));
  return sheetText();
}

function renderSheet(props: Partial<Parameters<typeof AppDiagnosticSheet>[0]> = {}) {
  const onClose = vi.fn();
  const element = (visible: boolean) => (
    <AppDiagnosticSheet
      visible={visible}
      onClose={onClose}
      appVersion="1.2.3"
      isDesktopApp={false}
      {...props}
    />
  );
  const view = render(element(true));
  return { onClose, setVisible: (visible: boolean) => view.rerender(element(visible)) };
}

beforeEach(() => {
  mocks.hosts = [];
  mocks.snapshots = new Map();
  mocks.collectDesktop.mockReset().mockResolvedValue({ sections: [], status: "done" });
  mocks.exportReport.mockReset().mockResolvedValue(undefined);
  mocks.setStringAsync.mockReset().mockResolvedValue(true);
  mocks.toast.copied.mockReset();
  mocks.toast.error.mockReset();
});

afterEach(() => {
  cleanup();
  useAppDiagnosticStore.setState({ visible: false });
});

describe("app diagnostic report", () => {
  it("describes the client alone when no host is saved", async () => {
    renderSheet({ appVersion: null });
    const report = await reportText();
    expect(report).toContain("App version: unknown");
    expect(report).toContain("Platform: web");
    expect(report).toContain("Desktop app: false");
    expect(report).toContain("Saved hosts: 0");
    expect(report).toContain("Startup timeline");
    expect(mocks.collectDesktop).not.toHaveBeenCalled();
  });

  it("adds the desktop sections in the desktop app", async () => {
    mocks.collectDesktop.mockResolvedValue({
      sections: ["Desktop shell\n  Electron: 33"],
      status: "done",
    });
    renderSheet({ isDesktopApp: true });
    const report = await reportText();
    expect(report).toContain("Desktop app: true");
    expect(report).toContain("Desktop shell");
    expect(report).toContain("Electron: 33");
  });

  it("collects runtime state, server info, latency and daemon diagnostics per host", async () => {
    mocks.hosts = [host("srv-1", "Studio"), host("srv-2", "Laptop"), host("srv-3", "Old box")];
    const studio = onlineClient();
    connect("srv-1", studio);
    connect(
      "srv-3",
      onlineClient({
        getLastServerInfoMessage: vi.fn(() => null),
        measureLatency: vi.fn().mockRejectedValue(new Error("ping timed out")),
      }),
    );
    renderSheet();
    const report = await reportText();
    expect(report).toContain("Saved hosts: 3");
    expect(report).toContain("Host: Studio");
    expect(report).toContain("Hostname: studio.lan");
    expect(report).toContain("Host latency: Studio  Active RTT: 12ms");
    expect(report).toContain("Daemon report  Agents: 3");
    expect(studio.measureLatency).toHaveBeenCalledWith({ timeoutMs: 5000 });
    // A host with no live connection is described, not queried.
    expect(report).toContain("Host diagnostics: Laptop  Status: host is not connected");
    // A failed ping and a daemon without diagnostics are reported in place.
    expect(report).toContain("Host latency: Old box  Error: ping timed out");
    expect(report).toContain("Daemon diagnostics: Old box  Status: unsupported by this daemon");
  });

  it("shows per-source progress, including a host whose collection failed", async () => {
    mocks.hosts = [host("srv-1", "Studio"), host("srv-2", "Laptop")];
    const desktop = deferred<{ sections: string[]; status: string }>();
    const laptop = deferred<{ diagnostic: string }>();
    mocks.collectDesktop.mockReturnValue(desktop.promise);
    connect(
      "srv-1",
      onlineClient({ collectDiagnostics: vi.fn().mockRejectedValue(new Error("rpc closed")) }),
    );
    connect("srv-2", onlineClient({ collectDiagnostics: vi.fn(() => laptop.promise) }));
    renderSheet({ isDesktopApp: true });

    await waitFor(() => expect(sheetText()).toContain("Desktop: running"));
    expect(sheetText()).toContain("Client: done");
    expect(screen.getByLabelText("Refreshing diagnostic").getAttribute("aria-disabled")).toBe(
      "true",
    );
    expect(screen.getByLabelText("Copy diagnostic").getAttribute("aria-disabled")).toBe("true");

    await act(async () => desktop.resolve({ sections: ["Desktop shell"], status: "failed" }));
    await waitFor(() => expect(sheetText()).toContain("Laptop: running"));
    expect(sheetText()).toContain("Desktop: failed");
    expect(sheetText()).toContain("Studio: failed");

    await act(async () => laptop.resolve({ diagnostic: "Laptop daemon report" }));
    const report = await reportText();
    expect(report).toContain("Host diagnostics: Studio  Error: rpc closed");
    expect(report).toContain("Laptop daemon report");
    expect(screen.getByLabelText("Refresh diagnostic")).toBeTruthy();
  });

  it("collects again on refresh", async () => {
    mocks.hosts = [host("srv-1", "Studio")];
    const client = onlineClient();
    connect("srv-1", client);
    // Flush the initial report and the effect that enables the refresh handler.
    await act(async () => {
      renderSheet();
    });
    expect(sheetText()).toContain("Daemon report");
    client.collectDiagnostics.mockResolvedValueOnce({ diagnostic: "Second daemon report" });
    await act(async () => fireEvent.click(screen.getByLabelText("Refresh diagnostic")));
    expect(client.collectDiagnostics).toHaveBeenCalledTimes(2);
    expect(sheetText()).toContain("Second daemon report");
  });

  it("drops a run that finishes after the sheet was hidden", async () => {
    const desktop = deferred<{ sections: string[]; status: string }>();
    mocks.collectDesktop.mockReturnValueOnce(desktop.promise);
    const view = renderSheet({ isDesktopApp: true });
    await waitFor(() => expect(sheetText()).toContain("Desktop: running"));
    view.setVisible(false);
    await act(async () => desktop.resolve({ sections: ["Stale desktop section"], status: "done" }));
    expect(sheetText()).not.toContain("Stale desktop section");

    mocks.collectDesktop.mockResolvedValue({ sections: ["Fresh desktop section"], status: "done" });
    view.setVisible(true);
    const report = await reportText();
    expect(report).toContain("Fresh desktop section");
    expect(report).not.toContain("Stale desktop section");
  });
});

describe("app diagnostic actions", () => {
  it("copies the report and confirms it", async () => {
    renderSheet();
    await reportText();
    fireEvent.click(screen.getByLabelText("Copy diagnostic"));
    await waitFor(() => expect(mocks.toast.copied).toHaveBeenCalledWith("diagnostic"));
    expect(mocks.setStringAsync).toHaveBeenCalledWith(
      expect.stringContaining("Ait app diagnostics"),
    );
    expect(mocks.toast.error).not.toHaveBeenCalled();
  });

  it("reports a failed copy", async () => {
    mocks.setStringAsync.mockRejectedValue(new Error("denied"));
    renderSheet();
    await reportText();
    fireEvent.click(screen.getByLabelText("Copy diagnostic"));
    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith("Failed to copy diagnostic"),
    );
    expect(mocks.toast.copied).not.toHaveBeenCalled();
  });

  it("exports the report once per press and reports a failed export", async () => {
    const pending = deferred<void>();
    mocks.exportReport.mockReturnValueOnce(pending.promise);
    renderSheet();
    await reportText();
    const exportButton = screen.getByLabelText("Export diagnostic file");
    fireEvent.click(exportButton);
    await waitFor(() => expect(exportButton.getAttribute("aria-disabled")).toBe("true"));
    fireEvent.click(exportButton);
    expect(mocks.exportReport).toHaveBeenCalledOnce();
    expect(mocks.exportReport).toHaveBeenCalledWith(expect.stringContaining("Ait app diagnostics"));
    await act(async () => pending.resolve());
    expect(mocks.toast.error).not.toHaveBeenCalled();

    mocks.exportReport.mockRejectedValueOnce(new Error("disk full"));
    await waitFor(() => expect(exportButton.getAttribute("aria-disabled")).not.toBe("true"));
    fireEvent.click(exportButton);
    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith("Failed to export diagnostic file"),
    );
  });

  it("closes through the header", async () => {
    const { onClose } = renderSheet();
    await reportText();
    fireEvent.click(screen.getByLabelText("Close"));
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe("app diagnostic host", () => {
  it("shows the sheet for the installed version while the store says so", async () => {
    render(<AppDiagnosticHost />);
    expect(screen.queryByTestId("app-diagnostic-sheet")).toBeNull();
    act(() => useAppDiagnosticStore.getState().open());
    const report = await reportText();
    expect(report).toContain("App version: 9.9.9");
    expect(report).toContain("Desktop app: false");
    fireEvent.click(screen.getByLabelText("Close"));
    expect(useAppDiagnosticStore.getState().visible).toBe(false);
  });
});
