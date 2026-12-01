/** @vitest-environment jsdom */
import React, { forwardRef } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { Text } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContextMenu, ContextMenuTrigger, useContextMenu } from "./context-menu";

const env = vi.hoisted(() => ({
  web: true,
  trigger: null as null | {
    onLongPress: (event: unknown) => void;
    onContextMenu: (event: unknown) => void;
  },
}));

vi.mock("@/constants/platform", () => ({
  get isWeb() {
    return env.web;
  },
  get isNative() {
    return !env.web;
  },
}));
// The press surface has its own tests; this one hands the trigger raw gesture events.
vi.mock("@/components/ui/press-highlight", () => ({
  PressHighlight: forwardRef(function PressHighlight(
    props: {
      onLongPress: (event: unknown) => void;
      onContextMenu: (event: unknown) => void;
      children?: React.ReactNode;
    },
    _ref,
  ) {
    env.trigger = props;
    return <div>{props.children}</div>;
  }),
}));

let menu: ReturnType<typeof useContextMenu>;

function Probe() {
  menu = useContextMenu();
  return null;
}

function renderRow(onLongPress = vi.fn()) {
  render(
    <ContextMenu>
      <ContextMenuTrigger onLongPress={onLongPress}>
        <Text>row</Text>
      </ContextMenuTrigger>
      <Probe />
    </ContextMenu>,
  );
  if (!env.trigger) throw new Error("The trigger never rendered");
  return { trigger: env.trigger, onLongPress };
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  env.web = true;
  env.trigger = null;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ContextMenuTrigger gestures on native", () => {
  beforeEach(() => {
    env.web = false;
  });

  it("opens the menu at a long press, then lets the caller see it", () => {
    const { trigger, onLongPress } = renderRow();
    const event = { nativeEvent: { pageX: 30, pageY: 70 } };

    act(() => trigger.onLongPress(event));

    expect(menu.open).toBe(true);
    expect(menu.anchorRect).toEqual({ x: 30, y: 70, width: 0, height: 0 });
    expect(onLongPress).toHaveBeenCalledExactlyOnceWith(event);
  });

  it("has no context-menu click to answer", () => {
    const { trigger } = renderRow();

    act(() => trigger.onContextMenu({ clientX: 5, clientY: 5 }));

    expect(menu.open).toBe(false);
  });
});

describe("ContextMenuTrigger gestures on web", () => {
  it("leaves a long press to the caller", () => {
    const { trigger, onLongPress } = renderRow();

    act(() => trigger.onLongPress({ nativeEvent: { pageX: 1, pageY: 1 } }));

    expect(onLongPress).toHaveBeenCalledOnce();
    expect(menu.open).toBe(false);
  });

  it("opens at page coordinates when the event has them", () => {
    const { trigger } = renderRow();

    act(() => trigger.onContextMenu({ pageX: 12, pageY: 34 }));

    expect(menu.anchorRect).toEqual({ x: 12, y: 34, width: 0, height: 0 });
  });

  it("stays closed for an event it cannot place", () => {
    const { trigger } = renderRow();

    act(() => trigger.onContextMenu({ nativeEvent: { target: null } }));
    act(() => trigger.onContextMenu(null));

    expect(menu.open).toBe(false);
    expect(menu.anchorRect).toBeNull();
  });
});
