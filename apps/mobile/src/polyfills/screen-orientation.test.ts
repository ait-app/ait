// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { polyfillScreenOrientation } from "./screen-orientation";

const original = Object.getOwnPropertyDescriptor(screen, "orientation");

function removeOrientation() {
  Object.defineProperty(screen, "orientation", { value: undefined, configurable: true });
}

afterEach(() => {
  if (original) Object.defineProperty(screen, "orientation", original);
  else delete (screen as unknown as { orientation?: unknown }).orientation;
  vi.unstubAllGlobals();
});

describe("polyfillScreenOrientation", () => {
  it("derives the orientation from the window's shape when the runtime lacks the API", () => {
    removeOrientation();
    polyfillScreenOrientation();

    vi.stubGlobal("innerWidth", 1280);
    vi.stubGlobal("innerHeight", 720);
    expect(screen.orientation.type).toBe("landscape-primary");

    vi.stubGlobal("innerWidth", 600);
    vi.stubGlobal("innerHeight", 900);
    expect(screen.orientation.type).toBe("portrait-primary");
    expect(screen.orientation.angle).toBe(0);
  });

  it("accepts listeners that will never fire", () => {
    removeOrientation();
    polyfillScreenOrientation();
    const listener = vi.fn();

    screen.orientation.addEventListener("change", listener);
    expect(screen.orientation.dispatchEvent(new Event("change"))).toBe(true);
    screen.orientation.removeEventListener("change", listener);
    expect(listener).not.toHaveBeenCalled();
  });

  it("keeps the runtime's own orientation when it has one", () => {
    const native = { type: "landscape-secondary", angle: 270 };
    Object.defineProperty(screen, "orientation", { value: native, configurable: true });

    polyfillScreenOrientation();

    expect(screen.orientation).toBe(native);
  });
});
