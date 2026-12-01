/**
 * @vitest-environment jsdom
 */
import React, { createRef } from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { Text, type View } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useMenuContext } from "./menu-context";
import { MenuRoot, MenuTrigger } from "./menu-root";

beforeEach(() => vi.stubGlobal("React", React));

describe("MenuTrigger", () => {
  it("forwards its rendered trigger to callers", () => {
    const triggerRef = createRef<View>();

    render(
      <MenuRoot>
        <MenuTrigger ref={triggerRef} accessibilityLabel="Open menu">
          <Text>Open</Text>
        </MenuTrigger>
      </MenuRoot>,
    );

    expect(triggerRef.current).not.toBeNull();
  });
});

describe("MenuTrigger presses", () => {
  afterEach(cleanup);

  function Expanded() {
    return <Text testID="expanded">{String(useMenuContext("Expanded").open)}</Text>;
  }

  it("toggles the menu, hands its node to a callback ref, and styles itself by open state", () => {
    const nodes: (View | null)[] = [];
    const style = vi.fn(({ open }: { open: boolean }) => ({ opacity: open ? 0.5 : 1 }));
    const view = render(
      <MenuRoot>
        <MenuTrigger
          ref={(node) => {
            nodes.push(node);
          }}
          style={style}
          testID="trigger"
        >
          {({ open }) => <Text>{open ? "Close" : "Open"}</Text>}
        </MenuTrigger>
        <Expanded />
      </MenuRoot>,
    );
    expect(nodes[0]).not.toBeNull();

    fireEvent.click(view.getByTestId("trigger"));
    expect(view.getByTestId("expanded").textContent).toBe("true");
    expect(view.getByTestId("trigger").textContent).toBe("Close");
    expect(style).toHaveBeenLastCalledWith(expect.objectContaining({ open: true }));

    fireEvent.click(view.getByTestId("trigger"));
    expect(view.getByTestId("expanded").textContent).toBe("false");
  });

  it("stays shut while disabled", () => {
    const view = render(
      <MenuRoot>
        <MenuTrigger disabled testID="trigger">
          <Text>Open</Text>
        </MenuTrigger>
        <Expanded />
      </MenuRoot>,
    );

    fireEvent.click(view.getByTestId("trigger"));

    expect(view.getByTestId("expanded").textContent).toBe("false");
  });
});
