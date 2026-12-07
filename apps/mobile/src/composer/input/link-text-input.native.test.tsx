/** @vitest-environment jsdom */
import React, { createRef } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { LinkTextInput, composerDisplayText } from "./link-text-input.native";
import type { LinkTextInputHandle } from "./link-text-input.types";

const URL = `https://example.com/${"a".repeat(80)}`;

afterEach(cleanup);

describe("LinkTextInput on native", () => {
  it("shows the full text and leaves the caret to its owner", () => {
    const ref = createRef<LinkTextInputHandle>();
    render(<LinkTextInput ref={ref} initialValue={URL} collapseLongUrls multiline />);
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe(URL);
    expect(ref.current?.getText()).toBe(URL);
    expect(ref.current?.getSnapshot).toBeUndefined();
    expect(composerDisplayText(URL)).toBe(URL);
  });
});
