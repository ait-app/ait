/** @vitest-environment jsdom */
import React, { useRef, useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Keyboard, View } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { Combobox } from "./combobox";

// A tablet or desktop-class native window: not web, and wide enough for the popover.
vi.mock("@/constants/platform", () => ({ isWeb: false, isNative: true }));
vi.mock("@/constants/layout", () => ({
  useIsCompactFormFactor: () => false,
  getIsElectronRuntimeMac: () => false,
  WORKSPACE_SECONDARY_HEADER_HEIGHT: 36,
}));

type KeyboardListener = (event: { endCoordinates: { screenY: number } }) => void;
const listeners = new Map<string, KeyboardListener>();
const removed: string[] = [];

function Picker({ onSelect = () => {} }: { onSelect?: (id: string) => void }) {
  const anchorRef = useRef<View>(null);
  const [open, setOpen] = useState(true);
  return (
    <>
      <View ref={anchorRef} />
      <Combobox
        options={[
          { id: "main", label: "main" },
          { id: "develop", label: "develop" },
        ]}
        value="main"
        onSelect={onSelect}
        open={open}
        onOpenChange={setOpen}
        searchPlaceholder="Find a branch"
        anchorRef={anchorRef}
      />
    </>
  );
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("React", React);
  listeners.clear();
  removed.length = 0;
  // react-native-web has no keyboard metrics; the native module reports where the keyboard sits.
  Object.assign(Keyboard, { metrics: () => ({ screenY: 600 }) });
  vi.spyOn(Keyboard, "addListener").mockImplementation(((
    event: string,
    listener: KeyboardListener,
  ) => {
    listeners.set(event, listener);
    return { remove: () => removed.push(event) };
  }) as unknown as typeof Keyboard.addListener);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(Keyboard, "metrics");
  vi.unstubAllGlobals();
});

describe("Combobox on a native desktop window", () => {
  it("follows the keyboard while open and stops once an option is chosen", () => {
    const onSelect = vi.fn();
    render(<Picker onSelect={onSelect} />);
    expect(screen.getByText("develop")).toBeTruthy();
    expect([...listeners.keys()].sort()).toEqual([
      "keyboardDidChangeFrame",
      "keyboardDidHide",
      "keyboardDidShow",
    ]);

    act(() => {
      listeners.get("keyboardDidShow")?.({ endCoordinates: { screenY: 400 } });
      listeners.get("keyboardDidChangeFrame")?.({ endCoordinates: { screenY: 350 } });
      listeners.get("keyboardDidHide")?.({ endCoordinates: { screenY: 0 } });
    });

    fireEvent.click(screen.getByText("develop"));

    expect(onSelect).toHaveBeenCalledWith("develop");
    expect(removed.sort()).toEqual([
      "keyboardDidChangeFrame",
      "keyboardDidHide",
      "keyboardDidShow",
    ]);
  });
});
