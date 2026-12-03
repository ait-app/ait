import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, sep, resolve as resolvePath } from "node:path";

import type {
  BrowserAutomationCommand,
  BrowserAutomationConsoleLogEntry,
  BrowserAutomationDialogEvent,
  BrowserAutomationErrorCode,
  BrowserAutomationExecuteResponse,
  BrowserAutomationExecuteRequest,
  BrowserAutomationNetworkLogEntry,
} from "@ait/protocol/browser-automation/rpc-schemas";
import { waitForActionableTarget, type ActionabilityResult } from "./actionability.js";
import { CdpSessionQueue } from "./cdp-session-queue.js";
import { BrowserSnapshotEngine } from "./snapshot-engine.js";
import {
  dispatchTrustedClick,
  dispatchTrustedDrag,
  dispatchTrustedHover,
  dispatchTrustedKey,
  dispatchTrustedScroll,
  type ClickInputOptions,
  type IsolatedKeyboardInputEvent,
} from "./trusted-input.js";

export interface TabContents {
  readonly id: number;
  getURL(): string;
  getTitle(): string;
  canGoBack(): boolean;
  canGoForward(): boolean;
  isLoading(): boolean;
  isDestroyed(): boolean;
  executeJavaScript(code: string): Promise<unknown>;
  loadURL(url: string): Promise<void>;
  goBack(): void;
  goForward(): void;
  reload(): void;
  captureFrame(signal: AbortSignal): Promise<TabImage>;
  invalidate(): void;
  withFrameProduction<T>(capture: () => Promise<T>): Promise<T>;
  sendInputEvent(event: IsolatedKeyboardInputEvent): void;
  // Commits text into this tab's focused element. CDP Input.insertText would
  // commit into whichever element has focus in the Paseo window instead.
  insertText(text: string): Promise<void>;
  getConsoleMessages?(): BrowserAutomationConsoleLogEntry[];
  captureDialogs?<T>(
    task: () => Promise<T>,
  ): Promise<{ result: T; dialogs: BrowserAutomationDialogEvent[] }>;
  sendDebugCommand?(command: string, params?: Record<string, unknown>): Promise<unknown>;
}

export interface TabImage {
  toPNG(): Uint8Array;
  getSize(): { width: number; height: number };
}

export interface BrowserRegistry {
  listRegisteredBrowserIds(): string[];
  listRegisteredBrowserIdsForWorkspace(workspaceId: string): string[];
  getTabContents(browserId: string): TabContents | null;
  getBrowserWorkspaceId(browserId: string): string | null;
  getWorkspaceActiveBrowserId(workspaceId: string): string | null;
}

export type AutomationCommandPayload = BrowserAutomationExecuteResponse["payload"];
type FailurePayload = Extract<AutomationCommandPayload, { ok: false }>;

const defaultSnapshotEngine = new BrowserSnapshotEngine();
const DEFAULT_WAIT_TIMEOUT_MS = 5_000;
const WAIT_POLL_INTERVAL_MS = 25;
const PIXEL_CAPTURE_TIMEOUT_MS = 5_000;
const PIXEL_CAPTURE_RETRY_INTERVAL_MS = 200;
const SCREENSHOT_NO_FRAME_MESSAGE = "The tab has not painted yet. Retry the screenshot.";
const ALLOWED_PAGE_URL_PROTOCOLS = new Set(["http:", "https:"]);
const MAX_EVALUATE_RESULT_JSON_LENGTH = 80_000;
const MAX_EVALUATE_RESULT_PREVIEW_LENGTH = 79_000;
const MAX_EVALUATE_ERROR_MESSAGE_LENGTH = 2_000;
const pixelCaptureQueue = new CdpSessionQueue();

function fail(
  requestId: string,
  code: BrowserAutomationErrorCode,
  message: string,
  retryable = false,
): FailurePayload {
  return { requestId, ok: false, error: { code, message, retryable } };
}

async function withDialogCapture(
  contents: TabContents,
  task: () => Promise<AutomationCommandPayload>,
): Promise<AutomationCommandPayload> {
  if (!contents.captureDialogs) {
    return task();
  }
  const { result, dialogs } = await contents.captureDialogs(task);
  return dialogs.length > 0 ? { ...result, dialogs } : result;
}

export class BrowserTabClosedError extends Error {
  public constructor() {
    super("Browser tab has been closed");
    this.name = "BrowserTabClosedError";
  }
}

class ScreenshotNoFrameError extends Error {
  public constructor() {
    super(SCREENSHOT_NO_FRAME_MESSAGE);
    this.name = "ScreenshotNoFrameError";
  }
}

function isScreenshotNoFrameError(error: unknown): error is ScreenshotNoFrameError {
  return error instanceof ScreenshotNoFrameError;
}

function screenshotNoFrameFailure(
  requestId: string,
  error: ScreenshotNoFrameError,
): FailurePayload {
  return fail(requestId, "screenshot_no_frame", error.message, true);
}

async function withPixelCaptureTimeout<T>(
  capture: Promise<T>,
  timeoutMs = PIXEL_CAPTURE_TIMEOUT_MS,
): Promise<T> {
  if (timeoutMs <= 0) {
    throw new ScreenshotNoFrameError();
  }
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new ScreenshotNoFrameError());
    }, timeoutMs);
  });

  try {
    return await Promise.race([capture, timeout]);
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  }
}

async function capturePixelFrameWithRetry<T>(
  contents: TabContents,
  capture: () => Promise<T>,
  deadline: number,
): Promise<T> {
  while (Date.now() < deadline) {
    try {
      contents.invalidate();
      return await withPixelCaptureTimeout(capture(), deadline - Date.now());
    } catch (error) {
      if (!isKnownNoFrameCaptureError(error)) {
        throw error;
      }
      await delay(Math.min(PIXEL_CAPTURE_RETRY_INTERVAL_MS, Math.max(0, deadline - Date.now())));
    }
  }
  throw new ScreenshotNoFrameError();
}

function isKnownNoFrameCaptureError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes("UnknownVizError") ||
    message.includes("No frame") ||
    message.includes("no painted frame")
  );
}

async function waitForPaint(contents: TabContents, deadline: number): Promise<void> {
  // A hidden page may have unpainted DOM updates. The first animation callback
  // precedes paint; the next frame ensures capture cannot reuse the old surface.
  await withPixelCaptureTimeout(
    contents.executeJavaScript(
      "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))",
    ),
    deadline - Date.now(),
  );
}

async function runPaintedPixelCapture<T>(
  contents: TabContents,
  capture: () => Promise<T>,
): Promise<T> {
  return pixelCaptureQueue.run(() =>
    contents.withFrameProduction(async () => {
      const deadline = Date.now() + PIXEL_CAPTURE_TIMEOUT_MS;
      await waitForPaint(contents, deadline);
      return capturePixelFrameWithRetry(contents, capture, deadline);
    }),
  );
}

async function capturePaintedViewport(contents: TabContents): Promise<TabImage> {
  return pixelCaptureQueue.run(() =>
    contents.withFrameProduction(async () => {
      const deadline = Date.now() + PIXEL_CAPTURE_TIMEOUT_MS;
      const controller = new AbortController();
      try {
        await waitForPaint(contents, deadline);
        contents.invalidate();
        return await withPixelCaptureTimeout(
          contents.captureFrame(controller.signal),
          deadline - Date.now(),
        );
      } finally {
        controller.abort();
      }
    }),
  );
}

function tabInfoFromContents(
  browserId: string,
  contents: TabContents,
  activeBrowserId: string | null,
  workspaceId: string | null,
) {
  return {
    browserId,
    ...(workspaceId ? { workspaceId } : {}),
    url: contents.getURL(),
    title: contents.getTitle(),
    isActive: activeBrowserId === browserId,
    isLoading: contents.isLoading(),
    canGoBack: contents.canGoBack(),
    canGoForward: contents.canGoForward(),
  };
}

export function executeAutomationCommand(
  request: BrowserAutomationExecuteRequest,
  registry: BrowserRegistry,
  options?: { snapshotEngine?: BrowserSnapshotEngine },
): AutomationCommandPayload | Promise<AutomationCommandPayload> {
  const { requestId, command } = request;
  const workspaceId = request.workspaceId;
  const snapshotEngine = options?.snapshotEngine ?? defaultSnapshotEngine;
  const handler = commandHandlers[command.command] as CommandHandler;

  return handler({ request, command, requestId, workspaceId, registry, snapshotEngine });
}

interface CommandHandlerContext {
  request: BrowserAutomationExecuteRequest;
  command: BrowserAutomationCommand;
  requestId: string;
  workspaceId: string | undefined;
  registry: BrowserRegistry;
  snapshotEngine: BrowserSnapshotEngine;
}

type CommandHandler<TCommand extends BrowserAutomationCommand = BrowserAutomationCommand> = (
  context: CommandHandlerContext & { command: TCommand },
) => AutomationCommandPayload | Promise<AutomationCommandPayload>;

type CommandHandlers = {
  [TName in BrowserAutomationCommand["command"]]: CommandHandler<
    Extract<BrowserAutomationCommand, { command: TName }>
  >;
};

const commandHandlers: CommandHandlers = {
  list_tabs: ({ requestId, workspaceId, registry }) =>
    executeListTabs(requestId, workspaceId, registry),
  new_tab: ({ requestId }) =>
    fail(requestId, "browser_unsupported", "browser_new_tab is handled by the app runtime."),
  snapshot: ({ command: { args }, requestId, workspaceId, registry, snapshotEngine }) =>
    executeSnapshot(requestId, workspaceId, args.browserId, registry, snapshotEngine),
  click: ({ command: { args }, requestId, workspaceId, registry, snapshotEngine }) =>
    executeClick(
      requestId,
      workspaceId,
      args.browserId,
      args.ref,
      {
        button: args.button,
        doubleClick: args.doubleClick,
        modifiers: args.modifiers,
      },
      registry,
      snapshotEngine,
    ),
  fill: ({ command: { args }, requestId, workspaceId, registry, snapshotEngine }) =>
    executeFill(
      requestId,
      workspaceId,
      args.browserId,
      args.ref,
      args.value,
      registry,
      snapshotEngine,
    ),
  wait: ({ command: { args }, requestId, workspaceId, registry }) =>
    executeWait(
      requestId,
      workspaceId,
      args.browserId,
      {
        text: args.text,
        url: args.url,
        timeoutMs: args.timeoutMs,
      },
      registry,
    ),
  type: ({ command: { args }, requestId, workspaceId, registry, snapshotEngine }) =>
    executeType(
      requestId,
      workspaceId,
      args.browserId,
      args.ref,
      args.text,
      registry,
      snapshotEngine,
    ),
  keypress: ({ command: { args }, requestId, workspaceId, registry, snapshotEngine }) =>
    executeKeypress(
      requestId,
      workspaceId,
      args.browserId,
      args.ref,
      args.key,
      registry,
      snapshotEngine,
    ),
  navigate: ({ command: { args }, requestId, workspaceId, registry, snapshotEngine }) =>
    executeNavigate(requestId, workspaceId, args.browserId, args.url, registry, snapshotEngine),
  back: ({ command: { args }, requestId, workspaceId, registry, snapshotEngine }) =>
    executeNavigationAction(
      requestId,
      workspaceId,
      args.browserId,
      "back",
      registry,
      snapshotEngine,
    ),
  forward: ({ command: { args }, requestId, workspaceId, registry, snapshotEngine }) =>
    executeNavigationAction(
      requestId,
      workspaceId,
      args.browserId,
      "forward",
      registry,
      snapshotEngine,
    ),
  reload: ({ command: { args }, requestId, workspaceId, registry, snapshotEngine }) =>
    executeNavigationAction(
      requestId,
      workspaceId,
      args.browserId,
      "reload",
      registry,
      snapshotEngine,
    ),
  screenshot: ({ command: { args }, requestId, workspaceId, registry }) =>
    executeScreenshot(requestId, workspaceId, args.browserId, args.fullPage, registry),
  upload: ({ request, command: { args }, requestId, workspaceId, registry, snapshotEngine }) =>
    executeUpload(
      requestId,
      request.cwd,
      workspaceId,
      args.browserId,
      { ref: args.ref, filePaths: args.filePaths },
      registry,
      snapshotEngine,
    ),
  select: ({ command: { args }, requestId, workspaceId, registry, snapshotEngine }) =>
    executeSelect(
      requestId,
      workspaceId,
      args.browserId,
      args.ref,
      args.value,
      registry,
      snapshotEngine,
    ),
  hover: ({ command: { args }, requestId, workspaceId, registry, snapshotEngine }) =>
    executeHover(requestId, workspaceId, args.browserId, args.ref, registry, snapshotEngine),
  drag: ({ command: { args }, requestId, workspaceId, registry, snapshotEngine }) =>
    executeDrag(
      requestId,
      workspaceId,
      args.browserId,
      args.sourceRef,
      args.targetRef,
      registry,
      snapshotEngine,
    ),
  logs: ({ command: { args }, requestId, workspaceId, registry }) =>
    executeLogs(requestId, workspaceId, args.browserId, args.maxEntries, registry),
  evaluate: ({ command: { args }, requestId, workspaceId, registry, snapshotEngine }) =>
    executeEvaluate(
      requestId,
      workspaceId,
      args.browserId,
      args.function,
      args.ref,
      registry,
      snapshotEngine,
    ),
  scroll: ({ command: { args }, requestId, workspaceId, registry, snapshotEngine }) =>
    executeScroll(
      requestId,
      workspaceId,
      args.browserId,
      args.ref,
      args.deltaX,
      args.deltaY,
      registry,
      snapshotEngine,
    ),
  resize: ({ requestId }) =>
    fail(requestId, "browser_unsupported", "browser_resize is handled by the app runtime."),
  close_tab: ({ requestId }) =>
    fail(requestId, "browser_unsupported", "browser_close_tab is handled by the app runtime."),
};

interface ResolvedTabTarget {
  browserId: string;
  contents: TabContents;
}

function executeListTabs(
  requestId: string,
  workspaceId: string | undefined,
  registry: BrowserRegistry,
): AutomationCommandPayload {
  const browserIds = workspaceId
    ? registry.listRegisteredBrowserIdsForWorkspace(workspaceId)
    : registry.listRegisteredBrowserIds();
  const activeBrowserId = workspaceId ? registry.getWorkspaceActiveBrowserId(workspaceId) : null;
  const tabs: Array<ReturnType<typeof tabInfoFromContents>> = [];

  for (const browserId of browserIds) {
    const contents = registry.getTabContents(browserId);
    if (contents && !contents.isDestroyed()) {
      tabs.push(
        tabInfoFromContents(
          browserId,
          contents,
          activeBrowserId,
          registry.getBrowserWorkspaceId(browserId),
        ),
      );
    }
  }

  return { requestId, ok: true, result: { command: "list_tabs", tabs } };
}

async function executeSnapshot(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  registry: BrowserRegistry,
  snapshotEngine: BrowserSnapshotEngine,
): Promise<AutomationCommandPayload> {
  return withTabTarget({ requestId, workspaceId, browserId, registry }, async (target) => {
    const snapshot = await snapshotEngine.snapshot({
      browserId: target.browserId,
      page: target.contents,
    });

    return {
      requestId,
      ok: true,
      result: {
        command: "snapshot",
        browserId: target.browserId,
        ...(registry.getBrowserWorkspaceId(target.browserId)
          ? { workspaceId: registry.getBrowserWorkspaceId(target.browserId) ?? undefined }
          : {}),
        url: target.contents.getURL(),
        title: target.contents.getTitle(),
        ...snapshot,
      },
    };
  });
}

async function executeClick(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  ref: string,
  options: ClickInputOptions,
  registry: BrowserRegistry,
  snapshotEngine: BrowserSnapshotEngine,
): Promise<AutomationCommandPayload> {
  return withTabTarget({ requestId, workspaceId, browserId, registry }, async (target) => {
    if (!target.contents.sendDebugCommand) {
      return fail(requestId, "browser_unsupported", "browser_click requires trusted browser input");
    }
    const elementExpression = snapshotEngine.runtimeElementExpression({
      browserId: target.browserId,
      ref,
    });
    if (typeof elementExpression !== "string") {
      return staleRefFailure(requestId, ref);
    }
    const actionable = await waitForActionableTarget({
      page: target.contents,
      elementExpression,
    });
    if (!actionable.ok) {
      return actionabilityFailure(requestId, ref, actionable);
    }
    await dispatchTrustedClick(cdpSender(target.contents), actionable.target.point, options);
    return {
      requestId,
      ok: true,
      result: {
        command: "click",
        browserId: target.browserId,
        ref,
        x: actionable.target.point.x,
        y: actionable.target.point.y,
      },
    };
  });
}

async function executeFill(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  ref: string,
  value: string,
  registry: BrowserRegistry,
  snapshotEngine: BrowserSnapshotEngine,
): Promise<AutomationCommandPayload> {
  return withTabTarget({ requestId, workspaceId, browserId, registry }, async (target) => {
    const result = await snapshotEngine.fill({
      browserId: target.browserId,
      page: target.contents,
      ref,
      value,
    });
    if (!result.ok) {
      return staleRefFailure(requestId, ref);
    }
    return { requestId, ok: true, result: { command: "fill", browserId: target.browserId, ref } };
  });
}

async function executeSelect(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  ref: string,
  value: string,
  registry: BrowserRegistry,
  snapshotEngine: BrowserSnapshotEngine,
): Promise<AutomationCommandPayload> {
  return withTabTarget({ requestId, workspaceId, browserId, registry }, async (target) => {
    const result = await snapshotEngine.select({
      browserId: target.browserId,
      page: target.contents,
      ref,
      value,
    });
    if (!result.ok) {
      return staleRefFailure(requestId, ref);
    }
    return {
      requestId,
      ok: true,
      result: { command: "select", browserId: target.browserId, ref, value },
    };
  });
}

async function executeHover(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  ref: string,
  registry: BrowserRegistry,
  snapshotEngine: BrowserSnapshotEngine,
): Promise<AutomationCommandPayload> {
  return withTabTarget({ requestId, workspaceId, browserId, registry }, async (target) => {
    if (!target.contents.sendDebugCommand) {
      return fail(requestId, "browser_unsupported", "browser_hover requires trusted browser input");
    }
    const elementExpression = snapshotEngine.runtimeElementExpression({
      browserId: target.browserId,
      ref,
    });
    if (typeof elementExpression !== "string") {
      return staleRefFailure(requestId, ref);
    }
    const actionable = await waitForActionableTarget({
      page: target.contents,
      elementExpression,
    });
    if (!actionable.ok) {
      return actionabilityFailure(requestId, ref, actionable);
    }
    await dispatchTrustedHover(cdpSender(target.contents), actionable.target.point);
    return {
      requestId,
      ok: true,
      result: {
        command: "hover",
        browserId: target.browserId,
        ref,
        x: actionable.target.point.x,
        y: actionable.target.point.y,
      },
    };
  });
}

async function executeDrag(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  sourceRef: string,
  targetRef: string,
  registry: BrowserRegistry,
  snapshotEngine: BrowserSnapshotEngine,
): Promise<AutomationCommandPayload> {
  return withTabTarget({ requestId, workspaceId, browserId, registry }, async (target) => {
    if (!target.contents.sendDebugCommand) {
      return fail(requestId, "browser_unsupported", "browser_drag requires trusted browser input");
    }
    const sourceExpression = snapshotEngine.runtimeElementExpression({
      browserId: target.browserId,
      ref: sourceRef,
    });
    const targetExpression = snapshotEngine.runtimeElementExpression({
      browserId: target.browserId,
      ref: targetRef,
    });
    if (typeof sourceExpression !== "string" || typeof targetExpression !== "string") {
      return staleRefFailure(requestId, `${sourceRef}/${targetRef}`);
    }
    const source = await waitForActionableTarget({
      page: target.contents,
      elementExpression: sourceExpression,
    });
    if (!source.ok) {
      return actionabilityFailure(requestId, sourceRef, source);
    }
    const dropTarget = await waitForActionableTarget({
      page: target.contents,
      elementExpression: targetExpression,
    });
    if (!dropTarget.ok) {
      return actionabilityFailure(requestId, targetRef, dropTarget);
    }
    await dispatchTrustedDrag(
      cdpSender(target.contents),
      source.target.point,
      dropTarget.target.point,
    );
    return {
      requestId,
      ok: true,
      result: {
        command: "drag",
        browserId: target.browserId,
        sourceRef,
        targetRef,
        sourceX: source.target.point.x,
        sourceY: source.target.point.y,
        targetX: dropTarget.target.point.x,
        targetY: dropTarget.target.point.y,
      },
    };
  });
}

async function executeLogs(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  maxEntries: number,
  registry: BrowserRegistry,
): Promise<AutomationCommandPayload> {
  return withTabTarget({ requestId, workspaceId, browserId, registry }, async (target) => {
    const consoleMessages = target.contents.getConsoleMessages?.() ?? [];
    const networkEntries = parseNetworkEntries(
      await target.contents.executeJavaScript(NETWORK_PERFORMANCE_SCRIPT),
    );
    return {
      requestId,
      ok: true,
      result: {
        command: "logs",
        browserId: target.browserId,
        console: consoleMessages.slice(-maxEntries),
        network: networkEntries.slice(-maxEntries),
      },
    };
  });
}

async function executeEvaluate(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  functionSource: string,
  ref: string | undefined,
  registry: BrowserRegistry,
  snapshotEngine: BrowserSnapshotEngine,
): Promise<AutomationCommandPayload> {
  return withTabTarget({ requestId, workspaceId, browserId, registry }, async (target) => {
    let elementExpression: string | undefined;
    if (ref) {
      const expression = snapshotEngine.runtimeElementExpression({
        browserId: target.browserId,
        ref,
      });
      if (typeof expression !== "string") {
        return staleRefFailure(requestId, ref);
      }
      elementExpression = expression;
    }

    let rawResult: unknown;
    try {
      rawResult = await target.contents.executeJavaScript(
        buildEvaluateScript(functionSource, elementExpression),
      );
    } catch (error) {
      return fail(requestId, "browser_unknown_error", evaluateErrorMessage(error));
    }

    const result = readEvaluateScriptResult(rawResult);
    if (result.status === "stale_ref") {
      return staleRefFailure(requestId, ref ?? "unknown");
    }
    if (result.status === "error") {
      return fail(requestId, "browser_unknown_error", capEvaluateErrorMessage(result.message));
    }

    const capped = capEvaluateResultJson(result.resultJson);
    return {
      requestId,
      ok: true,
      result: {
        command: "evaluate",
        browserId: target.browserId,
        resultJson: capped.resultJson,
        truncated: result.truncated || capped.truncated,
      },
    };
  });
}

async function executeScroll(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  ref: string | undefined,
  deltaX: number,
  deltaY: number,
  registry: BrowserRegistry,
  snapshotEngine: BrowserSnapshotEngine,
): Promise<AutomationCommandPayload> {
  return withTabTarget({ requestId, workspaceId, browserId, registry }, async (target) => {
    if (!target.contents.sendDebugCommand) {
      return fail(
        requestId,
        "browser_unsupported",
        "browser_scroll requires trusted browser input",
      );
    }

    let point: { x: number; y: number };
    if (ref) {
      const elementExpression = snapshotEngine.runtimeElementExpression({
        browserId: target.browserId,
        ref,
      });
      if (typeof elementExpression !== "string") {
        return staleRefFailure(requestId, ref);
      }
      const actionable = await waitForActionableTarget({
        page: target.contents,
        elementExpression,
      });
      if (!actionable.ok) {
        return actionabilityFailure(requestId, ref, actionable);
      }
      point = actionable.target.point;
    } else {
      point = await readViewportCenter(target.contents);
    }

    await dispatchTrustedScroll(cdpSender(target.contents), point, deltaX, deltaY);
    return {
      requestId,
      ok: true,
      result: {
        command: "scroll",
        browserId: target.browserId,
        ...(ref ? { ref } : {}),
        deltaX,
        deltaY,
        x: point.x,
        y: point.y,
      },
    };
  });
}

async function readViewportCenter(contents: TabContents): Promise<{ x: number; y: number }> {
  const value = await contents.executeJavaScript(
    "({ x: Math.max(0, (window.innerWidth || 1) / 2), y: Math.max(0, (window.innerHeight || 1) / 2) })",
  );
  if (!value || typeof value !== "object") {
    return { x: 0, y: 0 };
  }
  const record = value as Record<string, unknown>;
  return {
    x: readNumber(record.x) ?? 0,
    y: readNumber(record.y) ?? 0,
  };
}

function staleRefFailure(requestId: string, ref: string): FailurePayload {
  return fail(
    requestId,
    "browser_stale_ref",
    `Browser element reference ${ref} is stale. Take a new snapshot and try again.`,
  );
}

function actionabilityFailure(
  requestId: string,
  ref: string,
  result: Exclude<ActionabilityResult, { ok: true }>,
): FailurePayload {
  if (result.reason === "stale_ref") {
    return staleRefFailure(requestId, ref);
  }
  return fail(
    requestId,
    "browser_timeout",
    `Timed out waiting for browser element ${ref} to become actionable.`,
    true,
  );
}

function cdpSender(contents: TabContents): NonNullable<TabContents["sendDebugCommand"]> {
  return contents.sendDebugCommand?.bind(contents) as NonNullable<TabContents["sendDebugCommand"]>;
}

async function executeWait(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  condition: { text?: string; url?: string; timeoutMs?: number },
  registry: BrowserRegistry,
): Promise<AutomationCommandPayload> {
  return withTabTarget({ requestId, workspaceId, browserId, registry }, async (target) => {
    if (!condition.text && !condition.url) {
      return fail(requestId, "browser_unsupported", "browser_wait requires text or url");
    }

    const timeoutMs = condition.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
    const deadline = Date.now() + timeoutMs;
    do {
      if (condition.url && target.contents.getURL().includes(condition.url)) {
        return {
          requestId,
          ok: true,
          result: { command: "wait", browserId: target.browserId, matched: "url" },
        };
      }
      if (condition.text) {
        const pageText = await target.contents.executeJavaScript("document.body.innerText || ''");
        if (typeof pageText === "string" && pageText.includes(condition.text)) {
          return {
            requestId,
            ok: true,
            result: { command: "wait", browserId: target.browserId, matched: "text" },
          };
        }
      }
      await delay(WAIT_POLL_INTERVAL_MS);
    } while (Date.now() < deadline);

    return fail(
      requestId,
      "browser_timeout",
      condition.text
        ? `Timed out waiting for browser text: ${condition.text}`
        : `Timed out waiting for browser URL: ${condition.url}`,
      true,
    );
  });
}

async function executeType(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  ref: string | undefined,
  text: string,
  registry: BrowserRegistry,
  snapshotEngine: BrowserSnapshotEngine,
): Promise<AutomationCommandPayload> {
  return withTabTarget({ requestId, workspaceId, browserId, registry }, async (target) => {
    if (!target.contents.sendDebugCommand) {
      return fail(requestId, "browser_unsupported", "browser_type requires trusted browser input");
    }
    let actionable: ActionabilityResult | null = null;
    if (ref) {
      const elementExpression = snapshotEngine.runtimeElementExpression({
        browserId: target.browserId,
        ref,
      });
      if (typeof elementExpression !== "string") {
        return staleRefFailure(requestId, ref);
      }
      actionable = await waitForActionableTarget({
        page: target.contents,
        elementExpression,
        editable: true,
      });
      if (!actionable.ok) {
        return actionabilityFailure(requestId, ref, actionable);
      }
      await dispatchTrustedClick(cdpSender(target.contents), actionable.target.point);
    }
    await target.contents.insertText(text);
    return {
      requestId,
      ok: true,
      result: {
        command: "type",
        browserId: target.browserId,
        ...(ref ? { ref } : {}),
        ...(actionable?.ok ? { x: actionable.target.point.x, y: actionable.target.point.y } : {}),
      },
    };
  });
}

async function executeKeypress(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  ref: string | undefined,
  key: string,
  registry: BrowserRegistry,
  snapshotEngine: BrowserSnapshotEngine,
): Promise<AutomationCommandPayload> {
  return withTabTarget({ requestId, workspaceId, browserId, registry }, async (target) => {
    let actionable: ActionabilityResult | null = null;
    if (ref) {
      const elementExpression = snapshotEngine.runtimeElementExpression({
        browserId: target.browserId,
        ref,
      });
      if (typeof elementExpression !== "string") {
        return staleRefFailure(requestId, ref);
      }
      actionable = await waitForActionableTarget({
        page: target.contents,
        elementExpression,
      });
      if (!actionable.ok) {
        return actionabilityFailure(requestId, ref, actionable);
      }
      const focused = await focusKeypressTarget(target.contents, elementExpression);
      if (focused === "stale_ref") {
        return staleRefFailure(requestId, ref);
      }
      if (focused === "editable") {
        if (!target.contents.sendDebugCommand) {
          return fail(
            requestId,
            "browser_unsupported",
            "browser_keypress requires trusted browser input",
          );
        }
        await dispatchTrustedClick(cdpSender(target.contents), actionable.target.point);
      }
    }
    dispatchTrustedKey((event) => target.contents.sendInputEvent(event), key);
    return {
      requestId,
      ok: true,
      result: {
        command: "keypress",
        browserId: target.browserId,
        key,
        ...(ref ? { ref } : {}),
        ...(actionable?.ok ? { x: actionable.target.point.x, y: actionable.target.point.y } : {}),
      },
    };
  });
}

async function executeNavigate(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  url: string,
  registry: BrowserRegistry,
  snapshotEngine: BrowserSnapshotEngine,
): Promise<AutomationCommandPayload> {
  return withTabTarget({ requestId, workspaceId, browserId, registry }, async (target) => {
    if (!isAllowedPageUrl(url)) {
      return fail(
        requestId,
        "browser_denied",
        "Browser navigation only supports http and https URLs.",
      );
    }
    snapshotEngine.clearBrowser(browserId);
    await target.contents.loadURL(url);
    return {
      requestId,
      ok: true,
      result: { command: "navigate", browserId: target.browserId, url },
    };
  });
}

async function executeNavigationAction(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  action: "back" | "forward" | "reload",
  registry: BrowserRegistry,
  snapshotEngine: BrowserSnapshotEngine,
): Promise<AutomationCommandPayload> {
  return withTabTarget({ requestId, workspaceId, browserId, registry }, async (target) => {
    if (action === "back") {
      if (!target.contents.canGoBack()) {
        return fail(requestId, "browser_denied", "There is nothing to go back to.");
      }
      snapshotEngine.clearBrowser(browserId);
      target.contents.goBack();
      return { requestId, ok: true, result: { command: "back", browserId: target.browserId } };
    }
    if (action === "forward") {
      if (!target.contents.canGoForward()) {
        return fail(requestId, "browser_denied", "There is nothing to go forward to.");
      }
      snapshotEngine.clearBrowser(browserId);
      target.contents.goForward();
      return { requestId, ok: true, result: { command: "forward", browserId: target.browserId } };
    }
    snapshotEngine.clearBrowser(browserId);
    target.contents.reload();
    return { requestId, ok: true, result: { command: "reload", browserId: target.browserId } };
  });
}

async function executeScreenshot(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  fullPage: boolean,
  registry: BrowserRegistry,
): Promise<AutomationCommandPayload> {
  if (fullPage) {
    return executeFullPageScreenshot(requestId, workspaceId, browserId, registry);
  }

  return withTabTarget({ requestId, workspaceId, browserId, registry }, async (target) => {
    let image: TabImage;
    try {
      image = await capturePaintedViewport(target.contents);
    } catch (error) {
      if (error instanceof BrowserTabClosedError) {
        return fail(requestId, "browser_tab_closed", `Browser tab ${browserId} has been closed`);
      }
      if (isScreenshotNoFrameError(error)) {
        return screenshotNoFrameFailure(requestId, error);
      }
      throw error;
    }
    const size = image.getSize();
    return {
      requestId,
      ok: true,
      result: {
        command: "screenshot",
        browserId: target.browserId,
        mimeType: "image/png",
        dataBase64: Buffer.from(image.toPNG()).toString("base64"),
        width: size.width,
        height: size.height,
      },
    };
  });
}

interface CdpLayoutMetrics {
  cssLayoutViewport?: {
    clientWidth?: number;
    clientHeight?: number;
  };
  layoutViewport?: {
    clientWidth?: number;
    clientHeight?: number;
  };
  cssContentSize?: {
    width?: number;
    height?: number;
  };
  contentSize?: {
    width?: number;
    height?: number;
  };
}

interface CdpCaptureScreenshotResult {
  data?: string;
}

interface CdpRuntimeEvaluateResult {
  result?: {
    objectId?: string;
    subtype?: string;
  };
}

interface CdpDescribeNodeResult {
  node?: {
    backendNodeId?: number;
    nodeId?: number;
    nodeName?: string;
  };
}

async function getCdpLayoutMetrics(contents: TabContents): Promise<{
  viewportWidth: number;
  viewportHeight: number;
  contentWidth: number;
  contentHeight: number;
}> {
  if (!contents.sendDebugCommand) {
    return { viewportWidth: 0, viewportHeight: 0, contentWidth: 0, contentHeight: 0 };
  }
  const metrics = (await contents.sendDebugCommand("Page.getLayoutMetrics")) as CdpLayoutMetrics;
  const viewport = metrics.cssLayoutViewport ?? metrics.layoutViewport;
  const contentSize = metrics.cssContentSize ?? metrics.contentSize;
  return {
    viewportWidth: Math.ceil(viewport?.clientWidth ?? 0),
    viewportHeight: Math.ceil(viewport?.clientHeight ?? 0),
    contentWidth: Math.ceil(contentSize?.width ?? 0),
    contentHeight: Math.ceil(contentSize?.height ?? 0),
  };
}

async function executeFullPageScreenshot(
  requestId: string,
  workspaceId: string | undefined,
  browserId: string,
  registry: BrowserRegistry,
): Promise<AutomationCommandPayload> {
  return withTabTarget({ requestId, workspaceId, browserId, registry }, async (target) => {
    if (!target.contents.sendDebugCommand) {
      return fail(requestId, "browser_unsupported", "browser_screenshot fullPage requires CDP");
    }
    const sendDebugCommand = target.contents.sendDebugCommand.bind(target.contents);
    let screenshot: CdpCaptureScreenshotResult;
    let width = 0;
    let height = 0;
    try {
      screenshot = await runPaintedPixelCapture(target.contents, async () => {
        const metrics = await getCdpLayoutMetrics(target.contents);
        width = metrics.contentWidth;
        height = metrics.contentHeight;
        return (await sendDebugCommand("Page.captureScreenshot", {
          format: "png",
          captureBeyondViewport: true,
          clip: { x: 0, y: 0, width, height, scale: 1 },
        })) as CdpCaptureScreenshotResult;
      });
    } catch (error) {
      if (isScreenshotNoFrameError(error)) {
        return screenshotNoFrameFailure(requestId, error);
      }
      throw error;
    }
    if (!screenshot.data) {
      return fail(requestId, "browser_unsupported", "browser_screenshot fullPage returned no data");
    }
    return {
      requestId,
      ok: true,
      result: {
        command: "screenshot",
        browserId: target.browserId,
        mimeType: "image/png",
        dataBase64: screenshot.data,
        width,
        height,
      },
    };
  });
}

function isAllowedPageUrl(value: string): boolean {
  try {
    return ALLOWED_PAGE_URL_PROTOCOLS.has(new URL(value).protocol);
  } catch {
    return false;
  }
}

async function executeUpload(
  requestId: string,
  cwd: string | undefined,
  workspaceId: string | undefined,
  browserId: string,
  input: { ref: string; filePaths: string[] },
  registry: BrowserRegistry,
  snapshotEngine: BrowserSnapshotEngine,
): Promise<AutomationCommandPayload> {
  return withTabTarget({ requestId, workspaceId, browserId, registry }, async (target) => {
    if (!target.contents.sendDebugCommand) {
      return fail(requestId, "browser_unsupported", "browser_upload requires CDP");
    }
    const expression = snapshotEngine.runtimeElementExpression({
      browserId: target.browserId,
      ref: input.ref,
    });
    if (typeof expression !== "string") {
      return staleRefFailure(requestId, input.ref);
    }
    const evaluated = (await target.contents.sendDebugCommand("Runtime.evaluate", {
      expression,
      objectGroup: "paseo-browser-automation",
      returnByValue: false,
    })) as CdpRuntimeEvaluateResult;
    const objectId = evaluated.result?.objectId;
    if (!objectId || evaluated.result?.subtype === "null") {
      return staleRefFailure(requestId, input.ref);
    }
    const described = (await target.contents.sendDebugCommand("DOM.describeNode", {
      objectId,
    })) as CdpDescribeNodeResult;
    const backendNodeId = described.node?.backendNodeId;
    if (typeof backendNodeId !== "number" || backendNodeId <= 0) {
      return staleRefFailure(requestId, input.ref);
    }
    const workspaceRoot = resolveUploadWorkspaceRoot(cwd);
    if (!workspaceRoot) {
      return fail(requestId, "browser_unsupported", "browser_upload requires request cwd");
    }
    const resolved = await resolveWorkspaceFilePaths(input.filePaths, workspaceRoot);
    if ("error" in resolved) {
      return fail(requestId, "browser_unsupported", resolved.error);
    }
    const filePaths = resolved.files;

    await target.contents.sendDebugCommand("DOM.setFileInputFiles", {
      backendNodeId,
      files: filePaths,
    });
    return {
      requestId,
      ok: true,
      result: {
        command: "upload",
        browserId: target.browserId,
        ref: input.ref,
        filePaths,
      },
    };
  });
}

function resolveUploadWorkspaceRoot(cwd: string | undefined): string | null {
  return cwd ? resolvePath(cwd) : null;
}

type WorkspaceFileResolution = { files: string[] } | { error: string };

/**
 * Resolve upload paths to real regular files inside the workspace. A path is checked as written
 * before the file system is read, and again after links are resolved.
 */
async function resolveWorkspaceFilePaths(
  filePaths: string[],
  workspaceRoot: string,
): Promise<WorkspaceFileResolution> {
  const outside = filePaths.find((file) =>
    isOutsideRoot(workspaceRoot, resolvePath(workspaceRoot, file)),
  );
  if (outside !== undefined) {
    return { error: outsideWorkspaceMessage(outside) };
  }
  let root: string;
  try {
    root = await realpath(workspaceRoot);
  } catch (error) {
    return { error: `browser_upload cannot open the agent workspace: ${describeFsError(error)}` };
  }
  const files: string[] = [];
  for (const file of filePaths) {
    let path: string;
    try {
      path = await realpath(resolvePath(workspaceRoot, file));
    } catch (error) {
      return { error: missingOrUnreadableMessage(file, error) };
    }
    if (isOutsideRoot(root, path)) {
      return { error: outsideWorkspaceMessage(file) };
    }
    try {
      if (!(await stat(path)).isFile()) {
        return { error: `browser_upload only accepts regular files: ${file}` };
      }
    } catch (error) {
      return { error: missingOrUnreadableMessage(file, error) };
    }
    files.push(path);
  }
  return { files };
}

function isOutsideRoot(root: string, path: string): boolean {
  const fromRoot = relative(root, path);
  return fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot);
}

function outsideWorkspaceMessage(file: string): string {
  return `browser_upload only accepts files inside the agent workspace: ${file}`;
}

function missingOrUnreadableMessage(file: string, error: unknown): string {
  const reason = describeFsError(error);
  return reason === "ENOENT" || reason === "ENOTDIR"
    ? `browser_upload file not found: ${file}`
    : `browser_upload cannot read ${file}: ${reason}`;
}

function describeFsError(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code ?? (error instanceof Error ? error.message : String(error));
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseNetworkEntries(value: unknown): BrowserAutomationNetworkLogEntry[] {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  if (!Array.isArray(parsed)) {
    return [];
  }
  return parsed.flatMap((entry): BrowserAutomationNetworkLogEntry[] => {
    if (!entry || typeof entry !== "object") {
      return [];
    }
    const record = entry as Record<string, unknown>;
    const url = readString(record.url);
    const startTime = readNumber(record.startTime);
    const duration = readNumber(record.duration);
    if (!url || startTime === null || duration === null) {
      return [];
    }
    return [
      {
        url,
        ...(readString(record.method) ? { method: readString(record.method) ?? undefined } : {}),
        ...(readNumber(record.status) !== null
          ? { status: readNumber(record.status) ?? undefined }
          : {}),
        ...(readString(record.type) ? { type: readString(record.type) ?? undefined } : {}),
        startTime,
        duration,
        ...(readNumber(record.transferSize) !== null
          ? { transferSize: readNumber(record.transferSize) ?? undefined }
          : {}),
      },
    ];
  });
}

type EvaluateScriptResult =
  | { status: "ok"; resultJson: string; truncated: boolean }
  | { status: "stale_ref" }
  | { status: "error"; message: string };

function readEvaluateScriptResult(value: unknown): EvaluateScriptResult {
  if (!value || typeof value !== "object") {
    return { status: "error", message: "Browser evaluate returned an invalid result." };
  }
  const record = value as Record<string, unknown>;
  if (record.ok === true && typeof record.resultJson === "string") {
    return { status: "ok", resultJson: record.resultJson, truncated: record.truncated === true };
  }
  if (record.staleRef === true) {
    return { status: "stale_ref" };
  }
  if (typeof record.error === "string") {
    return { status: "error", message: record.error };
  }
  return { status: "error", message: "Browser evaluate returned an invalid result." };
}

function capEvaluateResultJson(resultJson: string): { resultJson: string; truncated: boolean } {
  if (resultJson.length <= MAX_EVALUATE_RESULT_JSON_LENGTH) {
    return { resultJson, truncated: false };
  }
  return {
    resultJson: JSON.stringify(resultJson.slice(0, MAX_EVALUATE_RESULT_PREVIEW_LENGTH)),
    truncated: true,
  };
}

function evaluateErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return capEvaluateErrorMessage(message);
}

function capEvaluateErrorMessage(message: string): string {
  return message.length <= MAX_EVALUATE_ERROR_MESSAGE_LENGTH
    ? message
    : message.slice(0, MAX_EVALUATE_ERROR_MESSAGE_LENGTH);
}

function buildEvaluateScript(
  functionSource: string,
  elementExpression: string | undefined,
): string {
  return String.raw`(async () => {
    const __PASEO_BROWSER_EVALUATE__ = true;
    try {
      const userFunction = (0, eval)(${JSON.stringify(`(${functionSource})`)});
      if (typeof userFunction !== 'function') {
        throw new Error('browser_evaluate input must evaluate to a function.');
      }
      const args = [];
      ${
        elementExpression
          ? `const element = ${elementExpression};
      if (!element) return { staleRef: true };
      args.push(element);`
          : ""
      }
	      const value = await userFunction(...args);
	      const resultJson = JSON.stringify(value) ?? 'null';
	      if (resultJson.length <= ${MAX_EVALUATE_RESULT_JSON_LENGTH}) {
	        return { ok: true, resultJson, truncated: false };
	      }
	      return {
	        ok: true,
	        resultJson: JSON.stringify(resultJson.slice(0, ${MAX_EVALUATE_RESULT_PREVIEW_LENGTH})),
	        truncated: true
	      };
	    } catch (error) {
	      return { error: error instanceof Error ? error.message : String(error) };
	    }
	  })()`;
}

async function focusKeypressTarget(
  contents: TabContents,
  elementExpression: string,
): Promise<"editable" | "focused" | "stale_ref"> {
  const result = await contents.executeJavaScript(String.raw`(() => {
    const element = ${elementExpression};
    if (!element) return { staleRef: true };
    const tagName = element.tagName ? element.tagName.toLowerCase() : '';
    const inputType = tagName === 'input' ? String(element.getAttribute('type') || 'text').toLowerCase() : '';
    const editableInput = tagName === 'textarea' ||
      (tagName === 'input' && !['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'].includes(inputType));
    const editable = editableInput || element.isContentEditable === true;
    if (!editable && typeof element.focus === 'function') {
      element.focus({ preventScroll: true });
    }
    return { editable };
  })()`);
  if (!result || typeof result !== "object") {
    return "stale_ref";
  }
  const record = result as Record<string, unknown>;
  if (record.staleRef === true) {
    return "stale_ref";
  }
  return record.editable === true ? "editable" : "focused";
}

function readString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function readNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

const NETWORK_PERFORMANCE_SCRIPT = String.raw`(() => {
  const entries = performance.getEntriesByType('resource')
    .concat(performance.getEntriesByType('navigation'))
    .slice(-200)
    .map((entry) => ({
      url: entry.name,
      method: entry.initiatorType === 'navigation' ? 'GET' : undefined,
      type: entry.initiatorType,
      startTime: entry.startTime,
      duration: entry.duration,
      transferSize: typeof entry.transferSize === 'number' ? entry.transferSize : undefined,
    }));
  return JSON.stringify(entries);
})()`;

async function withTabTarget(
  input: Parameters<typeof resolveTabTarget>[0],
  task: (target: ResolvedTabTarget) => Promise<AutomationCommandPayload>,
): Promise<AutomationCommandPayload> {
  const target = resolveTabTarget(input);
  if ("ok" in target) {
    return target;
  }
  return withDialogCapture(target.contents, () => task(target));
}

function resolveTabTarget(input: {
  requestId: string;
  workspaceId: string | undefined;
  browserId: string;
  registry: BrowserRegistry;
}): ResolvedTabTarget | FailurePayload {
  const { requestId, workspaceId, browserId, registry } = input;
  if (workspaceId && registry.getBrowserWorkspaceId(browserId) !== workspaceId) {
    return fail(requestId, "browser_tab_not_found", `No browser tab found for ID: ${browserId}`);
  }

  const contents = registry.getTabContents(browserId);
  if (!contents) {
    return fail(requestId, "browser_tab_not_found", `No browser tab found for ID: ${browserId}`);
  }

  if (contents.isDestroyed()) {
    return fail(requestId, "browser_tab_closed", `Browser tab ${browserId} has been closed`);
  }

  return { browserId, contents };
}
