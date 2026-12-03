import { BROWSER_AUTOMATION_COMMAND_NAMES } from "@ait/protocol/browser-automation/rpc-schemas";
import type { SessionInboundMessage, SessionOutboundMessage } from "@ait/protocol/messages";
import { getDesktopHost, type DesktopHostBridge } from "@/desktop/host";
import { resolveBrowserProfileHost } from "../remote-profile";
import {
  ensureResidentBrowserWebview as ensureResidentBrowserWebviewDefault,
  removeResidentBrowserWebview,
  resizeResidentBrowserWebview,
} from "@/desktop/browser/resident-webviews";
import {
  createFixedBrowserViewport,
  createWorkspaceBrowser,
  DEFAULT_BROWSER_URL,
  getBrowserRecord,
  useBrowserStore,
} from "@/desktop/browser/store";
import { collectAllTabs, useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import { delay } from "@/utils/delay";
import { toErrorMessage } from "@/utils/error-messages";

type BrowserAutomationExecuteRequest = Extract<
  SessionOutboundMessage,
  { type: "browser.automation.execute.request" }
>;
type BrowserAutomationExecuteResponse = Extract<
  SessionInboundMessage,
  { type: "browser.automation.execute.response" }
>;
type BrowserAutomationResponsePayload = BrowserAutomationExecuteResponse["payload"];
type BrowserAutomationFailurePayload = Extract<BrowserAutomationResponsePayload, { ok: false }>;
type BrowserAutomationErrorCode = BrowserAutomationFailurePayload["error"]["code"];

interface BrowserAutomationClient {
  on(
    type: "browser.automation.execute.request",
    handler: (message: BrowserAutomationExecuteRequest) => void,
  ): () => void;
  sendBrowserAutomationExecuteResponse(response: BrowserAutomationExecuteResponse): void;
}

export interface BrowserAutomationHandlerOptions {
  client: BrowserAutomationClient;
  serverId?: string;
  getHost?: () => DesktopHostBridge | null;
  ensureResidentBrowserWebview?: typeof ensureResidentBrowserWebviewDefault;
  registrationWaitTimeoutMs?: number;
  registrationPollIntervalMs?: number;
}

export function mountBrowserAutomationHandler(
  options: BrowserAutomationHandlerOptions,
): () => void {
  const getHost = options.getHost ?? getDesktopHost;
  const unsubscribe = options.client.on("browser.automation.execute.request", (request) => {
    void handleBrowserAutomationRequest({
      client: options.client,
      getHost,
      request,
      serverId: options.serverId,
      ensureResidentBrowserWebview:
        options.ensureResidentBrowserWebview ?? ensureResidentBrowserWebviewDefault,
      ...(options.registrationWaitTimeoutMs !== undefined
        ? { registrationWaitTimeoutMs: options.registrationWaitTimeoutMs }
        : {}),
      ...(options.registrationPollIntervalMs !== undefined
        ? { registrationPollIntervalMs: options.registrationPollIntervalMs }
        : {}),
    });
  });
  return () => {
    unsubscribe();
  };
}

export function mountBrowserAutomationDaemonClientHandler(
  client: import("@ait/client/internal/daemon-client").DaemonClient,
  options?: { serverId?: string },
): () => void {
  const observation = client.registerBrowserHost({
    hostKind: "desktop app",
    workspaceScoped: true,
    supportedCommands: [...BROWSER_AUTOMATION_COMMAND_NAMES],
  });
  const unmount = mountBrowserAutomationHandler({
    client: {
      on: (_type, handler) =>
        observation.subscribe({
          snapshot: () => {},
          update: (message) => {
            if (message.type === "browser.automation.execute.request") handler(message);
          },
        }),
      sendBrowserAutomationExecuteResponse: (response) =>
        client.sendBrowserAutomationExecuteResponse(response),
    },
    ...(options?.serverId ? { serverId: options.serverId } : {}),
  });
  return () => {
    unmount();
    void observation
      .release()
      .catch((error) => console.warn("Failed to release browser host", error));
  };
}

async function handleBrowserAutomationRequest(params: {
  client: BrowserAutomationHandlerOptions["client"];
  getHost: () => DesktopHostBridge | null;
  request: BrowserAutomationExecuteRequest;
  serverId?: string;
  ensureResidentBrowserWebview: typeof ensureResidentBrowserWebviewDefault;
  registrationWaitTimeoutMs?: number;
  registrationPollIntervalMs?: number;
}): Promise<void> {
  const {
    client,
    getHost,
    request,
    serverId,
    ensureResidentBrowserWebview,
    registrationWaitTimeoutMs,
    registrationPollIntervalMs,
  } = params;
  const browserHost = getHost()?.browser;
  const executeAutomationCommand = browserHost?.executeAutomationCommand;
  const send = (payload: BrowserAutomationResponsePayload) =>
    client.sendBrowserAutomationExecuteResponse({
      type: "browser.automation.execute.response",
      payload,
    });
  const respond = async (produce: () => Promise<BrowserAutomationResponsePayload>) => {
    try {
      send(await produce());
    } catch (error) {
      send(normalizeThrownBridgeError(request.requestId, error));
    }
  };

  if (serverId && !request.workspaceId) {
    send(
      browserAutomationFailure({
        requestId: request.requestId,
        code: "browser_denied",
        message: "Browser automation requires a workspace.",
      }),
    );
    return;
  }
  const args = request.command.args;
  if (
    serverId &&
    "browserId" in args &&
    !findWorkspaceBrowserTab({
      serverId,
      workspaceId: request.workspaceId,
      browserId: args.browserId,
    })
  ) {
    send(
      browserAutomationFailure({
        requestId: request.requestId,
        code: "browser_tab_not_found",
        message: `No browser tab found for ID: ${args.browserId}`,
      }),
    );
    return;
  }

  if (request.command.command === "new_tab") {
    await respond(() =>
      openBrowserTabForRequest({
        request,
        serverId,
        browserHost,
        ensureResidentBrowserWebview,
        ...(registrationWaitTimeoutMs !== undefined ? { registrationWaitTimeoutMs } : {}),
        ...(registrationPollIntervalMs !== undefined ? { registrationPollIntervalMs } : {}),
      }),
    );
    return;
  }

  if (request.command.command === "resize") {
    send(resizeBrowserTabForRequest(request));
    return;
  }

  if (request.command.command === "close_tab") {
    await respond(() => closeBrowserTabForRequest({ request, serverId, browserHost }));
    return;
  }

  if (!executeAutomationCommand) {
    send(
      browserAutomationFailure({
        requestId: request.requestId,
        code: "browser_unsupported",
        message: "Browser automation is not available in this app runtime.",
      }),
    );
    return;
  }

  await respond(async () => {
    const payload = normalizeBridgePayload(
      request.requestId,
      await executeAutomationCommand(request),
    );
    if (serverId && request.workspaceId && payload.ok && payload.result.command === "list_tabs") {
      const visible = new Set(
        workspaceBrowserTabs(serverId, request.workspaceId).map((tab) => tab.browserId),
      );
      payload.result.tabs = payload.result.tabs.filter((tab) => visible.has(tab.browserId));
    }
    return payload;
  });
}

function resizeBrowserTabForRequest(
  request: BrowserAutomationExecuteRequest,
): BrowserAutomationResponsePayload {
  const command = request.command as Extract<
    BrowserAutomationExecuteRequest["command"],
    { command: "resize" }
  >;
  const browserId = command.args.browserId;
  if (!getBrowserRecord(browserId)) {
    return browserAutomationFailure({
      requestId: request.requestId,
      code: "browser_tab_not_found",
      message: `No browser tab found for ID: ${browserId}`,
    });
  }

  const dimensions = resizeResidentBrowserWebview({
    browserId,
    width: command.args.width,
    height: command.args.height,
  });
  if (!dimensions) {
    return browserAutomationFailure({
      requestId: request.requestId,
      code: "browser_tab_not_found",
      message: `No browser tab found for ID: ${browserId}`,
    });
  }
  useBrowserStore
    .getState()
    .setBrowserViewport(browserId, createFixedBrowserViewport(dimensions.width, dimensions.height));

  return {
    requestId: request.requestId,
    ok: true,
    result: {
      command: "resize",
      browserId,
      width: dimensions.width,
      height: dimensions.height,
    },
  };
}

async function closeBrowserTabForRequest(params: {
  request: BrowserAutomationExecuteRequest;
  serverId?: string;
  browserHost: DesktopHostBridge["browser"] | undefined;
}): Promise<BrowserAutomationResponsePayload> {
  const { request, serverId, browserHost } = params;
  const command = request.command as Extract<
    BrowserAutomationExecuteRequest["command"],
    { command: "close_tab" }
  >;
  const browserId = command.args.browserId;
  const workspaceId = request.workspaceId;
  const workspaceTab = serverId
    ? findWorkspaceBrowserTab({ serverId, workspaceId, browserId })
    : null;
  if (!workspaceTab && (!serverId || !workspaceId)) {
    return browserAutomationFailure({
      requestId: request.requestId,
      code: "browser_unsupported",
      message: "Cannot close a browser tab without a workspace context.",
    });
  }
  if (!workspaceTab || !getBrowserRecord(browserId)) {
    return browserAutomationFailure({
      requestId: request.requestId,
      code: "browser_tab_not_found",
      message: `No browser tab found for ID: ${browserId}`,
    });
  }

  useWorkspaceLayoutStore.getState().closeTab(workspaceTab.workspaceKey, workspaceTab.tabId);
  useBrowserStore.getState().removeBrowser(browserId);
  removeResidentBrowserWebview(browserId);
  await browserHost?.unregisterWorkspaceBrowser?.(browserId);

  return {
    requestId: request.requestId,
    ok: true,
    result: { command: "close_tab", browserId },
  };
}

function workspaceBrowserTabs(serverId: string, workspaceId: string) {
  const workspaceKey = buildWorkspaceTabPersistenceKey({ serverId, workspaceId });
  const layout = workspaceKey && useWorkspaceLayoutStore.getState().layoutByWorkspace[workspaceKey];
  if (!layout || !workspaceKey) return [];
  return collectAllTabs(layout.root).flatMap(({ tabId, target }) =>
    target.kind === "browser" ? [{ workspaceKey, tabId, browserId: target.browserId }] : [],
  );
}

function findWorkspaceBrowserTab(input: {
  serverId: string;
  workspaceId: string | undefined;
  browserId: string;
}) {
  return input.workspaceId
    ? workspaceBrowserTabs(input.serverId, input.workspaceId).find(
        (tab) => tab.browserId === input.browserId,
      )
    : undefined;
}

async function openBrowserTabForRequest(params: {
  request: BrowserAutomationExecuteRequest;
  serverId?: string;
  browserHost: DesktopHostBridge["browser"] | undefined;
  ensureResidentBrowserWebview: typeof ensureResidentBrowserWebviewDefault;
  registrationWaitTimeoutMs?: number;
  registrationPollIntervalMs?: number;
}): Promise<BrowserAutomationResponsePayload> {
  const {
    request,
    serverId,
    browserHost,
    ensureResidentBrowserWebview,
    registrationWaitTimeoutMs,
    registrationPollIntervalMs,
  } = params;
  const command = request.command as Extract<
    BrowserAutomationExecuteRequest["command"],
    { command: "new_tab" }
  >;
  const workspaceId = request.workspaceId;
  if (!serverId || !workspaceId) {
    return browserAutomationFailure({
      requestId: request.requestId,
      code: "browser_unsupported",
      message: "Cannot create a browser tab without a workspace context.",
    });
  }

  const url = command.args.url ?? DEFAULT_BROWSER_URL;
  const { browserId, url: normalizedUrl } = createWorkspaceBrowser({ initialUrl: url });
  const workspaceKey = buildWorkspaceTabPersistenceKey({ serverId, workspaceId });
  if (!workspaceKey) {
    return browserAutomationFailure({
      requestId: request.requestId,
      code: "browser_unsupported",
      message: "Cannot create a browser tab without a workspace context.",
    });
  }
  const tabId = useWorkspaceLayoutStore.getState().openTab({
    workspaceKey,
    target: { kind: "browser", browserId },
    intent: "background",
  });

  if (browserHost?.executeAutomationCommand) {
    // The caller is told to retry, so a tab that never registered must not linger behind.
    const discardTab = async () => {
      if (tabId) {
        useWorkspaceLayoutStore.getState().closeTab(workspaceKey, tabId);
      }
      useBrowserStore.getState().removeBrowser(browserId);
      removeResidentBrowserWebview(browserId);
      await browserHost.unregisterWorkspaceBrowser?.(browserId);
    };
    let registered: boolean;
    try {
      const profileHost = await resolveBrowserProfileHost(serverId, browserHost);
      ensureResidentBrowserWebview({
        browserId,
        workspaceId,
        url: normalizedUrl,
        ...(profileHost ? { profileHost } : {}),
      });
      registered = await waitForBrowserRegistration({
        request,
        browserId,
        workspaceId,
        executeAutomationCommand: browserHost.executeAutomationCommand,
        ...(registrationWaitTimeoutMs !== undefined
          ? { timeoutMs: registrationWaitTimeoutMs }
          : {}),
        ...(registrationPollIntervalMs !== undefined
          ? { pollIntervalMs: registrationPollIntervalMs }
          : {}),
      });
    } catch (error) {
      await discardTab();
      throw error;
    }
    if (!registered) {
      await discardTab();
      return browserAutomationFailure({
        requestId: request.requestId,
        code: "browser_timeout",
        message: `Timed out waiting for browser tab ${browserId} to register with the browser automation host. Try browser_new_tab again.`,
        retryable: true,
      });
    }
  }

  return {
    requestId: request.requestId,
    ok: true,
    result: { command: "new_tab", browserId, workspaceId, url: normalizedUrl },
  };
}

async function waitForBrowserRegistration(params: {
  request: BrowserAutomationExecuteRequest;
  browserId: string;
  workspaceId: string;
  executeAutomationCommand: (
    request: BrowserAutomationExecuteRequest,
  ) => Promise<BrowserAutomationResponsePayload>;
  timeoutMs?: number;
  pollIntervalMs?: number;
}): Promise<boolean> {
  const deadline = Date.now() + (params.timeoutMs ?? 5_000);
  while (Date.now() < deadline) {
    const payload = await params.executeAutomationCommand({
      type: "browser.automation.execute.request",
      requestId: `${params.request.requestId}:list_tabs`,
      agentId: params.request.agentId,
      cwd: params.request.cwd,
      workspaceId: params.workspaceId,
      command: { command: "list_tabs", args: {} },
    });
    if (payload.ok && payload.result.command === "list_tabs") {
      if (payload.result.tabs.some((tab) => tab.browserId === params.browserId)) {
        return true;
      }
    }
    await delay(params.pollIntervalMs ?? 100);
  }
  return false;
}

function normalizeBridgePayload(
  requestId: string,
  payload: BrowserAutomationResponsePayload,
): BrowserAutomationResponsePayload {
  return { ...payload, requestId } as BrowserAutomationResponsePayload;
}

function normalizeThrownBridgeError(
  requestId: string,
  error: unknown,
): BrowserAutomationFailurePayload {
  const typed = readTypedBrowserAutomationError(error);
  if (typed) {
    return browserAutomationFailure({ requestId, ...typed });
  }

  const message = toErrorMessage(error);
  if (message.includes("No handler registered")) {
    return browserAutomationFailure({
      requestId,
      code: "browser_unsupported",
      message: "Browser automation is not implemented by this app build yet.",
    });
  }

  return browserAutomationFailure({
    requestId,
    code: "browser_unknown_error",
    message: message || "Browser automation failed.",
  });
}

function readTypedBrowserAutomationError(
  value: unknown,
): { code: BrowserAutomationErrorCode; message: string; retryable?: boolean } | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.code !== "string" || !record.code.startsWith("browser_")) {
    return null;
  }
  if (typeof record.message !== "string" || record.message.length === 0) {
    return null;
  }
  return {
    code: record.code as BrowserAutomationErrorCode,
    message: record.message,
    ...(typeof record.retryable === "boolean" ? { retryable: record.retryable } : {}),
  };
}

function browserAutomationFailure(params: {
  requestId: string;
  code: BrowserAutomationErrorCode;
  message: string;
  retryable?: boolean;
}): BrowserAutomationFailurePayload {
  return {
    requestId: params.requestId,
    ok: false,
    error: {
      code: params.code,
      message: params.message,
      retryable: params.retryable ?? false,
    },
  };
}
