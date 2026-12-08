// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { useUnistyles } from "react-native-unistyles";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STATUS_BUCKET_LABELS } from "@/hooks/sidebar-status-view-model";
import { ProjectLeadingVisual, ProjectStatusIndicator } from "./project-leading-visual";

vi.mock("@/components/project-icon-view", () => ({
  ProjectIconView: (props: { iconDataUri: string | null; initial: string }) => (
    <i
      data-icon={props.iconDataUri ?? ""}
      data-initial={props.initial}
      data-testid="project-icon"
    />
  ),
}));
vi.mock("@/components/status-ring", () => ({
  StatusRing: ({ backdrop }: { backdrop: string }) => (
    <i data-backdrop={backdrop} data-testid="status-ring" />
  ),
}));
vi.mock("lucide-react-native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lucide-react-native")>()),
  ChevronDown: () => <i data-testid="chevron-collapse" />,
  ChevronRight: () => <i data-testid="chevron-expand" />,
  CircleAlert: () => <i data-testid="alert-icon" />,
}));

afterEach(cleanup);

const project = {
  displayName: "ait",
  iconDataUri: null,
  projectViewKey: "ait",
  backdrop: "surfaceSidebar",
} as const;

describe("ProjectLeadingVisual", () => {
  it("shows the project icon alone when nothing needs attention", () => {
    render(<ProjectLeadingVisual {...project} statusBucket="done" />);
    expect(screen.getByTestId("project-icon-only")).toBeTruthy();
    expect(screen.getByTestId("project-icon").dataset.initial).toBe("AI");
    expect(screen.queryByTestId("project-status-badge")).toBeNull();
  });

  it("uses the project's own icon when it has one", () => {
    render(
      <ProjectLeadingVisual
        {...project}
        iconDataUri="data:image/png;base64,AA"
        statusBucket={null}
      />,
    );
    expect(screen.getByTestId("project-icon").dataset.icon).toBe("data:image/png;base64,AA");
    expect(screen.getByTestId("project-icon-only")).toBeTruthy();
  });

  it("puts a spinning ring on the icon while a workspace is running", () => {
    render(
      <ProjectLeadingVisual {...project} backdrop="surfaceSidebarHover" statusBucket="running" />,
    );
    expect(screen.getByTestId("project-status-indicator-running")).toBeTruthy();
    const badge = screen.getByTestId("project-status-badge");
    expect(badge.getAttribute("role")).toBe("status");
    expect(badge.getAttribute("aria-label")).toBe(STATUS_BUCKET_LABELS.running);
    // The ring knocks out of whatever the row is currently painted with.
    expect(screen.getByTestId("status-ring").dataset.backdrop).toBe("surfaceSidebarHover");
    expect(screen.queryByTestId("project-status-dot")).toBeNull();
  });

  it("raises an alert when a workspace needs input", () => {
    render(<ProjectLeadingVisual {...project} statusBucket="needs_input" />);
    const badge = screen.getByTestId("project-status-badge");
    expect(badge.getAttribute("aria-label")).toBe(STATUS_BUCKET_LABELS.needs_input);
    expect(screen.getByTestId("alert-icon")).toBeTruthy();
    expect(screen.queryByTestId("status-ring")).toBeNull();
  });

  it.each(["failed", "attention"] as const)("marks a %s project with a dot", (bucket) => {
    render(<ProjectLeadingVisual {...project} statusBucket={bucket} />);
    expect(screen.getByTestId(`project-status-indicator-${bucket}`)).toBeTruthy();
    expect(screen.getByTestId("project-status-badge").getAttribute("aria-label")).toBe(
      STATUS_BUCKET_LABELS[bucket],
    );
    expect(screen.getByTestId("project-status-dot")).toBeTruthy();
  });

  it("colours the failed and attention dots differently", () => {
    const colour = (bucket: "failed" | "attention") => {
      const view = render(<ProjectLeadingVisual {...project} statusBucket={bucket} />);
      const value = getComputedStyle(screen.getByTestId("project-status-dot")).backgroundColor;
      view.unmount();
      return value;
    };
    expect(colour("failed")).not.toBe("");
    expect(colour("failed")).not.toBe(colour("attention"));
  });

  it.each(["surfaceSidebar", "surfaceSidebarHover", "surfaceSidebarSelected", "surface2"] as const)(
    "fills the badge shell with the %s the row is painted in",
    (backdrop) => {
      let colors: Record<string, string> = {};
      function ReadTheme() {
        colors = useUnistyles().theme.colors as unknown as Record<string, string>;
        return null;
      }
      render(<ReadTheme />);
      const expected = document.createElement("div");
      expected.style.backgroundColor = colors[backdrop];
      expect(expected.style.backgroundColor).not.toBe("");

      render(<ProjectLeadingVisual {...project} backdrop={backdrop} statusBucket="failed" />);
      expect(getComputedStyle(screen.getByTestId("project-status-badge")).backgroundColor).toBe(
        expected.style.backgroundColor,
      );
    },
  );

  it("swaps the icon for the expand or collapse chevron while the row is hovered", () => {
    const view = render(
      <ProjectLeadingVisual {...project} chevron="expand" showChevron statusBucket="running" />,
    );
    expect(screen.getByTestId("chevron-expand")).toBeTruthy();
    expect(screen.queryByTestId("project-icon")).toBeNull();

    view.rerender(
      <ProjectLeadingVisual {...project} chevron="collapse" showChevron statusBucket="running" />,
    );
    expect(screen.getByTestId("chevron-collapse")).toBeTruthy();

    // A project with nothing to expand keeps its icon even on hover.
    view.rerender(
      <ProjectLeadingVisual {...project} chevron={null} showChevron statusBucket="running" />,
    );
    expect(screen.getByTestId("project-icon")).toBeTruthy();
  });

  it("shows a spinner in place of the icon while the project is being removed", () => {
    render(<ProjectLeadingVisual {...project} isArchiving statusBucket="running" />);
    expect(screen.getByTestId("project-status-indicator-archiving")).toBeTruthy();
    expect(screen.queryByTestId("project-icon")).toBeNull();
    expect(screen.queryByTestId("project-status-badge")).toBeNull();
  });
});

describe("ProjectStatusIndicator", () => {
  it("shows the running ring while loading, whatever the project's own status", () => {
    render(
      <ProjectStatusIndicator {...project} loading statusBucket={null} testID="loading-project" />,
    );
    expect(screen.getByTestId("loading-project")).toBeTruthy();
    expect(screen.getByTestId("status-ring")).toBeTruthy();
  });
});
