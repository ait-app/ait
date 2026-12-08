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

it("shows one number: the tasks asking for input or ready to review", () => {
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
  const { getByTestId } = render(<SidebarTaskCounts />);

  const count = getByTestId("sidebar-task-counts");
  expect(count.textContent).toBe("4");
  expect(count.getAttribute("aria-label")).toBe("4 tasks need you");
});

it("uses the singular for one task", () => {
  h.roots = [root("attention"), root("running")];
  const { getByTestId } = render(<SidebarTaskCounts />);

  expect(getByTestId("sidebar-task-counts").getAttribute("aria-label")).toBe("1 task needs you");
});

it("shows nothing while no task needs the user", () => {
  h.roots = [root("running"), root("done")];
  const { queryByTestId } = render(<SidebarTaskCounts />);

  expect(queryByTestId("sidebar-task-counts")).toBeNull();
});
