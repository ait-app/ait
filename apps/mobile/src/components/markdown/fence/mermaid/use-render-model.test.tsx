// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { DiagramColorScheme } from "./render-model";
import type { MarkdownPhase } from "./types";
import { useMermaidRenderModel } from "./use-render-model";

interface Input {
  source: string;
  phase: MarkdownPhase;
  colorScheme: DiagramColorScheme;
}

function mount(initial: Input) {
  return renderHook((input: Input) => useMermaidRenderModel(input), { initialProps: initial });
}

afterEach(cleanup);

describe("useMermaidRenderModel", () => {
  it("asks the runtime for the first revision and shows the diagram it reports", () => {
    const source = "graph TD\nfirst-->render\n";
    const view = mount({ source, phase: "complete", colorScheme: "dark" });
    expect(view.result.current.request).toEqual({ revision: 1, source, colorScheme: "dark" });
    expect(view.result.current.state.visible).toBeNull();

    act(() =>
      view.result.current.rendered({
        revision: 1,
        source,
        colorScheme: "dark",
        dimensions: { height: 80, width: 200 },
      }),
    );
    expect(view.result.current.state.status).toBe("rendered");
    expect(view.result.current.state.visible).toEqual({
      source,
      colorScheme: "dark",
      height: 80,
      width: 200,
    });
    expect(view.result.current.request).toBeNull();
  });

  it("starts a later mount of the same diagram from the cached render", () => {
    const source = "graph TD\ncached-->diagram\n";
    const first = mount({ source, phase: "complete", colorScheme: "light" });
    act(() =>
      first.result.current.rendered({
        revision: 1,
        source,
        colorScheme: "light",
        dimensions: { height: 40, width: 90 },
      }),
    );
    first.unmount();

    const second = mount({ source, phase: "complete", colorScheme: "light" });
    expect(second.result.current.state.visible).toEqual({
      source,
      colorScheme: "light",
      height: 40,
      width: 90,
    });
    // The cache is per colour scheme: the dark render has to be made on its own.
    const dark = mount({ source, phase: "complete", colorScheme: "dark" });
    expect(dark.result.current.state.visible).toBeNull();
  });

  it("requests a new revision when the source grows and keeps the last diagram meanwhile", () => {
    const view = mount({ source: "graph TD\nA-->B\n", phase: "streaming", colorScheme: "dark" });
    act(() =>
      view.result.current.rendered({
        revision: 1,
        source: "graph TD\nA-->B\n",
        colorScheme: "dark",
        dimensions: { height: 10, width: 20 },
      }),
    );
    view.rerender({ source: "graph TD\nA-->B\nB-->C\n", phase: "streaming", colorScheme: "dark" });
    expect(view.result.current.request).toEqual({
      revision: 2,
      source: "graph TD\nA-->B\nB-->C\n",
      colorScheme: "dark",
    });
    expect(view.result.current.state.visible?.source).toBe("graph TD\nA-->B\n");
  });

  it("drops the diagram when the finished source fails to render", () => {
    const source = "graph TD\nbroken-->\n";
    const view = mount({ source, phase: "complete", colorScheme: "dark" });
    act(() => view.result.current.renderFailed(1));
    expect(view.result.current.state.status).toBe("failed");
    expect(view.result.current.state.visible).toBeNull();
    expect(view.result.current.request).toBeNull();
  });

  it("never sends a source that could load external resources to the runtime", () => {
    const view = mount({
      source: 'flowchart TD\n  A@{ img: "https://example.com/a.png" }\n',
      phase: "complete",
      colorScheme: "dark",
    });
    expect(view.result.current.state.status).toBe("rejected");
    expect(view.result.current.request).toBeNull();
  });

  it("forgets the oldest cached render once the cache is full", () => {
    const render = (source: string) => {
      const view = mount({ source, phase: "complete", colorScheme: "dark" });
      act(() =>
        view.result.current.rendered({
          revision: 1,
          source,
          colorScheme: "dark",
          dimensions: { height: 1, width: 1 },
        }),
      );
      view.unmount();
    };
    const isCached = (source: string) => {
      const view = mount({ source, phase: "complete", colorScheme: "dark" });
      const cached = view.result.current.state.visible !== null;
      view.unmount();
      return cached;
    };
    // Enough distinct diagrams to push out everything cached before this test.
    for (let index = 0; index < 50; index++) render(`graph TD\nfill-->${index}\n`);
    expect(isCached("graph TD\nfill-->0\n")).toBe(true);
    render("graph TD\none-->more\n");
    expect(isCached("graph TD\nfill-->0\n")).toBe(false);
    expect(isCached("graph TD\nfill-->1\n")).toBe(true);
    expect(isCached("graph TD\none-->more\n")).toBe(true);
  });
});
