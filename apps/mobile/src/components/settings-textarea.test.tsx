/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SettingsTextAreaCard } from "./settings-textarea";

afterEach(cleanup);

it("renders a labelled multiline field with its initial value and reports edits", () => {
  const onChangeText = vi.fn();
  render(
    <SettingsTextAreaCard
      accessibilityLabel="Custom instructions"
      value="Be brief"
      onChangeText={onChangeText}
      placeholder="Instructions for every agent"
      testID="instructions"
    />,
  );
  const field = screen.getByTestId("instructions") as HTMLTextAreaElement;
  expect(field.tagName).toBe("TEXTAREA");
  expect(field.getAttribute("aria-label")).toBe("Custom instructions");
  expect(field.getAttribute("placeholder")).toBe("Instructions for every agent");
  expect(field.value).toBe("Be brief");
  expect(field.style.minHeight).toBe("96px");

  fireEvent.change(field, { target: { value: "Be brief and kind" } });
  expect(onChangeText).toHaveBeenLastCalledWith("Be brief and kind");
});
