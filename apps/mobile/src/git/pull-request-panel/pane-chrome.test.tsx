// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitPullRequest } from "lucide-react-native";
import "@/i18n/i18next";
import { CLIENT_FORGE_VIEW_MODULES } from "@/git/forges/view";
import { PullRequestPaneError } from "./pane-error";
import { PullRequestPaneSkeleton } from "./pane-skeleton";
import { PullRequestTabIcon } from "./tab-icon";

vi.mock("@/components/ui/skeleton-pulse", () => ({
  SkeletonPulse: () => <div data-testid="skeleton-pulse" />,
  useSkeletonPulse: () => null,
}));

beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("PullRequestPaneError", () => {
  it("shows the failure and retries on request", () => {
    const onRetry = vi.fn();
    render(<PullRequestPaneError message="Unable to load pull request status" onRetry={onRetry} />);

    expect(screen.getByTestId("pr-pane-error").textContent).toContain(
      "Unable to load pull request status",
    );
    fireEvent.click(screen.getByText("Retry"));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("falls back to a generic message", () => {
    render(<PullRequestPaneError onRetry={vi.fn()} />);

    expect(screen.getByText("Failed to refresh git state.")).toBeTruthy();
  });
});

describe("PullRequestPaneSkeleton", () => {
  it("stands in for the header, three checks and the activity list", () => {
    render(<PullRequestPaneSkeleton />);

    expect(screen.getByTestId("pr-pane-skeleton")).toBeTruthy();
    expect(screen.getByText("Checks")).toBeTruthy();
    expect(screen.getByTestId("pr-pane-activity-skeleton")).toBeTruthy();
    // Header (2) + toolbar (2) + three check rows (2 each) + three activity rows (3 each).
    expect(screen.getAllByTestId("skeleton-pulse")).toHaveLength(19);
    expect(
      screen
        .getByTestId("pr-pane-activity-skeleton")
        .querySelectorAll("[data-testid='skeleton-pulse']"),
    ).toHaveLength(9);
  });
});

describe("PullRequestTabIcon", () => {
  it("renders the forge's brand mark at the requested size and colour", () => {
    const gitlab = CLIENT_FORGE_VIEW_MODULES.find((module) => module.id === "gitlab");
    const element = PullRequestTabIcon({ forge: "gitlab", size: 16, color: "#123456" });

    expect(element.type).toBe(gitlab?.icon);
    expect(element.props).toEqual({ size: 16, color: "#123456" });
  });

  it("falls back to the pull request glyph for a forge with no brand mark", () => {
    const element = PullRequestTabIcon({ forge: "unknown-forge", size: 12, color: "#000000" });

    expect(element.type).toBe(GitPullRequest);
  });
});
