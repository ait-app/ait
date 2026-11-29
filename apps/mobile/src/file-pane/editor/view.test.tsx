// @vitest-environment jsdom
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The test resolver prefers `.web` files, so the native view is loaded by its full file
// name; the name is held in a variable because TypeScript rejects a literal `.tsx` specifier.
const nativeViewFile = "./view.tsx";
const { FileEditorView } = (await import(
  /* @vite-ignore */ nativeViewFile
)) as typeof import("./view");

type Props = React.ComponentProps<typeof FileEditorView>;

beforeEach(() => {
  vi.stubGlobal("React", React);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("FileEditorView on native", () => {
  it("explains that source editing lives on web and desktop instead of mounting an editor", () => {
    const onCursorChange = vi.fn();
    const onVimModeChange = vi.fn();
    const props = {
      filename: "src/main.ts",
      location: { path: "src/main.ts" },
      navigationRevision: 1,
      vimEnabled: true,
      onCursorChange,
      onVimModeChange,
    } as unknown as Props;

    const { container } = render(<FileEditorView {...props} />);

    expect(container.textContent).toBe("Source editing is available on web and desktop.");
    expect(container.querySelector(".cm-editor")).toBeNull();
    expect(onCursorChange).not.toHaveBeenCalled();
    expect(onVimModeChange).not.toHaveBeenCalled();
  });
});
