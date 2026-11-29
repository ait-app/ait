// @vitest-environment jsdom
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ThemedStack } from "./themed-stack";

interface StackProps {
  screenOptions: {
    statusBarStyle?: string;
    contentStyle?: unknown;
    headerShown?: boolean;
  };
  screenLayout: (input: { route: { name: string }; children: React.ReactNode }) => React.ReactNode;
  children?: React.ReactNode;
}

const h = vi.hoisted(() => ({ stack: { current: null as unknown } }));

vi.mock("expo-router", () => ({
  Stack: (props: StackProps) => {
    h.stack.current = props;
    return <nav data-testid="stack">{props.children}</nav>;
  },
}));
vi.mock("@/components/appearance-style-boundary", () => ({
  AppearanceStyleBoundary: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="appearance-boundary">{children}</div>
  ),
}));

const stack = () => h.stack.current as StackProps;

function layout(name: string, content: React.ReactNode) {
  return render(<>{stack().screenLayout({ route: { name }, children: content })}</>);
}

afterEach(cleanup);

describe("ThemedStack", () => {
  it("themes the stack's screens and renders its routes", () => {
    const { getByTestId } = render(
      <ThemedStack>
        <span>routes</span>
      </ThemedStack>,
    );

    expect(getByTestId("stack").textContent).toBe("routes");
    // The fixture theme is light, so the status bar content must be dark.
    expect(stack().screenOptions.statusBarStyle).toBe("dark");
    expect(stack().screenOptions.contentStyle).toEqual([
      { backgroundColor: expect.any(String) },
      undefined,
    ]);
  });

  it("keeps caller options, layering their content style over the themed background", () => {
    render(
      <ThemedStack
        screenOptions={{ headerShown: false, statusBarStyle: "light", contentStyle: { flex: 1 } }}
      />,
    );

    expect(stack().screenOptions.headerShown).toBe(false);
    expect(stack().screenOptions.statusBarStyle).toBe("light");
    expect(stack().screenOptions.contentStyle).toEqual([
      { backgroundColor: expect.any(String) },
      { flex: 1 },
    ]);
  });

  it("wraps an ordinary screen's content in an appearance boundary", () => {
    render(<ThemedStack nestedNavigatorScreens={["(tabs)"]} persistentScreens={["workspace"]} />);
    const { getByTestId } = layout("settings", <span>settings screen</span>);
    expect(getByTestId("appearance-boundary").textContent).toBe("settings screen");
  });

  it.each([
    ["a nested navigator", "(tabs)"],
    ["a persistent screen", "workspace"],
  ])("leaves %s to manage its own boundary", (_label, name) => {
    render(<ThemedStack nestedNavigatorScreens={["(tabs)"]} persistentScreens={["workspace"]} />);
    const { getByText, queryByTestId } = layout(name, <span>own content</span>);

    expect(getByText("own content")).toBeTruthy();
    expect(queryByTestId("appearance-boundary")).toBeNull();
  });

  it("still wraps exempt screens whose content is not an element", () => {
    render(<ThemedStack persistentScreens={["workspace"]} />);
    const { getByTestId } = layout("workspace", "plain text");
    expect(getByTestId("appearance-boundary").textContent).toBe("plain text");
  });
});
