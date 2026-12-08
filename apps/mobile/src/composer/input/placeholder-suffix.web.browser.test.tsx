import React, { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { View } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlaceholderSuffix } from "./placeholder-suffix.web";

vi.mock("react-native-unistyles", async (original) => {
  const actual = await original<typeof import("react-native-unistyles")>();
  return {
    ...actual,
    StyleSheet: { ...actual.StyleSheet, create: (styles: unknown) => styles },
  };
});

/** The composer's text metrics: 15px type on 21px lines, two of them visible. */
const FONT = "15px Arial, sans-serif";
const LINE = 21;
const BOX_HEIGHT = 46;
const SUFFIX_WIDTH = 30;

let root: Root | null = null;
let container: HTMLDivElement | null = null;
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { value: true, configurable: true });
beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container?.remove();
  container = null;
});

function Field({ placeholder, width }: { placeholder: string; width: number }) {
  const [textArea, setTextArea] = useState<HTMLTextAreaElement | null>(null);
  return (
    <div style={{ position: "relative", width }}>
      <textarea
        ref={setTextArea}
        placeholder={placeholder}
        style={{
          display: "block",
          boxSizing: "border-box",
          width: "100%",
          height: BOX_HEIGHT,
          padding: 0,
          border: 0,
          resize: "none",
          font: FONT,
          lineHeight: `${LINE}px`,
        }}
      />
      <PlaceholderSuffix textArea={textArea} placeholder={placeholder}>
        <View style={{ width: SUFFIX_WIDTH, height: 18 }} />
      </PlaceholderSuffix>
    </div>
  );
}

function mount(placeholder: string, width: number): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  const created = createRoot(container);
  root = created;
  act(() => created.render(<Field placeholder={placeholder} width={width} />));
}

function textArea(): HTMLTextAreaElement {
  const element = container?.querySelector("textarea");
  if (!element) throw new Error("the field did not render");
  return element;
}

function suffix(): HTMLElement | null {
  return container?.querySelector<HTMLElement>('[aria-hidden="true"]') ?? null;
}

/** Where the suffix sits against the textarea, or null while it is not shown. */
function placement(): { left: number; top: number; height: number } | null {
  const element = suffix();
  if (!element || getComputedStyle(element).opacity === "0") return null;
  const field = textArea().getBoundingClientRect();
  const box = element.getBoundingClientRect();
  return { left: box.left - field.left, top: box.top - field.top, height: box.height };
}

/** How wide `text` runs in the field's type, on one line. */
function textWidth(text: string): number {
  const probe = document.createElement("span");
  probe.style.font = FONT;
  probe.style.whiteSpace = "pre";
  probe.textContent = text;
  document.body.appendChild(probe);
  const width = probe.getBoundingClientRect().width;
  probe.remove();
  return width;
}

describe("PlaceholderSuffix", () => {
  it("sits on the placeholder's line, right after its last character", () => {
    const placeholder = "run the tests…";
    mount(placeholder, 400);

    const placed = placement();
    expect(placed).not.toBeNull();
    expect(Math.abs((placed?.left ?? 0) - textWidth(placeholder))).toBeLessThanOrEqual(1);
    expect(placed?.top).toBe(0);
    expect(placed?.height).toBe(LINE);
    // Decorative: no pointer, nothing for a screen reader.
    expect(getComputedStyle(suffix() as HTMLElement).pointerEvents).toBe("none");
  });

  it("follows the placeholder onto the line it wraps to", () => {
    const placeholder = "explain why the integration test fails on the second run";
    const width = Math.ceil(textWidth(placeholder) * 0.7);
    mount(placeholder, width);

    const placed = placement();
    expect(placed?.top).toBe(LINE);
    expect((placed?.left ?? width) + SUFFIX_WIDTH).toBeLessThanOrEqual(width);
  });

  it("stays out of sight where it would leave the line or the box", () => {
    const placeholder = "commit the change";
    mount(placeholder, Math.ceil(textWidth(placeholder)) + 10);
    expect(suffix()).not.toBeNull();
    expect(placement()).toBeNull();
    act(() => root?.unmount());
    container?.remove();

    // The third line is cut off by the box, so the end of the text is not on screen.
    const long = "a ".repeat(120).trim();
    mount(long, 200);
    expect(placement()).toBeNull();
  });

  it("moves when the box changes width", async () => {
    const placeholder = "explain why the integration test fails on the second run";
    mount(placeholder, 800);
    expect(placement()?.top).toBe(0);

    const field = textArea();
    await act(async () => {
      const resized = new Promise<void>((resolve) => {
        // Observers are told in the order they started, so the suffix has been placed by then.
        const observer = new ResizeObserver(() => {
          observer.disconnect();
          resolve();
        });
        observer.observe(field);
      });
      (field.parentElement as HTMLElement).style.width =
        `${Math.ceil(textWidth(placeholder) * 0.7)}px`;
      await resized;
    });
    expect(placement()?.top).toBe(LINE);
  });

  it("gives way to text being composed", () => {
    mount("run the tests…", 400);
    const field = textArea();

    act(() => {
      field.dispatchEvent(new CompositionEvent("compositionstart"));
    });
    expect(suffix()).toBeNull();
    act(() => {
      field.dispatchEvent(new CompositionEvent("compositionend"));
    });
    expect(placement()).not.toBeNull();
  });
});
