// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  isRenderProfileEnabled,
  recordRenderProfileReasons,
  RenderProfile,
} from "./render-profiler";

function resetGlobals() {
  globalThis.__PASEO_RENDER_PROFILE__ = undefined;
  globalThis.__PASEO_RENDER_PROFILE_REASONS__ = undefined;
  globalThis.__PASEO_RESET_RENDER_PROFILE__ = undefined;
  globalThis.__PASEO_RENDER_PROFILE_ENABLED__ = undefined;
}

beforeEach(() => {
  resetGlobals();
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  cleanup();
  resetGlobals();
  window.history.replaceState(null, "", "/");
});

describe("isRenderProfileEnabled", () => {
  it("is off by default", () => {
    expect(isRenderProfileEnabled()).toBe(false);
  });

  it("turns on through the global flag", () => {
    globalThis.__PASEO_RENDER_PROFILE_ENABLED__ = true;
    expect(isRenderProfileEnabled()).toBe(true);
  });

  it("turns on through the renderProfile query parameter", () => {
    window.history.replaceState(null, "", "/?renderProfile=1");
    expect(isRenderProfileEnabled()).toBe(true);
    window.history.replaceState(null, "", "/?renderProfile=0");
    expect(isRenderProfileEnabled()).toBe(false);
  });
});

describe("RenderProfile", () => {
  it("renders children without recording samples when disabled", () => {
    render(
      <RenderProfile id="list">
        <span>child</span>
      </RenderProfile>,
    );
    expect(screen.getByText("child")).toBeTruthy();
    expect(globalThis.__PASEO_RENDER_PROFILE__).toBeUndefined();
    expect(globalThis.__PASEO_RESET_RENDER_PROFILE__).toBeUndefined();
  });

  it("records a mount sample and exposes a reset hook when enabled", () => {
    globalThis.__PASEO_RENDER_PROFILE_ENABLED__ = true;
    render(
      <RenderProfile id="list">
        <span>child</span>
      </RenderProfile>,
    );
    expect(screen.getByText("child")).toBeTruthy();
    const samples = globalThis.__PASEO_RENDER_PROFILE__ ?? [];
    expect(samples).toEqual([expect.objectContaining({ id: "list", phase: "mount" })]);

    recordRenderProfileReasons("list", ["props"]);
    globalThis.__PASEO_RESET_RENDER_PROFILE__?.();
    expect(globalThis.__PASEO_RENDER_PROFILE__).toEqual([]);
    expect(globalThis.__PASEO_RENDER_PROFILE_REASONS__).toEqual({});
  });
});

describe("recordRenderProfileReasons", () => {
  it("ignores reasons while profiling is disabled", () => {
    recordRenderProfileReasons("row", ["props"]);
    expect(globalThis.__PASEO_RENDER_PROFILE_REASONS__).toBeUndefined();
  });

  it("ignores an empty reason list", () => {
    globalThis.__PASEO_RENDER_PROFILE_ENABLED__ = true;
    recordRenderProfileReasons("row", []);
    expect(globalThis.__PASEO_RENDER_PROFILE_REASONS__).toBeUndefined();
  });

  it("counts each reason per profiled id", () => {
    globalThis.__PASEO_RENDER_PROFILE_ENABLED__ = true;
    recordRenderProfileReasons("row", ["props", "state"]);
    recordRenderProfileReasons("row", ["props"]);
    recordRenderProfileReasons("header", ["context"]);
    expect(globalThis.__PASEO_RENDER_PROFILE_REASONS__).toEqual({
      row: { props: 2, state: 1 },
      header: { context: 1 },
    });
  });
});
