/**
 * @vitest-environment jsdom
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AssistantSelectionCopySurface } from "./surface.web";

// Vite resolves "./surface" to the web file; the native one has to be named by extension,
// which TypeScript only accepts through a non-literal specifier.
const nativeSurfacePath: string = "./surface.tsx";
const { AssistantSelectionCopySurface: NativeSurface } = (await import(
  /* @vite-ignore */ nativeSurfacePath
)) as typeof import("./surface");

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(() => {
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
    value: true,
    configurable: true,
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container?.remove();
  container = null;
  window.getSelection()?.removeAllRanges();
});

/** Dispatches a copy event from inside the surface and reports what the handler wrote. */
function dispatchCopy(target: Element) {
  const written = new Map<string, string>();
  const event = new Event("copy", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: { setData: (type: string, value: string) => written.set(type, value) },
  });
  act(() => {
    target.dispatchEvent(event);
  });
  return { written, defaultPrevented: event.defaultPrevented };
}

function select(node: Node) {
  const range = document.createRange();
  range.selectNodeContents(node);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}

describe("AssistantSelectionCopySurface on web", () => {
  it("replaces the clipboard with Markdown for a selection inside an assistant message", () => {
    act(() =>
      root?.render(
        <AssistantSelectionCopySurface>
          <div data-testid="assistant-message">
            <p>
              Use <strong>bold</strong> here.
            </p>
          </div>
        </AssistantSelectionCopySurface>,
      ),
    );
    const message = container!.querySelector('[data-testid="assistant-message"]')!;
    select(message);

    const { written, defaultPrevented } = dispatchCopy(message);

    expect(defaultPrevented).toBe(true);
    expect(written.get("text/plain")).toBe("Use **bold** here.");
    expect(written.get("text/html")).toContain("<strong>bold</strong>");
  });

  it("leaves the browser's own copy alone for a selection outside assistant Markdown", () => {
    act(() =>
      root?.render(
        <AssistantSelectionCopySurface>
          <p data-testid="user-text">Typed by the user</p>
        </AssistantSelectionCopySurface>,
      ),
    );
    const text = container!.querySelector('[data-testid="user-text"]')!;
    select(text);

    const { written, defaultPrevented } = dispatchCopy(text);

    expect(defaultPrevented).toBe(false);
    expect(written.size).toBe(0);
  });
});

describe("AssistantSelectionCopySurface on native", () => {
  it("renders its children without a copy handler", () => {
    act(() =>
      root?.render(
        <NativeSurface>
          <span data-testid="child">content</span>
        </NativeSurface>,
      ),
    );
    expect(container!.querySelector('[data-testid="child"]')?.textContent).toBe("content");
  });
});
