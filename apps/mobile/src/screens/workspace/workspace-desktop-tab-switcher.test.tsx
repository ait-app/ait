/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { matchesShortcutForAction } from "@/keyboard/keyboard-shortcuts";
import { dispatchTopWebOverlayKeyDown } from "@/lib/overlay-root";
import type { WorkspaceTabPresentation } from "./workspace-tab-presentation";
import { WorkspaceDesktopTabSwitcher } from "./workspace-desktop-tab-switcher";

const h = vi.hoisted(() => ({ isMac: false, isDesktop: true, shortcutsAvailable: true }));

vi.mock("@/keyboard/availability", async () => ({
  ...(await vi.importActual<Record<string, unknown>>("@/keyboard/availability")),
  useKeyboardShortcutsAvailable: () => h.shortcutsAvailable,
}));

vi.mock("@/constants/layout", async () => ({
  ...(await vi.importActual<Record<string, unknown>>("@/constants/layout")),
  useIsCompactFormFactor: () => false,
  getIsElectronRuntime: () => h.isDesktop,
  getIsElectronRuntimeMac: () => h.isMac,
}));

vi.mock("@/components/ui/pane-content-toolbar", async () => ({
  ...(await vi.importActual<Record<string, unknown>>("@/components/ui/pane-content-toolbar")),
  ToolbarButton: ({
    children,
    label,
    testID,
    onPress,
  }: {
    children: ReactNode;
    label: string;
    testID: string;
    onPress: () => void;
  }) => (
    <button type="button" data-testid={testID} aria-label={label} onClick={onPress}>
      {children}
    </button>
  ),
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => undefined),
    removeItem: vi.fn(async () => undefined),
  },
}));

interface TabSpec {
  id: string;
  current?: boolean;
  closable?: boolean;
  closing?: boolean;
}

function TabGlyph() {
  return null;
}

function presentation(spec: TabSpec): WorkspaceTabPresentation {
  return {
    key: spec.id,
    kind: "terminal",
    label: spec.id,
    subtitle: "",
    tooltip: spec.id,
    modified: false,
    showCloseButton: spec.closable ?? true,
    titleState: "ready",
    icon: TabGlyph,
    statusBucket: null,
  };
}

const onNavigateTab = vi.fn();
const onCloseTab = vi.fn();
// Stands in for the app-wide shortcut listener, which offers each key to the top overlay first.
const closeCurrentTab = vi.fn();
function appShortcuts(event: KeyboardEvent) {
  if (dispatchTopWebOverlayKeyDown(event)) return;
  const platform = { isMac: h.isMac, isDesktop: h.isDesktop };
  if (matchesShortcutForAction(event, "workspace-tab-close-current", platform)) closeCurrentTab();
}

function renderSwitcher(specs: TabSpec[]) {
  const queryClient = new QueryClient();
  const build = (next: TabSpec[]) => (
    <QueryClientProvider client={queryClient}>
      <WorkspaceDesktopTabSwitcher
        tabs={next.map((spec) => ({
          tab: { tabId: spec.id },
          presentation: presentation(spec),
          isActive: spec.current ?? false,
          isClosingTab: spec.closing ?? false,
        }))}
        labels={next.map((spec) => ({ label: spec.id }))}
        onNavigateTab={onNavigateTab}
        onCloseTab={onCloseTab}
      />
    </QueryClientProvider>
  );
  const view = render(build(specs));
  return { rerender: (next: TabSpec[]) => view.rerender(build(next)) };
}

function openList() {
  fireEvent.click(screen.getByTestId("workspace-desktop-tab-switcher"));
}

function list(): HTMLElement | null {
  return screen.queryByTestId("combobox-desktop-container");
}

function press(key: string, init: KeyboardEventInit = {}) {
  const target = screen.queryByPlaceholderText(t("workspace.tabs.switcher.searchPlaceholder"));
  act(() => {
    (target ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
    );
  });
}

function pressCloseTab() {
  press("w", { code: "KeyW", ctrlKey: true });
}

function row(label: string): HTMLElement {
  const element = screen.getByText(label).closest<HTMLElement>('[role="button"]');
  if (!element) throw new Error(`No row for ${label}`);
  return element;
}

/** The tabs whose row shows ×, in list order. */
function closeButtons(): string[] {
  return screen
    .queryAllByTestId("workspace-tab-switcher-close")
    .map((button) => button.getAttribute("aria-label") ?? "");
}

function closeLabel(label: string): string {
  return i18n.t("workspace.tabs.switcher.closeTab", { label });
}

function t(key: string): string {
  return i18n.t(key);
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("React", React);
  h.isMac = false;
  h.isDesktop = true;
  h.shortcutsAvailable = true;
  // JSDOM has no layout, so it leaves this out.
  HTMLElement.prototype.scrollIntoView = vi.fn();
  window.addEventListener("keydown", appShortcuts, true);
});

afterEach(() => {
  window.removeEventListener("keydown", appShortcuts, true);
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("WorkspaceDesktopTabSwitcher", () => {
  it("shows × on the highlighted row and on rows under the mouse", () => {
    renderSwitcher([{ id: "alpha" }, { id: "beta", current: true }, { id: "gamma" }]);
    openList();
    expect(closeButtons()).toEqual([closeLabel("beta")]);

    fireEvent.pointerEnter(row("gamma"));
    expect(closeButtons()).toEqual([closeLabel("beta"), closeLabel("gamma")]);

    fireEvent.pointerLeave(row("gamma"));
    press("ArrowUp");
    expect(closeButtons()).toEqual([closeLabel("alpha")]);
  });

  it("closes a tab from its × without switching to it or closing the list", () => {
    renderSwitcher([{ id: "alpha" }, { id: "beta", current: true }]);
    openList();
    fireEvent.pointerEnter(row("alpha"));

    fireEvent.click(screen.getByRole("button", { name: closeLabel("alpha") }));

    expect(onCloseTab).toHaveBeenCalledExactlyOnceWith("alpha");
    expect(onNavigateTab).not.toHaveBeenCalled();
    expect(list()).not.toBeNull();
  });

  it("closes the highlighted tab on the close-tab keys instead of the current one", () => {
    renderSwitcher([{ id: "alpha" }, { id: "beta", current: true }, { id: "gamma" }]);
    pressCloseTab();
    // With the list closed the keys still close the current tab.
    expect(closeCurrentTab).toHaveBeenCalledOnce();
    closeCurrentTab.mockClear();

    openList();
    press("ArrowDown");
    pressCloseTab();

    expect(onCloseTab).toHaveBeenCalledExactlyOnceWith("gamma");
    expect(closeCurrentTab).not.toHaveBeenCalled();
    expect(list()).not.toBeNull();
  });

  it("keeps the highlight where it was as tabs close, clamped to the last row", () => {
    const view = renderSwitcher([
      { id: "alpha" },
      { id: "beta", current: true },
      { id: "gamma" },
      { id: "delta" },
    ]);
    openList();
    pressCloseTab();
    expect(onCloseTab).toHaveBeenLastCalledWith("beta");

    // The app makes a neighbour current; the highlight stays on the second row.
    view.rerender([{ id: "alpha", current: true }, { id: "gamma" }, { id: "delta" }]);
    expect(closeButtons()).toEqual([closeLabel("gamma")]);

    press("ArrowDown");
    pressCloseTab();
    expect(onCloseTab).toHaveBeenLastCalledWith("delta");
    view.rerender([{ id: "alpha", current: true }, { id: "gamma" }]);
    expect(closeButtons()).toEqual([closeLabel("gamma")]);
    expect(list()).not.toBeNull();
  });

  it("never closes a tab that cannot be closed or is already closing", () => {
    renderSwitcher([
      { id: "alpha", current: true, closable: false },
      { id: "beta", closing: true },
    ]);
    openList();
    fireEvent.pointerEnter(row("alpha"));
    expect(closeButtons()).toEqual([closeLabel("beta")]);

    pressCloseTab();
    press("ArrowDown");
    pressCloseTab();
    fireEvent.click(screen.getByRole("button", { name: closeLabel("beta") }));

    expect(onCloseTab).not.toHaveBeenCalled();
    expect(closeCurrentTab).not.toHaveBeenCalled();
    expect(list()).not.toBeNull();
  });

  it("closes the list with the last tab and stays closed when a tab opens again", () => {
    const view = renderSwitcher([{ id: "alpha", current: true }]);
    openList();
    pressCloseTab();
    expect(onCloseTab).toHaveBeenCalledExactlyOnceWith("alpha");

    view.rerender([]);
    expect(list()).toBeNull();

    view.rerender([{ id: "beta", current: true }]);
    expect(list()).toBeNull();
  });

  it("names the close-tab keys of the platform in the footer", () => {
    const hint = (keys: string) => `${keys}${t("workspace.tabs.switcher.closeHint")}`;
    const closeHint = () => screen.getByTestId("workspace-tab-switcher-hint-close").textContent;
    renderSwitcher([{ id: "alpha", current: true }]);
    openList();
    expect(closeHint()).toBe(hint("Ctrl+W"));
    cleanup();

    h.isMac = true;
    renderSwitcher([{ id: "alpha", current: true }]);
    openList();
    expect(closeHint()).toBe(hint("⌘W"));
    cleanup();

    // A browser keeps Ctrl+W and ⌘W for itself, so the web build uses its own keys.
    h.isMac = false;
    h.isDesktop = false;
    renderSwitcher([{ id: "alpha", current: true }]);
    openList();
    expect(closeHint()).toBe(hint("Alt+Shift+W"));
  });

  it("lists every key hint in the footer", () => {
    renderSwitcher([{ id: "alpha", current: true }]);
    openList();
    const hint = (name: string) =>
      screen.getByTestId(`workspace-tab-switcher-hint-${name}`).textContent;
    expect(hint("select")).toBe(`↑↓${t("common.actions.select")}`);
    expect(hint("switch")).toBe(`⏎${t("workspace.tabs.switcher.switchHint")}`);
    expect(hint("close")).toBe(`Ctrl+W${t("workspace.tabs.switcher.closeHint")}`);
    expect(hint("dismiss")).toBe(`Esc${t("common.actions.close")}`);
  });

  it("has no footer where keyboard shortcuts are unavailable", () => {
    h.shortcutsAvailable = false;
    renderSwitcher([{ id: "alpha", current: true }]);
    openList();
    expect(list()).not.toBeNull();
    expect(screen.queryByTestId("workspace-tab-switcher-hints")).toBeNull();
  });
});
