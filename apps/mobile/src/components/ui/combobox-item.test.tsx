/** @vitest-environment jsdom */
import React, { useRef } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { View } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { Combobox, ComboboxItem } from "./combobox";

vi.mock("@/constants/platform", () => ({ isWeb: true, isNative: false }));
vi.mock("@/constants/layout", () => ({
  useIsCompactFormFactor: () => false,
  getIsElectronRuntimeMac: () => false,
  WORKSPACE_SECONDARY_HEADER_HEIGHT: 36,
}));
// Named stand-ins, so a row shows which glyph it led with.
vi.mock("lucide-react-native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lucide-react-native")>()),
  Folder: () => <i data-icon="folder" />,
  File: () => <i data-icon="file" />,
}));

function icons(): (string | null)[] {
  return Array.from(document.querySelectorAll("[data-icon]"), (node) =>
    node.getAttribute("data-icon"),
  );
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("React", React);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("ComboboxItem leading visual", () => {
  it("leads a directory with a folder and a file with a file, unless given its own", () => {
    render(
      <>
        <ComboboxItem label="src" kind="directory" onPress={() => {}} />
        <ComboboxItem label="main.ts" kind="file" onPress={() => {}} />
        <ComboboxItem
          label="custom"
          kind="file"
          leadingSlot={<i data-icon="custom" />}
          onPress={() => {}}
        />
        <ComboboxItem label="plain" onPress={() => {}} />
      </>,
    );

    expect(icons()).toEqual(["folder", "file", "custom"]);
    expect(screen.getByText("plain")).toBeTruthy();
  });
});

describe("Combobox search", () => {
  it("focuses its search box shortly after opening", () => {
    vi.useFakeTimers();
    function Picker() {
      const anchorRef = useRef<View>(null);
      return (
        <>
          <View ref={anchorRef} />
          <Combobox
            options={[{ id: "main", label: "main" }]}
            value="main"
            onSelect={() => {}}
            open
            onOpenChange={() => {}}
            searchPlaceholder="Find a branch"
            anchorRef={anchorRef}
          />
        </>
      );
    }
    render(<Picker />);
    const search = screen.getByPlaceholderText("Find a branch");

    act(() => {
      vi.advanceTimersByTime(50); // virtual time
    });

    expect(document.activeElement).toBe(search);
  });
});
