/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { TerminalFloatingCopyAction, TerminalPasteAction } from "./terminal-copy-paste-actions";

afterEach(async () => {
  cleanup();
  await i18n.changeLanguage("en");
});

describe("terminal copy and paste actions", () => {
  it("labels both actions in the active language", async () => {
    await i18n.changeLanguage("zh-CN");
    const view = render(
      <>
        <TerminalPasteAction hasClipboardText onPaste={() => undefined} />
        <TerminalFloatingCopyAction hasSelection onCopy={() => undefined} />
      </>,
    );

    // Paste is an icon key, so its name reaches the user through the label alone.
    expect(view.getByTestId("terminal-paste").getAttribute("aria-label")).toBe("粘贴");
    expect(view.getByTestId("terminal-copy").textContent).toBe("复制");
    expect(view.getByTestId("terminal-copy").getAttribute("aria-label")).toBe("复制");
  });

  it("offers copy only while text is selected", () => {
    const onCopy = vi.fn();
    const view = render(<TerminalFloatingCopyAction hasSelection={false} onCopy={onCopy} />);
    expect(view.queryByTestId("terminal-copy")).toBeNull();

    view.rerender(<TerminalFloatingCopyAction hasSelection onCopy={onCopy} />);
    fireEvent.click(view.getByTestId("terminal-copy"));
    expect(onCopy).toHaveBeenCalledTimes(1);
  });

  it("disables paste while the clipboard has no text", () => {
    const onPaste = vi.fn();
    const view = render(<TerminalPasteAction hasClipboardText={false} onPaste={onPaste} />);
    fireEvent.click(view.getByTestId("terminal-paste"));
    expect(onPaste).not.toHaveBeenCalled();

    view.rerender(<TerminalPasteAction hasClipboardText onPaste={onPaste} />);
    fireEvent.click(view.getByTestId("terminal-paste"));
    expect(onPaste).toHaveBeenCalledTimes(1);
  });
});
