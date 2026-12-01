/** @vitest-environment jsdom */
import React, { createRef, Profiler, type ReactElement } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Text, View } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { AnchoredSurface, MenuOverlay } from "./menu-overlay";

const env = vi.hoisted(() => ({ web: true }));

vi.mock("@/constants/platform", () => ({
  get isWeb() {
    return env.web;
  },
  get isNative() {
    return !env.web;
  },
}));

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

type SurfaceProps = Partial<React.ComponentProps<typeof AnchoredSurface>>;

function place(node: HTMLElement, box: Box) {
  node.getBoundingClientRect = () =>
    ({ ...box, x: box.left, y: box.top, right: 0, bottom: 0, toJSON: () => box }) as DOMRect;
}

/** Reports a size for the content wrapper, as react-native-web's resize observer would. */
function sizeContent(width: number, height: number) {
  const wrapper = screen.getByTestId("content").parentElement as unknown as Record<string, unknown>;
  const handler = wrapper.__reactLayoutHandler;
  if (typeof handler !== "function") throw new Error("The content wrapper has no layout handler");
  act(() => handler({ nativeEvent: { layout: { x: 0, y: 0, width, height } } }));
}

/** Lets react-native-web's deferred measureInWindow and any queued frames run. */
async function flush(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms); // virtual time
  });
}

function surface(): HTMLElement {
  return screen.getByTestId("surface");
}

function Items(): ReactElement {
  return (
    <View testID="content">
      <button type="button" data-menu-item="true" data-menu-disabled="true">
        Disabled
      </button>
      <button type="button" data-menu-item="true">
        First
      </button>
      <button type="button" data-menu-item="true">
        Second
      </button>
      <button type="button" data-menu-item="true">
        Third
      </button>
    </View>
  );
}

function Harness({
  visible = true,
  onClose = () => {},
  surfaceProps = {},
  anchored = true,
}: {
  visible?: boolean;
  onClose?: () => void;
  surfaceProps?: SurfaceProps;
  anchored?: boolean;
}) {
  const anchorRef = React.useRef<View | null>(null);
  const emptyRef = React.useRef<View | null>(null);
  return (
    <>
      <View ref={anchorRef} testID="anchor">
        <Text>Open</Text>
      </View>
      <MenuOverlay visible={visible} onClose={onClose}>
        <AnchoredSurface
          open={visible}
          onClose={onClose}
          anchorRect={null}
          anchorRef={anchored ? anchorRef : emptyRef}
          testID="surface"
          {...surfaceProps}
        >
          <Items />
        </AnchoredSurface>
      </MenuOverlay>
    </>
  );
}

function button(name: string): HTMLElement {
  return screen.getByText(name);
}

function press(key: string) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  act(() => {
    (document.activeElement ?? document.body).dispatchEvent(event);
  });
  return event;
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("React", React);
  vi.useFakeTimers();
  env.web = true;
  // jsdom lays nothing out; give the window the size its viewport claims.
  Object.defineProperty(document.documentElement, "clientWidth", {
    configurable: true,
    value: 1_024,
  });
  Object.defineProperty(document.documentElement, "clientHeight", {
    configurable: true,
    value: 768,
  });
  window.dispatchEvent(new Event("resize"));
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(document.documentElement, "clientWidth");
  Reflect.deleteProperty(document.documentElement, "clientHeight");
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("AnchoredSurface", () => {
  it("measures off-screen, then sits below its anchor and focuses the first enabled row", async () => {
    render(<Harness />);
    place(screen.getByTestId("anchor"), { left: 40, top: 100, width: 60, height: 20 });

    expect(surface().style.top).toBe("-9999px");
    expect(surface().style.left).toBe("-9999px");

    await flush();
    sizeContent(200, 120);
    await flush(16);

    expect(surface().style.top).toBe("124px");
    expect(surface().style.left).toBe("40px");
    expect(document.activeElement).toBe(button("First"));
  });

  it("places itself against an explicit rect without measuring the anchor", async () => {
    render(
      <Harness
        surfaceProps={{ anchorRect: { x: 300, y: 50, width: 40, height: 10 }, offset: 8 }}
      />,
    );

    sizeContent(200, 100);
    await flush();

    expect(surface().style.top).toBe("68px");
    expect(surface().style.left).toBe("300px");
  });

  it("stays off-screen while there is nothing to anchor to", async () => {
    render(<Harness anchored={false} />);

    sizeContent(200, 100);
    await flush(200);

    expect(surface().style.top).toBe("-9999px");
  });

  it("releases the height snapshot the entering animation leaves on the surface", async () => {
    const { rerender } = render(
      <Harness surfaceProps={{ anchorRect: { x: 0, y: 0, width: 10, height: 10 } }} />,
    );
    sizeContent(200, 100);
    await flush();
    surface().style.height = "100px";

    await flush(150);

    expect(surface().style.height).toBe("");

    surface().style.height = "100px";
    rerender(
      <Harness
        surfaceProps={{ anchorRect: { x: 0, y: 0, width: 10, height: 10 }, revision: "page-2" }}
      />,
    );
    await flush(0);

    expect(surface().style.height).toBe("");
  });

  it("caps a scrollable surface's viewport at its max height", async () => {
    render(
      <Harness
        surfaceProps={{
          anchorRect: { x: 0, y: 0, width: 10, height: 10 },
          scrollable: true,
          maxHeight: 200,
        }}
      />,
    );

    sizeContent(200, 500);
    await flush();

    const viewport = surface().firstElementChild as HTMLElement;
    expect(viewport.style.height).toBe("200px");
  });

  it("caps a scrollable surface at the viewport when no max height is given", async () => {
    render(
      <Harness
        surfaceProps={{ anchorRect: { x: 0, y: 0, width: 10, height: 10 }, scrollable: true }}
      />,
    );

    sizeContent(200, 5000);
    await flush();

    const viewport = surface().firstElementChild as HTMLElement;
    expect(viewport.style.height).toBe("752px");
  });

  it("ignores a layout report that repeats the size it already has", async () => {
    let commits = 0;
    render(
      <Profiler id="surface" onRender={() => (commits += 1)}>
        <Harness surfaceProps={{ anchorRect: { x: 0, y: 0, width: 10, height: 10 } }} />
      </Profiler>,
    );
    sizeContent(200, 100);
    await flush();
    const placed = surface();
    const settled = commits;

    sizeContent(200, 100);
    await flush();

    // React may commit the update it bails out of, but a new size would also commit the surface's
    // re-placement on top of it.
    expect(commits - settled).toBeLessThanOrEqual(1);
    expect(surface()).toBe(placed);
    expect(surface().style.top).toBe("14px");
  });

  it("closes from its backdrop on press and on a context-menu click", () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);

    fireEvent.click(screen.getByTestId("surface-backdrop"));
    fireEvent.contextMenu(screen.getByTestId("surface-backdrop"));

    expect(onClose).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("surface-backdrop").getAttribute("aria-label")).toBe(
      i18n.t("menu.backdrop"),
    );
  });

  it("forgets its placement when closed, and measures afresh when reopened", async () => {
    const rect = { x: 0, y: 0, width: 10, height: 10 };
    function Bare({ open }: { open: boolean }) {
      return (
        <AnchoredSurface
          open={open}
          onClose={() => {}}
          anchorRect={rect}
          anchorRef={createRef<View>()}
          scrollable
          testID="surface"
        >
          <View testID="content" />
        </AnchoredSurface>
      );
    }
    const { rerender } = render(<Bare open />);
    sizeContent(200, 100);
    await flush();
    expect(surface().style.top).toBe("14px");

    rerender(<Bare open={false} />);
    await flush(200);
    expect(screen.queryByTestId("surface")).toBeNull();

    rerender(<Bare open />);
    expect(surface().style.top).toBe("-9999px");
  });

  it("paints no backdrop for a submenu", () => {
    render(<Harness surfaceProps={{ backdrop: false }} />);

    expect(screen.queryByTestId("surface-backdrop")).toBeNull();
    expect(surface()).toBeTruthy();
  });

  it("drops a pending measurement when it closes before the anchor is measured", async () => {
    const { rerender } = render(<Harness />);
    place(screen.getByTestId("anchor"), { left: 40, top: 100, width: 60, height: 20 });

    rerender(<Harness visible={false} />);
    await flush();

    expect(screen.queryByTestId("surface")).toBeNull();

    rerender(<Harness />);
    expect(surface().style.top).toBe("-9999px");
  });
});

describe("MenuOverlay keyboard", () => {
  it("closes on Escape", () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);

    const event = press("Escape");

    expect(onClose).toHaveBeenCalledOnce();
    expect(event.defaultPrevented).toBe(true);
  });

  it("moves focus through enabled rows with arrows, Home and End, wrapping at the ends", () => {
    render(<Harness />);
    act(() => button("First").focus());

    press("ArrowDown");
    expect(document.activeElement).toBe(button("Second"));
    press("End");
    expect(document.activeElement).toBe(button("Third"));
    press("ArrowDown");
    expect(document.activeElement).toBe(button("First"));
    press("ArrowUp");
    expect(document.activeElement).toBe(button("Third"));
    press("Home");
    expect(document.activeElement).toBe(button("First"));
  });

  it("starts from the first or last row when focus sits on the surface itself", () => {
    render(<Harness />);

    act(() => surface().focus());
    press("ArrowDown");
    expect(document.activeElement).toBe(button("First"));

    act(() => surface().focus());
    press("ArrowUp");
    expect(document.activeElement).toBe(button("Third"));
  });

  it("activates the focused row with Enter or Space", () => {
    const onSecond = vi.fn();
    render(<Harness />);
    button("Second").addEventListener("click", onSecond);
    act(() => button("Second").focus());

    expect(press("Enter").defaultPrevented).toBe(true);
    expect(press(" ").defaultPrevented).toBe(true);

    expect(onSecond).toHaveBeenCalledTimes(2);
  });

  it("leaves other keys, and keys outside a menu surface, alone", () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);

    act(() => surface().focus());
    expect(press("Enter").defaultPrevented).toBe(false);
    act(() => button("First").focus());
    expect(press("a").defaultPrevented).toBe(false);

    act(() => screen.getByTestId("surface-backdrop").focus());
    expect(press("ArrowDown").defaultPrevented).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("leaves arrows alone on a surface without enabled rows", () => {
    render(
      <MenuOverlay visible onClose={() => {}}>
        <AnchoredSurface
          open
          onClose={() => {}}
          anchorRect={null}
          anchorRef={createRef<View>()}
          testID="surface"
        >
          <View testID="content">
            <Text>Nothing to pick</Text>
          </View>
        </AnchoredSurface>
      </MenuOverlay>,
    );
    act(() => surface().focus());

    expect(press("ArrowDown").defaultPrevented).toBe(false);
  });
});

describe("MenuOverlay", () => {
  it("renders nothing while hidden", () => {
    render(<Harness visible={false} />);

    expect(screen.queryByTestId("surface")).toBeNull();
    expect(screen.queryByTestId("content")).toBeNull();
  });

  it("portals into the overlay root on web", () => {
    render(<Harness />);

    expect(document.getElementById("overlay-root")?.contains(surface())).toBe(true);
  });

  it("presents in a modal off the web", async () => {
    env.web = false;
    render(<Harness surfaceProps={{ anchorRect: { x: 0, y: 0, width: 10, height: 10 } }} />);
    sizeContent(200, 100);
    await flush(150);

    expect(document.getElementById("overlay-root")).toBeNull();
    expect(screen.getByTestId("content").textContent).toContain("First");
  });
});
