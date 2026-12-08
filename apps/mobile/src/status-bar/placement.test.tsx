// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  ClaimedStatusBarSlot,
  ContentStatusBarSlot,
  resolveStatusBarEnabled,
  resolveStatusBarOwner,
  StatusBarPlacementProvider,
} from "./placement";

afterEach(cleanup);

describe("resolveStatusBarEnabled", () => {
  it("shows the bar only with desktop app chrome", () => {
    expect(resolveStatusBarEnabled({ isCompactLayout: false, chromeEnabled: true })).toBe(true);
    expect(resolveStatusBarEnabled({ isCompactLayout: true, chromeEnabled: true })).toBe(false);
    expect(resolveStatusBarEnabled({ isCompactLayout: false, chromeEnabled: false })).toBe(false);
  });
});

describe("resolveStatusBarOwner", () => {
  it("gives the bar to the content column until something claims it", () => {
    expect(resolveStatusBarOwner({ enabled: true, claims: [] })).toBe("content");
    expect(resolveStatusBarOwner({ enabled: true, claims: ["a"] })).toEqual({ claimant: "a" });
  });

  it("gives it to the latest of several claims", () => {
    expect(resolveStatusBarOwner({ enabled: true, claims: ["a", "b"] })).toEqual({
      claimant: "b",
    });
  });

  it("gives it to no one while disabled, claimed or not", () => {
    expect(resolveStatusBarOwner({ enabled: false, claims: [] })).toBe("none");
    expect(resolveStatusBarOwner({ enabled: false, claims: ["a"] })).toBe("none");
  });
});

interface Workspace {
  id: string;
  active: boolean;
}

/** The app shell's content column, with workspace shells inside it as the router mounts them. */
function Shell({ enabled, workspaces }: { enabled: boolean; workspaces: readonly Workspace[] }) {
  return (
    <StatusBarPlacementProvider enabled={enabled}>
      <div data-testid="content">
        {workspaces.map((workspace) => (
          <div key={workspace.id} data-testid={`workspace-${workspace.id}`}>
            <ClaimedStatusBarSlot active={workspace.active}>
              <div data-testid="status-bar" />
            </ClaimedStatusBarSlot>
          </div>
        ))}
      </div>
      <ContentStatusBarSlot>
        <div data-testid="status-bar" />
      </ContentStatusBarSlot>
    </StatusBarPlacementProvider>
  );
}

/** Where the one bar is: "content", a workspace id, or null for none. */
function barLocation(): string | null {
  const bars = screen.queryAllByTestId("status-bar");
  expect(bars.length).toBeLessThanOrEqual(1);
  const bar = bars[0];
  if (!bar) return null;
  const workspace = bar.closest<HTMLElement>("[data-testid^='workspace-']");
  return workspace ? workspace.dataset.testid!.slice("workspace-".length) : "content";
}

describe("status bar placement", () => {
  it("puts the bar beneath the content on pages without a workspace shell", () => {
    render(<Shell enabled workspaces={[]} />);
    expect(barLocation()).toBe("content");
  });

  it("moves the bar into the focused workspace shell and leaves retained ones alone", () => {
    render(
      <Shell
        enabled
        workspaces={[
          { id: "a", active: false },
          { id: "b", active: true },
        ]}
      />,
    );
    expect(barLocation()).toBe("b");
  });

  it("keeps exactly one bar as the focus moves between workspaces and off to a page", () => {
    const view = render(
      <Shell
        enabled
        workspaces={[
          { id: "a", active: true },
          { id: "b", active: false },
        ]}
      />,
    );
    expect(barLocation()).toBe("a");

    view.rerender(
      <Shell
        enabled
        workspaces={[
          { id: "a", active: false },
          { id: "b", active: true },
        ]}
      />,
    );
    expect(barLocation()).toBe("b");

    // An app-wide page: the retained workspaces stay mounted but none is focused.
    view.rerender(
      <Shell
        enabled
        workspaces={[
          { id: "a", active: false },
          { id: "b", active: false },
        ]}
      />,
    );
    expect(barLocation()).toBe("content");

    view.rerender(<Shell enabled workspaces={[{ id: "c", active: true }]} />);
    expect(barLocation()).toBe("c");

    // The workspace shell unmounts, as when its route leaves or it falls back to a dock.
    view.rerender(<Shell enabled workspaces={[]} />);
    expect(barLocation()).toBe("content");
  });

  it("lets the latest of two focused shells hold the bar", () => {
    const view = render(<Shell enabled workspaces={[{ id: "a", active: true }]} />);
    view.rerender(
      <Shell
        enabled
        workspaces={[
          { id: "a", active: true },
          { id: "b", active: true },
        ]}
      />,
    );
    expect(barLocation()).toBe("b");

    view.rerender(<Shell enabled workspaces={[{ id: "a", active: true }]} />);
    expect(barLocation()).toBe("a");
  });

  it("shows no bar anywhere while disabled, and comes back where it belongs", () => {
    const view = render(<Shell enabled={false} workspaces={[{ id: "a", active: true }]} />);
    expect(barLocation()).toBeNull();

    view.rerender(<Shell enabled workspaces={[{ id: "a", active: true }]} />);
    expect(barLocation()).toBe("a");

    view.rerender(<Shell enabled={false} workspaces={[{ id: "a", active: true }]} />);
    expect(barLocation()).toBeNull();

    view.rerender(<Shell enabled={false} workspaces={[]} />);
    expect(barLocation()).toBeNull();
  });

  it("renders nothing outside the app shell", () => {
    render(
      <>
        <ClaimedStatusBarSlot active>
          <div data-testid="status-bar" />
        </ClaimedStatusBarSlot>
        <ContentStatusBarSlot>
          <div data-testid="status-bar" />
        </ContentStatusBarSlot>
      </>,
    );
    expect(barLocation()).toBeNull();
  });
});
