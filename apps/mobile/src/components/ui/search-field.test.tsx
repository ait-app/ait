/** @vitest-environment jsdom */
import React, { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SearchField } from "./search-field";

const onChangeText = vi.fn();

/** A caller that keeps the query, as every screen with a filter rail does. */
function Screen({ initial = "" }: { initial?: string }) {
  const [query, setQuery] = useState(initial);
  return (
    <SearchField
      value={query}
      onChangeText={(next) => {
        onChangeText(next);
        setQuery(next);
      }}
      placeholder="Search agents"
      clearAccessibilityLabel="Clear search"
      testID="search"
      clearTestID="search-clear"
    />
  );
}

function input(): HTMLInputElement {
  return screen.getByTestId("search") as HTMLInputElement;
}

beforeEach(() => {
  vi.stubGlobal("React", React);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("SearchField", () => {
  it("names the field by its placeholder and starts from the caller's value", () => {
    render(<Screen initial="claude" />);

    expect(input().value).toBe("claude");
    expect(input().getAttribute("placeholder")).toBe("Search agents");
    expect(input().getAttribute("aria-label")).toBe("Search agents");
  });

  it("reports what is typed", () => {
    render(<Screen />);

    fireEvent.change(input(), { target: { value: "cod" } });

    expect(onChangeText).toHaveBeenCalledExactlyOnceWith("cod");
  });

  it("offers Clear only while there is something to clear", () => {
    render(<Screen />);
    expect(screen.queryByTestId("search-clear")).toBeNull();

    fireEvent.change(input(), { target: { value: "cod" } });

    expect(screen.getByTestId("search-clear").getAttribute("aria-label")).toBe("Clear search");
  });

  it("empties both the input and the caller's value on Clear", () => {
    render(<Screen initial="claude" />);

    fireEvent.click(screen.getByTestId("search-clear"));

    expect(input().value).toBe("");
    expect(onChangeText).toHaveBeenCalledExactlyOnceWith("");
    expect(screen.queryByTestId("search-clear")).toBeNull();
  });

  it("marks the field while its input has focus", () => {
    render(<Screen />);
    const field = input().parentElement as HTMLElement;
    const resting = field.style.backgroundColor;

    fireEvent.focus(input());
    expect(field.style.backgroundColor).not.toBe(resting);

    fireEvent.blur(input());
    expect(field.style.backgroundColor).toBe(resting);
  });
});
