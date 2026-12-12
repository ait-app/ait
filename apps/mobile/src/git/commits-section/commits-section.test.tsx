// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CheckoutCommitsQueryResult, ClassifiedCheckoutCommit } from "@/git/use-commits-query";
import { RetainedPanelActiveContext } from "@/hooks/use-retained-panel-active";
import { StatusBarPlacementProvider } from "@/status-bar/placement";
import { CommitsSection } from "./commits-section";

const harness = vi.hoisted(() => ({
  query: { status: "idle" } as CheckoutCommitsQueryResult,
  enabled: [] as boolean[],
  finePointer: true,
}));

vi.mock("@/hooks/use-fine-pointer", () => ({
  useHasFinePointer: () => harness.finePointer,
}));

vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 34, left: 0 }),
}));

vi.mock("react-i18next", () => ({
  initReactI18next: { type: "3rdParty", init: () => {} },
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key} ${JSON.stringify(options)}` : key,
  }),
}));

vi.mock("@/git/use-commits-query", () => ({
  useCheckoutCommitsQuery: (input: { enabled: boolean }) => {
    harness.enabled.push(input.enabled);
    return harness.query;
  },
}));

const NOW = new Date("2026-03-10T12:00:00.000Z");

function commit(overrides: Partial<ClassifiedCheckoutCommit>): ClassifiedCheckoutCommit {
  return {
    sha: "0000000000000000000000000000000000000000",
    shortSha: "0000000",
    subject: "Commit",
    authorName: "Dev",
    authorDate: NOW.toISOString(),
    isOnRemote: true,
    isOnBase: false,
    files: [],
    ...overrides,
  };
}

function loaded(commits: ClassifiedCheckoutCommit[]): CheckoutCommitsQueryResult {
  return { status: "loaded", data: { baseRef: "refs/heads/main", commits } as never };
}

function renderSection(
  props: Partial<React.ComponentProps<typeof CommitsSection>> = {},
  panelActive = true,
) {
  const onCommitPress = vi.fn();
  const onCollapsedChange = vi.fn();
  // A wrapper, so a `rerender` stays inside the same panel context.
  const view = render(
    <CommitsSection
      serverId="server"
      cwd="/repo"
      onCommitPress={onCommitPress}
      onCollapsedChange={onCollapsedChange}
      {...props}
    />,
    {
      wrapper: ({ children }) => (
        <RetainedPanelActiveContext.Provider value={panelActive}>
          {children}
        </RetainedPanelActiveContext.Provider>
      ),
    },
  );
  return { ...view, onCommitPress, onCollapsedChange };
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  harness.finePointer = true;
  harness.query = { status: "idle" };
  harness.enabled.length = 0;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("CommitsSection", () => {
  it("keeps its bottom edge above the device safe area", () => {
    renderSection({ collapsed: true });

    const header = screen.getByTestId("commits-section-header");
    expect(header.parentElement?.getAttribute("style")).toContain("padding-bottom: 34px");
  });

  it("matches the touch bar while collapsed and keeps the full inset for the list or compact layout", () => {
    harness.finePointer = false;
    const section = (enabled: boolean, collapsed: boolean) => (
      <StatusBarPlacementProvider enabled={enabled}>
        <CommitsSection
          serverId="server"
          cwd="/repo"
          collapsed={collapsed}
          onCommitPress={vi.fn()}
        />
      </StatusBarPlacementProvider>
    );
    const view = render(section(true, true));
    const padding = () =>
      screen.getByTestId("commits-section-header").parentElement?.style.paddingBottom;
    expect(padding()).toBe("26px");
    view.rerender(section(true, false));
    expect(padding()).toBe("34px");
    view.rerender(section(false, true));
    expect(padding()).toBe("34px");
  });

  // Collapsed, the header is the explorer's bottom row beside the status bar; both share one
  // height so their top borders line up.
  it.each([
    [true, 28],
    [false, 36],
  ])("is as tall as a status bar row (fine pointer: %s)", (finePointer, height) => {
    harness.finePointer = finePointer;
    renderSection({ collapsed: true });

    const header = screen.getByTestId("commits-section-header");
    expect(header.getAttribute("style")).toContain(`height: ${height}px`);
  });

  it("renders nothing on a host that cannot list commits", () => {
    harness.query = { status: "unsupported" };
    const { container } = renderSection();

    expect(container.textContent).toBe("");
  });

  it("stays idle while collapsed and asks to expand when its header is pressed", () => {
    const { onCollapsedChange } = renderSection({ collapsed: true });

    expect(harness.enabled.at(-1)).toBe(false);
    expect(screen.queryByTestId("commits-section-skeleton")).toBeNull();
    fireEvent.click(screen.getByTestId("commits-section-header"));
    expect(onCollapsedChange).toHaveBeenCalledWith(false);
  });

  it("shows a skeleton while loading and an error when loading fails", () => {
    harness.query = { status: "loading" };
    const { rerender, onCommitPress } = renderSection({ collapsed: false });
    expect(harness.enabled.at(-1)).toBe(true);
    expect(screen.getByTestId("commits-section-skeleton")).toBeTruthy();

    harness.query = { status: "error", error: new Error("boom") };
    rerender(
      <CommitsSection
        serverId="server"
        cwd="/repo"
        onCommitPress={onCommitPress}
        collapsed={false}
      />,
    );
    expect(screen.getByTestId("commits-section-error").textContent).toBe(
      "workspace.git.diff.commits.loadError",
    );
  });

  it("says when the branch has no commits beyond its base", () => {
    harness.query = loaded([commit({ isOnBase: true })]);
    renderSection({ collapsed: false });

    expect(screen.getByTestId("commits-section-no-workspace-commits").textContent).toBe(
      'workspace.git.diff.commits.noneAhead {"baseRef":"main"}',
    );
  });

  it("lists only workspace commits, counts them, and opens a pressed commit", () => {
    harness.query = loaded([
      commit({ sha: "a".repeat(40), shortSha: "aaaaaaa", subject: "Pushed", isOnRemote: true }),
      commit({ sha: "b".repeat(40), shortSha: "bbbbbbb", subject: "Local", isOnRemote: false }),
      commit({ sha: "c".repeat(40), shortSha: "ccccccc", subject: "Base", isOnBase: true }),
    ]);
    const { onCommitPress, onCollapsedChange } = renderSection({ collapsed: false });

    expect(
      screen.getByLabelText('workspace.git.diff.commits.countLabel {"count":2}').textContent,
    ).toBe("2");
    expect(screen.getByTestId("commit-row-aaaaaaa").textContent).toContain("Pushed");
    expect(screen.getByTestId("commit-row-bbbbbbb").textContent).toContain("Local");
    expect(screen.queryByTestId("commit-row-ccccccc")).toBeNull();
    expect(screen.getAllByTestId("commit-dot-remote")).toHaveLength(1);
    expect(screen.getAllByTestId("commit-dot-local")).toHaveLength(1);

    fireEvent.click(screen.getByTestId("commit-row-bbbbbbb"));
    expect(onCommitPress).toHaveBeenCalledWith("b".repeat(40));

    fireEvent.click(screen.getByTestId("commits-section-header"));
    expect(onCollapsedChange).toHaveBeenCalledWith(true);
  });

  it("refreshes relative commit times while the panel is open", () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(NOW);
    harness.query = loaded([commit({ shortSha: "aaaaaaa", subject: "Only" })]);
    renderSection({ collapsed: false });
    expect(screen.getByTestId("commit-row-aaaaaaa").textContent).toContain("just now");

    act(() => {
      vi.advanceTimersByTime(2 * 60 * 60 * 1000); // virtual time
    });

    const row = screen.getByTestId("commit-row-aaaaaaa").textContent;
    expect(row).toContain("2h ago");
    expect(row).not.toContain("just now");
  });

  it("keeps the time it was opened at while its panel is hidden", () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(NOW);
    harness.query = loaded([commit({ shortSha: "aaaaaaa", subject: "Only" })]);
    renderSection({ collapsed: false }, false);
    const before = screen.getByTestId("commit-row-aaaaaaa").textContent;
    expect(before).toContain("just now");

    act(() => {
      vi.advanceTimersByTime(2 * 60 * 60 * 1000); // virtual time
    });

    expect(screen.getByTestId("commit-row-aaaaaaa").textContent).toBe(before);
  });
});
