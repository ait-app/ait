// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { Text } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Field, FormTextInput } from "./form-field";

beforeEach(() => {
  vi.stubGlobal("React", React);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Field", () => {
  it("shows its hint under the control, and the error in its place", () => {
    const { rerender } = render(
      <Field label="Name" hint="Shown in the sidebar" testID="name">
        <Text>control</Text>
      </Field>,
    );
    expect(screen.getByTestId("name").textContent).toBe("NamecontrolShown in the sidebar");

    rerender(
      <Field label="Name" hint="Shown in the sidebar" error="Required" testID="name">
        <Text>control</Text>
      </Field>,
    );
    expect(screen.getByTestId("name-error").textContent).toBe("Required");
    expect(screen.queryByText("Shown in the sidebar")).toBeNull();
  });
});

describe("FormTextInput", () => {
  it("tells the caller when it gains and loses focus", () => {
    const onFocus = vi.fn();
    const onBlur = vi.fn();
    render(
      <FormTextInput accessibilityLabel="Name" initialValue="" onFocus={onFocus} onBlur={onBlur} />,
    );
    const input = screen.getByLabelText("Name");

    act(() => input.focus());
    act(() => input.blur());

    expect(onFocus).toHaveBeenCalledOnce();
    expect(onBlur).toHaveBeenCalledOnce();
  });
});
