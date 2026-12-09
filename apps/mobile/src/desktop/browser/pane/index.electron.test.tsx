/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { AttachmentMetadata } from "@/attachments/types";
import {
  buildWorkspaceAttachmentScopeKey,
  resetWorkspaceAttachmentsStore,
  useWorkspaceAttachmentsStore,
} from "@/attachments/workspace-attachments-store";
import {
  createFixedBrowserViewport,
  RESPONSIVE_BROWSER_VIEWPORT,
  useBrowserStore,
  type BrowserRecord,
} from "@/desktop/browser/store";
import type { DesktopBrowserBridge, DesktopHostBridge } from "@/desktop/host";
import { RetainedPanelActiveContext } from "@/hooks/use-retained-panel-active";
import {
  clearResidentBrowserWebviewsForTests,
  releaseResidentBrowserWebview,
} from "../resident-webviews";
import type {
  BrowserElementSelection,
  ElementSelectorMode,
  ElementSelectorOutcome,
  ElementSelectorStartResult,
} from "./element-selector.electron";

const mocks = vi.hoisted(() => ({
  toastShow: vi.fn(),
  toastError: vi.fn(),
  resolveBrowserProfileHost: vi.fn(),
  openExternalUrl: vi.fn(),
  persistAttachmentFromDataUrl: vi.fn(),
  setStringAsync: vi.fn(),
  selector: {
    startResult: "started" as "started" | "loading" | "unavailable",
    start: vi.fn(),
    cancel: vi.fn(),
    stopForWebview: vi.fn(),
  },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: unknown) => `${key}${values ? JSON.stringify(values) : ""}`,
  }),
}));
// The shared lucide stub does not export these two icons yet.
vi.mock("lucide-react-native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lucide-react-native")>()),
  Maximize: () => null,
  Tablet: () => null,
}));
vi.mock("@/contexts/toast-context", () => {
  const toast = { show: mocks.toastShow, error: mocks.toastError };
  return { useToast: () => toast };
});
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipContent: () => null,
}));
vi.mock("@/components/ui/dropdown-menu", async () => {
  const { createContext, useContext, useLayoutEffect, useMemo, useRef } = await import("react");
  const { createPortal } = await import("react-dom");
  interface MenuState {
    open: boolean;
    setOpen: (open: boolean) => void;
    triggerRef: { current: HTMLButtonElement | null };
  }
  const MenuContext = createContext<MenuState | null>(null);
  const useMenu = () => {
    const menu = useContext(MenuContext);
    if (!menu) throw new Error("Expected a DropdownMenu");
    return menu;
  };
  // As in the real menu, the surface is portaled out of the toolbar, and closing hands focus back
  // to the trigger while the surface is removed.
  function MenuSurface({ children }: { children: ReactNode }) {
    const { triggerRef } = useMenu();
    useLayoutEffect(() => () => triggerRef.current?.focus(), [triggerRef]);
    return createPortal(<div>{children}</div>, document.body);
  }
  return {
    // A menu without `open` stays expanded, so the device menu's items can be clicked directly.
    DropdownMenu: ({
      children,
      open = true,
      onOpenChange,
    }: {
      children: ReactNode;
      open?: boolean;
      onOpenChange?: (open: boolean) => void;
    }) => {
      const triggerRef = useRef<HTMLButtonElement | null>(null);
      const menu = useMemo(
        () => ({ open, setOpen: (next: boolean) => onOpenChange?.(next), triggerRef }),
        [onOpenChange, open],
      );
      return (
        <MenuContext.Provider value={menu}>
          <div>{children}</div>
        </MenuContext.Provider>
      );
    },
    DropdownMenuContent: ({ children }: { children: ReactNode }) =>
      useMenu().open ? <MenuSurface>{children}</MenuSurface> : null,
    // Clicking the trigger of an open menu stands in for the backdrop that covers it.
    DropdownMenuTrigger: ({
      children,
      accessibilityLabel,
    }: {
      children: ReactNode;
      accessibilityLabel: string;
    }) => {
      const { open, setOpen, triggerRef } = useMenu();
      return (
        <button ref={triggerRef} aria-label={accessibilityLabel} onClick={() => setOpen(!open)}>
          {children}
        </button>
      );
    },
    DropdownMenuLabel: ({ children }: { children: ReactNode }) => <div>{children}</div>,
    // Like the real item: the menu closes first, then the item's action runs.
    DropdownMenuItem: ({
      children,
      onSelect,
      selected,
    }: {
      children: ReactNode;
      onSelect: () => void;
      selected?: boolean;
    }) => {
      const { setOpen } = useMenu();
      return (
        <button
          role="menuitem"
          aria-checked={Boolean(selected)}
          onClick={() => {
            setOpen(false);
            onSelect();
          }}
        >
          {children}
        </button>
      );
    },
  };
});
vi.mock("../remote-profile", () => ({
  resolveBrowserProfileHost: mocks.resolveBrowserProfileHost,
}));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: mocks.openExternalUrl }));
vi.mock("@/attachments/service", () => ({
  persistAttachmentFromDataUrl: mocks.persistAttachmentFromDataUrl,
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: mocks.setStringAsync }));
vi.mock("./element-selector.electron", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./element-selector.electron")>()),
  createElementSelectorController: () => ({
    start: mocks.selector.start,
    cancel: mocks.selector.cancel,
    stopForWebview: mocks.selector.stopForWebview,
  }),
}));

import { BrowserPane } from "./index.electron";
import { useBrowserPreferences } from "../preferences";

const BROWSER_ID = "browser-1";
const SERVER_ID = "server-1";
const WORKSPACE_ID = "workspace-1";
const CWD = "/repo";
const PAGE_URL = "https://example.test/page";
const SCOPE_KEY = buildWorkspaceAttachmentScopeKey({
  serverId: SERVER_ID,
  workspaceId: WORKSPACE_ID,
  cwd: CWD,
});

interface FakeWebview extends HTMLElement {
  canGoBack: ReturnType<typeof vi.fn<() => boolean>>;
  canGoForward: ReturnType<typeof vi.fn<() => boolean>>;
  goBack: ReturnType<typeof vi.fn<() => void>>;
  goForward: ReturnType<typeof vi.fn<() => void>>;
  reload: ReturnType<typeof vi.fn<() => void>>;
  stop: ReturnType<typeof vi.fn<() => void>>;
  loadURL?: ReturnType<typeof vi.fn<(url: string) => Promise<void>>>;
  getURL: ReturnType<typeof vi.fn<() => string>>;
  executeJavaScript: ReturnType<typeof vi.fn<(code: string) => Promise<unknown>>>;
}

type BridgeMock<Key extends keyof DesktopBrowserBridge> = Mock<
  Extract<NonNullable<DesktopBrowserBridge[Key]>, (...args: never[]) => unknown>
>;

interface BrowserBridgeFake {
  profilePartition: string;
  registerAttachedBrowser: BridgeMock<"registerAttachedBrowser">;
  focus: BridgeMock<"focus">;
  openDevTools?: BridgeMock<"openDevTools">;
  captureElement?: BridgeMock<"captureElement">;
  copyElement?: BridgeMock<"copyElement">;
}

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  readonly observed: Element[] = [];
  disconnected = false;
  constructor(private readonly callback: () => void) {
    FakeResizeObserver.instances.push(this);
  }
  observe(element: Element): void {
    this.observed.push(element);
  }
  unobserve(): void {}
  disconnect(): void {
    this.disconnected = true;
  }
  trigger(): void {
    this.callback();
  }
}

let bridge: BrowserBridgeFake;
let desktopEventHandlers: Map<string, (payload: unknown) => void>;
let desktopEventDisposers: Array<ReturnType<typeof vi.fn>>;
let asyncDesktopEvents = false;

function installDesktopHost(): void {
  bridge = {
    profilePartition: "persist:ait-browser",
    registerAttachedBrowser: vi.fn(async () => undefined),
    focus: vi.fn(async () => true),
    openDevTools: vi.fn(async () => "opened"),
    captureElement: vi.fn(async () => "data:image/png;base64,AAAA"),
    copyElement: vi.fn(async () => true),
  };
  desktopEventHandlers = new Map();
  desktopEventDisposers = [];
  const host: DesktopHostBridge = {
    platform: "darwin",
    browser: bridge,
    events: {
      on: (event, handler) => {
        desktopEventHandlers.set(event, handler);
        const dispose = vi.fn(() => {
          if (desktopEventHandlers.get(event) === handler) desktopEventHandlers.delete(event);
        });
        desktopEventDisposers.push(dispose);
        return asyncDesktopEvents ? Promise.resolve(dispose) : dispose;
      },
    },
  };
  window.paseoDesktop = host;
}

function createFakeWebview(url = PAGE_URL): FakeWebview {
  const element = document.createElement("webview");
  return Object.assign(element, {
    canGoBack: vi.fn(() => false),
    canGoForward: vi.fn(() => false),
    goBack: vi.fn(),
    goForward: vi.fn(),
    reload: vi.fn(),
    stop: vi.fn(),
    loadURL: vi.fn(async () => undefined),
    getURL: vi.fn(() => url),
    executeJavaScript: vi.fn(async () => null),
  }) as FakeWebview;
}

function browserRecord(patch: Partial<BrowserRecord> = {}): BrowserRecord {
  return {
    browserId: BROWSER_ID,
    url: PAGE_URL,
    title: "",
    isLoading: false,
    canGoBack: false,
    canGoForward: false,
    faviconUrl: null,
    lastError: null,
    viewport: RESPONSIVE_BROWSER_VIEWPORT,
    createdAt: 1,
    ...patch,
  };
}

function seedBrowser(patch: Partial<BrowserRecord> = {}): void {
  useBrowserStore.setState({ browsersById: { [BROWSER_ID]: browserRecord(patch) } });
}

function currentBrowser(): BrowserRecord {
  const record = useBrowserStore.getState().browsersById[BROWSER_ID];
  if (!record) throw new Error("Expected the browser record to exist");
  return record;
}

/** Parks a scripted webview so the pane adopts it instead of creating its own. */
function seedResidentWebview(url = PAGE_URL): FakeWebview {
  const webview = createFakeWebview(url);
  releaseResidentBrowserWebview(BROWSER_ID, webview);
  return webview;
}

interface RenderPaneOptions {
  cwd?: string | null;
  isInteractive?: boolean;
  isPresented?: boolean;
  onFocusPane?: () => void;
}

async function renderPane(options: RenderPaneOptions = {}) {
  const props = {
    browserId: BROWSER_ID,
    serverId: SERVER_ID,
    workspaceId: WORKSPACE_ID,
    cwd: options.cwd === undefined ? CWD : options.cwd,
    isInteractive: options.isInteractive ?? true,
    onFocusPane: options.onFocusPane,
  };
  const view = render(
    <RetainedPanelActiveContext.Provider value={options.isPresented ?? true}>
      <BrowserPane {...props} />
    </RetainedPanelActiveContext.Provider>,
  );
  await act(async () => {});
  return {
    ...view,
    setPresented: (isPresented: boolean) =>
      view.rerender(
        <RetainedPanelActiveContext.Provider value={isPresented}>
          <BrowserPane {...props} />
        </RetainedPanelActiveContext.Provider>,
      ),
  };
}

function emitWebviewEvent(webview: HTMLElement, type: string, detail: object = {}): void {
  act(() => {
    webview.dispatchEvent(Object.assign(new Event(type), detail));
  });
}

function urlInput(): HTMLInputElement {
  return screen.getByLabelText("workspace.browser.controls.browserUrl") as HTMLInputElement;
}

async function submitUrl(value: string): Promise<void> {
  const input = urlInput();
  fireEvent.change(input, { target: { value } });
  fireEvent.keyDown(input, { key: "Enter" });
  await act(async () => {});
}

function press(label: string): void {
  fireEvent.click(screen.getByLabelText(label));
}

function selection(patch: Partial<BrowserElementSelection> = {}): BrowserElementSelection {
  return {
    url: PAGE_URL,
    selector: "#submit",
    tag: "button",
    text: "  Submit   order  ",
    outerHTML: '<button id="submit">Submit order</button>',
    computedStyles: { display: "flex", color: "rgb(0, 0, 0)", margin: "4px" },
    boundingRect: { x: 10, y: 20, width: 80, height: 30 },
    reactSource: {
      fileName: "src/checkout.tsx",
      lineNumber: 12,
      columnNumber: 4,
      componentName: "SubmitButton",
    },
    parentChain: ["form", "main", "body", "html"],
    children: [],
    ...patch,
  };
}

function finishSelector(outcome: ElementSelectorOutcome): void {
  const call = mocks.selector.start.mock.calls.at(-1) as
    | [{ onFinish: (outcome: ElementSelectorOutcome) => void }]
    | undefined;
  if (!call) throw new Error("Expected the element selector to have been started");
  act(() => call[0].onFinish(outcome));
}

function lastSelectorMode(): ElementSelectorMode | undefined {
  const call = mocks.selector.start.mock.calls.at(-1) as
    | [{ mode: ElementSelectorMode }]
    | undefined;
  return call?.[0].mode;
}

function stubRect(element: Element, rect: Partial<DOMRect>): void {
  const full = { x: 0, y: 0, left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, ...rect };
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue({
    ...full,
    toJSON: () => full,
  } as DOMRect);
}

function workspaceBrowserElements() {
  return (useWorkspaceAttachmentsStore.getState().attachmentsByScope[SCOPE_KEY] ?? []).flatMap(
    (attachment) => (attachment.kind === "browser_element" ? [attachment.attachment] : []),
  );
}

beforeEach(() => {
  asyncDesktopEvents = false;
  FakeResizeObserver.instances = [];
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  installDesktopHost();
  seedBrowser();
  resetWorkspaceAttachmentsStore();
  mocks.selector.startResult = "started";
  mocks.selector.start
    .mockReset()
    .mockImplementation((): ElementSelectorStartResult => mocks.selector.startResult);
  mocks.selector.cancel.mockReset();
  mocks.selector.stopForWebview.mockReset();
  mocks.toastShow.mockReset();
  mocks.toastError.mockReset();
  mocks.resolveBrowserProfileHost.mockReset().mockResolvedValue(undefined);
  mocks.openExternalUrl.mockReset().mockResolvedValue(undefined);
  mocks.persistAttachmentFromDataUrl.mockReset().mockResolvedValue({
    id: "screenshot-1",
    mimeType: "image/png",
    storageType: "desktop-file",
    storageKey: "/attachments/screenshot-1.png",
    createdAt: 1,
  } as AttachmentMetadata);
  mocks.setStringAsync.mockReset().mockResolvedValue(true);
});

afterEach(() => {
  cleanup();
  clearResidentBrowserWebviewsForTests();
  document.getElementById("overlay-root")?.remove();
  delete window.paseoDesktop;
  useBrowserStore.setState({ browsersById: {} });
  resetWorkspaceAttachmentsStore();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("BrowserPane outside the desktop app", () => {
  it("explains that the browser is unavailable and mounts no webview", async () => {
    delete window.paseoDesktop;

    await renderPane();

    expect(screen.getByText("workspace.browser.unavailable.title")).toBeTruthy();
    expect(screen.getByText("workspace.browser.unavailable.subtitle")).toBeTruthy();
    expect(screen.queryByLabelText("workspace.browser.controls.browserUrl")).toBeNull();
    expect(document.querySelector("webview")).toBeNull();
    expect(mocks.resolveBrowserProfileHost).not.toHaveBeenCalled();
  });
});

describe("BrowserPane webview lifecycle", () => {
  it("creates a webview for the stored URL in the workspace host profile", async () => {
    const profileHost = {
      profilePartition: "persist:ait-browser-remote",
      registerAttachedBrowser: vi.fn(async () => undefined),
    };
    mocks.resolveBrowserProfileHost.mockResolvedValue(profileHost);

    await renderPane();

    expect(mocks.resolveBrowserProfileHost).toHaveBeenCalledWith(SERVER_ID);
    const webview = document.querySelector("webview") as HTMLElement & { src?: string };
    expect(webview.getAttribute("data-paseo-browser-id")).toBe(BROWSER_ID);
    expect(webview.getAttribute("partition")).toBe("persist:ait-browser-remote");
    expect(webview.src).toBe(PAGE_URL);
    expect(urlInput().value).toBe(PAGE_URL);

    Object.assign(webview, { getWebContentsId: () => 42 });
    emitWebviewEvent(webview, "did-attach");
    expect(profileHost.registerAttachedBrowser).toHaveBeenCalledWith({
      browserId: BROWSER_ID,
      workspaceId: WORKSPACE_ID,
      webContentsId: 42,
    });
  });

  it("falls back to the default desktop profile when the host has no dedicated one", async () => {
    await renderPane();

    expect(document.querySelector("webview")?.getAttribute("partition")).toBe(
      "persist:ait-browser",
    );
  });

  it("refuses to load a stored URL with an unsupported protocol", async () => {
    seedBrowser({ url: "file:///etc/passwd" });

    await renderPane();

    const webview = document.querySelector("webview") as HTMLElement & { src?: string };
    expect(webview.src).toBe("about:blank");
    expect(currentBrowser().lastError).toBe(
      'workspace.browser.errors.unsupportedProtocol{"protocol":"file:"}',
    );
    expect(
      screen.getByText('workspace.browser.errors.unsupportedProtocol{"protocol":"file:"}'),
    ).toBeTruthy();
  });

  it("reports a stored URL that cannot be parsed", async () => {
    seedBrowser({ url: "https://exa mple.test" });

    await renderPane();

    expect(currentBrowser().lastError).toBe("workspace.browser.errors.invalidUrl");
  });

  it("shows why the workspace host profile could not be prepared", async () => {
    mocks.resolveBrowserProfileHost.mockRejectedValue(
      new Error("Workspace Host is not available for browser routing"),
    );

    await renderPane();

    expect(document.querySelector("webview")).toBeNull();
    expect(currentBrowser()).toMatchObject({
      isLoading: false,
      lastError: "Workspace Host is not available for browser routing",
    });
  });

  it("uses the generic load failure when profile preparation rejects without an Error", async () => {
    mocks.resolveBrowserProfileHost.mockRejectedValue("boom");

    await renderPane();

    expect(currentBrowser().lastError).toBe("workspace.browser.errors.failedToLoad");
  });

  it("ignores a profile that resolves after the pane unmounted", async () => {
    let resolveProfile!: (value: undefined) => void;
    mocks.resolveBrowserProfileHost.mockReturnValue(
      new Promise<undefined>((resolve) => {
        resolveProfile = resolve;
      }),
    );
    const view = await renderPane();

    view.unmount();
    await act(async () => resolveProfile(undefined));

    expect(document.querySelector("webview")).toBeNull();
  });

  it("adopts the resident webview and presents it over the pane", async () => {
    const webview = seedResidentWebview();

    await renderPane();

    const clip = screen.getByTestId(`browser-webview-clip-${BROWSER_ID}`);
    const anchor = clip.firstElementChild as HTMLElement;
    stubRect(anchor, { left: 20, top: 60, width: 800, height: 600 });
    stubRect(clip, { left: 20, top: 60, width: 800, height: 600 });
    const observer = FakeResizeObserver.instances.find((instance) =>
      instance.observed.includes(anchor),
    );
    expect(observer?.observed).toEqual([anchor, clip]);
    act(() => observer?.trigger());

    expect(document.querySelectorAll("webview")).toHaveLength(1);
    expect(webview.hasAttribute("partition")).toBe(false);
    const surface = webview.parentElement as HTMLElement;
    expect(surface.getAttribute("aria-hidden")).toBe("false");
    expect(surface.style.left).toBe("20px");
    expect(surface.style.top).toBe("60px");
    expect(surface.style.width).toBe("800px");
    expect(surface.style.height).toBe("600px");
    expect(webview.style.width).toBe("800px");
    expect(webview.style.height).toBe("600px");
  });

  it("keeps the webview parked while its panel is retained in the background", async () => {
    const webview = seedResidentWebview();
    seedBrowser({ viewport: createFixedBrowserViewport(390, 844) });

    const view = await renderPane({ isPresented: false });

    const surface = webview.parentElement as HTMLElement;
    expect(surface.getAttribute("aria-hidden")).toBe("true");
    expect(surface.style.width).toBe("1px");
    expect(webview.style.width).toBe("390px");
    expect(webview.style.height).toBe("844px");

    const clip = screen.getByTestId(`browser-webview-clip-${BROWSER_ID}`);
    stubRect(clip, { left: 0, top: 0, width: 1000, height: 900 });
    stubRect(clip.firstElementChild as HTMLElement, {
      left: 100,
      top: 20,
      width: 390,
      height: 844,
    });
    FakeResizeObserver.instances.forEach((instance) => act(() => instance.trigger()));
    expect(surface.getAttribute("aria-hidden")).toBe("true");

    view.setPresented(true);
    expect(surface.getAttribute("aria-hidden")).toBe("false");
    expect(surface.style.left).toBe("100px");
    expect(surface.style.width).toBe("390px");

    view.setPresented(false);
    expect(surface.getAttribute("aria-hidden")).toBe("true");
    expect(surface.style.width).toBe("1px");
  });

  it("parks the webview on unmount while the browser tab still exists", async () => {
    const webview = seedResidentWebview();
    const view = await renderPane();

    view.unmount();

    expect(webview.isConnected).toBe(true);
    expect(webview.parentElement?.getAttribute("aria-hidden")).toBe("true");
    expect(mocks.selector.stopForWebview).toHaveBeenCalledWith(webview);
    expect(FakeResizeObserver.instances.every((instance) => instance.disconnected)).toBe(true);

    emitWebviewEvent(webview, "page-title-updated", { title: "After unmount" });
    expect(currentBrowser().title).toBe("");
  });

  it("destroys the webview on unmount once the browser tab was closed", async () => {
    const webview = seedResidentWebview();
    const view = await renderPane();

    act(() => useBrowserStore.getState().removeBrowser(BROWSER_ID));
    view.unmount();

    expect(webview.isConnected).toBe(false);
    expect(document.querySelector("[data-paseo-browser-surface]")).toBeNull();
  });
});

describe("BrowserPane page events", () => {
  it("tracks loading, navigation history and the committed URL", async () => {
    const webview = seedResidentWebview();
    seedBrowser({ lastError: "previous failure", faviconUrl: "https://example.test/icon.png" });
    await renderPane();

    emitWebviewEvent(webview, "did-start-loading");
    expect(currentBrowser()).toMatchObject({ isLoading: true, lastError: null, url: PAGE_URL });
    expect(mocks.selector.stopForWebview).toHaveBeenCalledWith(webview);
    expect(screen.getByLabelText("workspace.browser.controls.stopLoading")).toBeTruthy();

    webview.canGoBack.mockReturnValue(true);
    webview.canGoForward.mockReturnValue(true);
    webview.getURL.mockReturnValue("https://example.test/next");
    emitWebviewEvent(webview, "did-stop-loading");

    expect(currentBrowser()).toMatchObject({
      isLoading: false,
      canGoBack: true,
      canGoForward: true,
      url: "https://example.test/next",
    });
    expect(urlInput().value).toBe("https://example.test/next");
    expect(screen.getByLabelText("workspace.browser.controls.refresh")).toBeTruthy();
  });

  it("shows the pending URL as soon as the page starts navigating", async () => {
    const webview = seedResidentWebview();
    seedBrowser({ faviconUrl: "https://example.test/icon.png" });
    await renderPane();

    emitWebviewEvent(webview, "will-navigate", { url: "https://other.test/landing" });

    expect(currentBrowser()).toMatchObject({
      url: "https://other.test/landing",
      faviconUrl: null,
    });
    expect(urlInput().value).toBe("https://other.test/landing");

    // The guest still reports the old URL until the navigation commits.
    emitWebviewEvent(webview, "did-stop-loading");
    expect(currentBrowser().url).toBe("https://other.test/landing");

    emitWebviewEvent(webview, "will-navigate", {});
    expect(currentBrowser().url).toBe("https://other.test/landing");
  });

  it("commits navigations and keeps the favicon for same-URL in-page navigations", async () => {
    const webview = seedResidentWebview();
    seedBrowser({ faviconUrl: "https://example.test/icon.png", lastError: "old" });
    await renderPane();

    emitWebviewEvent(webview, "did-navigate-in-page", { url: PAGE_URL });
    expect(currentBrowser()).toMatchObject({
      url: PAGE_URL,
      faviconUrl: "https://example.test/icon.png",
      lastError: null,
    });

    webview.getURL.mockReturnValue("https://example.test/from-guest");
    emitWebviewEvent(webview, "did-navigate");
    expect(currentBrowser()).toMatchObject({
      url: "https://example.test/from-guest",
      faviconUrl: null,
    });
    expect(urlInput().value).toBe("https://example.test/from-guest");
  });

  it("mirrors the page title and favicon", async () => {
    const webview = seedResidentWebview();
    await renderPane();

    emitWebviewEvent(webview, "page-title-updated", { title: "Checkout" });
    emitWebviewEvent(webview, "page-favicon-updated", {
      favicons: ["https://example.test/a.ico", "https://example.test/b.ico"],
    });
    expect(currentBrowser()).toMatchObject({
      title: "Checkout",
      faviconUrl: "https://example.test/a.ico",
    });

    emitWebviewEvent(webview, "page-title-updated", {});
    emitWebviewEvent(webview, "page-favicon-updated", {});
    expect(currentBrowser()).toMatchObject({ title: "", faviconUrl: null });
  });

  it("reports main-frame load failures and ignores aborted or subframe ones", async () => {
    const webview = seedResidentWebview();
    seedBrowser({ isLoading: true });
    await renderPane();

    emitWebviewEvent(webview, "did-fail-load", { errorCode: -3, errorDescription: "ERR_ABORTED" });
    emitWebviewEvent(webview, "did-fail-load", {
      isMainFrame: false,
      errorCode: -105,
      errorDescription: "ERR_NAME_NOT_RESOLVED",
    });
    expect(currentBrowser()).toMatchObject({ isLoading: true, lastError: null });

    emitWebviewEvent(webview, "did-fail-load", {
      isMainFrame: true,
      errorCode: -105,
      errorDescription: " ERR_NAME_NOT_RESOLVED ",
      validatedURL: " https://missing.test/ ",
    });
    expect(currentBrowser()).toMatchObject({
      isLoading: false,
      lastError: "ERR_NAME_NOT_RESOLVED: https://missing.test/",
    });
    expect(screen.getByText("ERR_NAME_NOT_RESOLVED: https://missing.test/")).toBeTruthy();

    emitWebviewEvent(webview, "did-fail-load", { errorCode: -2 });
    expect(currentBrowser().lastError).toBe("workspace.browser.errors.failedToLoad");
  });

  it("focuses the pane and the guest when the webview is clicked or focused", async () => {
    const webview = seedResidentWebview();
    const focusGuest = vi.spyOn(webview, "focus");
    const onFocusPane = vi.fn();
    await renderPane({ onFocusPane });

    emitWebviewEvent(webview, "mousedown");

    expect(onFocusPane).toHaveBeenCalledTimes(1);
    expect(focusGuest).toHaveBeenCalledTimes(1);
    expect(bridge.focus).toHaveBeenCalledWith(BROWSER_ID);

    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    bridge.focus.mockRejectedValue(new Error("no such browser"));
    emitWebviewEvent(webview, "focus");
    await act(async () => {});
    expect(onFocusPane).toHaveBeenCalledTimes(2);
    expect(logged).toHaveBeenCalledWith("[browser-webview] focus failed", expect.any(Error));
  });
});

describe("BrowserPane toolbar", () => {
  it("loads the URL typed into the address bar", async () => {
    const webview = seedResidentWebview();
    seedBrowser({ faviconUrl: "https://example.test/icon.png", lastError: "old" });
    await renderPane();

    await submitUrl("docs.example.test/guide");

    expect(webview.loadURL).toHaveBeenCalledWith("https://docs.example.test/guide");
    expect(currentBrowser()).toMatchObject({
      url: "https://docs.example.test/guide",
      isLoading: true,
      faviconUrl: null,
      lastError: null,
    });
    expect(urlInput().value).toBe("https://docs.example.test/guide");
  });

  it("shows why a typed URL failed to load, except for cancelled loads", async () => {
    const webview = seedResidentWebview();
    await renderPane();

    webview.loadURL?.mockRejectedValueOnce(new Error("ERR_ABORTED (-3) loading page"));
    await submitUrl("https://one.test");
    expect(currentBrowser()).toMatchObject({ isLoading: true, lastError: null });

    webview.loadURL?.mockRejectedValueOnce("ERR_BLOCKED_BY_CLIENT");
    await submitUrl("https://two.test");
    expect(currentBrowser().lastError).toBeNull();

    webview.loadURL?.mockRejectedValueOnce(new Error(" ERR_CONNECTION_REFUSED "));
    await submitUrl("https://three.test");
    expect(currentBrowser()).toMatchObject({
      isLoading: false,
      lastError: "ERR_CONNECTION_REFUSED",
    });

    webview.loadURL?.mockRejectedValueOnce(" offline ");
    await submitUrl("https://four.test");
    expect(currentBrowser().lastError).toBe("offline");

    webview.loadURL?.mockRejectedValueOnce(undefined);
    await submitUrl("https://five.test");
    expect(currentBrowser().lastError).toBe("workspace.browser.errors.failedToLoad");
  });

  it("refuses to navigate to a protocol the in-app browser does not support", async () => {
    const webview = seedResidentWebview();
    await renderPane();

    await submitUrl("javascript:alert(1)");

    expect(webview.loadURL).not.toHaveBeenCalled();
    expect(currentBrowser()).toMatchObject({
      url: "javascript:alert(1)",
      isLoading: false,
      lastError: 'workspace.browser.errors.unsupportedProtocol{"protocol":"javascript:"}',
    });
  });

  it("opens Google sign-in in the system browser instead of the embedded one", async () => {
    const webview = seedResidentWebview();
    await renderPane();

    await submitUrl("https://accounts.google.com/signin");

    expect(mocks.openExternalUrl).toHaveBeenCalledWith("https://accounts.google.com/signin");
    expect(mocks.toastShow).toHaveBeenCalledWith("serviceUrl.externalBrowser", { variant: "info" });
    expect(webview.loadURL).not.toHaveBeenCalled();
    expect(currentBrowser().url).toBe(PAGE_URL);

    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocks.openExternalUrl.mockRejectedValueOnce(new Error("no browser"));
    await submitUrl("https://accounts.google.com/o/oauth2");
    expect(mocks.toastError).toHaveBeenCalledWith("workspace.browser.errors.failedToLoad");
    expect(warned).toHaveBeenCalled();
  });

  it("navigates through the src attribute when the guest is not ready for loadURL", async () => {
    const webview = seedResidentWebview();
    delete webview.loadURL;
    await renderPane();

    await submitUrl("https://later.test/");

    expect(webview.getAttribute("src")).toBe("https://later.test/");
  });

  it("goes back and forward only when the page history allows it", async () => {
    const webview = seedResidentWebview();
    await renderPane();

    const back = screen.getByLabelText("workspace.browser.controls.back");
    const forward = screen.getByLabelText("workspace.browser.controls.forward");
    expect(back.getAttribute("aria-disabled")).toBe("true");
    expect(forward.getAttribute("aria-disabled")).toBe("true");

    webview.canGoBack.mockReturnValue(true);
    webview.canGoForward.mockReturnValue(true);
    emitWebviewEvent(webview, "did-stop-loading");
    expect(back.getAttribute("aria-disabled")).not.toBe("true");

    press("workspace.browser.controls.back");
    expect(webview.goBack).toHaveBeenCalledTimes(1);
    press("workspace.browser.controls.forward");
    expect(webview.goForward).toHaveBeenCalledTimes(1);
  });

  it("reloads an idle page and stops a loading one", async () => {
    const webview = seedResidentWebview();
    await renderPane();

    press("workspace.browser.controls.refresh");
    expect(webview.reload).toHaveBeenCalledTimes(1);

    emitWebviewEvent(webview, "did-start-loading");
    press("workspace.browser.controls.stopLoading");
    expect(webview.stop).toHaveBeenCalledTimes(1);
    expect(webview.reload).toHaveBeenCalledTimes(1);
    expect(currentBrowser().isLoading).toBe(false);
  });

  it("switches between responsive and fixed device viewports", async () => {
    const webview = seedResidentWebview();
    await renderPane();

    const responsive = screen.getByRole("menuitem", {
      name: "workspace.browser.devices.responsive",
    });
    expect(responsive.getAttribute("aria-checked")).toBe("true");

    const clip = screen.getByTestId(`browser-webview-clip-${BROWSER_ID}`);
    stubRect(clip, { left: 0, top: 40, width: 1200, height: 900 });
    fireEvent.click(screen.getByRole("menuitem", { name: "iPhone 14 · 390×844" }));

    expect(currentBrowser().viewport).toEqual({ mode: "fixed", width: 390, height: 844 });
    const anchor = clip.firstElementChild as HTMLElement;
    expect(anchor.style.width).toBe("390px");
    expect(anchor.style.height).toBe("844px");
    expect(webview.style.width).toBe("390px");
    expect(webview.style.height).toBe("844px");
    expect(
      screen.getByRole("menuitem", { name: "iPhone 14 · 390×844" }).getAttribute("aria-checked"),
    ).toBe("true");

    fireEvent.click(screen.getByRole("menuitem", { name: "workspace.browser.devices.responsive" }));
    expect(currentBrowser().viewport).toEqual(RESPONSIVE_BROWSER_VIEWPORT);
    expect(anchor.style.width).toBe("100%");
  });

  it("selects no preset for a custom fixed viewport", async () => {
    seedResidentWebview();
    seedBrowser({ viewport: createFixedBrowserViewport(500, 500) });

    await renderPane();

    expect(
      screen
        .getAllByRole("menuitem")
        .filter((item) => item.getAttribute("aria-checked") === "true"),
    ).toEqual([]);
  });

  it("opens the guest dev tools through the desktop bridge", async () => {
    seedResidentWebview();
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await renderPane();

    press("workspace.browser.controls.openDevTools");
    await act(async () => {});
    expect(bridge.openDevTools).toHaveBeenCalledWith(BROWSER_ID);
    expect(info).toHaveBeenCalledWith("[browser-pane] openDevTools result", {
      browserId: BROWSER_ID,
      result: "opened",
    });

    bridge.openDevTools?.mockRejectedValueOnce(new Error("detached"));
    press("workspace.browser.controls.openDevTools");
    await act(async () => {});
    expect(warned).toHaveBeenCalledWith(
      "[browser-pane] openDevTools failed",
      expect.objectContaining({ browserId: BROWSER_ID }),
    );

    delete bridge.openDevTools;
    press("workspace.browser.controls.openDevTools");
    expect(warned).toHaveBeenCalledWith("[browser-pane] openDevTools bridge missing", {
      browserId: BROWSER_ID,
    });
  });
});

describe("BrowserPane search and cursor", () => {
  const ENGINE_LABEL = "workspace.browser.controls.searchEngine";
  const engineChip = () => screen.queryByLabelText(ENGINE_LABEL);
  const menuItem = (name: string) => screen.getByRole("menuitem", { name });

  function expectCaretAtDraftEnd(input: HTMLInputElement): void {
    expect(document.activeElement).toBe(input);
    // A select-all left pending by the focus would run here.
    act(() => {
      vi.runOnlyPendingTimers(); // virtual time
    });
    expect([input.selectionStart, input.selectionEnd]).toEqual([
      input.value.length,
      input.value.length,
    ]);
  }

  afterEach(() => useBrowserPreferences.setState({ engine: "Bing", showCursor: true }));

  it("shows the engine chip only while the address bar has focus or its menu is open", async () => {
    seedResidentWebview();
    await renderPane();
    expect(engineChip()).toBeNull();

    act(() => urlInput().focus());
    const chip = screen.getByLabelText(ENGINE_LABEL);
    expect(chip.textContent).toBe("Bing");
    // Pressing the chip blurs the input before the chip takes focus, and React can render
    // between the two events.
    fireEvent.focusOut(urlInput(), { relatedTarget: chip });
    expect(engineChip()).toBe(chip);
    act(() => chip.focus());
    expect(engineChip()).toBe(chip);

    fireEvent.click(chip);
    act(() => menuItem("Bing").focus());
    // The window losing focus leaves the open menu's chip in place.
    act(() => menuItem("Bing").blur());
    expect(engineChip()).toBe(chip);
    fireEvent.click(chip);
    expect(document.activeElement).toBe(urlInput());

    act(() => urlInput().blur());
    expect(engineChip()).toBeNull();
  });

  it("changes the engine without touching the draft and searches only on Enter", async () => {
    const guest = seedResidentWebview();
    await renderPane();
    const input = urlInput();
    act(() => input.focus());
    act(() => {
      vi.runOnlyPendingTimers(); // virtual time
    });
    fireEvent.change(input, { target: { value: "Rust 生命周期" } });

    const chip = screen.getByLabelText(ENGINE_LABEL);
    act(() => chip.focus());
    fireEvent.click(chip);
    expect(screen.getByText(ENGINE_LABEL)).toBeTruthy();
    expect(menuItem("Bing").getAttribute("aria-checked")).toBe("true");
    expect(menuItem("workspace.browser.controls.baidu")).toBeTruthy();
    act(() => menuItem("Google").focus());
    fireEvent.click(menuItem("Google"));

    expect(useBrowserPreferences.getState().engine).toBe("Google");
    expect(screen.queryByRole("menuitem", { name: "Google" })).toBeNull();
    expect(chip.textContent).toBe("Google");
    expect(input.value).toBe("Rust 生命周期");
    expectCaretAtDraftEnd(input);
    expect(guest.loadURL).not.toHaveBeenCalled();

    // Dismissing the menu returns to the draft the same way, without saving anything.
    fireEvent.click(chip);
    act(() => menuItem("Bing").focus());
    fireEvent.click(chip);
    expect(screen.queryByRole("menuitem", { name: "Bing" })).toBeNull();
    expect(useBrowserPreferences.getState().engine).toBe("Google");
    expect(input.value).toBe("Rust 生命周期");
    expectCaretAtDraftEnd(input);
    expect(guest.loadURL).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Enter" });
    expect(guest.loadURL).toHaveBeenCalledWith(
      "https://www.google.com/search?q=Rust+%E7%94%9F%E5%91%BD%E5%91%A8%E6%9C%9F",
    );
    expect(engineChip()).toBeNull();
  });

  it("does not submit the address while an IME is composing", async () => {
    const guest = seedResidentWebview();
    await renderPane();
    const input = urlInput();
    act(() => input.focus());

    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: "生命周期" } });
    // Chrome marks the Enter that confirms a candidate as composing.
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    fireEvent.compositionEnd(input);
    // Safari ends the composition first and reports that Enter as keyCode 229.
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    act(() => {
      vi.runOnlyPendingTimers(); // virtual time
    });
    expect(guest.loadURL).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);

    fireEvent.keyDown(input, { key: "Enter" });
    expect(guest.loadURL).toHaveBeenCalledWith(
      "https://www.bing.com/search?q=%E7%94%9F%E5%91%BD%E5%91%A8%E6%9C%9F",
    );
  });

  it("puts the pointer's tip on the reported point and rings only presses", async () => {
    const guest = seedResidentWebview();
    await renderPane();
    const surface = guest.parentElement as HTMLElement;
    stubRect(guest, { left: 40, top: 60 });
    stubRect(surface, { left: 10, top: 20 });
    const report = (pressed: boolean) =>
      act(() =>
        desktopEventHandlers.get("browser-agent-cursor")?.({
          browserId: BROWSER_ID,
          x: 100,
          y: 80,
          pressed,
        }),
      );
    const cursor = () => surface.querySelector<SVGSVGElement>("svg[data-agent-cursor]");

    report(false);
    const drawn = cursor();
    if (!drawn) throw new Error("Expected the agent cursor to be drawn");
    const [originX, originY, width] = (drawn.getAttribute("viewBox") ?? "").split(" ").map(Number);
    expect(drawn.getAttribute("width")).toBe(String(width));
    expect(parseFloat(drawn.style.left) - originX).toBe(130);
    expect(parseFloat(drawn.style.top) - originY).toBe(120);
    expect(drawn.style.pointerEvents).toBe("none");
    expect(drawn.textContent).toBe("");
    expect(drawn.querySelector("circle")).toBeNull();

    report(true);
    expect(cursor()?.querySelector("circle")).not.toBeNull();
  });

  it("draws only on the target surface and clears on navigation, hiding or opt-out", async () => {
    const guest = seedResidentWebview();
    const view = await renderPane();
    const point = { x: 100, y: 80, pressed: true };
    const report = (browserId = BROWSER_ID) =>
      act(() => desktopEventHandlers.get("browser-agent-cursor")?.({ ...point, browserId }));
    const cursor = () => guest.parentElement?.querySelector("[data-agent-cursor]");
    report("other-tab");
    expect(cursor()).toBeNull();
    report();
    expect(cursor()).not.toBeNull();
    emitWebviewEvent(guest, "did-start-navigation");
    expect(cursor()).toBeNull();
    report();
    view.setPresented(false);
    expect(cursor()).toBeNull();
    report();
    expect(cursor()).toBeNull();
    view.setPresented(true);
    report();
    expect(cursor()).not.toBeNull();
    await act(async () => useBrowserPreferences.getState().setShowCursor(false));
    expect(cursor()).toBeNull();
  });
});

describe("BrowserPane shortcuts", () => {
  function pressShortcut(init: KeyboardEventInit): KeyboardEvent {
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    act(() => {
      window.dispatchEvent(event);
    });
    return event;
  }

  it("focuses and selects the address bar on Cmd+L and reloads on Ctrl+R", async () => {
    const webview = seedResidentWebview();
    await renderPane();
    const input = urlInput();
    const select = vi.spyOn(input, "select");

    const focusEvent = pressShortcut({ key: "l", metaKey: true });
    expect(focusEvent.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(input);
    act(() => {
      vi.runOnlyPendingTimers(); // virtual time
    });
    expect(select).toHaveBeenCalled();

    const reloadEvent = pressShortcut({ key: "®", code: "KeyR", ctrlKey: true });
    expect(reloadEvent.defaultPrevented).toBe(true);
    expect(webview.reload).toHaveBeenCalledTimes(1);
  });

  it("leaves modified or unrelated key presses to the rest of the app", async () => {
    const webview = seedResidentWebview();
    await renderPane();

    expect(pressShortcut({ key: "l", metaKey: true, shiftKey: true }).defaultPrevented).toBe(false);
    expect(pressShortcut({ key: "r", metaKey: true, altKey: true }).defaultPrevented).toBe(false);
    expect(pressShortcut({ key: "r" }).defaultPrevented).toBe(false);
    expect(pressShortcut({ key: "k", metaKey: true }).defaultPrevented).toBe(false);
    expect(webview.reload).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(urlInput());
  });

  it("does not claim keyboard shortcuts while another pane is interactive", async () => {
    const webview = seedResidentWebview();
    await renderPane({ isInteractive: false });

    expect(pressShortcut({ key: "r", metaKey: true }).defaultPrevented).toBe(false);
    expect(webview.reload).not.toHaveBeenCalled();
  });

  it("focuses the address bar for a main-process shortcut aimed at this browser", async () => {
    seedResidentWebview();
    await renderPane({ isInteractive: false });
    const emit = (payload: unknown) =>
      act(() => desktopEventHandlers.get("browser-shortcut")?.(payload));

    emit(null);
    emit({ action: "reload" });
    emit({ action: "focus-url", browserId: "another-browser" });
    emit({ action: "focus-url" });
    expect(document.activeElement).not.toBe(urlInput());

    emit({ action: "focus-url", browserId: BROWSER_ID });
    expect(document.activeElement).toBe(urlInput());
  });

  it("routes an untargeted main-process shortcut to the interactive pane", async () => {
    seedResidentWebview();
    const view = await renderPane({ isInteractive: true });

    act(() => desktopEventHandlers.get("browser-shortcut")?.({ action: "focus-url" }));
    expect(document.activeElement).toBe(urlInput());

    view.unmount();
    expect(desktopEventDisposers.every((dispose) => dispose.mock.calls.length === 1)).toBe(true);
  });

  it("releases a shortcut subscription that the bridge hands back asynchronously", async () => {
    asyncDesktopEvents = true;
    seedResidentWebview();
    const view = await renderPane();

    view.unmount();
    await act(async () => {});

    expect(desktopEventDisposers.length).toBeGreaterThan(0);
    expect(desktopEventDisposers.every((dispose) => dispose.mock.calls.length === 1)).toBe(true);
  });
});

describe("BrowserPane element annotation", () => {
  it("attaches the picked element with the reviewer's note and its screenshot", async () => {
    const webview = seedResidentWebview();
    await renderPane();
    stubRect(screen.getByTestId(`browser-webview-clip-${BROWSER_ID}`), {
      left: 10,
      top: 50,
      width: 640,
      height: 480,
    });

    press("workspace.browser.controls.annotateElement");
    expect(mocks.selector.start).toHaveBeenCalledWith(
      expect.objectContaining({ webview, mode: "annotate" }),
    );
    expect(screen.getByLabelText("workspace.browser.controls.cancelSelector")).toBeTruthy();

    finishSelector({ type: "selected", mode: "annotate", selection: selection() });
    await act(async () => {});

    expect(screen.getByLabelText("workspace.browser.controls.annotateElement")).toBeTruthy();
    expect(bridge.captureElement).toHaveBeenCalledWith(BROWSER_ID, {
      x: 10,
      y: 20,
      width: 80,
      height: 30,
    });
    expect(mocks.persistAttachmentFromDataUrl).toHaveBeenCalledWith({
      dataUrl: "data:image/png;base64,AAAA",
      mimeType: "image/png",
      fileName: "element-button.png",
    });
    expect(screen.getByText("workspace.browser.annotate.title")).toBeTruthy();
    expect(screen.getByText("button · Submit order")).toBeTruthy();
    const overlay = document.getElementById("overlay-root")?.firstElementChild as HTMLElement;
    expect(overlay.style.left).toBe("10px");
    expect(overlay.style.top).toBe("50px");
    expect(overlay.style.width).toBe("640px");

    fireEvent.change(screen.getByLabelText("workspace.browser.annotate.placeholder"), {
      target: { value: "  Make this primary  " },
    });
    fireEvent.click(screen.getByText("workspace.browser.annotate.submit"));

    expect(screen.queryByText("workspace.browser.annotate.title")).toBeNull();
    const [attachment] = workspaceBrowserElements();
    expect(attachment).toMatchObject({
      url: PAGE_URL,
      selector: "#submit",
      tag: "button",
      comment: "Make this primary",
      screenshot: { id: "screenshot-1" },
    });
    expect(attachment?.formatted).toBe(
      [
        `<browser-element url="${PAGE_URL}">`,
        "  source: SubmitButton @ src/checkout.tsx:12:4",
        "  selector: #submit",
        '  text: "Submit   order"',
        "  size: 80x30",
        "  styles: display: flex; color: rgb(0, 0, 0)",
        "  parents: form > main > body",
        "  feedback: Make this primary",
        '  html: <button id="submit">Submit order</button>',
        "</browser-element>",
      ].join("\n"),
    );
  });

  it("numbers annotated elements on the current page inside the guest", async () => {
    const webview = seedResidentWebview();
    await renderPane();
    const scripts = () => webview.executeJavaScript.mock.calls.map(([code]) => code);

    act(() =>
      useWorkspaceAttachmentsStore.getState().setWorkspaceAttachments({
        scopeKey: SCOPE_KEY,
        attachments: [
          {
            kind: "browser_element",
            attachment: {
              ...selection({ url: "https://other.test/", selector: "#elsewhere" }),
              formatted: "",
            },
          },
          {
            kind: "browser_element",
            attachment: { ...selection({ selector: "#here" }), formatted: "" },
          },
        ],
      }),
    );

    const markerScript = scripts().find((code) => code.includes("__paseoAnnotationMarkers.update"));
    expect(markerScript).toContain('var markers = [{"index":2,"selector":"#here"}];');
    expect(markerScript).not.toContain("#elsewhere");

    webview.executeJavaScript.mockClear();
    emitWebviewEvent(webview, "dom-ready");
    expect(scripts().some((code) => code.includes('"selector":"#here"'))).toBe(true);

    webview.executeJavaScript.mockClear();
    act(() =>
      useWorkspaceAttachmentsStore
        .getState()
        .setWorkspaceAttachments({ scopeKey: SCOPE_KEY, attachments: [] }),
    );
    expect(scripts()).toEqual([
      "if(window.__paseoAnnotationMarkers) window.__paseoAnnotationMarkers.destroy();",
    ]);
  });

  it("submits with Cmd+Enter and attaches without a screenshot when capture is unavailable", async () => {
    seedResidentWebview();
    delete bridge.captureElement;
    await renderPane();

    press("workspace.browser.controls.annotateElement");
    finishSelector({
      type: "selected",
      mode: "annotate",
      selection: selection({ text: "", reactSource: null, parentChain: [], computedStyles: {} }),
    });
    await act(async () => {});
    expect(screen.getByText("button")).toBeTruthy();

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    });
    expect(workspaceBrowserElements()).toEqual([]);
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true }));
    });

    const [attachment] = workspaceBrowserElements();
    expect(attachment).not.toHaveProperty("comment");
    expect(attachment).not.toHaveProperty("screenshot");
    expect(attachment?.formatted).toBe(
      [
        `<browser-element url="${PAGE_URL}">`,
        "  selector: #submit",
        "  size: 80x30",
        '  html: <button id="submit">Submit order</button>',
        "</browser-element>",
      ].join("\n"),
    );
    expect(mocks.persistAttachmentFromDataUrl).not.toHaveBeenCalled();
  });

  it("discards the pending annotation on Escape or the close button", async () => {
    seedResidentWebview();
    await renderPane();

    press("workspace.browser.controls.annotateElement");
    finishSelector({ type: "selected", mode: "annotate", selection: selection() });
    await act(async () => {});
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(screen.queryByText("workspace.browser.annotate.title")).toBeNull();

    press("workspace.browser.controls.annotateElement");
    finishSelector({ type: "selected", mode: "annotate", selection: selection() });
    await act(async () => {});
    fireEvent.click(screen.getByLabelText("workspace.browser.annotate.cancel"));
    expect(screen.queryByText("workspace.browser.annotate.title")).toBeNull();
    expect(workspaceBrowserElements()).toEqual([]);
  });

  it("skips the screenshot for collapsed elements and survives a failed capture", async () => {
    seedResidentWebview();
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await renderPane();

    press("workspace.browser.controls.annotateElement");
    finishSelector({
      type: "selected",
      mode: "annotate",
      selection: selection({ boundingRect: { x: 0, y: 0, width: 0, height: 12 } }),
    });
    await act(async () => {});
    expect(bridge.captureElement).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("workspace.browser.annotate.cancel"));

    bridge.captureElement?.mockResolvedValueOnce(null);
    press("workspace.browser.controls.annotateElement");
    finishSelector({ type: "selected", mode: "annotate", selection: selection() });
    await act(async () => {});
    expect(mocks.persistAttachmentFromDataUrl).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("workspace.browser.annotate.cancel"));

    bridge.captureElement?.mockRejectedValueOnce(new Error("capture failed"));
    press("workspace.browser.controls.annotateElement");
    finishSelector({ type: "selected", mode: "annotate", selection: selection() });
    await act(async () => {});
    fireEvent.click(screen.getByText("workspace.browser.annotate.submit"));

    expect(warned).toHaveBeenCalledWith("[browser-pane] captureElement failed", expect.any(Error));
    expect(workspaceBrowserElements()).toHaveLength(1);
    expect(workspaceBrowserElements()[0]).not.toHaveProperty("screenshot");
  });

  it("cancels an active selection when its toolbar button is pressed again", async () => {
    seedResidentWebview();
    await renderPane();

    press("workspace.browser.controls.screenshotElement");
    expect(lastSelectorMode()).toBe("screenshot");
    const active = screen.getByLabelText("workspace.browser.controls.cancelSelector");
    fireEvent.click(active);

    expect(mocks.selector.cancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText("workspace.browser.controls.cancelSelector")).toBeNull();

    press("workspace.browser.controls.annotateElement");
    press("workspace.browser.controls.screenshotElement");
    expect(mocks.selector.cancel).toHaveBeenCalledTimes(2);
    expect(mocks.selector.start).toHaveBeenCalledTimes(2);
  });

  it("explains why a selection could not start or finish", async () => {
    seedResidentWebview();
    await renderPane();

    mocks.selector.startResult = "loading";
    press("workspace.browser.controls.annotateElement");
    expect(mocks.toastError).toHaveBeenLastCalledWith("workspace.browser.controls.selectorLoading");
    expect(screen.queryByLabelText("workspace.browser.controls.cancelSelector")).toBeNull();

    mocks.selector.startResult = "unavailable";
    press("workspace.browser.controls.screenshotElement");
    expect(mocks.toastError).toHaveBeenLastCalledWith("workspace.browser.controls.selectorFailed");

    mocks.selector.startResult = "started";
    press("workspace.browser.controls.annotateElement");
    finishSelector({ type: "failed", reason: "timeout" });
    expect(mocks.toastError).toHaveBeenCalledTimes(3);
    expect(screen.queryByLabelText("workspace.browser.controls.cancelSelector")).toBeNull();

    press("workspace.browser.controls.annotateElement");
    finishSelector({ type: "cancelled" });
    expect(mocks.toastError).toHaveBeenCalledTimes(3);
    expect(screen.queryByText("workspace.browser.annotate.title")).toBeNull();
  });

  it("cannot annotate without a workspace directory or before the webview exists", async () => {
    seedResidentWebview();
    const withoutCwd = await renderPane({ cwd: null });

    press("workspace.browser.controls.annotateElement");
    expect(mocks.toastError).toHaveBeenCalledWith("workspace.browser.controls.selectorFailed");
    expect(mocks.selector.start).not.toHaveBeenCalled();
    withoutCwd.unmount();

    mocks.toastError.mockClear();
    mocks.resolveBrowserProfileHost.mockReturnValue(new Promise(() => undefined));
    await renderPane();
    press("workspace.browser.controls.screenshotElement");
    expect(mocks.toastError).toHaveBeenCalledWith("workspace.browser.controls.selectorFailed");
    expect(mocks.selector.start).not.toHaveBeenCalled();
  });
});

describe("BrowserPane element screenshot", () => {
  async function pickForScreenshot(picked = selection()): Promise<void> {
    press("workspace.browser.controls.screenshotElement");
    finishSelector({ type: "selected", mode: "screenshot", selection: picked });
    await act(async () => {});
  }

  it("copies the element image and description through the main process", async () => {
    seedResidentWebview();
    await renderPane();

    await pickForScreenshot();

    expect(bridge.copyElement).toHaveBeenCalledWith({
      text: expect.stringContaining("selector: #submit"),
      imageDataUrl: "data:image/png;base64,AAAA",
    });
    expect(mocks.toastShow).toHaveBeenCalledWith("workspace.browser.controls.screenshotCopied", {
      variant: "success",
    });
    expect(screen.queryByText("workspace.browser.annotate.title")).toBeNull();
    expect(workspaceBrowserElements()).toEqual([]);
  });

  it("copies the description alone when the element cannot be captured", async () => {
    seedResidentWebview();
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    bridge.captureElement?.mockRejectedValueOnce(new Error("capture failed"));
    await renderPane();

    await pickForScreenshot();

    expect(bridge.copyElement).toHaveBeenCalledWith({
      text: expect.stringContaining("selector: #submit"),
      imageDataUrl: undefined,
    });
    expect(mocks.toastShow).toHaveBeenCalledWith("workspace.browser.controls.elementCopied", {
      variant: "success",
    });
    expect(warned).toHaveBeenCalled();
  });

  it("reports a copy the main process refused", async () => {
    seedResidentWebview();
    bridge.copyElement?.mockResolvedValueOnce(false);
    await renderPane();

    await pickForScreenshot();

    expect(mocks.toastError).toHaveBeenCalledWith("workspace.browser.controls.screenshotFailed");
    expect(mocks.toastShow).not.toHaveBeenCalled();
    expect(mocks.setStringAsync).not.toHaveBeenCalled();
  });

  it("falls back to the renderer clipboard when the bridge throws or is missing", async () => {
    seedResidentWebview();
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    bridge.copyElement?.mockRejectedValueOnce(new Error("ipc closed"));
    await renderPane();

    await pickForScreenshot();
    expect(mocks.setStringAsync).toHaveBeenCalledWith(expect.stringContaining("selector: #submit"));
    expect(mocks.toastShow).toHaveBeenLastCalledWith("workspace.browser.controls.elementCopied", {
      variant: "success",
    });
    expect(warned).toHaveBeenCalledWith(
      "[browser-pane] copyElement bridge failed",
      expect.any(Error),
    );

    delete bridge.copyElement;
    mocks.setStringAsync.mockRejectedValueOnce(new Error("NotAllowedError"));
    await pickForScreenshot();
    expect(mocks.toastError).toHaveBeenLastCalledWith(
      "workspace.browser.controls.screenshotFailed",
    );
  });
});
