/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { useBrowserPreferences } from "../preferences";
import { BrowserPreferencesSection } from "./browser-preferences-section";

vi.mock("@/components/settings", () => ({
  SettingsSection: ({ title, children }: React.PropsWithChildren<{ title: string }>) => (
    <section aria-label={title}>{children}</section>
  ),
  SettingsCard: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  SettingsRow: ({
    label,
    hint,
    error,
    children,
  }: React.PropsWithChildren<{ label: string; hint?: string; error?: string | null }>) => (
    <div>
      <span>{label}</span>
      <span>{hint}</span>
      {error ? <div role="alert">{error}</div> : null}
      {children}
    </div>
  ),
  SettingsSelect: ({
    label,
    value,
    options,
    onValueChange,
  }: {
    label: string;
    value: string;
    options: { value: string; label: string }[];
    onValueChange: (value: string) => void;
  }) => (
    <label>
      {label}
      <select value={value} onChange={(event) => onValueChange(event.target.value)}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  ),
  SettingsSwitch: ({
    label,
    value,
    onValueChange,
  }: {
    label: string;
    value: boolean;
    onValueChange: (value: boolean) => void;
  }) => (
    <label>
      {label}
      <input
        type="checkbox"
        checked={value}
        onChange={(event) => onValueChange(event.target.checked)}
      />
    </label>
  ),
}));

function engineSelect(label: string): HTMLSelectElement {
  return screen.getByLabelText(label) as HTMLSelectElement;
}

beforeEach(async () => {
  useBrowserPreferences.setState({ engine: "Bing", customSearchUrl: "", showCursor: true });
  await i18n.changeLanguage("en");
});
afterEach(() => cleanup());

describe("BrowserPreferencesSection", () => {
  it("shows this device's search engine and agent cursor preferences", () => {
    render(<BrowserPreferencesSection />);

    expect(screen.getByRole("region", { name: "Browser" })).toBeTruthy();
    const engine = engineSelect("Default search engine");
    expect(engine.value).toBe("Bing");
    expect(Array.from(engine.options, (option) => option.textContent)).toEqual([
      "Bing",
      "Google",
      "Baidu",
      "Custom",
    ]);
    expect((screen.getByLabelText("Show agent cursor") as HTMLInputElement).checked).toBe(true);
  });

  it("saves a new engine and turns the agent cursor off", () => {
    render(<BrowserPreferencesSection />);

    fireEvent.change(engineSelect("Default search engine"), { target: { value: "Baidu" } });
    fireEvent.click(screen.getByLabelText("Show agent cursor"));

    expect(useBrowserPreferences.getState()).toMatchObject({ engine: "Baidu", showCursor: false });
    expect(engineSelect("Default search engine").value).toBe("Baidu");
  });

  it("names Baidu in Chinese for Chinese readers", async () => {
    await i18n.changeLanguage("zh-CN");
    render(<BrowserPreferencesSection />);

    expect(screen.getByRole("region", { name: "浏览器" })).toBeTruthy();
    expect(
      Array.from(engineSelect("默认搜索引擎").options, (option) => option.textContent),
    ).toEqual(["Bing", "Google", "百度", "自定义"]);
  });

  describe("custom search URL", () => {
    const urlInput = () => screen.getByLabelText("Search URL") as HTMLInputElement;
    const ERROR = "Enter an http or https URL that contains %s";
    const chooseCustom = () =>
      fireEvent.change(engineSelect("Default search engine"), { target: { value: "Custom" } });

    it("shows the row only for the Custom engine", () => {
      render(<BrowserPreferencesSection />);
      expect(screen.queryByLabelText("Search URL")).toBeNull();

      chooseCustom();
      expect(urlInput().placeholder).toBe("https://duckduckgo.com/?q=%s");
      expect(screen.getByText("Use %s where the search terms go")).toBeTruthy();
      expect(useBrowserPreferences.getState().engine).toBe("Custom");

      fireEvent.change(engineSelect("Default search engine"), { target: { value: "Bing" } });
      expect(screen.queryByLabelText("Search URL")).toBeNull();
    });

    it("keeps an invalid URL as a draft with an error and does not save it", () => {
      render(<BrowserPreferencesSection />);
      chooseCustom();

      fireEvent.change(urlInput(), { target: { value: "https://duckduckgo.com/" } });
      fireEvent.blur(urlInput());

      expect(screen.getByRole("alert").textContent).toBe(ERROR);
      expect(urlInput().value).toBe("https://duckduckgo.com/");
      expect(useBrowserPreferences.getState().customSearchUrl).toBe("");

      fireEvent.change(urlInput(), { target: { value: "https://duckduckgo.com/?q=%s" } });
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("saves a valid URL on blur and Enter", () => {
      render(<BrowserPreferencesSection />);
      chooseCustom();

      fireEvent.change(urlInput(), { target: { value: " https://duckduckgo.com/?q=%s " } });
      fireEvent.blur(urlInput());
      expect(useBrowserPreferences.getState().customSearchUrl).toBe("https://duckduckgo.com/?q=%s");
      expect(screen.queryByRole("alert")).toBeNull();

      fireEvent.change(urlInput(), { target: { value: "http://localhost:8888/s?q=%s" } });
      fireEvent.keyDown(urlInput(), { key: "Enter" });
      expect(useBrowserPreferences.getState().customSearchUrl).toBe("http://localhost:8888/s?q=%s");
    });

    it("clears the error when the engine changes", () => {
      render(<BrowserPreferencesSection />);
      chooseCustom();
      fireEvent.change(urlInput(), { target: { value: "nope" } });
      fireEvent.blur(urlInput());
      expect(screen.getByRole("alert")).toBeTruthy();

      fireEvent.change(engineSelect("Default search engine"), { target: { value: "Google" } });
      chooseCustom();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(useBrowserPreferences.getState().customSearchUrl).toBe("");
    });
  });
});
