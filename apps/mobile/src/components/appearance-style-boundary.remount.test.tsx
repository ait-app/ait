/** @vitest-environment jsdom */
import { createElement, forwardRef, useState, type ComponentType } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppearanceStyleBoundary } from "@/components/appearance-style-boundary";
import { darkTheme, lightTheme, type Theme } from "@/styles/theme";

const current = vi.hoisted(() => ({ theme: null as unknown }));

// The shared unistyles double has one fixed theme; this one follows the theme the test sets.
vi.mock("react-native-unistyles", () => ({
  withUnistyles: (Component: ComponentType<Record<string, unknown>>) =>
    forwardRef<unknown, Record<string, unknown>>(function Themed({ uniProps, ...props }, ref) {
      const mapped = typeof uniProps === "function" ? uniProps(current.theme) : {};
      return createElement(Component, { ...mapped, ...props, ref });
    }),
}));

function Counter() {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount(count + 1)}>{`count ${count}`}</button>;
}

function boundary() {
  return (
    <AppearanceStyleBoundary>
      <Counter />
    </AppearanceStyleBoundary>
  );
}

beforeEach(() => {
  current.theme = darkTheme;
});

afterEach(cleanup);

describe("appearance style boundary", () => {
  it("keeps its children mounted across renders with the same appearance", () => {
    const view = render(boundary());
    fireEvent.click(screen.getByRole("button"));
    current.theme = { ...darkTheme, spacing: { ...darkTheme.spacing } } satisfies Theme;
    view.rerender(boundary());
    expect(screen.getByRole("button").textContent).toBe("count 1");
  });

  it("keeps web children mounted when the system switches between dark and light", () => {
    const view = render(boundary());
    fireEvent.click(screen.getByRole("button"));
    current.theme = lightTheme;
    view.rerender(boundary());
    expect(screen.getByRole("button").textContent).toBe("count 1");
  });

  it.each<[string, Theme]>([
    [
      "the content font size",
      {
        ...darkTheme,
        fontSize: { ...darkTheme.fontSize, content: darkTheme.fontSize.content + 1 },
      },
    ],
    ["the UI font", { ...darkTheme, fontFamily: { ...darkTheme.fontFamily, ui: "Serif" } }],
  ])("remounts its children when %s changes", (_name, changedTheme) => {
    const view = render(boundary());
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByRole("button").textContent).toBe("count 1");
    current.theme = changedTheme;
    view.rerender(boundary());
    // Content that baked the old tokens in starts over with the new ones.
    expect(screen.getByRole("button").textContent).toBe("count 0");
  });
});
