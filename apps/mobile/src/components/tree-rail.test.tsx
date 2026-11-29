/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LayoutChangeEvent } from "react-native";
import { usePanelStore } from "@/stores/panel-store";
import { TreeRail } from "./tree-rail";

type PanHandler = (event: { translationX: number }) => void;

interface FakePan {
  handlers: Record<string, PanHandler>;
  config: Record<string, unknown>;
}

interface HandleProps {
  edge: string;
  gesture: FakePan;
  pressed: boolean;
  testID: string;
}

const h = vi.hoisted(() => ({
  handle: null as HandleProps | null,
  onLayout: null as ((event: LayoutChangeEvent) => void) | null,
}));

// jsdom has no layout engine: the test reports the rail container's width.
vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    View: ({ onLayout, ...props }: React.ComponentProps<typeof actual.View>) => {
      if (onLayout) h.onLayout = onLayout;
      return <actual.View {...props} />;
    },
  };
});
// A pan gesture that records its configuration and callbacks so the test can play a drag.
vi.mock("react-native-gesture-handler", () => ({
  Gesture: {
    Pan: () => {
      const pan: FakePan = { handlers: {}, config: {} };
      const builder: unknown = new Proxy(pan, {
        get: (target, name: string) => {
          if (name === "handlers" || name === "config") return target[name];
          return (value: unknown) => {
            if (typeof value === "function") target.handlers[name] = value as PanHandler;
            else target.config[name] = value;
            return builder;
          };
        },
      });
      return builder;
    },
  },
}));
vi.mock("react-native-reanimated", async () => {
  const { View } = await import("react-native");
  const { useMemo, useRef, useState } = await import("react");
  return {
    default: { View },
    runOnJS: <T,>(callback: T) => callback,
    useAnimatedStyle: (factory: () => unknown) => factory(),
    useSharedValue: <T,>(initial: T) => {
      const current = useRef(initial);
      const [, setVersion] = useState(0);
      return useMemo(
        () => ({
          get value() {
            return current.current;
          },
          set value(next: T) {
            if (current.current === next) return;
            current.current = next;
            setVersion((version) => version + 1);
          },
        }),
        [],
      );
    },
  };
});
vi.mock("react-native-worklets", () => ({ scheduleOnRN: (callback: () => void) => callback() }));
vi.mock("@/components/sidebar-resize-handle", () => ({
  SidebarResizeHandle: (props: HandleProps) => {
    h.handle = props;
    return <div data-testid={props.testID} />;
  },
}));

function reportWidth(width: number) {
  act(() => {
    h.onLayout?.({ nativeEvent: { layout: { width } } } as LayoutChangeEvent);
  });
}

function pan(name: string, translationX = 0) {
  act(() => {
    h.handle?.gesture.handlers[name]?.({ translationX });
  });
}

function railWidth(testID = "rail"): string {
  return screen.getByTestId(`${testID}-tree`).style.width;
}

const initialPanelState = usePanelStore.getState();

beforeEach(() => {
  h.handle = null;
  h.onLayout = null;
  usePanelStore.setState({ treeRailWidth: 300 });
});

afterEach(() => {
  cleanup();
  usePanelStore.setState(initialPanelState, true);
});

describe("tree rail", () => {
  it("lays out content first and the tree in a rail of the shared width", () => {
    render(
      <TreeRail testID="rail">
        <span>diff content</span>
        <span>file tree</span>
      </TreeRail>,
    );
    reportWidth(1000);
    expect(screen.getByTestId("rail-content").textContent).toBe("diff content");
    expect(screen.getByTestId("rail-tree").textContent).toBe("file tree");
    expect(railWidth()).toBe("300px");
    expect(h.handle).toMatchObject({ edge: "left", pressed: false, testID: "rail-resize-handle" });
  });

  it("uses default test ids when none is given", () => {
    render(
      <TreeRail>
        <span>content</span>
        <span>tree</span>
      </TreeRail>,
    );
    expect(screen.getByTestId("tree-rail-resize-handle")).toBeTruthy();
  });

  it("narrows the rail so the content keeps its minimum width", () => {
    render(
      <TreeRail testID="rail" width={500}>
        <span>content</span>
        <span>tree</span>
      </TreeRail>,
    );
    reportWidth(1000);
    expect(railWidth()).toBe("500px");
    reportWidth(600);
    expect(railWidth()).toBe("360px");
    // A zero measurement (the rail is hidden) keeps the last real width.
    reportWidth(0);
    expect(railWidth()).toBe("360px");
  });

  it("follows a drag live and stores the shared width when it ends", () => {
    render(
      <TreeRail testID="rail">
        <span>content</span>
        <span>tree</span>
      </TreeRail>,
    );
    reportWidth(1000);

    pan("onBegin");
    expect(h.handle?.pressed).toBe(true);
    pan("onStart", 0);
    // The handle is on the rail's left edge: dragging left widens the rail.
    pan("onUpdate", -100);
    expect(railWidth()).toBe("400px");
    expect(usePanelStore.getState().treeRailWidth).toBe(300);
    pan("onUpdate", 400);
    expect(railWidth()).toBe("180px");

    pan("onUpdate", -50);
    pan("onEnd");
    pan("onFinalize");
    expect(usePanelStore.getState().treeRailWidth).toBe(350);
    expect(railWidth()).toBe("350px");
    expect(h.handle?.pressed).toBe(false);
  });

  it("reports a controlled width to its owner instead of the shared store", () => {
    const onWidthChange = vi.fn();
    render(
      <TreeRail testID="rail" width={260} minimumWidth={220} onWidthChange={onWidthChange}>
        <span>content</span>
        <span>tree</span>
      </TreeRail>,
    );
    reportWidth(1000);
    pan("onStart", 0);
    pan("onUpdate", 200);
    expect(railWidth()).toBe("220px");
    pan("onEnd");
    expect(onWidthChange).toHaveBeenCalledWith(220);
    expect(usePanelStore.getState().treeRailWidth).toBe(300);
  });

  it("requires horizontal intent before the resize pan activates", () => {
    render(
      <TreeRail testID="rail">
        <span>content</span>
        <span>tree</span>
      </TreeRail>,
    );
    expect(h.handle?.gesture.config).toMatchObject({
      activeOffsetX: [-6, 6],
      failOffsetY: [-12, 12],
    });
  });
});
