// @vitest-environment jsdom
import React, { type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { useKeyboardShortcutsStore } from "@/stores/keyboard-shortcuts-store";
import { KeyboardShortcutsDialog } from "./keyboard-shortcuts-dialog";

const env = vi.hoisted(() => ({
  overrides: {} as Record<string, string | null>,
  shortcutOs: "mac" as "mac" | "non-mac",
  isDesktopApp: false,
  searchResetKeys: [] as Array<number | undefined>,
}));

vi.mock("@/hooks/use-keyboard-shortcut-overrides", () => ({
  useKeyboardShortcutOverrides: () => ({ overrides: env.overrides }),
}));
vi.mock("@/utils/shortcut-platform", () => ({ getShortcutOs: () => env.shortcutOs }));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  getIsElectronRuntime: () => env.isDesktopApp,
}));
vi.mock("@/components/ui/shortcut", () => ({
  Shortcut: ({ chord }: { chord: string[][] }) => (
    <kbd>{chord.map((combo) => combo.join("+")).join(" ")}</kbd>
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
    header: {
      title: string;
      search: { onChange: (value: string) => void; resetKey?: number; placeholder?: string };
    };
    children: ReactNode;
    onClose: () => void;
    testID?: string;
  }) => {
    env.searchResetKeys.push(header.search.resetKey);
    return visible ? (
      <section data-testid={testID}>
        <h1>{header.title}</h1>
        <input
          key={header.search.resetKey}
          placeholder={header.search.placeholder}
          onChange={(event) => header.search.onChange(event.target.value)}
        />
        {children}
        <button type="button" onClick={onClose}>
          Dismiss sheet
        </button>
      </section>
    ) : null;
  },
}));

const row = (id: string) => screen.queryByTestId(`shortcut-help-row-${id}`);
const search = (value: string) =>
  fireEvent.change(screen.getByPlaceholderText("Search shortcuts"), { target: { value } });
const openDialog = () =>
  act(() => useKeyboardShortcutsStore.getState().setShortcutsDialogOpen(true));

beforeEach(async () => {
  vi.stubGlobal("React", React);
  env.overrides = {};
  env.shortcutOs = "mac";
  env.isDesktopApp = false;
  env.searchResetKeys = [];
  await i18n.changeLanguage("en");
});

afterEach(() => {
  cleanup();
  act(() => useKeyboardShortcutsStore.getState().setShortcutsDialogOpen(false));
  vi.unstubAllGlobals();
});

describe("KeyboardShortcutsDialog", () => {
  it("stays closed until the shortcuts dialog is requested, and closes through the store", () => {
    render(<KeyboardShortcutsDialog />);
    expect(screen.queryByTestId("keyboard-shortcuts-dialog")).toBeNull();

    openDialog();
    expect(screen.getByRole("heading").textContent).toBe("Shortcuts");

    fireEvent.click(screen.getByText("Dismiss sheet"));
    expect(useKeyboardShortcutsStore.getState().shortcutsDialogOpen).toBe(false);
    expect(screen.queryByTestId("keyboard-shortcuts-dialog")).toBeNull();
  });

  it("lists each shortcut with the keys for the current platform", () => {
    render(<KeyboardShortcutsDialog />);
    openDialog();
    const settings = row("toggle-settings") as HTMLElement;
    expect(within(settings).getByText("Toggle settings")).toBeTruthy();
    const macKeys = settings.querySelector("kbd")?.textContent;
    expect(macKeys).toContain(",");

    cleanup();
    env.shortcutOs = "non-mac";
    render(<KeyboardShortcutsDialog />);
    const otherKeys = row("toggle-settings")?.querySelector("kbd")?.textContent;
    expect(otherKeys).toContain(",");
    expect(otherKeys).not.toBe(macKeys);
  });

  it("explains when a shortcut only works outside text fields", () => {
    render(<KeyboardShortcutsDialog />);
    openDialog();
    const shortcuts = row("show-shortcuts") as HTMLElement;
    expect(shortcuts.textContent).toContain("Show keyboard shortcuts");
    expect(shortcuts.textContent).toContain(
      "Available when focus is not in a text field or terminal.",
    );
    expect(shortcuts.querySelector("kbd")?.textContent).toBe("?");
  });

  it("shows the user's own binding, and no keys for a shortcut they unassigned", () => {
    env.overrides = {
      "settings-toggle-cmd-comma-mac": null,
    };
    render(<KeyboardShortcutsDialog />);
    openDialog();
    const settings = row("toggle-settings") as HTMLElement;
    expect(settings.querySelector("kbd")).toBeNull();
    expect(within(settings).getByText("Not set")).toBeTruthy();
  });

  it("filters shortcuts by label and reports an empty search", () => {
    render(<KeyboardShortcutsDialog />);
    openDialog();
    const total = screen.getAllByTestId(/^shortcut-help-row-/).length;

    search("toggle settings");
    const matches = screen.getAllByTestId(/^shortcut-help-row-/);
    expect(matches.length).toBeLessThan(total);
    expect(row("toggle-settings")).not.toBeNull();
    expect(screen.queryByText("No results found")).toBeNull();

    search("zzzz-no-such-shortcut");
    expect(screen.queryAllByTestId(/^shortcut-help-row-/)).toHaveLength(0);
    expect(screen.getByText("No results found")).toBeTruthy();
  });

  it("starts with an empty search each time it is reopened", () => {
    render(<KeyboardShortcutsDialog />);
    openDialog();
    const total = screen.getAllByTestId(/^shortcut-help-row-/).length;
    search("toggle settings");

    fireEvent.click(screen.getByText("Dismiss sheet"));
    openDialog();
    expect(screen.getAllByTestId(/^shortcut-help-row-/)).toHaveLength(total);
    expect((screen.getByPlaceholderText("Search shortcuts") as HTMLInputElement).value).toBe("");
    // The search box is told to reset when the dialog's open state flips.
    expect(new Set(env.searchResetKeys)).toEqual(new Set([0, 1]));
  });
});
