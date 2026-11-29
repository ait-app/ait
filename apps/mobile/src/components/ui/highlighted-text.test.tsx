/** @vitest-environment jsdom */
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HighlightedText } from "./highlighted-text";

beforeEach(() => {
  vi.stubGlobal("React", React);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The marked spans: the only ones that carry a background. */
function marked(node: HTMLElement): (string | null)[] {
  return [...node.querySelectorAll<HTMLElement>("*")]
    .filter((child) => child.style.backgroundColor !== "")
    .map((child) => child.textContent);
}

describe("HighlightedText", () => {
  it("marks the matched characters and leaves the rest of the text as it was", () => {
    render(
      <HighlightedText
        text="workspace-setup.ts"
        ranges={[
          { start: 0, length: 4 },
          { start: 10, length: 5 },
        ]}
        testID="result"
      />,
    );

    const node = screen.getByTestId("result");
    expect(node.textContent).toBe("workspace-setup.ts");
    expect(marked(node)).toEqual(["work", "setup"]);
  });

  it("renders plain text when nothing matched", () => {
    render(<HighlightedText text="README.md" ranges={[]} testID="empty" />);
    render(<HighlightedText text="README.md" testID="absent" />);

    for (const id of ["empty", "absent"]) {
      const node = screen.getByTestId(id);
      expect(node.textContent).toBe("README.md");
      expect(node.childElementCount).toBe(0);
    }
  });

  it("keeps the caller's style on the whole text", () => {
    render(
      <HighlightedText
        text="main"
        ranges={[{ start: 0, length: 1 }]}
        style={{ color: "rgb(1, 2, 3)" }}
        testID="styled"
      />,
    );

    expect(screen.getByTestId("styled").style.color).toBe("rgb(1, 2, 3)");
    expect(marked(screen.getByTestId("styled"))).toEqual(["m"]);
  });
});
