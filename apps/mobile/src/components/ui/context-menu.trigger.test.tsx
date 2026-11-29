/** @vitest-environment jsdom */
import React, { createRef } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Text, type View } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContextMenu, ContextMenuTrigger, useContextMenu } from "./context-menu";

vi.mock("@/constants/platform", () => ({ isNative: false, isWeb: true }));

let menu: ReturnType<typeof useContextMenu>;

function Probe() {
  menu = useContextMenu();
  return null;
}

type TriggerProps = React.ComponentProps<typeof ContextMenuTrigger>;

function renderRow(props: Partial<TriggerProps> = {}) {
  return render(
    <ContextMenu>
      <ContextMenuTrigger testID="row" {...props}>
        <Text>agent row</Text>
      </ContextMenuTrigger>
      <Probe />
    </ContextMenu>,
  );
}

function rightClick(point: { clientX: number; clientY: number } = { clientX: 140, clientY: 260 }) {
  return fireEvent.contextMenu(screen.getByTestId("row"), point);
}

beforeEach(() => {
  vi.stubGlobal("React", React);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ContextMenuTrigger on web", () => {
  it("opens the menu at the pointer on right click, in place of the browser's own menu", () => {
    const onContextMenu = vi.fn();
    renderRow({ onContextMenu });
    expect(menu.open).toBe(false);

    const notPrevented = rightClick();

    expect(notPrevented).toBe(false);
    expect(menu.open).toBe(true);
    expect(menu.anchorRect).toEqual({ x: 140, y: 260, width: 0, height: 0 });
    expect(onContextMenu).toHaveBeenCalledOnce();
  });

  it("stays closed while disabled, turned off, or turned off for web", () => {
    for (const props of [{ disabled: true }, { enabled: false }, { enabledOnWeb: false }]) {
      renderRow(props);

      rightClick();

      expect(menu.open).toBe(false);
      expect(menu.anchorRect).toBeNull();
      cleanup();
    }
  });

  it("is not turned off on web by the mobile switch", () => {
    renderRow({ enabledOnMobile: false });

    rightClick();

    expect(menu.open).toBe(true);
  });

  it("gives its node to the menu and to the caller's ref, object or callback", () => {
    const objectRef = createRef<View | null>();
    renderRow({ triggerRef: objectRef });
    expect(objectRef.current).toBe(screen.getByTestId("row"));
    expect(menu.triggerRef.current).toBe(screen.getByTestId("row"));
    cleanup();

    const callbackRef = vi.fn();
    renderRow({ triggerRef: callbackRef });
    expect(callbackRef).toHaveBeenCalledWith(screen.getByTestId("row"));
  });

  it("restyles the trigger while its menu is open", () => {
    renderRow({
      style: ({ open }) => ({ backgroundColor: open ? "rgb(1, 2, 3)" : "rgb(9, 9, 9)" }),
    });
    expect(screen.getByTestId("row").style.backgroundColor).toBe("rgb(9, 9, 9)");

    rightClick();

    expect(screen.getByTestId("row").style.backgroundColor).toBe("rgb(1, 2, 3)");
  });

  it("can wrap content that keeps its own press handling, opening on right click only", () => {
    renderRow({
      contextOnly: true,
      style: ({ open }) => ({ opacity: open ? 0.5 : 1 }),
    });
    const row = screen.getByTestId("row");
    expect(row.getAttribute("role")).toBeNull();
    expect(row.style.opacity).toBe("1");

    rightClick({ clientX: 12, clientY: 34 });

    expect(menu.open).toBe(true);
    expect(menu.anchorRect).toEqual({ x: 12, y: 34, width: 0, height: 0 });
    expect(row.style.opacity).toBe("0.5");
  });

  it("keeps a static style on content that only opens on right click", () => {
    renderRow({ contextOnly: true, style: { opacity: 0.8 } });

    expect(screen.getByTestId("row").style.opacity).toBe("0.8");
    expect(screen.getByTestId("row").textContent).toBe("agent row");
  });

  it("refuses to work outside a context menu", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    expect(() => render(<ContextMenuTrigger>row</ContextMenuTrigger>)).toThrow(
      "ContextMenuTrigger must be used within a menu root",
    );
    vi.restoreAllMocks();
  });
});
