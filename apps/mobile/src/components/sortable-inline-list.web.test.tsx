/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DndContext,
  type DndContextProps,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import type { DraggableRenderItemInfo } from "./draggable-list.types";
import { SortableInlineList } from "./sortable-inline-list.web";

const h = vi.hoisted(() => ({ contexts: [] as unknown[] }));

// The real context still drives the sortable items; the test keeps its props so it can report
// drags, which jsdom cannot perform without layout.
vi.mock("@dnd-kit/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@dnd-kit/core")>();
  return {
    ...actual,
    DndContext: (props: DndContextProps) => {
      h.contexts.push(props);
      return <actual.DndContext {...props} />;
    },
  };
});

interface Tab {
  id: string;
}

const TABS: Tab[] = [{ id: "a" }, { id: "b" }, { id: "c" }];
const keyExtractor = (tab: Tab) => tab.id;

function context(): DndContextProps {
  return h.contexts.at(-1) as DndContextProps;
}

function renderTab(info: DraggableRenderItemInfo<Tab>) {
  return (
    <span
      data-testid={`tab-${info.item.id}`}
      data-index={info.index}
      data-active={String(info.isActive)}
      data-has-handle={String(typeof info.dragHandleProps?.setActivatorNodeRef === "function")}
      {...(info.dragHandleProps?.attributes as Record<string, string>)}
    >
      {info.item.id}
    </span>
  );
}

function order(): string[] {
  return screen.getAllByTestId(/^tab-/).map((element) => element.textContent ?? "");
}

function wrapper(id: string): HTMLElement {
  return screen.getByTestId(`tab-${id}`).parentElement as HTMLElement;
}

function drag(activeId: string, overId: string | null) {
  act(() => context().onDragStart?.({ active: { id: activeId } } as DragStartEvent));
  act(() =>
    context().onDragEnd?.({
      active: { id: activeId },
      over: overId ? { id: overId } : null,
    } as DragEndEvent),
  );
}

beforeEach(() => {
  h.contexts.length = 0;
});

afterEach(cleanup);

describe("sortable inline list (web)", () => {
  it("renders items in order with drag handle props and no drag styling at rest", () => {
    render(<SortableInlineList data={TABS} keyExtractor={keyExtractor} renderItem={renderTab} />);
    expect(order()).toEqual(["a", "b", "c"]);
    const tab = screen.getByTestId("tab-b");
    expect(tab.getAttribute("data-index")).toBe("1");
    expect(tab.getAttribute("data-active")).toBe("false");
    expect(tab.getAttribute("data-has-handle")).toBe("true");
    expect(tab.getAttribute("aria-roledescription")).toBe("sortable");
    expect(wrapper("b").style.opacity).toBe("1");
    expect(wrapper("b").style.zIndex).toBe("1");
    expect(wrapper("b").style.transform).toBe("");
  });

  it("marks the dragged item active and reports the new order when dropped on another", () => {
    const onDragEnd = vi.fn();
    render(
      <SortableInlineList
        data={TABS}
        keyExtractor={keyExtractor}
        renderItem={renderTab}
        onDragEnd={onDragEnd}
      />,
    );
    act(() => context().onDragStart?.({ active: { id: "a" } } as DragStartEvent));
    expect(screen.getByTestId("tab-a").getAttribute("data-active")).toBe("true");
    expect(screen.getByTestId("tab-b").getAttribute("data-active")).toBe("false");

    act(() => context().onDragEnd?.({ active: { id: "a" }, over: { id: "c" } } as DragEndEvent));
    expect(onDragEnd).toHaveBeenCalledWith([{ id: "b" }, { id: "c" }, { id: "a" }]);
    expect(screen.getByTestId("tab-a").getAttribute("data-active")).toBe("false");
  });

  it("reports nothing when the item is dropped in place, outside, or the drag is cancelled", () => {
    const onDragEnd = vi.fn();
    render(
      <SortableInlineList
        data={TABS}
        keyExtractor={keyExtractor}
        renderItem={renderTab}
        onDragEnd={onDragEnd}
      />,
    );
    drag("a", "a");
    drag("a", null);
    act(() => context().onDragStart?.({ active: { id: "b" } } as DragStartEvent));
    act(() => context().onDragCancel?.({} as never));
    expect(screen.getByTestId("tab-b").getAttribute("data-active")).toBe("false");
    expect(onDragEnd).not.toHaveBeenCalled();
  });

  it("ignores drags while disabled", () => {
    const onDragEnd = vi.fn();
    render(
      <SortableInlineList
        data={TABS}
        keyExtractor={keyExtractor}
        renderItem={renderTab}
        onDragEnd={onDragEnd}
        disabled
      />,
    );
    act(() => context().onDragStart?.({ active: { id: "a" } } as DragStartEvent));
    expect(screen.getByTestId("tab-a").getAttribute("data-active")).toBe("false");
    drag("a", "c");
    expect(onDragEnd).not.toHaveBeenCalled();
  });

  it("locks drags to the horizontal axis", () => {
    render(<SortableInlineList data={TABS} keyExtractor={keyExtractor} renderItem={renderTab} />);
    const [modifier] = context().modifiers ?? [];
    expect(modifier?.({ transform: { x: 12, y: 30, scaleX: 1, scaleY: 1 } } as never)).toEqual({
      x: 12,
      y: 0,
      scaleX: 1,
      scaleY: 1,
    });
  });

  describe("inside an external drag context", () => {
    it("adds no context of its own and takes the active item and item data from the owner", () => {
      const getItemData = vi.fn((tab: Tab, index: number) => ({ kind: "workspace-tab", index }));
      render(
        <DndContext>
          <SortableInlineList
            data={TABS}
            keyExtractor={keyExtractor}
            renderItem={renderTab}
            externalDndContext
            activeId="c"
            getItemData={getItemData}
          />
        </DndContext>,
      );
      // Only the owner's context above exists; the list did not nest another one.
      expect(h.contexts).toHaveLength(1);
      expect(order()).toEqual(["a", "b", "c"]);
      expect(screen.getByTestId("tab-c").getAttribute("data-active")).toBe("true");
      expect(screen.getByTestId("tab-a").getAttribute("data-active")).toBe("false");
      expect(getItemData).toHaveBeenCalledWith({ id: "b" }, 1);
      // The owner's overlay carries the moving chip, so rows are never transformed here.
      expect(wrapper("c").style.transform).toBe("");
    });
  });
});
