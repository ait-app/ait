// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ renderer: null as unknown }));

vi.mock("@/components/markdown/renderer", () => ({
  MarkdownRenderer: (props: { text: string }) => {
    h.renderer = props;
    return <div data-testid="markdown-body">{props.text}</div>;
  },
}));

const { FileMarkdownPreview } = await import("./index");

beforeEach(() => {
  vi.stubGlobal("React", React);
  h.renderer = null;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("FileMarkdownPreview", () => {
  it("renders the document body with everything needed to resolve its links and images", () => {
    const client = { id: "client" };
    render(
      <FileMarkdownPreview
        source={"# Title\n\nBody"}
        filePath="docs/README.md"
        workspaceRoot="/workspace"
        client={client as never}
        serverId="host-a"
      />,
    );

    expect(h.renderer).toEqual({
      text: "# Title\n\nBody",
      filePath: "docs/README.md",
      workspaceRoot: "/workspace",
      client,
      serverId: "host-a",
    });
    expect(screen.getByTestId("markdown-preview-frame")).toBeTruthy();
    expect(screen.queryByTestId("markdown-front-matter")).toBeNull();
  });

  it("lifts front matter into a table above the body", () => {
    render(
      <FileMarkdownPreview
        source={"---\ntitle: Release plan\nowner: Sam\n---\n# Heading\n"}
        filePath="docs/plan.md"
      />,
    );

    const table = screen.getByTestId("markdown-front-matter");
    const cells = [...table.querySelectorAll('[dir="auto"]')].map((cell) => cell.textContent);
    expect(cells).toEqual(["title", "Release plan", "owner", "Sam"]);
    expect(screen.getByTestId("markdown-body").textContent).not.toContain("Release plan");
    expect(screen.getByTestId("markdown-body").textContent).toContain("# Heading");
  });

  it("re-parses when the source changes", () => {
    const view = render(
      <FileMarkdownPreview source={"---\ntitle: One\n---\nBody"} filePath="docs/plan.md" />,
    );
    expect(screen.getByTestId("markdown-front-matter").textContent).toContain("One");

    view.rerender(<FileMarkdownPreview source="Just a body" filePath="docs/plan.md" />);

    expect(screen.queryByTestId("markdown-front-matter")).toBeNull();
    expect(screen.getByTestId("markdown-body").textContent).toBe("Just a body");
  });
});
