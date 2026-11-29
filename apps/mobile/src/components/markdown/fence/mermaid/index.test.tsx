// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import type { TextStyle } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MermaidFence, MermaidStreamingContext } from "./index";
import type { MarkdownFenceRendererProps } from "./types";

vi.mock("./host", () => ({
  MermaidFenceHost: (props: MarkdownFenceRendererProps) => (
    <pre
      data-color={String(props.inheritedStyles.color)}
      data-font={props.inheritedStyles.fontFamily}
      data-padding={String(props.textStyle.padding)}
      data-phase={props.phase}
      data-testid="host"
    >
      {props.code}
    </pre>
  ),
}));
vi.mock("@/components/highlighted-code-block", () => ({
  HighlightedCodeBlock: (props: { code: string; language: string; textStyle: TextStyle }) => (
    <pre data-language={props.language} data-testid="source">
      {props.code}
    </pre>
  ),
}));

afterEach(cleanup);

describe("MermaidFence", () => {
  it("hands the host the code in the theme's code style", () => {
    render(<MermaidFence code={"graph TD\nA-->B"} />);
    const host = screen.getByTestId("host");
    expect(host.textContent).toBe("graph TD\nA-->B");
    expect(host.getAttribute("data-phase")).toBe("complete");
    expect(host.getAttribute("data-color")).toBe("#111111");
    expect(host.getAttribute("data-font")).toBe("monospace");
    expect(host.getAttribute("data-padding")).toBe("12");
  });

  it("tells the host while the surrounding message is still streaming", () => {
    render(
      <MermaidStreamingContext.Provider value>
        <MermaidFence code="graph TD" />
      </MermaidStreamingContext.Provider>,
    );
    expect(screen.getByTestId("host").getAttribute("data-phase")).toBe("streaming");
  });
});

describe("Mermaid host without a diagram runtime", () => {
  it("shows the fence as highlighted Mermaid source", async () => {
    // `./host` resolves to the web build under Vitest; this is the platform-neutral fallback.
    const { MermaidFenceHost } = await vi.importActual<typeof import("./host")>("./host.tsx");
    render(
      <MermaidFenceHost
        code={"graph TD\nA-->B"}
        phase="complete"
        inheritedStyles={{ color: "#111" }}
        textStyle={{ padding: 12 }}
      />,
    );
    const source = screen.getByTestId("source");
    expect(source.textContent).toBe("graph TD\nA-->B");
    expect(source.getAttribute("data-language")).toBe("mermaid");
  });
});
