// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VolumeMeter } from "./volume-meter";

const animation = vi.hoisted(() => ({
  /** Every timed transition that was started: where to, and how long it takes. */
  timings: [] as { to: number; duration: number }[],
  /** Repeat counts of the looping animations that were started (-1 is forever). */
  repeats: [] as number[],
}));

// Animations resolve to their end value at once, so a render shows where each bar settles.
vi.mock("react-native-reanimated", async () => {
  const React = await import("react");
  const { View } = await import("react-native");
  return {
    default: { View },
    Easing: { inOut: () => "inOut", out: () => "out", ease: "ease", cubic: "cubic" },
    useAnimatedStyle: (style: () => object) => style(),
    withTiming: (to: number, config: { duration: number }) => {
      animation.timings.push({ to, duration: config.duration });
      return to;
    },
    withSequence: (...steps: number[]) => steps.at(-1),
    withRepeat: (value: number, count: number) => {
      animation.repeats.push(count);
      return value;
    },
    useSharedValue: <T,>(initial: T) => {
      const [, rerender] = React.useReducer((count: number) => count + 1, 0);
      const ref = React.useRef<{ value: T } | null>(null);
      if (!ref.current) {
        let current = initial;
        ref.current = {
          get value() {
            return current;
          },
          set value(next: T) {
            current = next;
            rerender();
          },
        };
      }
      return ref.current;
    },
  };
});

afterEach(() => {
  cleanup();
  animation.timings.length = 0;
  animation.repeats.length = 0;
});

function bars(container: HTMLElement) {
  const children = Array.from(container.firstElementChild?.children ?? []) as HTMLElement[];
  // Bars and the spacers between them alternate.
  return [children[0], children[2], children[4]].map((bar) => ({
    height: Number.parseFloat(bar.style.height),
    opacity: Number.parseFloat(bar.style.opacity),
    color: bar.style.backgroundColor,
  }));
}

describe("VolumeMeter", () => {
  it("rests three even bars and pulses them forever while there is no sound", () => {
    const { container } = render(<VolumeMeter volume={0} />);
    expect(bars(container)).toEqual([
      { height: 12, opacity: 0.5, color: "rgb(17, 17, 17)" },
      { height: 12, opacity: 0.5, color: "rgb(17, 17, 17)" },
      { height: 12, opacity: 0.5, color: "rgb(17, 17, 17)" },
    ]);
    expect(animation.repeats).toEqual([-1, -1, -1]);
  });

  it("raises the bars with the volume, the first the most, and brightens while speaking", () => {
    const { container } = render(<VolumeMeter volume={0.5} isSpeaking />);
    const [first, second, third] = bars(container);
    expect(first.height).toBeCloseTo(12 + 30 * 0.5 * 1.2);
    expect(second.height).toBeCloseTo(12 + 30 * 0.5 * 1.05);
    expect(third.height).toBeCloseTo(12 + 30 * 0.5 * 0.9);
    for (const bar of [first, second, third]) expect(bar.opacity).toBeCloseTo(0.9 + 0.5 * 0.3);
  });

  it("keeps the bars dim when the sound is not speech", () => {
    const { container } = render(<VolumeMeter volume={0.5} />);
    expect(bars(container).map((bar) => bar.opacity)).toEqual([0.5, 0.5, 0.5]);
    expect(bars(container)[0].height).toBeCloseTo(30);
  });

  it("flattens and fades the bars while muted, whatever the input level", () => {
    const { container } = render(<VolumeMeter volume={0.9} isMuted isSpeaking />);
    expect(bars(container).map(({ height, opacity }) => ({ height, opacity }))).toEqual([
      { height: 12, opacity: 0.3 },
      { height: 12, opacity: 0.3 },
      { height: 12, opacity: 0.3 },
    ]);
    // Nothing loops while muted.
    expect(animation.repeats).toEqual([]);
  });

  it("returns to the flat muted bars when muted mid-sound", () => {
    const view = render(<VolumeMeter volume={0.8} isSpeaking />);
    expect(bars(view.container)[0].height).toBeGreaterThan(12);
    view.rerender(<VolumeMeter volume={0.8} isSpeaking isMuted />);
    expect(bars(view.container).map((bar) => bar.height)).toEqual([12, 12, 12]);
  });

  it("follows a rise faster than a fall", () => {
    const view = render(<VolumeMeter volume={0.2} />);
    const volumeTimings = () =>
      animation.timings.filter((timing) => timing.duration === 70 || timing.duration === 140);
    expect(volumeTimings().at(-1)).toEqual({ to: 0.2, duration: 70 });
    view.rerender(<VolumeMeter volume={0.8} />);
    expect(volumeTimings().at(-1)).toEqual({ to: 0.8, duration: 70 });
    view.rerender(<VolumeMeter volume={0.1} />);
    expect(volumeTimings().at(-1)).toEqual({ to: 0.1, duration: 140 });
  });

  it("takes the colour its caller gives it", () => {
    const { container } = render(<VolumeMeter volume={0} color="#ff0000" />);
    expect(bars(container).map((bar) => bar.color)).toEqual([
      "rgb(255, 0, 0)",
      "rgb(255, 0, 0)",
      "rgb(255, 0, 0)",
    ]);
  });
});
