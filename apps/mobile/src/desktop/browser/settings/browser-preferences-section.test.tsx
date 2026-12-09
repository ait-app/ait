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
  useBrowserPreferences.setState({ engine: "Bing", showCursor: true });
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
    ).toEqual(["Bing", "Google", "百度"]);
  });
});
