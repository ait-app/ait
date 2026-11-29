// @vitest-environment jsdom
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkspaceLayoutModePublisher } from "./layout-mode-publisher";

const h = vi.hoisted(() => ({
  compact: { current: false },
  splits: { current: true },
  setLayoutMode: vi.fn(),
}));

vi.mock("@/constants/layout", () => ({
  useIsCompactFormFactor: () => h.compact.current,
  supportsDesktopPaneSplits: () => h.splits.current,
}));
vi.mock("@/stores/workspace-layout-store", () => ({
  useWorkspaceLayoutStore: { getState: () => ({ setLayoutMode: h.setLayoutMode }) },
}));

beforeEach(() => {
  h.compact.current = false;
  h.splits.current = true;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("publishes split panes on a wide shell that supports them", () => {
  const { container } = render(<WorkspaceLayoutModePublisher />);
  expect(h.setLayoutMode).toHaveBeenCalledExactlyOnceWith("split-panes");
  expect(container.childElementCount).toBe(0);
});

it("publishes a single pane on a wide shell without split support", () => {
  h.splits.current = false;
  render(<WorkspaceLayoutModePublisher />);
  expect(h.setLayoutMode).toHaveBeenCalledExactlyOnceWith("single-pane");
});

it("republishes when the form factor changes and stays quiet otherwise", () => {
  const view = render(<WorkspaceLayoutModePublisher />);
  view.rerender(<WorkspaceLayoutModePublisher />);
  expect(h.setLayoutMode).toHaveBeenCalledTimes(1);

  h.compact.current = true;
  view.rerender(<WorkspaceLayoutModePublisher />);
  expect(h.setLayoutMode).toHaveBeenCalledTimes(2);
  expect(h.setLayoutMode).toHaveBeenLastCalledWith("compact");
});

it("publishes the mode before a later sibling's first layout effect", () => {
  const seen: string[] = [];
  function Route() {
    React.useLayoutEffect(() => {
      seen.push(h.setLayoutMode.mock.calls.length > 0 ? "mode published" : "mode missing");
    }, []);
    return null;
  }
  render(
    <>
      <WorkspaceLayoutModePublisher />
      <Route />
    </>,
  );
  expect(seen).toEqual(["mode published"]);
});
