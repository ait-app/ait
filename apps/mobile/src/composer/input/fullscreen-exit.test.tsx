/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, renderHook } from "@testing-library/react";
import { BackHandler } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useComposerFullscreenExit } from "./fullscreen-exit";
import { useComposerFullscreenExit as useNativeFullscreenExit } from "./fullscreen-exit.native";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Editor({ active, onExit }: { active: boolean; onExit: () => void }) {
  const scopeRef = useComposerFullscreenExit(active, onExit);
  return (
    <div ref={scopeRef}>
      <textarea data-testid="editor" />
    </div>
  );
}

describe("useComposerFullscreenExit on the web", () => {
  it("leaves fullscreen on Escape and claims the key, leaving other keys alone", () => {
    const onExit = vi.fn();
    const view = render(<Editor active onExit={onExit} />);
    const editor = view.getByTestId("editor");
    editor.focus();

    expect(fireEvent.keyDown(editor, { key: "a" })).toBe(true);
    expect(onExit).not.toHaveBeenCalled();

    expect(fireEvent.keyDown(editor, { key: "Escape" })).toBe(false);
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(editor);
  });

  it("does not claim Escape while the editor is inline", () => {
    const onExit = vi.fn();
    const view = render(<Editor active={false} onExit={onExit} />);

    expect(fireEvent.keyDown(view.getByTestId("editor"), { key: "Escape" })).toBe(true);
    expect(onExit).not.toHaveBeenCalled();
  });
});

describe("useComposerFullscreenExit on native", () => {
  it("leaves fullscreen on the hardware back button while fullscreen", () => {
    const remove = vi.fn();
    const addEventListener = vi
      .spyOn(BackHandler, "addEventListener")
      .mockReturnValue({ remove } as ReturnType<typeof BackHandler.addEventListener>);
    const onExit = vi.fn();
    const { rerender } = renderHook(
      ({ active }: { active: boolean }) => useNativeFullscreenExit(active, onExit),
      { initialProps: { active: false } },
    );
    expect(addEventListener).not.toHaveBeenCalled();

    rerender({ active: true });
    const [eventName, handler] = addEventListener.mock.calls[0];
    expect(eventName).toBe("hardwareBackPress");
    expect(handler()).toBe(true);
    expect(onExit).toHaveBeenCalledTimes(1);

    rerender({ active: false });
    expect(remove).toHaveBeenCalledTimes(1);
  });
});
