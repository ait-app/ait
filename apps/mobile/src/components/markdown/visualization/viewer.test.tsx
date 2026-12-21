/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PortalProvider } from "react-native-teleport";
import { afterEach, expect, it, vi } from "vitest";

// Vitest resolves platform files to web by default. Exercise both native components.
vi.mock("@/file-pane/html-preview", async () => {
  const nativePreview = "../../../file-pane/html-preview.tsx";
  return import(/* @vite-ignore */ nativePreview);
});

// Keep the simulated form values local to the mounted view and reset them on reload.
vi.mock("react-native-webview", () => ({
  WebView: ({
    testID,
    source,
    onMessage,
  }: {
    testID: string;
    source: { html: string };
    onMessage: (event: { nativeEvent: { data: string } }) => void;
  }) => (
    <div key={source.html} data-testid={testID}>
      <input aria-label="scene" />
      <input type="checkbox" aria-label="exception" />
      <button
        type="button"
        onClick={() => onMessage({ nativeEvent: { data: "ait-html-height:350" } })}
      >
        measure
      </button>
    </div>
  ),
}));

// The portal uses its DOM implementation under jsdom.
const nativeViewerFile = "./viewer.tsx";
const { VisualizationViewer } = (await import(
  /* @vite-ignore */ nativeViewerFile
)) as typeof import("./viewer");

afterEach(cleanup);

it("moves the same preview between the timeline and fullscreen, retaining changes in both directions", () => {
  const measure = vi.fn();
  const { container } = render(
    <PortalProvider>
      <VisualizationViewer html="chart" title="Example" onContentHeight={measure} />
    </PortalProvider>,
  );
  const preview = screen.getByTestId("assistant-visualization");
  const scene = screen.getByLabelText<HTMLInputElement>("scene");
  const exception = screen.getByLabelText<HTMLInputElement>("exception");
  fireEvent.change(scene, { target: { value: "Mac" } });
  fireEvent.click(screen.getByTestId("visualization-fullscreen"));
  expect(container.contains(preview)).toBe(false);
  expect(screen.getByTestId("assistant-visualization")).toBe(preview);
  expect(scene.value).toBe("Mac");
  fireEvent.click(exception);
  fireEvent.click(screen.getByTestId("visualization-zoom-in"));
  expect(screen.getByTestId("visualization-zoom-reset").textContent).toBe("150%");
  fireEvent.click(screen.getByText("measure"));
  expect(measure).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId("visualization-close"));
  expect(container.contains(preview)).toBe(true);
  expect(screen.getByLabelText("exception")).toBe(exception);
  expect(exception.checked).toBe(true);
  fireEvent.click(screen.getByText("measure"));
  expect(measure).toHaveBeenCalledExactlyOnceWith(350);
  fireEvent.click(screen.getByTestId("visualization-fullscreen"));
  expect(screen.getByLabelText("scene")).toBe(scene);
  expect(scene.value).toBe("Mac");
  expect(screen.getByLabelText("exception")).toBe(exception);
  expect(exception.checked).toBe(true);
});
