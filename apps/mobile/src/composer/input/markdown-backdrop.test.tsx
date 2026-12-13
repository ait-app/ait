/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import { MarkdownBackdrop } from "./markdown-backdrop";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("marks native source with backgrounds, tracks replacements and keeps the line counter", () => {
  vi.stubGlobal("React", React);
  const draft = createStore(() => "**你好** and `example`");
  const view = render(<MarkdownBackdrop draft={draft} markdown style={{}} scrollTop={8} />);
  const mirror = view.getByText("**你好**").parentElement!;
  expect(mirror.style.top).toBe("-8px");
  expect(mirror.style.color).toBe("rgba(0, 0, 0, 0)");
  expect(view.getByText("`example`").style.backgroundColor).toBeTruthy();
  expect(mirror.textContent).toBe(draft.getState() + "\u200b");
  act(() => draft.setState("plain"));
  expect(view.container.textContent).toBe("");
  view.rerender(
    <MarkdownBackdrop
      draft={draft}
      markdown={false}
      style={{}}
      scrollTop={0}
      onTextLayout={vi.fn()}
    />,
  );
  act(() => draft.setState("**literal**\n"));
  expect(view.container.textContent).toBe("**literal**\n\u200b");
  expect(view.container.querySelector('[style*="background-color"]')).toBeNull();
});
