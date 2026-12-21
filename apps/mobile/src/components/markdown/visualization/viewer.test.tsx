/** @vitest-environment jsdom */
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PortalProvider } from "react-native-teleport";
import { afterEach, expect, it, vi } from "vitest";
import { AssistantFileLinkResolverProvider } from "@/assistant-file-links";
import { VisualizationViewer } from "./viewer";
import { VisualizationPreview } from "./index";

// Vitest resolves platform files to web by default. Exercise both native components.
vi.mock("@/file-pane/html-preview", async () => {
  const nativePreview = "../../../file-pane/html-preview.tsx";
  return import(/* @vite-ignore */ nativePreview);
});
vi.mock("./viewer", async () => {
  const nativeViewer = "./viewer.tsx";
  return import(/* @vite-ignore */ nativeViewer);
});

// Keep the simulated form values local to the mounted view and reset them on reload.
vi.mock("react-native-webview", () => ({
  WebView: ({
    testID,
    source,
    onMessage,
    onError,
    onRenderProcessGone,
    onContentProcessDidTerminate,
  }: {
    testID: string;
    source: { html: string };
    onMessage: (event: { nativeEvent: { data: string } }) => void;
    onError: () => void;
    onRenderProcessGone: () => void;
    onContentProcessDidTerminate: () => void;
  }) => (
    <div key={source.html} data-testid={testID}>
      <input aria-label="scene" />
      <input type="checkbox" aria-label="exception" />
      <button onClick={onError}>load failure</button>
      <button onClick={onRenderProcessGone}>Android process gone</button>
      <button onClick={onContentProcessDidTerminate}>iOS process gone</button>
      <button
        type="button"
        onClick={() => onMessage({ nativeEvent: { data: "ait-html-height:350" } })}
      >
        measure
      </button>
    </div>
  ),
}));

afterEach(cleanup);

it("moves the same preview between the timeline and fullscreen, retaining changes in both directions", () => {
  const measure = vi.fn();
  const { container } = render(
    <PortalProvider>
      <VisualizationViewer
        html="chart"
        title="Example"
        onContentHeight={measure}
        onFailure={vi.fn()}
      />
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

it.each(["load failure", "Android process gone", "iOS process gone"])(
  "returns from fullscreen to an actionable file link on %s",
  async (failure) => {
    const path = "/repo/Mac #1.html";
    const onOpenWorkspaceFile = vi.fn();
    const readFile = vi.fn().mockResolvedValue({
      kind: "text",
      bytes: new TextEncoder().encode("<p>Chart</p>"),
      size: 12,
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AssistantFileLinkResolverProvider
          workspaceRoot="/repo"
          onOpenWorkspaceFile={onOpenWorkspaceFile}
        >
          <PortalProvider>
            <VisualizationPreview
              client={{ readFile }}
              workspaceRoot="/repo"
              path={path}
              wide={false}
            />
          </PortalProvider>
        </AssistantFileLinkResolverProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByTestId("visualization-fullscreen"));
    expect(screen.getByTestId("visualization-close")).toBeTruthy();
    fireEvent.click(screen.getByText(failure));
    expect(screen.queryByTestId("visualization-close")).toBeNull();
    expect(screen.queryByTestId("assistant-visualization")).toBeNull();
    fireEvent.click(screen.getByText("Mac #1.html"));
    expect(onOpenWorkspaceFile).toHaveBeenCalledExactlyOnceWith({ raw: path, path }, "preferred");
  },
);
