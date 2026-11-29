/** @vitest-environment jsdom */
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Shortcut } from "./shortcut";

const env = vi.hoisted(() => ({ compact: false, mac: false }));

vi.mock("@/constants/platform", () => ({ isNative: false, isWeb: true }));
vi.mock("@/constants/layout", () => ({
  useIsCompactFormFactor: () => env.compact,
  getIsElectronRuntimeMac: () => env.mac,
}));

/** The text of each badge, in order. */
function badges(container: HTMLElement): (string | null)[] {
  return [...container.querySelectorAll('[dir="auto"]')].map((node) => node.textContent);
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  env.compact = false;
  env.mac = false;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Shortcut", () => {
  it("writes a combo the way the platform's keyboards label it", () => {
    const { container } = render(<Shortcut keys={["mod", "shift", "k"]} />);
    expect(badges(container)).toEqual(["Ctrl+Shift+K"]);
    cleanup();

    env.mac = true;
    const mac = render(<Shortcut keys={["mod", "shift", "k"]} />);
    expect(badges(mac.container)).toEqual(["⇧⌘K"]);
  });

  it("shows each step of a chord as its own badge, in order", () => {
    const { container } = render(<Shortcut chord={[["mod", "k"], ["s"]]} />);

    expect(badges(container)).toEqual(["Ctrl+K", "S"]);
  });

  it("renders a one-step chord as a single badge", () => {
    const { container } = render(<Shortcut chord={[["Esc"]]} />);

    expect(badges(container)).toEqual(["Esc"]);
  });

  it("renders nothing at all for a shortcut with no keys", () => {
    for (const props of [{}, { keys: [] }, { chord: [] }, { chord: [["mod", "k"], []] }]) {
      const { container } = render(<Shortcut {...props} />);
      expect(container.innerHTML).toBe("");
      cleanup();
    }
  });

  it("renders nothing where there is no keyboard to press it on", () => {
    env.compact = true;
    const { container } = render(<Shortcut keys={["mod", "k"]} />);

    expect(container.innerHTML).toBe("");
  });

  it("applies the caller's text style to every badge", () => {
    const { container } = render(
      <Shortcut chord={[["mod", "k"], ["s"]]} textStyle={{ color: "rgb(1, 2, 3)" }} />,
    );

    const colours = [...container.querySelectorAll<HTMLElement>('[dir="auto"]')].map(
      (node) => node.style.color,
    );
    expect(colours).toEqual(["rgb(1, 2, 3)", "rgb(1, 2, 3)"]);
  });
});
