/** @vitest-environment jsdom */
import React, { useEffect } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopHostBridge } from "@/desktop/host";
import type {
  KeyboardActionDefinition,
  KeyboardActionId,
} from "@/keyboard/keyboard-action-dispatcher";
import {
  KeyboardActionDispatcherProvider,
  useKeyboardActionDispatcher,
} from "@/keyboard/keyboard-action-dispatcher-context";
import type { ShortcutOverrides } from "@/keyboard/keyboard-shortcuts";
import { useAddProjectFlowStore } from "@/stores/add-project-flow-store";
import { useKeyboardShortcutsStore } from "@/stores/keyboard-shortcuts-store";
import { takeCommandCenterFocusRestoreElement } from "@/utils/command-center-focus-restore";
import { useKeyboardShortcuts } from "./use-keyboard-shortcuts";

const env = vi.hoisted(() => ({
  pathname: "/h/server-a/workspace/ws-1",
  router: { push: vi.fn(), replace: vi.fn(), back: vi.fn() },
  os: "non-mac" as "mac" | "non-mac",
  desktop: false,
  host: null as unknown,
  overrides: {} as Record<string, string | null>,
  activeSelection: null as { serverId: string; workspaceId: string } | null,
  navigateToWorkspace: vi.fn(),
  navigateToLastWorkspace: vi.fn(),
  overlayConsumesKey: false,
  overlayActive: false,
  webviews: new Map<string, unknown>(),
}));

vi.mock("expo-router", () => ({
  usePathname: () => env.pathname,
  useRouter: () => env.router,
}));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  getIsElectronRuntime: () => env.desktop,
}));
vi.mock("@/utils/shortcut-platform", () => ({ getShortcutOs: () => env.os }));
vi.mock("@/desktop/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/desktop/host")>()),
  getDesktopHost: () => env.host,
  isElectronRuntime: () => env.host !== null,
}));
vi.mock("@/hooks/use-keyboard-shortcut-overrides", () => ({
  useKeyboardShortcutOverrides: () => ({ overrides: env.overrides }),
}));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  navigateToWorkspace: env.navigateToWorkspace,
  navigateToLastWorkspace: env.navigateToLastWorkspace,
  useActiveWorkspaceSelection: () => env.activeSelection,
}));
vi.mock("@/desktop/browser/resident-webviews", () => ({
  getResidentBrowserWebview: (browserId: string) => env.webviews.get(browserId) ?? null,
}));
vi.mock("@/lib/overlay-root", () => ({
  dispatchTopWebOverlayKeyDown: () => env.overlayConsumesKey,
  hasActiveWebOverlay: () => env.overlayActive,
}));

const HANDLED_ACTIONS: KeyboardActionId[] = [
  "agent.interrupt",
  "workspace.tab.menu.open",
  "workspace.tab.navigate-index",
  "workspace.tab.navigate-relative",
  "workspace.terminal.new",
  "workspace.project.pick",
  "sidebar.toggle.right",
  "message-input.focus",
  "message-input.dictation-confirm",
];

interface HookProps {
  enabled: boolean;
  isMobile: boolean;
  isWorkspaceFocusModeEnabled: boolean;
  toggleAgentList: () => void;
  toggleBothSidebars?: () => void;
  exitFocusMode: () => void;
  cycleTheme?: () => void;
}

const dispatched: KeyboardActionDefinition[] = [];
let handlerClaims = true;

function Harness(props: HookProps) {
  const dispatcher = useKeyboardActionDispatcher();
  useEffect(
    () =>
      dispatcher.registerHandler({
        handlerId: "test",
        actions: HANDLED_ACTIONS,
        enabled: true,
        priority: 0,
        handle: (action) => {
          dispatched.push(action);
          return handlerClaims;
        },
      }),
    [dispatcher],
  );
  useKeyboardShortcuts(props);
  return null;
}

function mount(overrides: Partial<HookProps> = {}) {
  const props: HookProps = {
    enabled: true,
    isMobile: false,
    isWorkspaceFocusModeEnabled: false,
    toggleAgentList: vi.fn(),
    toggleBothSidebars: vi.fn(),
    exitFocusMode: vi.fn(),
    cycleTheme: vi.fn(),
    ...overrides,
  };
  const tree = (next: HookProps) => (
    <KeyboardActionDispatcherProvider>
      <Harness {...next} />
    </KeyboardActionDispatcherProvider>
  );
  const view = render(tree(props));
  return {
    props,
    unmount: view.unmount,
    rerender: (next: Partial<HookProps> = {}) => view.rerender(tree({ ...props, ...next })),
  };
}

function press(init: KeyboardEventInit, target: EventTarget = window): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

function release(key: string): void {
  act(() => {
    window.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true }));
  });
}

function setVisibility(value: "visible" | "hidden"): void {
  Object.defineProperty(document, "visibilityState", { configurable: true, value });
}

function shortcutStore() {
  return useKeyboardShortcutsStore.getState();
}

interface FakeDesktop {
  host: DesktopHostBridge;
  setShortcutPolicy: ReturnType<typeof vi.fn>;
  disposeSubscription: ReturnType<typeof vi.fn>;
  emitBrowserInput(payload: unknown): void;
  subscribedEvents: string[];
}

function installDesktop(subscription: "sync" | "async" = "sync"): FakeDesktop {
  const handlers: Array<(payload: unknown) => void> = [];
  const subscribedEvents: string[] = [];
  const setShortcutPolicy = vi.fn(async () => {});
  const disposeSubscription = vi.fn();
  const host: DesktopHostBridge = {
    browser: { setShortcutPolicy } as DesktopHostBridge["browser"],
    events: {
      on: (event, handler) => {
        subscribedEvents.push(event);
        handlers.push(handler);
        return subscription === "sync" ? disposeSubscription : Promise.resolve(disposeSubscription);
      },
    },
  };
  env.host = host;
  env.desktop = true;
  return {
    host,
    setShortcutPolicy,
    disposeSubscription,
    subscribedEvents,
    emitBrowserInput(payload) {
      act(() => {
        for (const handler of handlers) handler(payload);
      });
    },
  };
}

function browserInput(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    browserId: "browser-1",
    key: "",
    code: "",
    alt: false,
    control: false,
    meta: false,
    shift: false,
    ...overrides,
  };
}

beforeEach(() => {
  env.pathname = "/h/server-a/workspace/ws-1";
  env.router.push.mockReset();
  env.router.replace.mockReset();
  env.router.back.mockReset();
  env.os = "non-mac";
  env.desktop = false;
  env.host = null;
  env.overrides = {};
  env.activeSelection = null;
  env.navigateToWorkspace.mockReset();
  env.navigateToLastWorkspace.mockReset();
  env.navigateToLastWorkspace.mockReturnValue(true);
  env.overlayConsumesKey = false;
  env.overlayActive = false;
  env.webviews.clear();
  dispatched.length = 0;
  handlerClaims = true;
  setVisibility("visible");
  useAddProjectFlowStore.setState({ request: null });
  useKeyboardShortcutsStore.setState({
    commandCenterOpen: false,
    commandCenterScope: null,
    shortcutsDialogOpen: false,
    capturingShortcut: false,
    sidebarShortcutWorkspaceTargets: [],
  });
  shortcutStore().resetModifiers();
  takeCommandCenterFocusRestoreElement();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  shortcutStore().resetModifiers();
  setVisibility("visible");
  document.body.replaceChildren();
});

describe("useKeyboardShortcuts callbacks and dialogs", () => {
  it("runs the sidebar and theme callbacks and swallows the keystroke", () => {
    const { props } = mount();

    const toggleLeft = press({ key: "b", code: "KeyB", ctrlKey: true });
    expect(props.toggleAgentList).toHaveBeenCalledOnce();
    expect(toggleLeft.defaultPrevented).toBe(true);

    press({ key: ".", code: "Period", ctrlKey: true });
    expect(props.toggleBothSidebars).toHaveBeenCalledOnce();

    press({ key: "t", code: "KeyT", ctrlKey: true, altKey: true });
    expect(props.cycleTheme).toHaveBeenCalledOnce();
    expect(props.exitFocusMode).not.toHaveBeenCalled();
  });

  it("still claims a shortcut whose optional callback is not provided", () => {
    mount({ toggleBothSidebars: undefined });

    const event = press({ key: ".", code: "Period", ctrlKey: true });

    expect(event.defaultPrevented).toBe(true);
  });

  it("uses the macOS modifier on a Mac", () => {
    env.os = "mac";
    const { props } = mount();

    press({ key: "b", code: "KeyB", ctrlKey: true });
    expect(props.toggleAgentList).not.toHaveBeenCalled();

    press({ key: "b", code: "KeyB", metaKey: true });
    expect(props.toggleAgentList).toHaveBeenCalledOnce();
  });

  it("leaves focus mode when a sidebar shortcut is handled", () => {
    const { props } = mount({ isWorkspaceFocusModeEnabled: true });

    press({ key: "t", code: "KeyT", ctrlKey: true, altKey: true });
    expect(props.exitFocusMode).not.toHaveBeenCalled();

    press({ key: "b", code: "KeyB", ctrlKey: true });
    expect(props.exitFocusMode).toHaveBeenCalledTimes(1);

    press({ key: "e", code: "KeyE", ctrlKey: true });
    expect(dispatched).toEqual([{ id: "sidebar.toggle.right", scope: "sidebar" }]);
    expect(props.exitFocusMode).toHaveBeenCalledTimes(2);
  });

  it("stays in focus mode when nobody handles the sidebar shortcut", () => {
    handlerClaims = false;
    const { props } = mount({ isWorkspaceFocusModeEnabled: true });

    const event = press({ key: "e", code: "KeyE", ctrlKey: true });

    expect(dispatched).toHaveLength(1);
    expect(props.exitFocusMode).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it("toggles the command center and remembers the field that had focus", () => {
    mount();
    const wrapper = document.createElement("div");
    const textarea = document.createElement("textarea");
    wrapper.append(textarea);
    document.body.append(wrapper);
    textarea.focus();

    press({ key: "k", code: "KeyK", ctrlKey: true }, textarea);
    expect(shortcutStore().commandCenterOpen).toBe(true);
    expect(shortcutStore().commandCenterScope).toBeNull();
    expect(takeCommandCenterFocusRestoreElement()).toBe(textarea);

    press({ key: "k", code: "KeyK", ctrlKey: true }, textarea);
    expect(shortcutStore().commandCenterOpen).toBe(false);
    // Closing does not record a new element to return to.
    expect(takeCommandCenterFocusRestoreElement()).toBeNull();
  });

  it("falls back to the focused element when the key did not come from a field", () => {
    mount();
    const button = document.createElement("button");
    document.body.append(button);
    button.focus();

    press({ key: "k", code: "KeyK", ctrlKey: true });

    expect(shortcutStore().commandCenterOpen).toBe(true);
    expect(takeCommandCenterFocusRestoreElement()).toBe(button);
  });

  it("opens the file search inside a workspace and the project picker elsewhere", () => {
    const view = mount();

    press({ key: "p", code: "KeyP", ctrlKey: true });
    expect(shortcutStore().commandCenterOpen).toBe(true);
    expect(shortcutStore().commandCenterScope).toBe("files");
    expect(dispatched).toEqual([]);

    act(() => shortcutStore().setCommandCenterOpen(false));
    env.pathname = "/open-project";
    view.rerender();
    press({ key: "p", code: "KeyP", ctrlKey: true });
    expect(shortcutStore().commandCenterOpen).toBe(false);
    expect(dispatched).toEqual([{ id: "workspace.project.pick", scope: "workspace" }]);
  });

  it("toggles the shortcuts dialog outside text fields only", () => {
    mount();
    const input = document.createElement("input");
    document.body.append(input);

    press({ key: "?", code: "Slash", shiftKey: true }, input);
    expect(shortcutStore().shortcutsDialogOpen).toBe(false);

    press({ key: "?", code: "Slash", shiftKey: true });
    expect(shortcutStore().shortcutsDialogOpen).toBe(true);

    press({ key: "?", code: "Slash", shiftKey: true });
    expect(shortcutStore().shortcutsDialogOpen).toBe(false);
  });

  it("starts the add-project flow", () => {
    mount();

    press({ key: "o", code: "KeyO", ctrlKey: true });

    expect(useAddProjectFlowStore.getState().request).not.toBeNull();
  });
});

describe("useKeyboardShortcuts navigation", () => {
  it("opens settings, and returns to the last workspace from there", () => {
    const view = mount();

    press({ key: ",", code: "Comma", ctrlKey: true });
    expect(env.router.push).toHaveBeenCalledWith("/settings");

    env.pathname = "/settings/general";
    view.rerender();
    press({ key: ",", code: "Comma", ctrlKey: true });
    expect(env.navigateToLastWorkspace).toHaveBeenCalledOnce();
    expect(env.router.replace).not.toHaveBeenCalled();
    expect(env.router.push).toHaveBeenCalledOnce();
  });

  it("falls back to the project picker when there is no workspace to return to", () => {
    env.pathname = "/settings";
    env.navigateToLastWorkspace.mockReturnValue(false);
    mount();

    press({ key: "Escape", code: "Escape" });

    expect(env.router.replace).toHaveBeenCalledWith("/open-project");
    expect(dispatched).toEqual([]);
  });

  it("lets an open overlay keep Escape on the settings screen", () => {
    env.pathname = "/settings";
    env.overlayActive = true;
    mount();

    press({ key: "Escape", code: "Escape" });

    expect(env.navigateToLastWorkspace).not.toHaveBeenCalled();
  });

  it("interrupts the agent on Escape without blocking the key for others", () => {
    mount();

    const event = press({ key: "Escape", code: "Escape" });

    expect(dispatched).toEqual([{ id: "agent.interrupt", scope: "global" }]);
    expect(event.defaultPrevented).toBe(false);
  });

  it("jumps to a sidebar workspace by number", () => {
    shortcutStore().setSidebarShortcutWorkspaceTargets([
      { serverId: "server-a", workspaceId: "ws-1" },
      { serverId: "server-b", workspaceId: "ws-2" },
    ]);
    mount();

    const jump = press({ key: "2", code: "Digit2", altKey: true });
    expect(env.navigateToWorkspace).toHaveBeenCalledWith({
      serverId: "server-b",
      workspaceId: "ws-2",
    });
    expect(jump.defaultPrevented).toBe(true);

    const missing = press({ key: "5", code: "Digit5", altKey: true });
    expect(env.navigateToWorkspace).toHaveBeenCalledOnce();
    expect(missing.defaultPrevented).toBe(false);
  });

  it("walks the sidebar relative to the workspace it last jumped to", () => {
    shortcutStore().setSidebarShortcutWorkspaceTargets([
      { serverId: "server-a", workspaceId: "ws-1" },
      { serverId: "server-a", workspaceId: "ws-2" },
      { serverId: "server-a", workspaceId: "ws-3" },
    ]);
    env.activeSelection = { serverId: "server-a", workspaceId: "ws-1" };
    mount();

    // The route has not caught up between the two presses; the second one must not restart at ws-1.
    press({ key: "]", code: "BracketRight", altKey: true });
    press({ key: "]", code: "BracketRight", altKey: true });
    press({ key: "[", code: "BracketLeft", altKey: true });

    expect(env.navigateToWorkspace.mock.calls.map(([target]) => target.workspaceId)).toEqual([
      "ws-2",
      "ws-3",
      "ws-2",
    ]);
  });

  it("forwards workspace tab shortcuts with their payload", () => {
    mount();

    press({ key: "t", code: "KeyT", ctrlKey: true });
    press({ key: "3", code: "Digit3", altKey: true, shiftKey: true });
    press({ key: "]", code: "BracketRight", altKey: true, shiftKey: true });

    expect(dispatched).toEqual([
      { id: "workspace.tab.menu.open", scope: "workspace" },
      { id: "workspace.tab.navigate-index", scope: "workspace", index: 3 },
      { id: "workspace.tab.navigate-relative", scope: "workspace", delta: 1 },
    ]);
  });

  it("keeps terminal-reserved keys away from the app while a terminal has focus", () => {
    mount();
    const terminal = document.createElement("div");
    terminal.dataset.testid = "terminal-surface";
    document.body.append(terminal);

    const event = press({ key: "t", code: "KeyT", ctrlKey: true }, terminal);

    expect(dispatched).toEqual([]);
    expect(event.defaultPrevented).toBe(false);
  });
});

describe("useKeyboardShortcuts gating", () => {
  it("does nothing while disabled or on a compact layout", () => {
    const disabled = mount({ enabled: false });
    press({ key: "b", code: "KeyB", ctrlKey: true });
    expect(disabled.props.toggleAgentList).not.toHaveBeenCalled();
    disabled.unmount();

    const compact = mount({ isMobile: true });
    press({ key: "b", code: "KeyB", ctrlKey: true });
    expect(compact.props.toggleAgentList).not.toHaveBeenCalled();
  });

  it("stops listening once shortcuts are switched off", () => {
    const view = mount();
    view.rerender({ enabled: false });

    press({ key: "b", code: "KeyB", ctrlKey: true });

    expect(view.props.toggleAgentList).not.toHaveBeenCalled();
  });

  it("ignores keys while the page is hidden", () => {
    const { props } = mount();
    setVisibility("hidden");

    press({ key: "b", code: "KeyB", ctrlKey: true });

    expect(props.toggleAgentList).not.toHaveBeenCalled();
  });

  it("gives the top overlay first refusal", () => {
    env.overlayConsumesKey = true;
    const { props } = mount();

    press({ key: "b", code: "KeyB", ctrlKey: true });

    expect(props.toggleAgentList).not.toHaveBeenCalled();
  });

  it("leaves IME composition keys to the text field", () => {
    mount();

    press({ key: "Enter", code: "Enter", isComposing: true });
    expect(dispatched).toEqual([]);

    press({ key: "Enter", code: "Enter" });
    expect(dispatched).toEqual([{ id: "message-input.dictation-confirm", scope: "message-input" }]);
  });

  it("stands down while a shortcut is being recorded", () => {
    const { props } = mount();
    act(() => shortcutStore().setCapturingShortcut(true));

    press({ key: "b", code: "KeyB", ctrlKey: true });

    expect(props.toggleAgentList).not.toHaveBeenCalled();
  });
});

describe("useKeyboardShortcuts number badges", () => {
  it("tracks the jump modifier on the web and clears it on release", () => {
    mount();

    press({ key: "Alt", code: "AltLeft", altKey: true });
    expect(shortcutStore().altDown).toBe(true);
    expect(shortcutStore().cmdOrCtrlDown).toBe(false);

    release("Alt");
    expect(shortcutStore().altDown).toBe(false);
  });

  it("does not raise the badges for a shifted modifier, and drops them when Shift joins", () => {
    mount();

    press({ key: "Alt", code: "AltLeft", altKey: true, shiftKey: true });
    expect(shortcutStore().altDown).toBe(false);

    press({ key: "Alt", code: "AltLeft", altKey: true });
    press({ key: "Shift", code: "ShiftLeft", altKey: true, shiftKey: true });
    expect(shortcutStore().altDown).toBe(false);
  });

  it("clears the modifier when the window loses focus or the page is hidden", () => {
    mount();

    press({ key: "Alt", code: "AltLeft", altKey: true });
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(shortcutStore().altDown).toBe(false);

    press({ key: "Alt", code: "AltLeft", altKey: true });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(shortcutStore().altDown).toBe(false);
  });

  it("uses Control on the desktop app and Command on a Mac", () => {
    installDesktop();
    const windows = mount();
    press({ key: "Control", code: "ControlLeft", ctrlKey: true });
    expect(shortcutStore().cmdOrCtrlDown).toBe(true);
    expect(shortcutStore().altDown).toBe(false);
    release("Control");
    expect(shortcutStore().cmdOrCtrlDown).toBe(false);
    windows.unmount();

    env.os = "mac";
    mount();
    press({ key: "Control", code: "ControlLeft", ctrlKey: true });
    expect(shortcutStore().cmdOrCtrlDown).toBe(false);
    press({ key: "Meta", code: "MetaLeft", metaKey: true });
    expect(shortcutStore().cmdOrCtrlDown).toBe(true);
  });

  it("never shows the badges once the jump shortcut is unassigned", () => {
    env.overrides = { "workspace-navigate-index-alt-digit-web": null };
    mount();

    press({ key: "Alt", code: "AltLeft", altKey: true });

    expect(shortcutStore().altDown).toBe(false);
  });

  it("releases a held modifier when the jump shortcut is rebound, but not on navigation", () => {
    const view = mount();
    press({ key: "Alt", code: "AltLeft", altKey: true });

    env.pathname = "/h/server-a/workspace/ws-2";
    view.rerender();
    expect(shortcutStore().altDown).toBe(true);

    env.overrides = { "workspace-navigate-index-alt-digit-web": null };
    view.rerender();
    expect(shortcutStore().altDown).toBe(false);
  });
});

describe("useKeyboardShortcuts rebinding and chords", () => {
  const TERMINAL_BINDING: ShortcutOverrides = {
    "workspace-terminal-new-ctrl-shift-t-non-mac": "Ctrl+W S",
  };

  it("fires a rebound shortcut on its new keys only", () => {
    env.overrides = { "sidebar-toggle-left-ctrl-period-non-mac": "Ctrl+J" };
    const { props } = mount();

    press({ key: "b", code: "KeyB", ctrlKey: true });
    expect(props.toggleAgentList).not.toHaveBeenCalled();

    press({ key: "j", code: "KeyJ", ctrlKey: true });
    expect(props.toggleAgentList).toHaveBeenCalledOnce();
  });

  it("holds the first key of a chord and fires on the second", () => {
    env.overrides = TERMINAL_BINDING;
    mount();

    const first = press({ key: "w", code: "KeyW", ctrlKey: true });
    expect(first.defaultPrevented).toBe(true);
    expect(dispatched).toEqual([]);

    const second = press({ key: "s", code: "KeyS" });
    expect(dispatched).toEqual([{ id: "workspace.terminal.new", scope: "workspace" }]);
    expect(second.defaultPrevented).toBe(true);
  });

  it("abandons a chord that is not completed in time", () => {
    vi.useFakeTimers();
    env.overrides = TERMINAL_BINDING;
    mount();

    press({ key: "w", code: "KeyW", ctrlKey: true });
    act(() => {
      vi.advanceTimersByTime(1500); // virtual time
    });
    const late = press({ key: "s", code: "KeyS" });

    expect(dispatched).toEqual([]);
    expect(late.defaultPrevented).toBe(false);
  });

  it("drops a pending chord when it unmounts", () => {
    vi.useFakeTimers();
    env.overrides = TERMINAL_BINDING;
    const view = mount();

    press({ key: "w", code: "KeyW", ctrlKey: true });
    expect(vi.getTimerCount()).toBe(1);
    view.unmount();

    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("useKeyboardShortcuts in the desktop app", () => {
  it("publishes which keys the embedded browser must hand back", () => {
    const desktop = installDesktop();
    mount();

    expect(desktop.setShortcutPolicy).toHaveBeenCalledOnce();
    const policy = desktop.setShortcutPolicy.mock.calls[0]?.[0] as {
      prefixes: Array<{ code: string; control: boolean }>;
      menuPrefixes: unknown[];
    };
    expect(policy.prefixes).toContainEqual(
      expect.objectContaining({ code: "KeyK", control: true, meta: false }),
    );
    expect(policy.menuPrefixes.length).toBeGreaterThan(0);
    expect(desktop.subscribedEvents).toEqual(["browser-shortcut-input"]);
  });

  it("publishes an empty policy while shortcuts are off", () => {
    const desktop = installDesktop();
    mount({ enabled: false });

    expect(desktop.setShortcutPolicy).toHaveBeenCalledWith({ menuPrefixes: [], prefixes: [] });
    expect(desktop.subscribedEvents).toEqual([]);
  });

  it("does not talk to a desktop bridge on the web", () => {
    const setShortcutPolicy = vi.fn();
    env.host = { browser: { setShortcutPolicy } };
    mount();

    expect(setShortcutPolicy).not.toHaveBeenCalled();
  });

  it("runs shortcuts pressed inside the embedded browser", () => {
    const desktop = installDesktop();
    const webview = document.createElement("div");
    env.webviews.set("browser-1", webview);
    mount();
    desktop.setShortcutPolicy.mockClear();

    desktop.emitBrowserInput(browserInput({ key: "t", code: "KeyT", control: true }));
    expect(dispatched).toEqual([{ id: "workspace.tab.menu.open", scope: "workspace" }]);
    // Every browser keystroke re-arms the policy the browser process holds.
    expect(desktop.setShortcutPolicy).toHaveBeenCalledOnce();

    desktop.emitBrowserInput(browserInput({ key: "k", code: "KeyK", control: true }));
    expect(shortcutStore().commandCenterOpen).toBe(true);
    expect(takeCommandCenterFocusRestoreElement()).toBe(webview);
  });

  it("ignores malformed browser input", () => {
    const desktop = installDesktop();
    mount();
    desktop.setShortcutPolicy.mockClear();

    desktop.emitBrowserInput({ browserId: "", key: "t", code: "KeyT" });
    desktop.emitBrowserInput("not an object");

    expect(dispatched).toEqual([]);
    expect(desktop.setShortcutPolicy).not.toHaveBeenCalled();
  });

  it("narrows the browser policy to the rest of a chord and restores it afterwards", () => {
    vi.useFakeTimers();
    env.overrides = { "workspace-terminal-new-ctrl-shift-t-non-mac": "Ctrl+J Ctrl+S" };
    const desktop = installDesktop();
    mount();
    const idlePolicy = desktop.setShortcutPolicy.mock.calls[0]?.[0] as { prefixes: unknown[] };
    desktop.setShortcutPolicy.mockClear();

    desktop.emitBrowserInput(browserInput({ key: "j", code: "KeyJ", control: true }));
    const chordPolicy = desktop.setShortcutPolicy.mock.calls[0]?.[0] as {
      prefixes: Array<{ code: string }>;
    };
    expect(chordPolicy.prefixes.map((prefix) => prefix.code)).toEqual(["KeyS"]);

    act(() => {
      vi.advanceTimersByTime(1500); // virtual time
    });
    expect(desktop.setShortcutPolicy).toHaveBeenCalledTimes(2);
    expect(desktop.setShortcutPolicy.mock.calls[1]?.[0]).toEqual(idlePolicy);
  });

  it("restores the browser policy when a chord started on the host page completes", () => {
    env.overrides = { "workspace-terminal-new-ctrl-shift-t-non-mac": "Ctrl+J S" };
    const desktop = installDesktop();
    mount();
    desktop.setShortcutPolicy.mockClear();

    press({ key: "j", code: "KeyJ", ctrlKey: true });
    expect(desktop.setShortcutPolicy).not.toHaveBeenCalled();

    press({ key: "s", code: "KeyS" });
    expect(dispatched).toEqual([{ id: "workspace.terminal.new", scope: "workspace" }]);
    expect(desktop.setShortcutPolicy).toHaveBeenCalledOnce();
  });

  it("unsubscribes from browser input when it unmounts", async () => {
    const sync = installDesktop("sync");
    const first = mount();
    first.unmount();
    expect(sync.disposeSubscription).toHaveBeenCalledOnce();

    const deferred = installDesktop("async");
    const second = mount();
    second.unmount();
    await vi.waitFor(() => expect(deferred.disposeSubscription).toHaveBeenCalledOnce());
  });
});
