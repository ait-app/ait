/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  status: null as unknown,
  statusInput: null as unknown,
  hydrated: true,
  destination: "tab" as string,
  autoOpen: null as unknown as (input: unknown) => void,
  refresh: null as unknown as (input: unknown) => Promise<void>,
  toastError: null as unknown as (message: string) => void,
  pane: null as unknown,
  dataInput: null as unknown,
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/attachments/workspace-attachments-store", () => ({
  buildWorkspaceAttachmentScopeKey: (input: {
    serverId: string;
    workspaceId?: string | null;
    cwd: string;
  }) => `${input.serverId}|${input.workspaceId ?? ""}|${input.cwd}`,
}));
vi.mock("@/contexts/toast-context", () => ({
  useToast: () => ({ error: (message: string) => h.toastError(message) }),
}));
vi.mock("@/git/actions-store", () => ({
  useCheckoutGitActionsStore: (
    selector: (state: { refresh: (input: unknown) => Promise<void> }) => unknown,
  ) => selector({ refresh: (input: unknown) => h.refresh(input) }),
}));
vi.mock("@/git/pull-request-panel", () => ({
  PullRequestPane: (props: unknown) => {
    h.pane = props;
    return <div data-testid="pull-request-pane" />;
  },
  PullRequestPaneError: (props: { onRetry: () => void }) => (
    <button type="button" data-testid="pull-request-error" onClick={props.onRetry} />
  ),
  PullRequestPaneSkeleton: () => <div data-testid="pull-request-skeleton" />,
  usePrPaneData: (input: unknown) => {
    h.dataInput = input;
    return { prNumber: 3 };
  },
}));
vi.mock("@/git/use-pr-status-query", () => ({
  useCheckoutPrStatusQuery: (input: unknown) => {
    h.statusInput = input;
    return { status: h.status };
  },
}));
vi.mock("@/hooks/use-settings", () => ({
  useSettings: (selector: (settings: { pullRequestOpenLocation: string }) => unknown) =>
    selector({ pullRequestOpenLocation: h.destination }),
}));
vi.mock("@/stores/workspace-layout-store", () => ({
  useWorkspaceLayoutStoreHydrated: () => h.hydrated,
}));
vi.mock("@/workspace-tabs/open-supporting-view", () => ({
  autoOpenWorkspacePullRequest: (input: unknown) => h.autoOpen(input),
}));

const { PullRequestContent, useHasPullRequest, usePullRequestAutoAdd, usePullRequestData } =
  await import("./index");

type ContentProps = React.ComponentProps<typeof PullRequestContent>;

function content(prPane: Record<string, unknown>, workspaceId: string | null = "workspace-a") {
  return (
    <PullRequestContent
      serverId="host-a"
      workspaceId={workspaceId}
      cwd="/repo"
      prPane={prPane as unknown as ContentProps["prPane"]}
    />
  );
}

async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  h.status = null;
  h.statusInput = null;
  h.hydrated = true;
  h.destination = "tab";
  h.autoOpen = vi.fn();
  h.refresh = vi.fn(async () => undefined);
  h.toastError = vi.fn();
  h.pane = null;
  h.dataInput = null;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("useHasPullRequest", () => {
  it("is false while the checkout has no pull request", () => {
    const { result } = renderHook(() =>
      useHasPullRequest({ serverId: "host-a", cwd: null, enabled: false }),
    );

    expect(result.current).toBe(false);
    expect(h.statusInput).toEqual({ serverId: "host-a", cwd: "", enabled: false });
  });

  it("is true once the checkout's branch has a pull request", () => {
    h.status = { forge: "github", number: 42, url: "https://example.test/pull/42" };
    const { result } = renderHook(() =>
      useHasPullRequest({ serverId: "host-a", cwd: "/repo", enabled: true }),
    );

    expect(result.current).toBe(true);
    expect(h.statusInput).toEqual({ serverId: "host-a", cwd: "/repo", enabled: true });
  });
});

describe("usePullRequestAutoAdd", () => {
  function autoAdd(input: { hasPullRequest: boolean; enabled: boolean }) {
    return renderHook(
      (props: { hasPullRequest: boolean; enabled: boolean }) =>
        usePullRequestAutoAdd({ workspaceKey: "host-a:workspace-a", ...props }),
      { initialProps: input },
    );
  }

  it("opens the pull request where the user prefers once one is detected", () => {
    h.destination = "side";
    const hook = autoAdd({ hasPullRequest: false, enabled: true });
    expect(h.autoOpen).not.toHaveBeenCalled();

    hook.rerender({ hasPullRequest: true, enabled: true });

    expect(h.autoOpen).toHaveBeenCalledTimes(1);
    expect(h.autoOpen).toHaveBeenCalledWith({
      workspaceKey: "host-a:workspace-a",
      destination: "side",
    });
  });

  it("waits for the saved layout before opening anything", () => {
    h.hydrated = false;
    const hook = autoAdd({ hasPullRequest: true, enabled: true });
    expect(h.autoOpen).not.toHaveBeenCalled();

    h.hydrated = true;
    hook.rerender({ hasPullRequest: true, enabled: true });

    expect(h.autoOpen).toHaveBeenCalledTimes(1);
  });

  it("does nothing while disabled", () => {
    autoAdd({ hasPullRequest: true, enabled: false });

    expect(h.autoOpen).not.toHaveBeenCalled();
  });
});

describe("usePullRequestData", () => {
  it("reads the pull request pane data for the checkout", () => {
    const input = { serverId: "host-a", cwd: "/repo", enabled: true, timelineEnabled: false };
    const { result } = renderHook(() => usePullRequestData(input));

    expect(h.dataInput).toBe(input);
    expect(result.current).toEqual({ prNumber: 3 });
  });
});

describe("PullRequestContent", () => {
  it("shows the pull request with the workspace's attachment scope", () => {
    const data = { title: "Add panels" };
    render(content({ data, activityLoading: true, error: null, isLoading: false }));

    expect(h.pane).toEqual({
      workspaceId: "workspace-a",
      serverId: "host-a",
      cwd: "/repo",
      data,
      activityLoading: true,
      workspaceAttachmentScopeKey: "host-a|workspace-a|/repo",
    });
  });

  it("keeps showing loaded data over a later error", () => {
    render(content({ data: { title: "Add panels" }, error: new Error("stale"), isLoading: true }));

    expect(screen.getByTestId("pull-request-pane")).toBeTruthy();
    expect(screen.queryByTestId("pull-request-error")).toBeNull();
  });

  it("shows a skeleton while the first load is running", () => {
    render(content({ data: null, error: null, isLoading: true }));

    expect(screen.getByTestId("pull-request-skeleton")).toBeTruthy();
  });

  it("says there is no pull request when the lookup finds none", () => {
    render(content({ data: null, error: null, isLoading: false }));

    expect(screen.getByTestId("pull-request-empty-state").textContent).toBe(
      "panels.pullRequest.emptyTitlepanels.pullRequest.emptyDescription",
    );
  });

  it("refreshes the checkout when a failed load is retried", async () => {
    render(content({ data: null, error: new Error("boom"), isLoading: false }));

    fireEvent.click(screen.getByTestId("pull-request-error"));
    await settle();

    expect(h.refresh).toHaveBeenCalledWith({ serverId: "host-a", cwd: "/repo" });
    expect(h.toastError).not.toHaveBeenCalled();
  });

  it.each([
    ["the failure's message", new Error("remote unreachable"), "remote unreachable"],
    ["a generic message for a failure without one", "nope", "workspace.git.diff.failedRefresh"],
  ])("reports a failed retry with %s", async (_name, failure, message) => {
    h.refresh = vi.fn(async () => {
      throw failure;
    });
    render(content({ data: null, error: new Error("boom"), isLoading: false }));

    fireEvent.click(screen.getByTestId("pull-request-error"));
    await settle();

    expect(h.toastError).toHaveBeenCalledWith(message);
  });
});
