/** @vitest-environment jsdom */
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveContentMaxWidth } from "@/hooks/use-settings";
import { AppearanceProvider } from "./provider";

interface AppearanceSettings {
  theme: string;
  uiFontFamily: string;
  monoFontFamily: string;
  uiBaseFontSize: number;
  contentFontSize: number;
  codeFontSize: number;
  contentMaxWidth: number | null;
  syntaxTheme: string;
}

const DEFAULT_SETTINGS: AppearanceSettings = {
  theme: "light",
  uiFontFamily: "",
  monoFontFamily: "",
  uiBaseFontSize: 14,
  contentFontSize: 15,
  codeFontSize: 12,
  contentMaxWidth: null,
  syntaxTheme: "one",
};

const mocks = vi.hoisted(() => ({
  settings: null as unknown,
  isLoading: false,
  setAdaptiveThemes: vi.fn(),
  setTheme: vi.fn(),
  applyAppearance: vi.fn(),
  unsubscribe: vi.fn(),
  subscribeToSystemTheme: vi.fn(),
}));

vi.mock("@/hooks/use-settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-settings")>()),
  useAppSettings: () => ({ settings: mocks.settings, isLoading: mocks.isLoading }),
}));
vi.mock("react-native-unistyles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-native-unistyles")>()),
  UnistylesRuntime: { setAdaptiveThemes: mocks.setAdaptiveThemes, setTheme: mocks.setTheme },
}));
vi.mock("./apply", () => ({ applyAppearance: mocks.applyAppearance }));
vi.mock("./system-theme-sync", () => ({ subscribeToSystemTheme: mocks.subscribeToSystemTheme }));

function setSettings(overrides: Partial<AppearanceSettings> = {}) {
  mocks.settings = { ...DEFAULT_SETTINGS, ...overrides };
}

function tree() {
  return (
    <AppearanceProvider>
      <span data-testid="app">app</span>
    </AppearanceProvider>
  );
}

beforeEach(() => {
  mocks.isLoading = false;
  setSettings();
  mocks.setAdaptiveThemes.mockReset();
  mocks.setTheme.mockReset();
  mocks.applyAppearance.mockReset();
  mocks.unsubscribe.mockReset();
  mocks.subscribeToSystemTheme.mockReset().mockReturnValue(mocks.unsubscribe);
});

afterEach(() => {
  cleanup();
});

describe("AppearanceProvider", () => {
  it("holds the app back until the stored appearance has been applied", () => {
    mocks.isLoading = true;
    const view = render(tree());

    expect(screen.queryByTestId("app")).toBeNull();
    expect(mocks.applyAppearance).not.toHaveBeenCalled();
    expect(mocks.setTheme).not.toHaveBeenCalled();
    expect(mocks.subscribeToSystemTheme).not.toHaveBeenCalled();

    mocks.isLoading = false;
    view.rerender(tree());
    expect(screen.getByTestId("app").textContent).toBe("app");
    expect(mocks.applyAppearance).toHaveBeenCalledTimes(1);
  });

  it("applies a chosen theme and the user's fonts, sizes and width", () => {
    setSettings({
      theme: "dark",
      uiFontFamily: "Inter",
      monoFontFamily: "Fira Code",
      uiBaseFontSize: 15,
      contentFontSize: 17,
      codeFontSize: 13,
      contentMaxWidth: 960,
      syntaxTheme: "github",
    });
    render(tree());

    expect(mocks.setAdaptiveThemes).toHaveBeenCalledWith(false);
    expect(mocks.setTheme).toHaveBeenCalledWith("dark");
    expect(mocks.applyAppearance).toHaveBeenCalledWith({
      uiFontFamily: "Inter",
      monoFontFamily: "Fira Code",
      uiBaseFontSize: 15,
      contentFontSize: 17,
      codeFontSize: 13,
      contentMaxWidth: 960,
      syntaxTheme: "github",
    });
    // A fixed theme does not follow the system.
    expect(mocks.subscribeToSystemTheme).not.toHaveBeenCalled();
  });

  it("follows the system theme while set to auto and stops once a theme is chosen", () => {
    setSettings({ theme: "auto" });
    const view = render(tree());

    expect(mocks.setAdaptiveThemes).toHaveBeenCalledWith(true);
    expect(mocks.setTheme).not.toHaveBeenCalled();
    expect(mocks.subscribeToSystemTheme).toHaveBeenCalledTimes(1);
    expect(mocks.unsubscribe).not.toHaveBeenCalled();

    setSettings({ theme: "light" });
    view.rerender(tree());
    expect(mocks.unsubscribe).toHaveBeenCalledTimes(1);
    expect(mocks.setAdaptiveThemes).toHaveBeenLastCalledWith(false);
    expect(mocks.setTheme).toHaveBeenLastCalledWith("light");
  });

  it("stops following the system theme when unmounted", () => {
    setSettings({ theme: "auto" });
    const view = render(tree());

    view.unmount();

    expect(mocks.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("uses the default built-in theme underneath a plugin theme", () => {
    setSettings({ theme: "plugin" });
    render(tree());

    // The default preference is to follow the system.
    expect(mocks.setAdaptiveThemes).toHaveBeenCalledWith(true);
    expect(mocks.setTheme).not.toHaveBeenCalled();
    expect(mocks.subscribeToSystemTheme).not.toHaveBeenCalled();
  });

  it("falls back to the default content width and re-applies when a setting changes", () => {
    setSettings({ theme: "light", contentMaxWidth: null, codeFontSize: 12 });
    const view = render(tree());
    const defaultWidth = resolveContentMaxWidth({ contentMaxWidth: null });
    expect(mocks.applyAppearance.mock.calls[0]?.[0].contentMaxWidth).toBe(defaultWidth);

    view.rerender(tree());
    expect(mocks.applyAppearance).toHaveBeenCalledTimes(1);

    setSettings({ theme: "light", contentMaxWidth: null, codeFontSize: 14 });
    view.rerender(tree());
    expect(mocks.applyAppearance).toHaveBeenCalledTimes(2);
    expect(mocks.applyAppearance.mock.calls[1]?.[0]).toMatchObject({
      codeFontSize: 14,
      contentMaxWidth: defaultWidth,
    });
    expect(screen.getByTestId("app")).toBeTruthy();
  });
});
