// @vitest-environment jsdom
import React, { useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { ScheduleTemplatePicker } from "./schedule-template-picker";

const onApply = vi.fn();

function Picker({ disabled = false }: { disabled?: boolean }) {
  const [browsing, setBrowsing] = useState(true);
  return (
    <ScheduleTemplatePicker
      timezone="UTC"
      size="md"
      disabled={disabled}
      browsing={browsing}
      onBrowsingChange={setBrowsing}
      onApply={onApply}
    />
  );
}

/**
 * Moves a mouse onto or off a pressable. react-native-web hovers on pointerenter/leave, or the
 * mouse events where pointer events are missing, and never for touch.
 */
function mouse(target: HTMLElement, phase: "enter" | "leave") {
  for (const type of [`pointer${phase}`, `mouse${phase}`]) {
    const event = new MouseEvent(type);
    Object.defineProperty(event, "pointerType", { value: "mouse" });
    target.dispatchEvent(event);
  }
}

function card(id: string): HTMLElement {
  return screen.getByRole("button", { name: i18n.t(`schedules.templates.items.${id}.name`) });
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("React", React);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("ScheduleTemplatePicker", () => {
  it("lays the cards out wide once the gallery has room", () => {
    render(<Picker />);
    const gallery = screen.getByTestId("schedule-template-gallery");
    const narrowWidth = card("pr-gatekeeper").style.width;
    const handler = (gallery as unknown as Record<string, unknown>).__reactLayoutHandler;
    if (typeof handler !== "function") throw new Error("The gallery has no layout handler");

    act(() => handler({ nativeEvent: { layout: { x: 0, y: 0, width: 800, height: 600 } } }));

    expect(card("pr-gatekeeper").style.width).not.toBe(narrowWidth);
  });

  it("highlights a card while it is hovered or focused", () => {
    render(<Picker />);
    const target = card("pr-gatekeeper");
    const resting = target.style.backgroundColor;

    act(() => mouse(target, "enter"));
    expect(target.style.backgroundColor).not.toBe(resting);
    act(() => mouse(target, "leave"));
    expect(target.style.backgroundColor).toBe(resting);

    act(() => target.focus());
    expect(target.style.backgroundColor).not.toBe(resting);
    act(() => target.blur());
    expect(target.style.backgroundColor).toBe(resting);
  });

  it("ignores template choices while disabled", () => {
    render(<Picker disabled />);

    fireEvent.click(card("pr-gatekeeper"));

    expect(onApply).not.toHaveBeenCalled();
    expect(screen.getByTestId("schedule-template-gallery")).toBeTruthy();
  });

  it("waits for a template's parameters before applying it", () => {
    render(<Picker />);
    fireEvent.click(card("domain-radar"));
    const apply = screen.getByTestId("schedule-template-apply");

    fireEvent.click(apply);
    expect(onApply).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId("schedule-template-param-topic"), {
      target: { value: "Rust compilers" },
    });
    fireEvent.click(apply);
    expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ id: "domain-radar" }), {
      topic: "Rust compilers",
    });
    expect(screen.getByTestId("schedule-template-browse")).toBeTruthy();
  });
});
