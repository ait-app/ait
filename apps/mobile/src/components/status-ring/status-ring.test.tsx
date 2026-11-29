// @vitest-environment jsdom
import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import type { StyleProp, ViewStyle } from "react-native";
import { useUnistyles } from "react-native-unistyles";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SurfaceBackdrop } from "@/styles/surface-backdrop";
import { getStatusRingRotation, STATUS_RING_FRAME_SIZE } from "./geometry";
import { StatusRing as WebStatusRing } from "./index.web";

// Under Vitest the bare specifier resolves to the web clock. The native ring imports the native
// clock through it, so the module carries both here.
vi.mock("@/components/status-ring/clock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./clock.web")>()),
  ...(await vi.importActual<typeof import("./clock")>("./clock.ts")),
}));
vi.mock("react-native-worklets", () => ({
  scheduleOnUI: <Args extends unknown[]>(worklet: (...args: Args) => void, ...args: Args) =>
    worklet(...args),
}));
vi.mock("react-native-reanimated", async () => {
  const React = await import("react");
  const { StyleSheet } = await import("react-native");
  return {
    default: {
      // Shows the rotation the animated style resolved to on this render.
      View: ({ style, children }: { style: StyleProp<ViewStyle>; children: ReactNode }) => {
        const [rotate] = (StyleSheet.flatten(style).transform ?? []) as { rotate: string }[];
        return (
          <div data-rotate={rotate?.rotate} data-testid="rotator">
            {children}
          </div>
        );
      },
    },
    makeMutable: <T,>(value: T) => ({ value }),
    useAnimatedStyle: (style: () => object) => style(),
    useSharedValue: <T,>(value: T) => React.useRef({ value }).current,
  };
});

const { StatusRing: NativeStatusRing } =
  await vi.importActual<typeof import("./index")>("./index.tsx");

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("web status ring", () => {
  interface StartedAnimation {
    keyframes: PropertyIndexedKeyframes;
    timing: KeyframeAnimationOptions;
    startTime: number | null;
    cancelled: boolean;
  }
  let started: StartedAnimation[] = [];

  beforeEach(() => {
    started = [];
    // jsdom has no Web Animations: record what the ring asks the browser to run.
    Object.assign(HTMLElement.prototype, {
      animate(keyframes: PropertyIndexedKeyframes, timing: KeyframeAnimationOptions) {
        const animation: StartedAnimation = {
          keyframes,
          timing,
          startTime: null,
          cancelled: false,
        };
        started.push(animation);
        return Object.assign(animation, { cancel: () => (animation.cancelled = true) });
      },
    });
  });
  afterEach(() => {
    Reflect.deleteProperty(HTMLElement.prototype, "animate");
  });

  it("turns forever at one speed, anchored to the document timeline rather than to mount time", () => {
    render(
      <>
        <WebStatusRing />
        <WebStatusRing />
      </>,
    );
    expect(started).toHaveLength(2);
    for (const animation of started) {
      expect(animation.keyframes).toEqual({ transform: ["rotate(0deg)", "rotate(360deg)"] });
      expect(animation.timing).toEqual({ duration: 900, easing: "linear", iterations: Infinity });
      // The same start for every ring is what keeps a sidebar full of them in step.
      expect(animation.startTime).toBe(0);
    }
  });

  it("stops its animation when it unmounts", () => {
    const view = render(<WebStatusRing />);
    expect(started[0].cancelled).toBe(false);
    view.unmount();
    expect(started[0].cancelled).toBe(true);
  });

  function frameOf(view: { container: HTMLElement }) {
    return view.container.firstElementChild as HTMLElement;
  }
  function Themed({ read }: { read: (colors: Record<string, string>) => void }) {
    read(useUnistyles().theme.colors as unknown as Record<string, string>);
    return null;
  }

  it("draws a track, a moving quarter and a centre dot inside its knockout frame", () => {
    const view = render(<WebStatusRing />);
    const frame = frameOf(view);
    expect(frame.style.width).toBe(`${STATUS_RING_FRAME_SIZE}px`);
    expect(frame.childElementCount).toBe(3);
    // On flat background there is nothing to knock out.
    expect(frame.style.backgroundColor).toBe("");
  });

  it.each([
    "surface0",
    "surface1",
    "surface2",
    "surfaceSidebar",
    "surfaceSidebarHover",
    "surfaceSidebarSelected",
  ] as const)("fills its frame with the %s it sits on", (backdrop: SurfaceBackdrop) => {
    let colors: Record<string, string> = {};
    render(<Themed read={(theme) => (colors = theme)} />);
    const expected = document.createElement("div");
    expected.style.backgroundColor = colors[backdrop];
    expect(expected.style.backgroundColor).not.toBe("");

    const view = render(<WebStatusRing backdrop={backdrop} />);
    expect(frameOf(view).style.backgroundColor).toBe(expected.style.backgroundColor);
  });
});

describe("native status ring", () => {
  let now = 0;
  let frames: FrameRequestCallback[] = [];
  /** Runs the animation frame the clock asked for, if it asked for one. */
  function nextFrame() {
    for (const callback of frames.splice(0)) callback(now);
  }

  beforeEach(() => {
    now = 0;
    frames = [];
    vi.spyOn(Date, "now").mockImplementation(() => now);
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
      frames.push(callback),
    );
  });

  /** A ring whose current rotation can be read back by rendering it again. */
  function mountRing(testID: string) {
    const tree = (backdrop: SurfaceBackdrop) => (
      <div data-testid={testID}>
        <NativeStatusRing backdrop={backdrop} />
      </div>
    );
    const view = render(tree("surface0"));
    let flip = false;
    return {
      unmount: view.unmount,
      rotation: () => {
        flip = !flip;
        view.rerender(tree(flip ? "surface1" : "surface0"));
        return screen
          .getByTestId(testID)
          .querySelector('[data-testid="rotator"]')
          ?.getAttribute("data-rotate");
      },
    };
  }

  it("runs one shared clock while any ring is mounted and stops it after the last one goes", () => {
    now = 225;
    const first = mountRing("first");
    expect(frames).toHaveLength(1);
    expect(first.rotation()).toBe(`${getStatusRingRotation(225)}deg`);
    expect(first.rotation()).toBe("90deg");

    // A second ring joins the running clock instead of starting its own.
    now = 300;
    const second = mountRing("second");
    expect(frames).toHaveLength(1);

    now = 450;
    nextFrame();
    expect(frames).toHaveLength(1);
    // Mounted at different moments, the two are in phase.
    expect(first.rotation()).toBe("180deg");
    expect(second.rotation()).toBe("180deg");

    first.unmount();
    now = 675;
    nextFrame();
    expect(frames).toHaveLength(1);
    expect(second.rotation()).toBe("270deg");

    second.unmount();
    nextFrame();
    expect(frames).toHaveLength(0);
  });

  it("starts from the current phase when a ring appears after the clock had stopped", () => {
    now = 100;
    const earlier = mountRing("earlier");
    earlier.unmount();
    nextFrame();
    expect(frames).toHaveLength(0);

    now = 1350;
    const later = mountRing("later");
    expect(frames).toHaveLength(1);
    expect(later.rotation()).toBe("180deg");
    later.unmount();
    nextFrame();
  });
});
