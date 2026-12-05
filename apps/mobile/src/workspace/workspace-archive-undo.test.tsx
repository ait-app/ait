import { isValidElement, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waitForArchiveUndo } from "@/workspace/workspace-archive-undo";

vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => ({}) },
}));

function showSpy() {
  const dismiss = vi.fn();
  const show = vi.fn((_content: unknown, _options?: unknown) => dismiss);
  return { show, dismiss };
}

function pressUndo(show: ReturnType<typeof showSpy>["show"]): void {
  const content = show.mock.calls[0]?.[0];
  if (!isValidElement(content)) {
    throw new Error("the undo toast was not shown");
  }
  (content as ReactElement<{ onUndo: () => void }>).props.onUndo();
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("waitForArchiveUndo", () => {
  it("resolves true and dismisses the toast when Undo is pressed", async () => {
    const toast = showSpy();
    const decision = waitForArchiveUndo({ toast, message: "Archived", undoLabel: "Undo" });

    pressUndo(toast.show);

    await expect(decision).resolves.toBe(true);
    expect(toast.dismiss).toHaveBeenCalledTimes(1);
    expect(toast.show.mock.calls[0]?.[1]).toEqual({
      durationMs: null,
      testID: "workspace-archive-undo-toast",
    });
  });

  it("resolves false once the window runs out and ignores a late Undo", async () => {
    const toast = showSpy();
    const decision = waitForArchiveUndo({
      toast,
      message: "Archived",
      undoLabel: "Undo",
      windowMs: 6000,
    });

    vi.advanceTimersByTime(6000); // virtual time
    pressUndo(toast.show);

    await expect(decision).resolves.toBe(false);
    expect(toast.dismiss).toHaveBeenCalledTimes(1);
  });
});
