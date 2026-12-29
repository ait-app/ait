// @vitest-environment jsdom
import React from "react";
import { act, cleanup, configure, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { ChangelogHost, openChangelog } from "./index";
import type { ChangelogState } from "./internal/changelog-source";
import { useChangelogStore } from "./internal/changelog-store";
import { formatChangelogDate, type ChangelogRelease } from "./internal/parse-changelog";

configure({ defaultHidden: true });

const h = vi.hoisted(() => ({
  state: { current: { status: "loading" } as unknown },
  enabled: [] as boolean[],
  reload: vi.fn(),
  appVersion: { current: null as string | null },
  openExternalUrl: vi.fn(async (_url: string) => {}),
}));

vi.mock("./internal/changelog-source", () => ({
  useChangelog: (enabled: boolean) => {
    h.enabled.push(enabled);
    return { state: h.state.current, reload: h.reload };
  },
}));
vi.mock("@/utils/app-version", () => ({ resolveAppVersion: () => h.appVersion.current }));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: h.openExternalUrl }));
vi.mock("@/components/markdown/renderer", () => ({
  MarkdownRenderer: ({ text }: { text: string }) => <div data-testid="markdown">{text}</div>,
}));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <span data-testid="loading-spinner" />,
}));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    visible,
    header,
    onClose,
    testID,
    children,
  }: {
    visible: boolean;
    header: { title: string; actions: React.ReactNode };
    onClose: () => void;
    testID: string;
    children: React.ReactNode;
  }) =>
    visible ? (
      <div role="dialog" aria-label={header.title} data-testid={testID}>
        {header.actions}
        <button type="button" onClick={onClose}>
          dismiss sheet
        </button>
        {children}
      </div>
    ) : null,
}));

function release(version: string, patch: Partial<ChangelogRelease> = {}): ChangelogRelease {
  return {
    version,
    date: "2026-03-04",
    sections: [{ title: "Added", body: `Notes for ${version}` }],
    ...patch,
  };
}

function ready(releases: ChangelogRelease[]) {
  h.state.current = { status: "ready", releases } satisfies ChangelogState;
}

function open() {
  act(() => {
    openChangelog();
  });
}

const shownVersions = (sheet: HTMLElement) =>
  within(sheet)
    .queryAllByTestId(/^changelog-release-/)
    .map((node) => node.dataset.testid!.replace("changelog-release-", ""));

beforeEach(async () => {
  await i18n.changeLanguage("en");
  h.state.current = { status: "loading" };
  h.enabled.length = 0;
  h.appVersion.current = null;
});

afterEach(() => {
  cleanup();
  useChangelogStore.getState().close();
  vi.clearAllMocks();
});

describe("ChangelogHost", () => {
  it("stays closed until something opens the changelog, then closes on dismissal", () => {
    const { queryByTestId, getByTestId, getByText } = render(<ChangelogHost />);
    expect(queryByTestId("changelog-sheet")).toBeNull();
    expect(h.enabled.at(-1)).toBe(false);

    open();
    expect(getByTestId("changelog-sheet").getAttribute("aria-label")).toBe("What's new");
    expect(h.enabled.at(-1)).toBe(true);
    expect(getByTestId("loading-spinner")).toBeTruthy();

    fireEvent.click(getByText("dismiss sheet"));
    expect(queryByTestId("changelog-sheet")).toBeNull();
    expect(h.enabled.at(-1)).toBe(false);
  });

  it("opens the full changelog on the website from the header", () => {
    const { getByTestId } = render(<ChangelogHost />);
    open();

    const link = getByTestId("changelog-open-website");
    expect(link.getAttribute("aria-label")).toBe("Full changelog");
    fireEvent.click(link);
    expect(h.openExternalUrl).toHaveBeenCalledExactlyOnceWith(
      "https://github.com/ait-app/ait/releases",
    );
  });

  it("offers a retry when the changelog cannot be loaded", () => {
    h.state.current = { status: "error" };
    const { getByTestId } = render(<ChangelogHost />);
    open();

    expect(getByTestId("changelog-error").textContent).toContain("Unable to load the changelog");
    expect(getByTestId("changelog-error").textContent).toContain(
      "Check your connection and try again.",
    );
    fireEvent.click(getByTestId("changelog-retry"));
    expect(h.reload).toHaveBeenCalledTimes(1);
  });

  it("renders a release's date, sections and notes, and marks the installed version", () => {
    h.appVersion.current = "v1.2.0";
    ready([
      release("1.2.0", {
        sections: [
          { title: null, body: "Lead paragraph" },
          { title: "Fixed", body: "First fix" },
          { title: "Fixed", body: "Second fix" },
          { title: "Removed", body: "" },
        ],
      }),
      release("1.1.0", { date: "" }),
    ]);
    const { getByTestId } = render(<ChangelogHost />);
    open();

    const current = within(getByTestId("changelog-release-1.2.0"));
    expect(current.getByText("Installed")).toBeTruthy();
    expect(current.getByText(formatChangelogDate("2026-03-04"))).toBeTruthy();
    expect(current.getAllByText("Fixed")).toHaveLength(2);
    expect(current.getByText("Removed")).toBeTruthy();
    expect(current.getAllByTestId("markdown").map((node) => node.textContent)).toEqual([
      "Lead paragraph",
      "First fix",
      "Second fix",
    ]);

    const older = within(getByTestId("changelog-release-1.1.0"));
    expect(older.queryByText("Installed")).toBeNull();
    expect(older.getByText("Notes for 1.1.0")).toBeTruthy();
    expect(getByTestId("changelog-release-1.1.0").textContent).toBe("1.1.0AddedNotes for 1.1.0");
  });

  it("shows the first page of releases and reveals more on demand", () => {
    ready(Array.from({ length: 17 }, (_, index) => release(`2.${17 - index}.0`)));
    const { getByTestId, queryByTestId } = render(<ChangelogHost />);
    open();

    const sheet = getByTestId("changelog-sheet");
    expect(shownVersions(sheet)).toEqual(["2.17.0", "2.16.0", "2.15.0", "2.14.0", "2.13.0"]);

    fireEvent.click(getByTestId("changelog-show-more"));
    expect(shownVersions(sheet)).toHaveLength(15);

    fireEvent.click(getByTestId("changelog-show-more"));
    expect(shownVersions(sheet)).toHaveLength(17);
    expect(queryByTestId("changelog-show-more")).toBeNull();
  });

  it("starts from the first page again each time it is reopened", () => {
    ready(Array.from({ length: 8 }, (_, index) => release(`3.${8 - index}.0`)));
    const { getByTestId, getByText } = render(<ChangelogHost />);
    open();
    fireEvent.click(getByTestId("changelog-show-more"));
    expect(shownVersions(getByTestId("changelog-sheet"))).toHaveLength(8);

    fireEvent.click(getByText("dismiss sheet"));
    open();
    expect(shownVersions(getByTestId("changelog-sheet"))).toHaveLength(5);
  });

  it("does not offer more when every release already fits", () => {
    ready([release("4.0.0")]);
    const { queryByTestId } = render(<ChangelogHost />);
    open();
    expect(queryByTestId("changelog-show-more")).toBeNull();
  });
});
