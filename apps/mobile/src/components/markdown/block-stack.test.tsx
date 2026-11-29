// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { Text } from "react-native";
import { afterEach, describe, expect, it } from "vitest";
import { MarkdownBlockStack } from "./block-stack";

afterEach(cleanup);

describe("MarkdownBlockStack", () => {
  it("stacks its blocks in order", () => {
    const view = render(
      <MarkdownBlockStack>
        <Text>first</Text>
        <Text>second</Text>
      </MarkdownBlockStack>,
    );
    const stack = view.container.firstElementChild as HTMLElement;
    expect(Array.from(stack.children, (child) => child.textContent)).toEqual(["first", "second"]);
    expect(stack.hasAttribute("data-paseo-markdown-image-sources")).toBe(false);
  });

  it("records the original image sources on the web, for copying the selection as Markdown", () => {
    render(
      <MarkdownBlockStack imageSources={{ "blob:cached": "assets/a.png" }}>
        <Text>block</Text>
      </MarkdownBlockStack>,
    );
    const stack = screen.getByText("block").parentElement as HTMLElement;
    expect(JSON.parse(stack.getAttribute("data-paseo-markdown-image-sources") ?? "null")).toEqual({
      "blob:cached": "assets/a.png",
    });
  });
});
