/** @vitest-environment jsdom */
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DraggableRenderItemInfo } from "./draggable-list.types";
import { SortableInlineList } from "./sortable-inline-list.native";

type PanHandler = (event: { absoluteX: number; absoluteY: number }, success?: boolean) => void;

interface FakePan {
  handlers: Record<string, PanHandler>;
  config: Record<string, unknown>;
}

const h = vi.hoisted(() => ({ gestures: [] as FakePan[] }));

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
  GestureDetector: ({ gesture, children }: { gesture: FakePan; children: React.ReactNode }) => {
    h.gestures.push(gesture);
    return <div data-testid="gesture-target">{children}</div>;
  },
}));
vi.mock("react-native-reanimated", () => ({ runOnJS: <T,>(callback: T) => callback }));

interface Tab {
  id: string;
}

const TABS: Tab[] = [{ id: "a" }, { id: "b" }];
const keyExtractor = (tab: Tab) => tab.id;

function renderTab(info: DraggableRenderItemInfo<Tab>) {
  return (
    <span data-testid={`tab-${info.item.id}`} data-active={String(info.isActive)}>
      {info.index}:{info.item.id}
    </span>
  );
}

function handlers() {
  return {
    onNativeDragStart: vi.fn(),
    onNativeDragMove: vi.fn(),
    onNativeDragEnd: vi.fn(),
    onNativeDragCancel: vi.fn(),
  };
}

beforeEach(() => {
  h.gestures.length = 0;
});

afterEach(cleanup);

describe("sortable inline list (native)", () => {
  it("renders plain items without a drag gesture when no drag handlers are given", () => {
    render(<SortableInlineList data={TABS} keyExtractor={keyExtractor} renderItem={renderTab} />);
    expect(screen.getByTestId("tab-a").textContent).toBe("0:a");
    expect(screen.getByTestId("tab-b").textContent).toBe("1:b");
    expect(screen.getByTestId("tab-a").getAttribute("data-active")).toBe("false");
    expect(screen.queryByTestId("gesture-target")).toBeNull();
  });

  it("attaches no gesture while disabled", () => {
    render(
      <SortableInlineList
        data={TABS}
        keyExtractor={keyExtractor}
        renderItem={renderTab}
        disabled
        {...handlers()}
      />,
    );
    expect(screen.queryByTestId("gesture-target")).toBeNull();
    expect(screen.getByTestId("tab-b")).toBeTruthy();
  });

  it("starts a drag after a long press and reports its position with the item's data", () => {
    const drag = handlers();
    render(
      <SortableInlineList
        data={TABS}
        keyExtractor={keyExtractor}
        renderItem={renderTab}
        getItemData={(tab, index) => ({ tabId: tab.id, index })}
        {...drag}
      />,
    );
    expect(screen.getAllByTestId("gesture-target")).toHaveLength(2);
    const gesture = h.gestures[1]!;
    expect(gesture.config).toEqual({ activateAfterLongPress: 280, shouldCancelWhenOutside: false });

    const data = { tabId: "b", index: 1 };
    gesture.handlers.onStart?.({ absoluteX: 10, absoluteY: 20 });
    gesture.handlers.onUpdate?.({ absoluteX: 30, absoluteY: 25 });
    gesture.handlers.onEnd?.({ absoluteX: 60, absoluteY: 25 });
    gesture.handlers.onFinalize?.({ absoluteX: 60, absoluteY: 25 }, true);
    expect(drag.onNativeDragStart).toHaveBeenCalledWith(data, 10, 20);
    expect(drag.onNativeDragMove).toHaveBeenCalledWith(data, 30, 25);
    expect(drag.onNativeDragEnd).toHaveBeenCalledWith(data, 60, 25);
    expect(drag.onNativeDragCancel).not.toHaveBeenCalled();
  });

  it("identifies items by key when no item data is provided and cancels a failed drag", () => {
    const drag = handlers();
    render(
      <SortableInlineList
        data={TABS}
        keyExtractor={keyExtractor}
        renderItem={renderTab}
        {...drag}
      />,
    );
    const gesture = h.gestures[0]!;
    gesture.handlers.onStart?.({ absoluteX: 1, absoluteY: 2 });
    gesture.handlers.onFinalize?.({ absoluteX: 1, absoluteY: 2 }, false);
    expect(drag.onNativeDragStart).toHaveBeenCalledWith({ id: "a" }, 1, 2);
    expect(drag.onNativeDragCancel).toHaveBeenCalledWith({ id: "a" });
    expect(drag.onNativeDragEnd).not.toHaveBeenCalled();
  });

  it("tolerates a failed drag when the owner has no cancel handler", () => {
    const { onNativeDragCancel: _unused, ...drag } = handlers();
    render(
      <SortableInlineList
        data={TABS}
        keyExtractor={keyExtractor}
        renderItem={renderTab}
        {...drag}
      />,
    );
    h.gestures[0]!.handlers.onFinalize?.({ absoluteX: 1, absoluteY: 2 }, false);
    expect(drag.onNativeDragEnd).not.toHaveBeenCalled();
    expect(screen.getAllByTestId("gesture-target")).toHaveLength(2);
  });
});
