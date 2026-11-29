/** @vitest-environment jsdom */
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { SidebarAgentListSkeleton } from "./sidebar-agent-list-skeleton";

afterEach(cleanup);

it("draws three placeholder projects that fade out down the list, each with three rows", () => {
  const { container } = render(<SidebarAgentListSkeleton />);
  const sections = Array.from(
    (container.firstElementChild as HTMLElement).children,
  ) as HTMLElement[];
  expect(sections.map((section) => section.style.opacity)).toEqual(["1", "0.7", "0.4"]);

  for (const section of sections) {
    const [header, rows] = Array.from(section.children) as HTMLElement[];
    // Chevron, project icon and title, then three rows of dot, title and badge.
    expect(header?.children).toHaveLength(3);
    expect(rows?.children).toHaveLength(3);
    for (const row of Array.from(rows!.children)) {
      expect(row.children).toHaveLength(3);
    }
  }
});

it("matches the placeholder icon to the real project icon's size", () => {
  const { container } = render(<SidebarAgentListSkeleton />);
  const header = container.firstElementChild?.firstElementChild?.firstElementChild as HTMLElement;
  const icon = header.children[1] as HTMLElement;
  expect(icon.style.width).toBe("16px");
  expect(icon.style.height).toBe("16px");
});
