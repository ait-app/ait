/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { LayoutSection } from "./layout-section";

const mocks = vi.hoisted(() => ({
  settings: {
    openInSidePane: {} as Record<string, boolean>,
    pullRequestOpenLocation: "main",
  },
  updateSettings: vi.fn(async () => undefined),
}));

vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({ settings: mocks.settings, updateSettings: mocks.updateSettings }),
}));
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
}));

function select(view: ReturnType<typeof render>, label: string): HTMLSelectElement {
  return view.getByLabelText(label) as HTMLSelectElement;
}

function optionLabels(element: HTMLSelectElement): string[] {
  return Array.from(element.options).map((option) => option.textContent ?? "");
}

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.settings = {
    openInSidePane: {
      explorerFiles: false,
      diffs: true,
      chatFiles: false,
      diffFiles: false,
      subagents: true,
    },
    pullRequestOpenLocation: "explorer",
  };
  await i18n.changeLanguage("en");
});
afterEach(() => cleanup());

describe("LayoutSection", () => {
  it("shows where each kind of content currently opens", () => {
    const view = render(<LayoutSection />);
    expect(view.getByRole("region", { name: "Open location" })).toBeTruthy();
    expect(select(view, "Selecting a file in Explorer").value).toBe("main");
    expect(select(view, "Opening a diff").value).toBe("side");
    expect(select(view, "Opening a file from an agent chat").value).toBe("main");
    expect(select(view, "Opening a file from Changes").value).toBe("main");
    expect(select(view, "Opening a subagent").value).toBe("side");
    expect(select(view, "Opening a pull request from Changes").value).toBe("explorer");
  });

  it("offers the Explorer sidebar only for pull requests", () => {
    const view = render(<LayoutSection />);
    expect(optionLabels(select(view, "Opening a diff"))).toEqual(["Main panel", "On the side"]);
    expect(optionLabels(select(view, "Opening a pull request from Changes"))).toEqual([
      "Main panel",
      "On the side",
      "Explorer sidebar",
    ]);
  });

  it("moves one source to the side without touching the others", () => {
    const view = render(<LayoutSection />);
    fireEvent.change(select(view, "Selecting a file in Explorer"), { target: { value: "side" } });
    expect(mocks.updateSettings).toHaveBeenCalledExactlyOnceWith({
      openInSidePane: {
        explorerFiles: true,
        diffs: true,
        chatFiles: false,
        diffFiles: false,
        subagents: true,
      },
    });
  });

  it("moves a source back to the main panel", () => {
    const view = render(<LayoutSection />);
    fireEvent.change(select(view, "Opening a subagent"), { target: { value: "main" } });
    expect(mocks.updateSettings).toHaveBeenCalledExactlyOnceWith({
      openInSidePane: expect.objectContaining({ subagents: false, diffs: true }),
    });
  });

  it("saves the pull request location as its own setting", () => {
    const view = render(<LayoutSection />);
    fireEvent.change(select(view, "Opening a pull request from Changes"), {
      target: { value: "side" },
    });
    expect(mocks.updateSettings).toHaveBeenCalledExactlyOnceWith({
      pullRequestOpenLocation: "side",
    });
  });
});
