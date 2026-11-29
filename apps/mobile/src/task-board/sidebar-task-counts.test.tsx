// @vitest-environment jsdom
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import type { BoardTask } from "./model";
import { SidebarTaskCounts } from "./sidebar-task-counts";

const h = vi.hoisted(() => ({ roots: [] as { bucket: string }[] }));

vi.mock("./use-task-board", () => ({ useTaskBoardModel: () => ({ roots: h.roots }) }));

const root = (bucket: BoardTask["bucket"]) => ({ bucket });

beforeEach(async () => {
  await i18n.changeLanguage("en");
});

afterEach(cleanup);

function counts(container: HTMLElement) {
  return Array.from(
    container.querySelectorAll('[data-testid="sidebar-task-counts"] > [aria-label]'),
    (node) => [node.getAttribute("aria-label"), node.textContent],
  );
}

it("counts root tasks per open lane and leaves finished work out", () => {
  h.roots = [
    root("needs_input"),
    root("running"),
    root("running"),
    root("attention"),
    root("failed"),
    root("failed"),
    root("done"),
    root("done"),
  ];
  const { container } = render(<SidebarTaskCounts />);

  expect(counts(container)).toEqual([
    ["Needs attention 1", "1"],
    ["Running 2", "2"],
    ["To review 3", "3"],
  ]);
});

it("shows zeroes for an empty board", () => {
  h.roots = [];
  const { container } = render(<SidebarTaskCounts />);

  expect(counts(container)).toEqual([
    ["Needs attention 0", "0"],
    ["Running 0", "0"],
    ["To review 0", "0"],
  ]);
});
