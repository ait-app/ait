/** @vitest-environment jsdom */
import { cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BtwFloatingSurface } from "@/components/btw-floating-surface";

interface Frame {
  left: number;
  top: number;
  width: number;
  height: number;
}

const mocks = vi.hoisted(() => ({
  frame: { left: 40, top: 60, width: 320, height: 240 } as Frame | null,
}));

// The window's place and drag behaviour have their own tests; here it sits where it is told.
vi.mock("@/btw/use-floating-layout", () => ({
  useBtwFloatingLayout: () => mocks.frame,
  btwKeyboardClearance: () => 0,
}));
vi.mock("@/btw/use-floating-drag", () => ({
  useBtwDrag: (frame: Frame | null) => ({ frame, headerProps: {} }),
}));

function renderSurface(visible = true) {
  const handlers = { onClose: vi.fn(), onSubmit: vi.fn() };
  render(
    <>
      <textarea data-testid="composer" />
      <BtwFloatingSurface visible={visible} anchorRef={{ current: null }} {...handlers}>
        <textarea data-testid="question" />
        <input data-testid="title" />
      </BtwFloatingSurface>
    </>,
  );
  return handlers;
}

function keyDown(target: HTMLElement, init: KeyboardEventInit): boolean {
  const event = createEvent.keyDown(target, init);
  fireEvent(target, event);
  return event.defaultPrevented;
}

beforeEach(() => {
  mocks.frame = { left: 40, top: 60, width: 320, height: 240 };
});

afterEach(cleanup);

describe("side question window on web", () => {
  it("floats above the page at the frame it is given", () => {
    renderSurface();
    const question = screen.getByTestId("question");
    expect(document.getElementById("overlay-root")?.contains(question)).toBe(true);
    const frame = question.parentElement as HTMLElement;
    expect(frame.style.left).toBe("40px");
    expect(frame.style.top).toBe("60px");
    expect(frame.style.width).toBe("320px");
    expect(frame.style.height).toBe("240px");
  });

  it.each([
    null,
    { left: 0, top: 0, width: 0, height: 240 },
    { left: 0, top: 0, width: 320, height: 0 },
  ])("stays hidden until it has a real frame (%o)", (frame) => {
    mocks.frame = frame;
    renderSurface();
    expect(screen.queryByTestId("question")).toBeNull();
  });

  it("renders nothing while not visible", () => {
    renderSurface(false);
    expect(screen.queryByTestId("question")).toBeNull();
  });

  it("submits on Enter in the question field and keeps Shift+Enter for a new line", () => {
    const handlers = renderSurface();
    const question = screen.getByTestId("question");
    expect(keyDown(question, { key: "Enter", shiftKey: true })).toBe(false);
    expect(handlers.onSubmit).not.toHaveBeenCalled();
    expect(keyDown(question, { key: "Enter" })).toBe(true);
    expect(handlers.onSubmit).toHaveBeenCalledOnce();
    expect(handlers.onClose).not.toHaveBeenCalled();
  });

  it("does not submit while an input method is composing, or from a single-line field", () => {
    const handlers = renderSurface();
    keyDown(screen.getByTestId("question"), { key: "Enter", isComposing: true });
    keyDown(screen.getByTestId("title"), { key: "Enter" });
    expect(handlers.onSubmit).not.toHaveBeenCalled();
  });

  it("closes on Escape from inside the window", () => {
    const handlers = renderSurface();
    expect(keyDown(screen.getByTestId("title"), { key: "Escape" })).toBe(true);
    expect(handlers.onClose).toHaveBeenCalledOnce();
  });

  it("leaves keys pressed outside the window to the page", () => {
    const handlers = renderSurface();
    const composer = screen.getByTestId("composer");
    expect(keyDown(composer, { key: "Enter" })).toBe(false);
    expect(keyDown(composer, { key: "Escape" })).toBe(false);
    expect(handlers.onSubmit).not.toHaveBeenCalled();
    expect(handlers.onClose).not.toHaveBeenCalled();
  });
});
