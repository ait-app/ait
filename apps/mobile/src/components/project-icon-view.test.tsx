// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  View: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  Text: ({ children }: { children?: React.ReactNode }) => (
    <span data-testid="letters">{children}</span>
  ),
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: (theme: unknown) => Record<string, unknown>) =>
      factory({ fontWeight: { semibold: "600" }, colors: { identity: {} } }),
  },
}));
vi.mock("@/components/project-icon-image", () => ({
  ProjectIconImage: ({ fallback }: { fallback: React.ReactNode }) => <>{fallback}</>,
}));

import { ProjectIconView } from "./project-icon-view";

function letters(initial: string, size: number): string {
  render(
    <ProjectIconView
      iconDataUri={null}
      initial={initial}
      projectViewKey="project-a"
      size={size}
      textStyle={null}
    />,
  );
  return screen.getByTestId("letters").textContent ?? "";
}

describe("ProjectIconView fallback letters", () => {
  afterEach(cleanup);

  it("shows one character below 24", () => {
    expect(letters("AB", 12)).toBe("A");
  });

  it("keeps an emoji whole below 24", () => {
    expect(letters("\u{1F600}A", 16)).toBe("\u{1F600}");
  });

  it("shows the initial as given at 24 and above", () => {
    expect(letters("AB", 24)).toBe("AB");
  });
});
