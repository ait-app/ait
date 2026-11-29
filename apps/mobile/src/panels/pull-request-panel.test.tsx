/** @vitest-environment jsdom */
import React from "react";
import { cleanup, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PanelDescriptor } from "@/panels/panel-registry";

interface PrPane {
  prNumber: number | null;
  isLoading: boolean;
  data: unknown;
  error: Error | null;
}

const h = vi.hoisted(() => ({
  pane: null as unknown,
  cwd: "/repo" as string | null,
  prPane: null as unknown,
  dataInputs: [] as unknown[],
  content: null as unknown,
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/git/pull-request-panel", () => ({
  formatPrTabLabel: (prNumber: number) => `#${prNumber}`,
}));
vi.mock("@/panels/pane-context", () => ({ usePaneContext: () => h.pane }));
vi.mock("@/panels/pull-request", () => ({
  PullRequestContent: (props: unknown) => {
    h.content = props;
    return <div data-testid="pull-request-content" />;
  },
  usePullRequestData: (input: unknown) => {
    h.dataInputs.push(input);
    return h.prPane;
  },
}));
vi.mock("@/stores/session-store-hooks", () => ({ useWorkspaceDirectory: () => h.cwd }));

const { pullRequestPanelRegistration } = await import("./pull-request-panel");
const { usePullRequestPanelAvailability } = await import("./pull-request-availability");
const PullRequestPanel = pullRequestPanelRegistration.component;

function prPane(overrides: Partial<PrPane> = {}): PrPane {
  return { prNumber: null, isLoading: false, data: null, error: null, ...overrides };
}

function describeTab(): PanelDescriptor {
  let descriptor: PanelDescriptor | null = null;
  function Probe() {
    descriptor = pullRequestPanelRegistration.useDescriptor(
      { kind: "pull_request" },
      { serverId: "host-a", workspaceId: "workspace-a", tabId: "tab-1" },
    );
    return null;
  }
  render(<Probe />);
  return descriptor!;
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  h.pane = { serverId: "host-a", workspaceId: "workspace-a", target: { kind: "pull_request" } };
  h.cwd = "/repo";
  h.prPane = prPane();
  h.dataInputs = [];
  h.content = null;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("pull request tab descriptor", () => {
  it("uses the generic label while there is no pull request, without loading the timeline", () => {
    expect(describeTab()).toMatchObject({
      label: "panels.pullRequest.label",
      subtitle: "panels.pullRequest.subtitle",
      tooltip: "panels.pullRequest.label",
      titleState: "ready",
      statusBucket: null,
    });
    expect(h.dataInputs).toEqual([{ serverId: "host-a", cwd: "/repo", timelineEnabled: false }]);
  });

  it("titles the tab with the pull request number once it is known", () => {
    h.prPane = prPane({ prNumber: 42 });

    expect(describeTab()).toMatchObject({ label: "#42", tooltip: "#42" });
  });

  it("shows a loading title while the pull request is being looked up", () => {
    h.prPane = prPane({ isLoading: true });
    h.cwd = null;

    expect(describeTab().titleState).toBe("loading");
    expect(h.dataInputs).toEqual([{ serverId: "host-a", cwd: "", timelineEnabled: false }]);
  });
});

describe("PullRequestPanel", () => {
  it("says the workspace directory is missing instead of showing a pull request", () => {
    h.cwd = null;
    const view = render(<PullRequestPanel />);

    expect(view.container.textContent).toBe("panels.file.directoryMissing");
    expect(screen.queryByTestId("pull-request-content")).toBeNull();
  });

  it("rejects a tab that is not the pull request tab", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.pane = { serverId: "host-a", workspaceId: "workspace-a", target: { kind: "files" } };

    expect(() => render(<PullRequestPanel />)).toThrow(/requires pull_request target/);
  });

  it("shows the workspace's pull request", () => {
    h.prPane = prPane({ prNumber: 42, data: { title: "Add panels" } });
    render(<PullRequestPanel />);

    expect(h.dataInputs).toEqual([{ serverId: "host-a", cwd: "/repo" }]);
    expect(h.content).toEqual({
      serverId: "host-a",
      workspaceId: "workspace-a",
      cwd: "/repo",
      prPane: h.prPane,
    });
  });
});

describe("usePullRequestPanelAvailability", () => {
  function availability(
    overrides: Partial<Parameters<typeof usePullRequestPanelAvailability>[0]> = {},
  ) {
    return renderHook(() =>
      usePullRequestPanelAvailability({
        serverId: "host-a",
        cwd: "/repo",
        isGit: true,
        requested: false,
        enabled: true,
        ...overrides,
      }),
    ).result.current;
  }

  it("shows the panel for a checkout that has a pull request", () => {
    h.prPane = prPane({ prNumber: 7 });

    const result = availability({ timelineEnabled: true });

    expect(result.showPullRequest).toBe(true);
    expect(result.prPane).toBe(h.prPane);
    expect(h.dataInputs).toEqual([
      { serverId: "host-a", cwd: "/repo", enabled: true, timelineEnabled: true },
    ]);
  });

  it("hides the panel when there is no pull request and none was asked for", () => {
    h.prPane = prPane({ isLoading: true });

    expect(availability().showPullRequest).toBe(false);
    expect(h.dataInputs).toEqual([
      { serverId: "host-a", cwd: "/repo", enabled: true, timelineEnabled: false },
    ]);
  });

  it("keeps a requested panel up while the lookup is still loading, then drops it", () => {
    h.prPane = prPane({ isLoading: true });
    expect(availability({ requested: true }).showPullRequest).toBe(true);

    h.prPane = prPane({ isLoading: false });
    expect(availability({ requested: true }).showPullRequest).toBe(false);
  });

  it.each([
    ["outside a git checkout", { isGit: false }],
    ["without a directory", { cwd: "" }],
    ["while disabled", { enabled: false }],
  ])("does not query %s", (_name, overrides) => {
    availability({ timelineEnabled: true, ...overrides });

    expect(h.dataInputs[0]).toMatchObject({ enabled: false, timelineEnabled: false });
  });
});
