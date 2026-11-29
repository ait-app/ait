/** @vitest-environment jsdom */
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { Text } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SheetVisibleFrame } from "./visible-frame";

const sheet = vi.hoisted(() => ({
  layout: { containerHeight: 800, handleHeight: 24 },
  keyboard: { heightWithinContainer: 0, status: "HIDDEN" },
  detents: [300] as number[] | undefined,
  position: 300,
}));

vi.mock("@gorhom/bottom-sheet", () => ({
  KEYBOARD_STATUS: { SHOWN: "SHOWN" },
  useBottomSheetInternal: () => ({
    animatedLayoutState: { get: () => sheet.layout },
    animatedKeyboardState: { get: () => sheet.keyboard },
    animatedDetentsState: { get: () => ({ detents: sheet.detents }) },
    animatedPosition: { get: () => sheet.position },
  }),
}));
vi.mock("react-native-reanimated", async () => {
  const { View } = await import("react-native");
  return { default: { View }, useAnimatedStyle: <T,>(factory: () => T) => factory() };
});

function frameHeight(): string {
  const { container } = render(
    <SheetVisibleFrame>
      <Text>body</Text>
    </SheetVisibleFrame>,
  );
  const height = (container.firstElementChild as HTMLElement).style.height;
  cleanup();
  return height;
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  sheet.layout = { containerHeight: 800, handleHeight: 24 };
  sheet.keyboard = { heightWithinContainer: 0, status: "HIDDEN" };
  sheet.detents = [300];
  sheet.position = 300;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SheetVisibleFrame", () => {
  it("is as tall as the part of the sheet on screen, below the handle", () => {
    // The sheet's top is 300 down an 800-tall container, and its handle takes 24.
    expect(frameHeight()).toBe("476px");

    sheet.position = 80;
    expect(frameHeight()).toBe("696px");
  });

  it("keeps its height while the sheet slides below its lowest snap point", () => {
    sheet.position = 650;

    expect(frameHeight()).toBe("476px");
  });

  it("gives up the keyboard's height while the keyboard is shown", () => {
    sheet.keyboard = { heightWithinContainer: 260, status: "SHOWN" };
    expect(frameHeight()).toBe("216px");

    sheet.keyboard = { heightWithinContainer: 260, status: "HIDDEN" };
    expect(frameHeight()).toBe("476px");
  });

  it("follows the sheet's position before any snap point is known", () => {
    sheet.detents = undefined;
    sheet.position = 500;

    expect(frameHeight()).toBe("276px");
  });

  it("collapses to nothing before the container has been measured", () => {
    sheet.layout = { containerHeight: -1, handleHeight: 24 };

    expect(frameHeight()).toBe("0px");
  });

  it("renders its footer after the body, inside the frame", () => {
    const { container } = render(
      <SheetVisibleFrame footer={<Text>Apply</Text>}>
        <Text>body</Text>
      </SheetVisibleFrame>,
    );

    const frame = container.firstElementChild as HTMLElement;
    expect(frame.textContent).toBe("bodyApply");
    expect(frame.children).toHaveLength(2);
    expect(frame.lastElementChild?.textContent).toBe("Apply");
  });
});
