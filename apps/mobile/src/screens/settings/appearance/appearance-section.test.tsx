/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSettings } from "@/hooks/use-settings";
import { DEFAULT_CLIENT_SETTINGS } from "@/hooks/use-settings/storage";
import { i18n } from "@/i18n/i18next";
import { DEFAULT_MONO_FONT_STACK, PLUGIN_THEME_PREFERENCE } from "@/styles/theme";
import { AppearancePreview } from "./appearance-preview";
import { AppearanceSection } from "./appearance-section";
import { CHANGED_LINE_INDICES, PREVIEW_AFTER, PREVIEW_BEFORE } from "./preview-snippet";

type SettingsPatch = Partial<AppSettings>;
type SettingsUpdate = SettingsPatch | ((current: AppSettings) => SettingsPatch);

const mocks = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  saved: [] as unknown[],
  shortcutKeys: {} as Record<string, string[][]>,
}));

function updateSettings(update: SettingsUpdate): Promise<void> {
  const patch =
    typeof update === "function" ? update(mocks.settings as unknown as AppSettings) : update;
  mocks.saved.push(patch);
  mocks.settings = { ...mocks.settings, ...patch };
  return Promise.resolve();
}

vi.mock("@/hooks/use-settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-settings")>()),
  useAppSettings: () => ({ settings: mocks.settings, updateSettings }),
}));
vi.mock("@/hooks/use-shortcut-keys", () => ({
  useShortcutKeys: (actionId: string | null) =>
    actionId ? (mocks.shortcutKeys[actionId] ?? null) : null,
}));
vi.mock("@/components/ui/shortcut", () => ({
  Shortcut: ({ chord }: { chord: string[][] }) => (
    <kbd>{chord.map((combo) => combo.join("+")).join(" ")}</kbd>
  ),
}));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: React.PropsWithChildren) => <div role="group">{children}</div>,
  DropdownMenuTrigger: ({
    children,
    accessibilityLabel,
  }: React.PropsWithChildren<{ accessibilityLabel: string }>) => (
    <div role="combobox" aria-label={accessibilityLabel}>
      {children}
    </div>
  ),
  DropdownMenuContent: ({ children }: React.PropsWithChildren) => <div role="menu">{children}</div>,
  DropdownMenuSeparator: () => <hr />,
  DropdownMenuItem: ({
    children,
    selected,
    onSelect,
  }: React.PropsWithChildren<{ selected?: boolean; onSelect: () => void }>) => (
    <button role="menuitemradio" aria-checked={selected === true} onClick={onSelect}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
    testID,
    accessibilityLabel,
  }: React.PropsWithChildren<{
    onPress?: () => void;
    disabled?: boolean;
    testID?: string;
    accessibilityLabel?: string;
  }>) => (
    <button
      data-testid={testID}
      aria-label={accessibilityLabel}
      disabled={disabled}
      onClick={onPress}
    >
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/switch", () => ({
  Switch: ({
    value,
    onValueChange,
    accessibilityLabel,
    testID,
  }: {
    value: boolean;
    onValueChange: (next: boolean) => void;
    accessibilityLabel?: string;
    testID?: string;
  }) => (
    <button
      role="switch"
      aria-checked={value}
      aria-label={accessibilityLabel}
      data-testid={testID}
      onClick={() => onValueChange(!value)}
    />
  ),
}));

function saved(): unknown[] {
  return mocks.saved;
}

function input(view: ReturnType<typeof render>, label: string): HTMLInputElement {
  return view.getByLabelText(label) as HTMLInputElement;
}

function typeAndBlur(element: HTMLInputElement, value: string) {
  fireEvent.change(element, { target: { value } });
  fireEvent.blur(element);
}

function menuFor(view: ReturnType<typeof render>, triggerLabel: string): HTMLElement {
  const group = view.getByRole("combobox", { name: triggerLabel }).closest('[role="group"]');
  if (!(group instanceof HTMLElement)) throw new Error(`No menu for ${triggerLabel}`);
  return group;
}

function choose(view: ReturnType<typeof render>, triggerLabel: string, option: string) {
  const item = Array.from(menuFor(view, triggerLabel).querySelectorAll("button")).find(
    (button) => button.textContent === option,
  );
  if (!item) throw new Error(`No option ${option} in ${triggerLabel}`);
  fireEvent.click(item);
}

function checkedOptions(view: ReturnType<typeof render>, triggerLabel: string): string[] {
  return Array.from(menuFor(view, triggerLabel).querySelectorAll('[aria-checked="true"]')).map(
    (item) => item.textContent ?? "",
  );
}

beforeEach(async () => {
  mocks.settings = { ...DEFAULT_CLIENT_SETTINGS };
  mocks.saved = [];
  mocks.shortcutKeys = {};
  await i18n.changeLanguage("en");
});
afterEach(() => cleanup());

describe("AppearanceSection", () => {
  describe("theme", () => {
    it("shows the saved theme and marks it in the menu", () => {
      mocks.settings.theme = "midnight";
      const view = render(<AppearanceSection />);
      expect(view.getByRole("combobox", { name: "Theme: Midnight" })).toBeTruthy();
      expect(checkedOptions(view, "Theme: Midnight")).toEqual(["Midnight"]);
    });

    it("offers every built-in theme, with the variants set apart from the primary choices", () => {
      const view = render(<AppearanceSection />);
      const menu = menuFor(view, "Theme: System");
      expect(Array.from(menu.querySelectorAll("button")).map((item) => item.textContent)).toEqual([
        "Light",
        "Dark",
        "System",
        "Zinc",
        "Midnight",
        "Claude",
        "Ghostty",
        "Pure black",
      ]);
      const separator = menu.querySelector("hr");
      expect(separator?.previousElementSibling?.textContent).toBe("System");
      expect(separator?.nextElementSibling?.textContent).toBe("Zinc");
      expect(menu.querySelectorAll("hr")).toHaveLength(1);
    });

    it("saves the picked theme", () => {
      const view = render(<AppearanceSection />);
      choose(view, "Theme: System", "Dark");
      expect(saved()).toEqual([{ theme: "dark" }]);
    });

    it("shows the fallback theme for a plugin theme that is no longer installed", () => {
      mocks.settings.theme = PLUGIN_THEME_PREFERENCE;
      const view = render(<AppearanceSection />);
      expect(checkedOptions(view, "Theme: System")).toEqual(["System"]);
    });
  });

  describe("detail level", () => {
    it("toggles reasoning expansion and the chat outline", () => {
      mocks.settings.autoExpandReasoning = false;
      mocks.settings.chatOutlineEnabled = true;
      const view = render(<AppearanceSection />);
      const reasoning = view.getByRole("switch", { name: "Always expand reasoning" });
      const outline = view.getByRole("switch", { name: "Chat outline" });
      expect(reasoning.getAttribute("aria-checked")).toBe("false");
      expect(outline.getAttribute("aria-checked")).toBe("true");

      fireEvent.click(reasoning);
      fireEvent.click(outline);
      expect(saved()).toEqual([{ autoExpandReasoning: true }, { chatOutlineEnabled: false }]);
    });

    it("saves the picked tool call display", () => {
      mocks.settings.toolCallDetailLevel = "detailed";
      const view = render(<AppearanceSection />);
      const trigger = "Select tool call display (Full detail)";
      expect(checkedOptions(view, trigger)).toEqual(["Full detail"]);
      choose(view, trigger, "Summary");
      expect(saved()).toEqual([{ toolCallDetailLevel: "overview" }]);
    });
  });

  describe("font families", () => {
    it("saves a trimmed interface font when the field loses focus", () => {
      const view = render(<AppearanceSection />);
      typeAndBlur(input(view, "Interface font family"), "  Inter, sans-serif ");
      expect(saved()).toEqual([{ uiFontFamily: "Inter, sans-serif" }]);
    });

    it("saves the code font on submit", () => {
      const view = render(<AppearanceSection />);
      const field = input(view, "Code font family");
      fireEvent.change(field, { target: { value: "Fira Code" } });
      fireEvent.keyDown(field, { key: "Enter" });
      expect(saved()).toEqual([{ monoFontFamily: "Fira Code" }]);
    });

    it("clears a font back to the system default when the field is emptied", () => {
      mocks.settings.monoFontFamily = "Fira Code";
      const view = render(<AppearanceSection />);
      expect(input(view, "Code font family").value).toBe("Fira Code");
      typeAndBlur(input(view, "Code font family"), "   ");
      expect(saved()).toEqual([{ monoFontFamily: "" }]);
    });

    it("does not save a font family that is unchanged", () => {
      mocks.settings.uiFontFamily = "Inter";
      mocks.settings.monoFontFamily = "Fira Code";
      const view = render(<AppearanceSection />);
      typeAndBlur(input(view, "Interface font family"), " Inter ");
      typeAndBlur(input(view, "Code font family"), "Fira Code ");
      expect(saved()).toEqual([]);
    });

    it.each(["Interface font family", "Code font family"])(
      "rejects a %s that would break the CSS declaration",
      (label) => {
        const view = render(<AppearanceSection />);
        typeAndBlur(input(view, label), "Inter; color: red");
        expect(saved()).toEqual([]);
      },
    );
  });

  describe("font sizes", () => {
    it.each([
      ["Interface font size", "uiBaseFontSize", "18", 18],
      ["Content font size", "contentFontSize", "12", 12],
      ["Code font size", "codeFontSize", "16", 16],
    ])("saves a new %s on blur", (label, key, typed, expected) => {
      const view = render(<AppearanceSection />);
      typeAndBlur(input(view, label), typed);
      expect(saved()).toEqual([{ [key]: expected }]);
    });

    it("ignores anything that is not a digit", () => {
      const view = render(<AppearanceSection />);
      typeAndBlur(input(view, "Interface font size"), "1a.8px");
      expect(saved()).toEqual([{ uiBaseFontSize: 18 }]);
    });

    it.each([
      ["Interface font size", "uiBaseFontSize", "99", 21],
      ["Interface font size", "uiBaseFontSize", "3", 10],
      ["Code font size", "codeFontSize", "40", 22],
      ["Code font size", "codeFontSize", "1", 9],
    ])("clamps %s %s to the supported range", (label, key, typed, expected) => {
      const view = render(<AppearanceSection />);
      typeAndBlur(input(view, label), typed);
      expect(saved()).toEqual([{ [key]: expected }]);
    });

    it("keeps the saved size when the field is left empty or unchanged", () => {
      mocks.settings.contentFontSize = 15;
      const view = render(<AppearanceSection />);
      expect(input(view, "Content font size").value).toBe("15");
      typeAndBlur(input(view, "Content font size"), "");
      typeAndBlur(input(view, "Content font size"), "15");
      expect(saved()).toEqual([]);
    });

    it("saves on submit as well as on blur", () => {
      const view = render(<AppearanceSection />);
      const field = input(view, "Content font size");
      fireEvent.change(field, { target: { value: "17" } });
      fireEvent.keyDown(field, { key: "Enter" });
      expect(saved()).toEqual([{ contentFontSize: 17 }]);
    });
  });

  describe("live preview", () => {
    function contentSample(view: ReturnType<typeof render>): HTMLElement {
      return view.getByText("Readable content and code preview");
    }
    function firstCodeLine(view: ReturnType<typeof render>): HTMLElement {
      const line = view.getByText(PREVIEW_BEFORE[0], { exact: false }).closest("[dir]");
      if (!(line instanceof HTMLElement)) throw new Error("No code line");
      return line;
    }

    it("follows the content size while it is being typed, before anything is saved", () => {
      const view = render(<AppearanceSection />);
      fireEvent.change(input(view, "Content font size"), { target: { value: "20" } });
      expect(contentSample(view).style.fontSize).toBe("20px");
      expect(contentSample(view).style.lineHeight).toBe("28px");
      expect(saved()).toEqual([]);
    });

    it("falls back to the theme's content size while the field is empty", () => {
      const themed = render(<AppearancePreview />);
      const themeFontSize = contentSample(themed).style.fontSize;
      themed.unmount();

      const view = render(<AppearanceSection />);
      fireEvent.change(input(view, "Content font size"), { target: { value: "20" } });
      expect(contentSample(view).style.fontSize).toBe("20px");
      fireEvent.change(input(view, "Content font size"), { target: { value: "" } });
      expect(contentSample(view).style.fontSize).toBe(themeFontSize);
    });

    it("follows the code font and size while they are being typed", () => {
      const view = render(<AppearanceSection />);
      fireEvent.change(input(view, "Code font family"), { target: { value: "Fira Code" } });
      fireEvent.change(input(view, "Code font size"), { target: { value: "20" } });
      const line = firstCodeLine(view);
      expect(line.style.fontFamily).toContain("Fira Code");
      expect(line.style.fontSize).toBe("20px");
      expect(line.style.lineHeight).toBe("30px");
      expect(saved()).toEqual([]);
    });
  });

  describe("content width", () => {
    it("shows the default width with nothing to reset", () => {
      const view = render(<AppearanceSection />);
      expect(input(view, "Content width in pixels").value).toBe("820");
      expect(view.queryByRole("button", { name: "Reset content width to default" })).toBeNull();
    });

    it("saves a typed width", () => {
      const view = render(<AppearanceSection />);
      typeAndBlur(input(view, "Content width in pixels"), "1000");
      expect(saved()).toEqual([{ contentMaxWidth: 1000 }]);
    });

    it("clamps the width and writes the saved value back into the field", () => {
      const view = render(<AppearanceSection />);
      const field = input(view, "Content width in pixels");
      typeAndBlur(field, "100");
      expect(saved()).toEqual([{ contentMaxWidth: 600 }]);
      expect(field.value).toBe("600");
    });

    it("keeps following the default when the default width is typed", () => {
      const view = render(<AppearanceSection />);
      typeAndBlur(input(view, "Content width in pixels"), "820");
      expect(saved()).toEqual([]);
    });

    it("restores the field when it is left with something that is not a number", () => {
      const view = render(<AppearanceSection />);
      const field = input(view, "Content width in pixels");
      typeAndBlur(field, "wide");
      expect(saved()).toEqual([]);
      expect(field.value).toBe("820");
    });

    it("resets a custom width to the default", () => {
      mocks.settings.contentMaxWidth = 1200;
      const view = render(<AppearanceSection />);
      const field = input(view, "Content width in pixels");
      expect(field.value).toBe("1200");

      fireEvent.click(view.getByRole("button", { name: "Reset content width to default" }));
      expect(saved()).toEqual([{ contentMaxWidth: null }]);

      view.rerender(<AppearanceSection />);
      expect(field.value).toBe("820");
      expect(view.queryByRole("button", { name: "Reset content width to default" })).toBeNull();
    });
  });

  describe("syntax theme", () => {
    it("saves the picked highlight theme", () => {
      mocks.settings.syntaxTheme = "github";
      const view = render(<AppearanceSection />);
      expect(checkedOptions(view, "Highlight theme: GitHub")).toEqual(["GitHub"]);
      choose(view, "Highlight theme: GitHub", "Tokyo Night");
      expect(saved()).toEqual([{ syntaxTheme: "tokyo-night" }]);
    });

    it("shows the raw id for a syntax theme this build does not know", () => {
      mocks.settings.syntaxTheme = "retired-theme";
      const view = render(<AppearanceSection />);
      expect(view.getByRole("combobox", { name: "Highlight theme: retired-theme" })).toBeTruthy();
    });
  });

  describe("sidebar items", () => {
    function rowOrder(view: ReturnType<typeof render>): string[] {
      return Array.from(view.container.querySelectorAll('[data-testid^="sidebar-nav-item-"]')).map(
        (row) => row.getAttribute("data-testid")?.replace("sidebar-nav-item-", "") ?? "",
      );
    }
    function savedOrder(): string[] {
      const patch = saved().at(-1) as { sidebarNavItems: { key: string }[] };
      return patch.sidebarNavItems.map((item) => item.key);
    }

    it("lists every top-level sidebar item with its label and shortcut", () => {
      mocks.shortcutKeys = { "new-workspace": [["mod", "N"]] };
      const view = render(<AppearanceSection />);
      const order = rowOrder(view);
      expect([...order].sort()).toEqual(
        ["history", "new-workspace", "schedules", "search", "shared", "tasks"].sort(),
      );
      expect(view.getByTestId("sidebar-nav-item-new-workspace").textContent).toBe(
        "New workspacemod+N",
      );
      expect(view.getByTestId("sidebar-nav-item-history").textContent).toBe("History");
    });

    it("moves an item down and up, saving the new order", () => {
      const view = render(<AppearanceSection />);
      const [first, second, third] = rowOrder(view);

      fireEvent.click(view.getByTestId(`sidebar-nav-move-down-${first}`));
      expect(savedOrder().slice(0, 3)).toEqual([second, first, third]);

      view.rerender(<AppearanceSection />);
      expect(rowOrder(view).slice(0, 3)).toEqual([second, first, third]);
      fireEvent.click(view.getByTestId(`sidebar-nav-move-up-${third}`));
      expect(savedOrder().slice(0, 3)).toEqual([second, third, first]);
    });

    it("cannot move the first item up or the last item down", () => {
      const view = render(<AppearanceSection />);
      const order = rowOrder(view);
      const first = order[0];
      const last = order.at(-1);
      const disabled = (testId: string) => (view.getByTestId(testId) as HTMLButtonElement).disabled;
      expect(disabled(`sidebar-nav-move-up-${first}`)).toBe(true);
      expect(disabled(`sidebar-nav-move-down-${first}`)).toBe(false);
      expect(disabled(`sidebar-nav-move-up-${last}`)).toBe(false);
      expect(disabled(`sidebar-nav-move-down-${last}`)).toBe(true);
    });

    it("hides and shows an item", () => {
      const view = render(<AppearanceSection />);
      const toggle = view.getByTestId("sidebar-nav-toggle-history");
      expect(toggle.getAttribute("aria-label")).toBe("History");
      const wasVisible = toggle.getAttribute("aria-checked") === "true";

      fireEvent.click(toggle);
      const patch = saved().at(-1) as { sidebarNavItems: { key: string; visible: boolean }[] };
      expect(patch.sidebarNavItems.find((item) => item.key === "history")?.visible).toBe(
        !wasVisible,
      );

      view.rerender(<AppearanceSection />);
      expect(view.getByTestId("sidebar-nav-toggle-history").getAttribute("aria-checked")).toBe(
        String(!wasVisible),
      );
    });
  });
});

describe("AppearancePreview", () => {
  function codeLines(view: ReturnType<typeof render>): string[] {
    const card = view.getByRole("img");
    return Array.from(card.children)
      .slice(1)
      .map((row) => row.textContent ?? "");
  }

  it("renders the snippet as a unified diff: context once, changed lines removed then added", () => {
    const view = render(<AppearancePreview />);
    expect(view.getByRole("img").getAttribute("aria-label")).toBe(
      "Live preview of content typography, syntax theme, and code font",
    );
    const expected = PREVIEW_BEFORE.flatMap((line, index) =>
      CHANGED_LINE_INDICES.has(index) ? [`- ${line}`, `+ ${PREVIEW_AFTER[index]}`] : [`  ${line}`],
    );
    expect(codeLines(view)).toEqual(expected);
  });

  function typography(view: ReturnType<typeof render>) {
    const sample = view.getByText("Readable content and code preview");
    const line = view.getByText(PREVIEW_BEFORE[0], { exact: false }).closest("[dir]");
    if (!(line instanceof HTMLElement)) throw new Error("No code line");
    return {
      contentSize: sample.style.fontSize,
      codeSize: line.style.fontSize,
      codeFamily: line.style.fontFamily,
    };
  }
  function themeTypography() {
    const themed = render(<AppearancePreview />);
    const result = typography(themed);
    themed.unmount();
    return result;
  }

  it("applies draft sizes and the draft code font on top of the theme", () => {
    const view = render(
      <AppearancePreview
        overrides={{ contentFontSize: 19, codeFontSize: 14, monoFontFamily: " Fira Code " }}
      />,
    );
    const result = typography(view);
    expect(result.contentSize).toBe("19px");
    expect(result.codeSize).toBe("14px");
    expect(result.codeFamily).toContain("Fira Code");
  });

  it("resolves an emptied code font draft to the default code font stack", () => {
    const explicit = render(
      <AppearancePreview overrides={{ monoFontFamily: DEFAULT_MONO_FONT_STACK }} />,
    );
    const defaultFamily = typography(explicit).codeFamily;
    explicit.unmount();
    expect(defaultFamily).not.toBe("");

    const view = render(<AppearancePreview overrides={{ monoFontFamily: "  " }} />);
    expect(typography(view).codeFamily).toBe(defaultFamily);
  });

  it("ignores a size draft that is not a finite number", () => {
    const theme = themeTypography();
    const view = render(
      <AppearancePreview overrides={{ codeFontSize: Number.NaN, contentFontSize: Infinity }} />,
    );
    expect(typography(view)).toEqual(theme);
  });
});

describe("preview snippet", () => {
  it("keeps before and after aligned line for line, differing only on the changed lines", () => {
    expect(PREVIEW_AFTER).toHaveLength(PREVIEW_BEFORE.length);
    PREVIEW_BEFORE.forEach((line, index) => {
      expect(line === PREVIEW_AFTER[index]).toBe(!CHANGED_LINE_INDICES.has(index));
    });
  });
});
