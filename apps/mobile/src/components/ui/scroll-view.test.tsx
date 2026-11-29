/** @vitest-environment jsdom */
import React, { createRef } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import {
  Text,
  type FlatList as NativeFlatList,
  type ScrollView as NativeScrollView,
} from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BottomSheetScope } from "./bottom-sheet-scope";

const env = vi.hoisted(() => ({ native: false }));

vi.mock("@/constants/platform", () => ({
  get isNative() {
    return env.native;
  },
}));

// Each gesture-aware implementation is a marker that names itself and keeps what it was given.
vi.mock("@gorhom/bottom-sheet", async () => {
  const { createElement, forwardRef } = await import("react");
  const marker = (name: string) =>
    forwardRef<HTMLDivElement, { children?: React.ReactNode; data?: string[] }>(
      function Marker(props, ref) {
        return createElement(
          "div",
          { ref, "data-testid": "list", "data-impl": name, "data-items": props.data?.join(",") },
          props.children,
        );
      },
    );
  return {
    BottomSheetScrollView: marker("sheet-scroll"),
    BottomSheetFlatList: marker("sheet-list"),
  };
});
vi.mock("react-native-gesture-handler", async () => {
  const { createElement, forwardRef } = await import("react");
  const marker = (name: string) =>
    forwardRef<
      HTMLDivElement,
      { children?: React.ReactNode; data?: string[]; disallowInterruption?: boolean }
    >(function Marker(props, ref) {
      return createElement(
        "div",
        {
          ref,
          "data-testid": "list",
          "data-impl": name,
          "data-items": props.data?.join(","),
          "data-disallow-interruption": String(props.disallowInterruption),
        },
        props.children,
      );
    });
  return { ScrollView: marker("gesture-scroll"), FlatList: marker("gesture-list") };
});

// The resolver picks the web file, which re-exports React Native's lists; this is the native one.
const { FlatList, ScrollView } =
  await vi.importActual<typeof import("./scroll-view")>("./scroll-view.tsx");

const ITEMS = ["one", "two"];

function renderItem({ item }: { item: string }) {
  return <Text>{item}</Text>;
}

function inSheet(node: React.ReactElement) {
  return render(<BottomSheetScope>{node}</BottomSheetScope>);
}

/** Which gesture-aware implementation rendered, or null for React Native's own. */
function implementation(): string | null {
  return screen.queryByTestId("list")?.dataset.impl ?? null;
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  env.native = false;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ScrollView", () => {
  it("is React Native's scroll view outside a bottom sheet", () => {
    const ref = createRef<NativeScrollView>();
    render(
      <ScrollView ref={ref} testID="plain">
        <Text>content</Text>
      </ScrollView>,
    );

    expect(implementation()).toBeNull();
    expect(screen.getByTestId("plain").textContent).toBe("content");
    expect(typeof ref.current?.scrollTo).toBe("function");
  });

  it("scrolls vertically with the sheet's gesture when inside a bottom sheet", () => {
    const ref = createRef<NativeScrollView>();
    inSheet(
      <ScrollView ref={ref}>
        <Text>content</Text>
      </ScrollView>,
    );

    expect(implementation()).toBe("sheet-scroll");
    expect(screen.getByTestId("list").textContent).toBe("content");
    expect(ref.current).toBe(screen.getByTestId("list"));
  });

  it("scrolls horizontally inside a sheet without letting the sheet interrupt, on native", () => {
    env.native = true;
    inSheet(
      <ScrollView horizontal>
        <Text>content</Text>
      </ScrollView>,
    );

    expect(implementation()).toBe("gesture-scroll");
    expect(screen.getByTestId("list").dataset.disallowInterruption).toBe("true");
  });

  it("keeps React Native's horizontal scroll view inside a sheet on web", () => {
    inSheet(
      <ScrollView horizontal testID="plain">
        <Text>content</Text>
      </ScrollView>,
    );

    expect(implementation()).toBeNull();
    expect(screen.getByTestId("plain").textContent).toBe("content");
  });
});

describe("FlatList", () => {
  it("is React Native's list outside a bottom sheet", () => {
    const ref = createRef<NativeFlatList<string>>();
    render(<FlatList ref={ref} data={ITEMS} renderItem={renderItem} testID="plain" />);

    expect(implementation()).toBeNull();
    expect(screen.getByTestId("plain").textContent).toBe("onetwo");
    expect(typeof ref.current?.scrollToOffset).toBe("function");
  });

  it("is the sheet's list for vertical lists inside a bottom sheet", () => {
    inSheet(<FlatList data={ITEMS} renderItem={renderItem} />);

    expect(implementation()).toBe("sheet-list");
    expect(screen.getByTestId("list").dataset.items).toBe("one,two");
  });

  it("is the gesture handler's list for horizontal lists inside a sheet on native", () => {
    env.native = true;
    inSheet(<FlatList horizontal data={ITEMS} renderItem={renderItem} />);

    expect(implementation()).toBe("gesture-list");
    expect(screen.getByTestId("list").dataset.disallowInterruption).toBe("true");
    expect(screen.getByTestId("list").dataset.items).toBe("one,two");
  });

  it("keeps React Native's horizontal list inside a sheet on web", () => {
    inSheet(<FlatList horizontal data={ITEMS} renderItem={renderItem} testID="plain" />);

    expect(implementation()).toBeNull();
    expect(screen.getByTestId("plain").textContent).toBe("onetwo");
  });
});
