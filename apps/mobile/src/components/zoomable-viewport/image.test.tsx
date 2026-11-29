// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { Image } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { ZoomableImage } from "./image";

type SizeRequest = {
  uri: string;
  success: (width: number, height: number) => void;
  failure: (error: unknown) => void;
};
const sizeRequests: SizeRequest[] = [];

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.spyOn(Image, "getSize").mockImplementation((uri, success, failure) => {
    sizeRequests.push({ uri, success, failure: failure ?? (() => {}) });
    return Promise.resolve({ width: 0, height: 0 });
  });
});
afterEach(() => {
  cleanup();
  sizeRequests.length = 0;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function isZoomable(testID = "zoomable-image") {
  return screen.queryByTestId(`${testID}-canvas`) !== null;
}

describe("ZoomableImage", () => {
  it("shows the plain image until its size is known, then makes it zoomable", () => {
    render(<ZoomableImage uri="https://example.com/a.png" accessibilityLabel="Screenshot" />);
    expect(screen.getByTestId("zoomable-image-image")).toBeTruthy();
    expect(screen.getByLabelText("Screenshot")).toBeTruthy();
    expect(isZoomable()).toBe(false);
    expect(sizeRequests.map((request) => request.uri)).toEqual(["https://example.com/a.png"]);

    // A zero size is what a broken decode reports; it is not something to fit.
    act(() => sizeRequests[0].success(0, 0));
    expect(isZoomable()).toBe(false);

    act(() => sizeRequests[0].success(640, 480));
    expect(isZoomable()).toBe(true);
    expect(screen.getByTestId("zoomable-image-image")).toBeTruthy();
    expect(screen.getByLabelText("Zoom in")).toBeTruthy();
  });

  it("skips measuring when the caller already knows the size", () => {
    render(
      <ZoomableImage
        uri="https://example.com/a.png"
        contentSize={{ width: 10, height: 20 }}
        testID="shot"
      />,
    );
    expect(sizeRequests).toEqual([]);
    expect(isZoomable("shot")).toBe(true);
  });

  it("reports an image whose size cannot be read", () => {
    const onError = vi.fn();
    render(<ZoomableImage uri="https://example.com/missing.png" onError={onError} />);
    act(() => sizeRequests[0].failure(new Error("404")));
    expect(onError).toHaveBeenCalledTimes(1);
    expect(isZoomable()).toBe(false);
  });

  it("measures again for a new image and drops the answer for the one it replaced", () => {
    const onError = vi.fn();
    const view = render(<ZoomableImage uri="https://example.com/a.png" onError={onError} />);
    view.rerender(<ZoomableImage uri="https://example.com/b.png" onError={onError} />);
    expect(sizeRequests.map((request) => request.uri)).toEqual([
      "https://example.com/a.png",
      "https://example.com/b.png",
    ]);

    act(() => {
      sizeRequests[0].success(640, 480);
      sizeRequests[0].failure(new Error("late"));
    });
    expect(isZoomable()).toBe(false);
    expect(onError).not.toHaveBeenCalled();

    act(() => sizeRequests[1].success(100, 100));
    expect(isZoomable()).toBe(true);
  });

  it("ignores a size that arrives after it unmounted", () => {
    const onError = vi.fn();
    const view = render(<ZoomableImage uri="https://example.com/a.png" onError={onError} />);
    view.unmount();
    sizeRequests[0].failure(new Error("late"));
    expect(onError).not.toHaveBeenCalled();
  });
});
