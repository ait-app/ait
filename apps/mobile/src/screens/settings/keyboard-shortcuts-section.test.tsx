/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import {
  buildKeyboardShortcutHelpSections,
  getBindingIdForAction,
  getDefaultKeysForAction,
  type KeyboardShortcutHelpRow,
} from "@/keyboard/keyboard-shortcuts";
import { useKeyboardShortcutsStore } from "@/stores/keyboard-shortcuts-store";
import { KeyboardShortcutsSection } from "./keyboard-shortcuts-section";

const mocks = vi.hoisted(() => ({
  isNative: false,
  focused: true,
  overrides: {} as Record<string, string | null>,
  setOverride: vi.fn(async () => undefined),
  clearOverride: vi.fn(async () => undefined),
  removeOverride: vi.fn(async () => undefined),
  resetAll: vi.fn(async () => undefined),
  menuCapturing: vi.fn(async () => undefined),
}));

vi.mock("@/constants/platform", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/constants/platform")>();
  return {
    ...actual,
    get isNative() {
      return mocks.isNative;
    },
  };
});
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  getIsElectronRuntime: () => false,
}));
vi.mock("@/utils/shortcut-platform", () => ({ getShortcutOs: () => "mac" }));
vi.mock("@/desktop/host", () => ({
  getDesktopHost: () => ({ menu: { setCapturingShortcut: mocks.menuCapturing } }),
}));
vi.mock("@react-navigation/native", () => ({ useIsFocused: () => mocks.focused }));
vi.mock("@/hooks/use-keyboard-shortcut-overrides", () => ({
  useKeyboardShortcutOverrides: () => ({
    overrides: mocks.overrides,
    hasOverrides: Object.keys(mocks.overrides).length > 0,
    setOverride: mocks.setOverride,
    clearOverride: mocks.clearOverride,
    removeOverride: mocks.removeOverride,
    resetAll: mocks.resetAll,
  }),
}));
vi.mock("@/components/ui/shortcut", () => ({
  Shortcut: ({ chord }: { chord: string[][] }) => (
    <kbd>{chord.map((combo) => combo.join("+")).join(" then ")}</kbd>
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({ children, onPress }: React.PropsWithChildren<{ onPress?: () => void }>) => (
    <button onClick={onPress}>{children}</button>
  ),
}));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: React.PropsWithChildren) => <>{children}</>,
  DropdownMenuTrigger: ({
    children,
    accessibilityLabel,
    testID,
  }: {
    children: (state: { hovered: boolean; open: boolean }) => React.ReactNode;
    accessibilityLabel: string;
    testID: string;
  }) => (
    <div data-testid={testID} aria-label={accessibilityLabel}>
      {children({ hovered: false, open: false })}
    </div>
  ),
  DropdownMenuContent: ({ children }: React.PropsWithChildren) => <>{children}</>,
  DropdownMenuItem: ({
    children,
    onSelect,
    testID,
  }: React.PropsWithChildren<{ onSelect: () => void; testID: string }>) => (
    <button data-testid={testID} onClick={onSelect}>
      {children}
    </button>
  ),
}));

const PLATFORM = { isMac: true, isDesktop: false };
const SECTIONS = buildKeyboardShortcutHelpSections(PLATFORM);
const ROWS = SECTIONS.flatMap((section) => section.rows);

function label(row: KeyboardShortcutHelpRow): string {
  return i18n.t(row.labelKey);
}

/** A row whose label appears once on the page, so the row can be found by its text. */
function uniqueRow(predicate: (row: KeyboardShortcutHelpRow) => boolean): KeyboardShortcutHelpRow {
  const row = ROWS.find(
    (candidate) =>
      predicate(candidate) &&
      ROWS.filter((other) => label(other) === label(candidate)).length === 1,
  );
  if (!row) throw new Error("No shortcut row matches");
  return row;
}

function bindingId(row: KeyboardShortcutHelpRow): string {
  const id = getBindingIdForAction(row.id, PLATFORM);
  if (id === null) throw new Error(`${row.id} has no binding`);
  return id;
}

function rowText(view: ReturnType<typeof render>, row: KeyboardShortcutHelpRow): string {
  return view.getByText(label(row)).parentElement?.textContent ?? "";
}

function press(init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  fireEvent(window, event);
  return event;
}

const BOUND = uniqueRow(
  (row) =>
    getBindingIdForAction(row.id, PLATFORM) !== null &&
    getDefaultKeysForAction(row.id, PLATFORM) !== null,
);

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.isNative = false;
  mocks.focused = true;
  mocks.overrides = {};
  useKeyboardShortcutsStore.setState({ capturingShortcut: false });
  await i18n.changeLanguage("en");
});
afterEach(() => {
  cleanup();
  useKeyboardShortcutsStore.setState({ capturingShortcut: false });
});

describe("KeyboardShortcutsSection", () => {
  it("lists every shortcut for this platform under its section", () => {
    const view = render(<KeyboardShortcutsSection />);
    for (const section of SECTIONS) {
      expect(view.getAllByText(i18n.t(section.titleKey)).length).toBeGreaterThan(0);
    }
    for (const row of ROWS) {
      expect(view.getAllByText(label(row)).length).toBeGreaterThan(0);
    }
  });

  it("shows a shortcut's current keys and offers to rebind and clear, but not reset, a default", () => {
    const view = render(<KeyboardShortcutsSection />);
    const defaultKeys = getDefaultKeysForAction(BOUND.id, PLATFORM) ?? [];
    expect(rowText(view, BOUND)).toContain(
      defaultKeys.map((combo) => combo.join("+")).join(" then "),
    );
    expect(view.getByTestId(`shortcut-actions-${BOUND.id}`).getAttribute("aria-label")).toBe(
      `Actions for ${label(BOUND)}`,
    );
    expect(view.getByTestId(`shortcut-bind-${BOUND.id}`).textContent).toBe("Rebind");
    expect(view.getByTestId(`shortcut-clear-${BOUND.id}`).textContent).toBe("Clear");
    expect(view.queryByTestId(`shortcut-reset-${BOUND.id}`)).toBeNull();
    expect(view.queryByText("Reset all")).toBeNull();
  });

  it("says the feature is desktop-only on a phone", () => {
    mocks.isNative = true;
    const view = render(<KeyboardShortcutsSection />);
    expect(view.container.textContent).toBe(
      "ShortcutsKeyboard shortcuts are only available on desktop",
    );
  });

  describe("overrides", () => {
    it("shows the overridden keys and lets the override be reset", () => {
      mocks.overrides = { [bindingId(BOUND)]: "Ctrl+Alt+J" };
      const view = render(<KeyboardShortcutsSection />);
      expect(rowText(view, BOUND)).toMatch(/J/);
      fireEvent.click(view.getByTestId(`shortcut-reset-${BOUND.id}`));
      expect(mocks.removeOverride).toHaveBeenCalledExactlyOnceWith(bindingId(BOUND));
    });

    it("clears a shortcut", () => {
      const view = render(<KeyboardShortcutsSection />);
      fireEvent.click(view.getByTestId(`shortcut-clear-${BOUND.id}`));
      expect(mocks.clearOverride).toHaveBeenCalledExactlyOnceWith(bindingId(BOUND));
    });

    it("shows a cleared shortcut as not set, with bind and reset but nothing to clear", () => {
      mocks.overrides = { [bindingId(BOUND)]: null };
      const view = render(<KeyboardShortcutsSection />);
      expect(rowText(view, BOUND)).toContain("Not set");
      expect(view.getByTestId(`shortcut-bind-${BOUND.id}`).textContent).toBe("Bind");
      expect(view.queryByTestId(`shortcut-clear-${BOUND.id}`)).toBeNull();
      expect(view.getByTestId(`shortcut-reset-${BOUND.id}`).textContent).toBe("Reset to default");
    });

    it("resets every override at once", () => {
      mocks.overrides = { [bindingId(BOUND)]: "Ctrl+Alt+J" };
      const view = render(<KeyboardShortcutsSection />);
      expect(view.getAllByText("Reset all")).toHaveLength(1);
      fireEvent.click(view.getByText("Reset all"));
      expect(mocks.resetAll).toHaveBeenCalledOnce();
    });
  });

  describe("capturing a new shortcut", () => {
    function startCapture(view: ReturnType<typeof render>) {
      fireEvent.click(view.getByTestId(`shortcut-bind-${BOUND.id}`));
    }

    it("prompts for keys and tells the app and the desktop menu that capture is on", () => {
      const view = render(<KeyboardShortcutsSection />);
      startCapture(view);
      expect(rowText(view, BOUND)).toBe(`${label(BOUND)}Press shortcut...Cancel`);
      expect(useKeyboardShortcutsStore.getState().capturingShortcut).toBe(true);
      expect(mocks.menuCapturing).toHaveBeenCalledExactlyOnceWith(true);
      // Only the row being captured changes.
      expect(view.queryByTestId(`shortcut-actions-${BOUND.id}`)).toBeNull();
      expect(view.getAllByText("Cancel")).toHaveLength(1);
    });

    it("records a pressed combination, swallowing the key event, and saves it on Done", () => {
      const view = render(<KeyboardShortcutsSection />);
      startCapture(view);
      const event = press({ key: "k", code: "KeyK", metaKey: true });
      expect(event.defaultPrevented).toBe(true);
      expect(rowText(view, BOUND)).toMatch(/K.*DoneCancel$/);

      fireEvent.click(view.getByText("Done"));
      expect(mocks.setOverride).toHaveBeenCalledExactlyOnceWith(bindingId(BOUND), "Cmd+K");
      expect(useKeyboardShortcutsStore.getState().capturingShortcut).toBe(false);
      expect(mocks.menuCapturing).toHaveBeenLastCalledWith(false);
      expect(view.getByTestId(`shortcut-actions-${BOUND.id}`)).toBeTruthy();
    });

    it("records a sequence of combinations as one chord", () => {
      const view = render(<KeyboardShortcutsSection />);
      startCapture(view);
      press({ key: "k", code: "KeyK", ctrlKey: true });
      press({ key: "s", code: "KeyS" });
      expect(rowText(view, BOUND)).toContain(" then ");
      fireEvent.click(view.getByText("Done"));
      expect(mocks.setOverride).toHaveBeenCalledExactlyOnceWith(bindingId(BOUND), "Ctrl+K S");
    });

    it("previews held modifiers without recording them as a combination", () => {
      const view = render(<KeyboardShortcutsSection />);
      startCapture(view);
      press({ key: "Shift", code: "ShiftLeft", shiftKey: true });
      expect(rowText(view, BOUND)).not.toContain("Press shortcut...");
      expect(view.queryByText("Done")).toBeNull();

      press({ key: "P", code: "KeyP", shiftKey: true });
      fireEvent.click(view.getByText("Done"));
      expect(mocks.setOverride).toHaveBeenCalledExactlyOnceWith(bindingId(BOUND), "Shift+P");
    });

    it("removes the last recorded combination on Backspace", () => {
      const view = render(<KeyboardShortcutsSection />);
      startCapture(view);
      press({ key: "k", code: "KeyK", ctrlKey: true });
      press({ key: "s", code: "KeyS" });
      press({ key: "Backspace", code: "Backspace" });
      fireEvent.click(view.getByText("Done"));
      expect(mocks.setOverride).toHaveBeenCalledExactlyOnceWith(bindingId(BOUND), "Ctrl+K");
    });

    it("returns to the prompt when Backspace removes the only combination", () => {
      const view = render(<KeyboardShortcutsSection />);
      startCapture(view);
      press({ key: "k", code: "KeyK", ctrlKey: true });
      press({ key: "Backspace", code: "Backspace" });
      press({ key: "Backspace", code: "Backspace" });
      expect(rowText(view, BOUND)).toBe(`${label(BOUND)}Press shortcut...Cancel`);
    });

    it("discards the recording on Cancel", () => {
      const view = render(<KeyboardShortcutsSection />);
      startCapture(view);
      press({ key: "k", code: "KeyK", metaKey: true });
      fireEvent.click(view.getByText("Cancel"));
      expect(mocks.setOverride).not.toHaveBeenCalled();
      expect(useKeyboardShortcutsStore.getState().capturingShortcut).toBe(false);
      expect(view.getByTestId(`shortcut-actions-${BOUND.id}`)).toBeTruthy();

      // Keys pressed after capture ended are left alone.
      expect(press({ key: "k", code: "KeyK", metaKey: true }).defaultPrevented).toBe(false);
    });

    it("stops capturing when the settings screen loses focus", () => {
      const view = render(<KeyboardShortcutsSection />);
      startCapture(view);
      mocks.focused = false;
      view.rerender(<KeyboardShortcutsSection />);
      expect(useKeyboardShortcutsStore.getState().capturingShortcut).toBe(false);
      expect(view.getByTestId(`shortcut-actions-${BOUND.id}`)).toBeTruthy();
    });

    it("stops capturing when the section goes away mid-capture", () => {
      const view = render(<KeyboardShortcutsSection />);
      startCapture(view);
      view.unmount();
      expect(useKeyboardShortcutsStore.getState().capturingShortcut).toBe(false);
      expect(mocks.menuCapturing).toHaveBeenLastCalledWith(false);
      expect(press({ key: "k", code: "KeyK", metaKey: true }).defaultPrevented).toBe(false);
    });
  });
});
