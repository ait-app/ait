/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Text } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ComposerTrackActions,
  ComposerTrackBar,
  ComposerTrackPill,
  ComposerTrackRow,
  type ComposerTrackPillSegment,
} from "./tracks";

beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// The running ring is a Web Animations rotation jsdom cannot run; the browser test covers it.
const SEGMENTS: ComposerTrackPillSegment[] = [
  { bucket: "needs_input", text: "1 waiting" },
  { bucket: "failed", text: "1 failed" },
  { bucket: "attention", text: "1 done" },
  { bucket: "done", text: "2 idle" },
];

function openPanel() {
  act(() => {
    fireEvent.click(screen.getByTestId("pill"));
  });
}

describe("ComposerTrackPill", () => {
  it("draws one mark per state and reads every segment aloud by default", () => {
    render(
      <ComposerTrackBar>
        <ComposerTrackPill testID="pill" segments={SEGMENTS} panelTitle="Subagents">
          <Text>panel</Text>
        </ComposerTrackPill>
      </ComposerTrackBar>,
    );

    const pill = screen.getByTestId("pill");
    expect(pill.getAttribute("aria-label")).toBe("1 waiting 1 failed 1 done 2 idle");
    expect(pill.getAttribute("aria-expanded")).toBe("false");
    SEGMENTS.forEach((segment, index) => {
      expect(screen.getByTestId(`pill-segment-${index}`).textContent).toBe(segment.text);
    });
  });

  it("opens its panel and closes it when a navigating row is chosen", () => {
    const onPress = vi.fn();
    render(
      <ComposerTrackPill
        testID="pill"
        segments={[{ bucket: null, text: "3" }]}
        panelTitle="Subagents"
        accessibilityLabel="3 subagents"
      >
        <ComposerTrackActions>
          <Text>Archive all</Text>
        </ComposerTrackActions>
        <ComposerTrackRow testID="row" accessibilityLabel="Subagent one" onPress={onPress}>
          {({ active }) => <Text testID="row-state">{active ? "active" : "idle"}</Text>}
        </ComposerTrackRow>
        <ComposerTrackRow accessibilityLabel="Read only">
          <Text>Read only</Text>
        </ComposerTrackRow>
      </ComposerTrackPill>,
    );
    expect(screen.getByTestId("pill").getAttribute("aria-label")).toBe("3 subagents");

    openPanel();
    expect(screen.getByTestId("pill").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByLabelText("Read only").textContent).toBe("Read only");
    expect(screen.getByTestId("row-state").textContent).toBe("idle");

    act(() => {
      fireEvent.pointerEnter(screen.getByTestId("row").parentElement!);
    });
    expect(screen.getByTestId("row-state").textContent).toBe("active");
    act(() => {
      fireEvent.pointerLeave(screen.getByTestId("row").parentElement!);
    });
    expect(screen.getByTestId("row-state").textContent).toBe("idle");

    act(() => {
      fireEvent.click(screen.getByTestId("row"));
    });
    expect(onPress).toHaveBeenCalledOnce();
    expect(screen.getByTestId("pill").getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps the panel open for a row whose result lands inside it", () => {
    const onPress = vi.fn();
    render(
      <ComposerTrackPill testID="pill" segments={[{ bucket: null, text: "2" }]} panelTitle="Tasks">
        <ComposerTrackActions divided={false}>
          <Text>Clear</Text>
        </ComposerTrackActions>
        <ComposerTrackRow testID="row" closeOnSelect={false} onPress={onPress}>
          <Text>Expand</Text>
        </ComposerTrackRow>
      </ComposerTrackPill>,
    );

    openPanel();
    act(() => {
      fireEvent.click(screen.getByTestId("row"));
    });

    expect(onPress).toHaveBeenCalledOnce();
    expect(screen.getByTestId("pill").getAttribute("aria-expanded")).toBe("true");
  });
});
