/** @vitest-environment jsdom */
import React, { createRef } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import { LinkTextInput } from "./link-text-input.native";

const URL = `https://example.com/${"a".repeat(80)}`;

afterEach(cleanup);

describe("LinkTextInput on native", () => {
  it("shows the full text", () => {
    const ref = createRef<EditingTextInputHandle>();
    render(<LinkTextInput ref={ref} initialValue={URL} marksLinks linkColor="red" multiline />);
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe(URL);
    expect(ref.current?.getText()).toBe(URL);
  });
});
