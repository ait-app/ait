/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { EditorSection } from "./editor-section";

const mocks = vi.hoisted(() => ({
  vimKeybindings: false,
  updateSettings: vi.fn(async () => undefined),
}));

vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({
    settings: { vimKeybindings: mocks.vimKeybindings },
    updateSettings: mocks.updateSettings,
  }),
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

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.vimKeybindings = false;
  await i18n.changeLanguage("en");
});
afterEach(() => cleanup());

describe("EditorSection", () => {
  it("shows the Vim keybindings setting as off by default", () => {
    const view = render(<EditorSection />);
    expect(view.getByText("Editor")).toBeTruthy();
    const toggle = view.getByRole("switch", { name: "Vim keybindings" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(view.getByTestId("vim-keybindings-toggle")).toBe(toggle);
  });

  it("saves the Vim keybindings setting when it is turned on", () => {
    const view = render(<EditorSection />);
    fireEvent.click(view.getByTestId("vim-keybindings-toggle"));
    expect(mocks.updateSettings).toHaveBeenCalledExactlyOnceWith({ vimKeybindings: true });
  });

  it("turns the setting off when it is already on", () => {
    mocks.vimKeybindings = true;
    const view = render(<EditorSection />);
    const toggle = view.getByTestId("vim-keybindings-toggle");
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    expect(mocks.updateSettings).toHaveBeenCalledExactlyOnceWith({ vimKeybindings: false });
  });
});
