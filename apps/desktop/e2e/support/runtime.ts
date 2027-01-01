import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { expect, type Page } from "@playwright/test";
import { appendFile } from "node:fs/promises";
import { createMainProcessTransportManager } from "../../src/daemon/local-transport";
import { requireAitDaemon } from "../../../mobile/e2e/support/helpers/ait-daemon";
import { getE2EDaemonPort } from "../../../mobile/e2e/support/helpers/daemon-port";
import { openSettings } from "../../../mobile/e2e/support/helpers/app";
import { connectDaemonClient } from "../../../mobile/e2e/support/helpers/daemon-client-loader";
import { escapeRegex } from "../../../mobile/e2e/support/helpers/regex";
import {
  openSettingsHost,
  openSettingsHostSection,
  openSettingsSection,
} from "../../../mobile/e2e/support/helpers/settings";

export interface RealDaemonState {
  version: string;
  pid: number | null;
  logPath: string;
}

/** Read the authenticated Ait process state owned by the current E2E worker. */
export async function loadRealDaemonState(): Promise<RealDaemonState> {
  const dataDir = process.env.E2E_AIT_DATA_DIR;
  if (!dataDir) throw new Error("E2E_AIT_DATA_DIR is not set; start the worker fixture first");
  const client = await connectDaemonClient<DaemonClient>({ clientIdPrefix: "desktop-status" });
  try {
    const status = await client.getDaemonStatus();
    return { version: status.version, pid: status.pid, logPath: `${dataDir}/server.log` };
  } finally {
    await client.close();
  }
}

export interface DesktopRuntimeConfig {
  serverId: string;
  updateAvailable?: boolean;
  latestVersion?: string;
  updateReadyToInstall?: boolean;
  manualUpdateBypassesRollout?: boolean;
  slowInstall?: boolean;
  /** Initial PID reported by desktop_daemon_status. Defaults to null. */
  daemonPid?: number | null;
  daemonHome?: string;
  /** Current-session ownership, independent of the legacy management flag. */
  ownedByDesktop?: boolean;
  daemonVersion?: string | null;
  daemonLogPath?: string;
  /** Initial manageBuiltInDaemon setting. Defaults to false. */
  manageBuiltInDaemon?: boolean;
  /** Delay the desktop settings IPC response to exercise startup ordering. */
  desktopSettingsDelayMs?: number;
  /**
   * Controls what dialog.ask returns when the daemon management confirm dialog
   * fires. True = confirm (proceed with the action), false = cancel. Defaults to
   * false so tests that only assert copy don't inadvertently trigger state changes.
   */
  confirmShouldAccept?: boolean;
  dialogOpenResult?: string | string[] | null;
  editorTargets?: DesktopEditorTargetConfig[];
  editorRecordPath?: string;
}

interface DesktopEditorTargetConfig {
  id: string;
  label: string;
  kind: "editor" | "file-manager";
  icon: { kind: "image"; dataUrl: string } | { kind: "symbol"; name: "folder" | "terminal" };
}

interface DesktopEditorOpenRecord {
  editorId: string;
  workspacePath: string;
  filePath?: string;
  line?: number;
  column?: number;
}

export interface ConfirmDialogCall {
  message: string;
  title: string | undefined;
}

declare global {
  interface Window {
    __capturedDialogCall: ConfirmDialogCall | undefined;
    __capturedDialogOpenCalls: Array<Record<string, unknown> | undefined>;
    __recordDesktopEditorOpen?: (input: DesktopEditorOpenRecord) => Promise<void>;
    __desktopDaemonStartRequested?: boolean;
    __waitForDesktopDaemonStart: () => Promise<void>;
    __desktopTransport: (command: string, args: Record<string, unknown>) => Promise<void>;
  }
}

/**
 * Injects window.paseoDesktop before app load so all Electron-gated code
 * activates. The update-check IPC is mocked at the boundary so the real
 * auto-updater never fires. Daemon start/stop commands are stateful: the mock
 * tracks running state and assigns a fresh PID on each start, letting tests
 * observe PID changes without touching the real E2E daemon process.
 * dialog.ask captures call arguments on window.__capturedDialogCall so tests
 * can assert dialog copy without depending on window.confirm concatenation.
 */
export async function installDesktopRuntime(page: Page, config: DesktopRuntimeConfig) {
  // Desktop sessions go through IPC, so routing browser WebSockets cannot exercise
  // them. Run the actual main-process transport, restricted to this worker.
  const worker = requireAitDaemon(Number(getE2EDaemonPort()));
  const listen = `127.0.0.1:${worker.port}`;
  const transport = createMainProcessTransportManager((payload) => {
    void page
      .evaluate((event) => {
        window.dispatchEvent(new CustomEvent("local-daemon-transport-event", { detail: event }));
      }, payload)
      .catch((error: Error) => {
        // A navigation can dispose the old document with frames still in flight.
        if (
          !page.isClosed() &&
          !/Execution context was destroyed|Target page.*closed/.test(error.message)
        ) {
          throw error;
        }
      });
  });
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) transport.closeAll();
  });
  page.once("close", () => transport.closeAll());
  let startup: ReturnType<typeof Promise.withResolvers<void>> | undefined;
  await page.exposeFunction("__waitForDesktopDaemonStart", () => startup?.promise);
  await page.exposeFunction(
    "__desktopTransport",
    (command: string, args: Record<string, unknown>) => {
      if (typeof args.sessionId !== "string") throw new Error("Invalid desktop session");
      if (command === "open_local_daemon_transport") {
        const target = args.target as { transportType: string; url: string };
        const endpoint = `ws://${listen}/v1/ws`;
        if (
          target.transportType !== "rustTcp" ||
          (target.url !== endpoint && target.url !== `ws://localhost:${worker.port}/v1/ws`)
        ) {
          throw new Error("Only the worker's own desktop daemon is available");
        }
        if (startup) throw new Error("Disconnected by the restart test");
        return transport.open({
          ...args,
          target: { ...target, url: endpoint },
          bearerToken: worker.token,
        });
      }
      if (command === "close_local_daemon_transport") return transport.close(args.sessionId);
      return transport.send({ ...args, sessionId: args.sessionId });
    },
  );
  if (config.editorRecordPath) {
    await page.exposeFunction(
      "__recordDesktopEditorOpen",
      async (input: DesktopEditorOpenRecord) => {
        await appendFile(config.editorRecordPath as string, `${JSON.stringify(input)}\n`, "utf8");
      },
    );
  }

  const runtimeConfig = { daemonListen: listen, ...config };
  await page.addInitScript((cfg) => {
    // Mutable state shared across IPC calls within this page
    let manageDaemon = cfg.manageBuiltInDaemon ?? false;
    let daemonRunning = true;
    let currentPid: number | null = cfg.daemonPid ?? null;
    let ownedByDesktop = cfg.ownedByDesktop ?? false;
    let manualUpdateAdmitted = false;
    window.__desktopDaemonStartRequested = false;

    function buildDaemonStatus() {
      return {
        serverId: cfg.serverId,
        status: daemonRunning ? "running" : "stopped",
        listen: cfg.daemonListen,
        hostname: null,
        pid: currentPid,
        home: cfg.daemonHome ?? "",
        startedAt: currentPid === null ? null : "2026-09-01T00:00:00.000Z",
        ownedByDesktop,
        version: cfg.daemonVersion ?? null,
        desktopManaged: manageDaemon,
        error: null,
      };
    }

    async function startDesktopDaemon() {
      window.__desktopDaemonStartRequested = true;
      await window.__waitForDesktopDaemonStart();
      if (!daemonRunning) {
        currentPid = (cfg.daemonPid ?? 10000) + 1000;
        ownedByDesktop = true;
      }
      daemonRunning = true;
      return buildDaemonStatus();
    }

    async function waitForDesktopSettingsResponse() {
      const delayMs = cfg.desktopSettingsDelayMs ?? 0;
      if (delayMs > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
      }
    }

    function buildAppUpdateCheckResult(hasUpdate: boolean, readyToInstall: boolean) {
      return {
        hasUpdate,
        readyToInstall,
        currentVersion: "1.0.0",
        latestVersion: hasUpdate ? (cfg.latestVersion ?? "1.2.3") : null,
        body: null,
        date: null,
      };
    }

    function checkAppUpdate(intent: unknown) {
      if (!cfg.manualUpdateBypassesRollout) {
        return buildAppUpdateCheckResult(
          cfg.updateAvailable === true,
          cfg.updateAvailable === true && (cfg.updateReadyToInstall ?? true),
        );
      }

      if (intent === "manual") {
        manualUpdateAdmitted = true;
        return buildAppUpdateCheckResult(true, false);
      }

      return buildAppUpdateCheckResult(manualUpdateAdmitted, manualUpdateAdmitted);
    }

    const desktopBridge: {
      platform: string;
      invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
      dialog: {
        ask: (message: string, options?: Record<string, unknown>) => Promise<boolean>;
        open: (options?: Record<string, unknown>) => Promise<string | string[] | null>;
      };
      getPendingOpenProject: () => Promise<string | null>;
      events: { on: (name: string, listener: (value: unknown) => void) => Promise<() => void> };
      editor?: {
        listTargets: () => Promise<DesktopEditorTargetConfig[]>;
        openTarget: (input: DesktopEditorOpenRecord) => Promise<void>;
      };
    } = {
      platform: "darwin",
      invoke: async (command: string, args?: Record<string, unknown>) => {
        if (
          command === "open_local_daemon_transport" ||
          command === "close_local_daemon_transport" ||
          command === "send_local_daemon_transport_message"
        ) {
          return window.__desktopTransport(command, args ?? {});
        }
        if (command === "check_app_update") {
          return checkAppUpdate(args?.intent);
        }

        if (command === "install_app_update") {
          if (cfg.slowInstall) {
            await new Promise<void>((resolve) => setTimeout(resolve, 3000));
          }
          return {
            installed: true,
            version: cfg.latestVersion ?? "1.2.3",
            message: "App update installed. Restart required.",
          };
        }

        if (command === "desktop_daemon_status") {
          return buildDaemonStatus();
        }

        if (command === "desktop_daemon_logs") {
          return { logPath: cfg.daemonLogPath ?? "", contents: "" };
        }

        if (command === "get_desktop_settings") {
          await waitForDesktopSettingsResponse();
          return {
            releaseChannel: "stable",
            daemon: { manageBuiltInDaemon: manageDaemon, keepRunningAfterQuit: true },
          };
        }

        if (command === "patch_desktop_settings") {
          const daemon = args?.daemon;
          if (
            daemon !== null &&
            typeof daemon === "object" &&
            "manageBuiltInDaemon" in daemon &&
            typeof daemon.manageBuiltInDaemon === "boolean"
          ) {
            manageDaemon = daemon.manageBuiltInDaemon;
          }
          return {
            releaseChannel: "stable",
            daemon: { manageBuiltInDaemon: manageDaemon, keepRunningAfterQuit: true },
          };
        }

        if (command === "stop_desktop_daemon") {
          ownedByDesktop = false;
          daemonRunning = false;
          currentPid = null;
          return buildDaemonStatus();
        }

        if (command === "start_desktop_daemon") {
          return startDesktopDaemon();
        }

        return null;
      },
      dialog: {
        ask: async (message: string, options?: Record<string, unknown>) => {
          window.__capturedDialogCall = {
            message,
            title: typeof options?.title === "string" ? options.title : undefined,
          };
          return cfg.confirmShouldAccept ?? false;
        },
        open: async (options?: Record<string, unknown>) => {
          window.__capturedDialogOpenCalls.push(options);
          return cfg.dialogOpenResult ?? null;
        },
      },
      getPendingOpenProject: async () => null,
      events: {
        on: async (name, listener) => {
          const handler = (event: Event) => listener((event as CustomEvent).detail);
          window.addEventListener(name, handler);
          return () => window.removeEventListener(name, handler);
        },
      },
    };

    if (cfg.editorTargets) {
      desktopBridge.editor = {
        listTargets: async () => cfg.editorTargets ?? [],
        openTarget: async (input: DesktopEditorOpenRecord) => {
          await window.__recordDesktopEditorOpen?.(input);
        },
      };
    }

    window.__capturedDialogOpenCalls = [];
    (window as unknown as { paseoDesktop: unknown }).paseoDesktop = desktopBridge;
  }, runtimeConfig);
  return {
    drop() {
      startup = Promise.withResolvers<void>();
      transport.closeAll();
    },
    restore() {
      startup?.resolve();
      startup = undefined;
    },
  };
}

export async function waitForDesktopDaemonStartRequest(page: Page): Promise<void> {
  await page.waitForFunction(() => window.__desktopDaemonStartRequested === true);
  // Give the startup state two paints to expose any app → splash regression.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

export async function waitForDirectoryDialog(
  page: Page,
): Promise<Record<string, unknown> | undefined> {
  await expect.poll(() => page.evaluate(() => window.__capturedDialogOpenCalls.length)).toBe(1);
  return page.evaluate(() => window.__capturedDialogOpenCalls[0]);
}

export async function openDesktopSettings(page: Page, serverId: string): Promise<void> {
  await openSettings(page);
  await openSettingsHost(page, serverId);
  // The daemon-lifecycle card moved to the Host section in the flat-settings
  // layout; navigate there before asserting it.
  await openSettingsHostSection(page, serverId, "host");
  await expect(page.getByTestId("host-page-daemon-lifecycle-card")).toBeVisible({
    timeout: 15_000,
  });
}

export async function openDesktopAboutSettings(page: Page): Promise<void> {
  await openSettings(page);
  await openSettingsSection(page, "about");
  await expect(page.getByText("App updates", { exact: true })).toBeVisible();
}

export async function expectUpdateBanner(page: Page, version: string): Promise<void> {
  const callout = page.getByTestId("update-callout");
  await expect(callout).toBeVisible({ timeout: 15_000 });
  await expect(callout).toContainText(`v${version.replace(/^v/i, "")}`);
}

export async function clickCheckForUpdates(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Check" }).click();
}

export async function expectPendingUpdateCheckResult(page: Page, version: string): Promise<void> {
  const normalizedVersion = `v${version.replace(/^v/i, "")}`;
  await expect(
    page.getByText(
      new RegExp(`Update found: ${escapeRegex(normalizedVersion)}\\. Downloading\\.\\.\\.`),
    ),
  ).toBeVisible();
  await expect(page.getByText(`Ready to install: ${normalizedVersion}`)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Update" })).toBeDisabled();
}

export async function expectReadyUpdateCheckResult(page: Page, version: string): Promise<void> {
  const normalizedVersion = `v${version.replace(/^v/i, "")}`;
  await expect(page.getByText(`Ready to install: ${normalizedVersion}`)).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByRole("button", { name: `Update to ${normalizedVersion}` })).toBeEnabled();
}

export async function clickInstallUpdate(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Install & restart" }).click();
}

export async function expectInstallInProgress(page: Page): Promise<void> {
  await expect(page.getByRole("button", { name: "Installing..." })).toBeVisible();
}

/**
 * Clicks the daemon management switch and waits for dialog.ask to fire in the
 * mock, then returns the captured call args (message + title). The mock auto-
 * dismisses via confirmShouldAccept=false so callers can assert copy without
 * worrying about state changes.
 */
export async function interceptDaemonManagementConfirmDialog(
  page: Page,
): Promise<ConfirmDialogCall> {
  await page.getByRole("switch", { name: "Manage built-in daemon" }).click();
  await page.waitForFunction(() => !!window.__capturedDialogCall, { timeout: 5_000 });
  return page.evaluate(() => window.__capturedDialogCall!);
}

export async function interceptDaemonStopConfirmDialog(page: Page): Promise<ConfirmDialogCall> {
  await page.getByRole("button", { name: "Stop daemon", exact: true }).click();
  await page.waitForFunction(() => !!window.__capturedDialogCall);
  return page.evaluate(() => window.__capturedDialogCall!);
}

export async function toggleDaemonManagement(
  page: Page,
  _action: "enable" | "disable",
): Promise<void> {
  await page.getByRole("switch", { name: "Manage built-in daemon" }).click();
}

export function expectDaemonManagementConfirmDialog(args: ConfirmDialogCall): void {
  expect(args.title).toBe("Pause built-in daemon");
  expect(args.message).toBe(
    "This will stop the built-in daemon immediately. Running agents and terminals connected to the built-in daemon will be stopped.",
  );
}

export async function expectDaemonManagementEnabled(page: Page): Promise<void> {
  await expect(page.getByRole("switch", { name: "Manage built-in daemon" })).toBeChecked();
}

export async function expectDaemonManagementDisabled(page: Page): Promise<void> {
  await expect(page.getByRole("switch", { name: "Manage built-in daemon" })).not.toBeChecked();
}

/**
 * Asserts the daemon status card shows the given PID. Pass null to assert
 * the cleared state (shown as "PID —" when the daemon is stopped).
 */
export async function expectDaemonStatusPid(page: Page, pid: number | null): Promise<void> {
  const expected = pid !== null ? `PID ${pid}` : "PID —";
  await expect(
    page.getByTestId("host-page-daemon-lifecycle-card").getByText(expected),
  ).toBeVisible();
}

export async function expectDaemonStatusLogPath(page: Page, logPath: string): Promise<void> {
  await expect(
    page.getByTestId("host-page-daemon-lifecycle-card").getByText(logPath),
  ).toBeVisible();
}

/**
 * Asserts the host page identity badge shows the given version string.
 * The badge is populated from the live WebSocket session's serverInfo.version.
 */
export async function expectDaemonStatusVersion(page: Page, version: string): Promise<void> {
  await expect(
    page.getByTestId("host-page-identity").getByText(version, { exact: false }),
  ).toBeVisible({ timeout: 15_000 });
}
