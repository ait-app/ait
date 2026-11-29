// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CheckoutPipeline, CheckoutPipelineJob } from "@ait/protocol/messages";
import "@/i18n/i18next";
import type { PaneChecksSlotContext } from "@/git/client-forge-module";
import type { UseGitLabPipelineResult } from "@/git/pull-request-panel/use-pipeline";
import { gitlabForgeView } from "./gitlab.view";

const harness = vi.hoisted(() => ({
  result: null as unknown,
  options: null as unknown,
  openExternalUrl: vi.fn(async (_url: string) => undefined),
}));

vi.mock("@/git/pull-request-panel/use-pipeline", () => ({
  useGitLabPipeline: (options: unknown) => {
    harness.options = options;
    return harness.result;
  },
}));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: harness.openExternalUrl }));

const contribution = gitlabForgeView.paneContributions[0];
const pipelineUrl = "https://gitlab.example.com/acme/repo/-/pipelines/555";

function pipelineResult(overrides: Partial<UseGitLabPipelineResult> = {}): UseGitLabPipelineResult {
  return {
    pipeline: null,
    isLoading: false,
    isFetching: false,
    isPlaceholderData: false,
    error: null,
    ...overrides,
  };
}

function job(id: number, overrides: Partial<CheckoutPipelineJob> = {}): CheckoutPipelineJob {
  return {
    id,
    name: `job-${id}`,
    stage: "test",
    status: "success",
    url: `https://gitlab.example.com/acme/repo/-/jobs/${id}`,
    allowFailure: false,
    durationSeconds: null,
    ...overrides,
  };
}

function pipeline(stages: CheckoutPipeline["stages"]): CheckoutPipeline {
  return { id: 555, status: "failed", url: pipelineUrl, ref: "feature", sha: "abc", stages };
}

function slotContext(overrides: Partial<PaneChecksSlotContext> = {}): PaneChecksSlotContext {
  return {
    serverId: "server-1",
    cwd: "/repo",
    changeRequestNumber: 12,
    open: true,
    onToggle: vi.fn(),
    enabled: true,
    canFetchCheckDetails: true,
    ...overrides,
  };
}

function facts(overrides: Record<string, unknown> = {}) {
  return {
    forge: "gitlab",
    pipelineId: 555,
    pipelineStatus: "failed",
    pipelineUrl,
    ...overrides,
  };
}

function renderSection(
  factOverrides: Record<string, unknown> = {},
  ctx: PaneChecksSlotContext = slotContext(),
) {
  return render(<>{contribution.renderChecksSection(facts(factOverrides), ctx)}</>);
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  harness.result = pipelineResult();
  harness.options = null;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("GitLab header approvals", () => {
  it("shows how many of the required approvals were given", () => {
    render(
      <>{contribution.renderHeaderMeta(facts({ approvalsRequired: 2, approvalsGiven: 2 }))}</>,
    );

    expect(screen.getByTestId("pr-pane-approvals").textContent).toBe("2 of 2 approvals");
  });

  it("shows nothing when the project requires no approvals", () => {
    const { container } = render(<>{contribution.renderHeaderMeta(facts())}</>);

    expect(container.textContent).toBe("");
  });

  it("ignores facts that belong to another forge", () => {
    expect(contribution.guard({ forge: "github" })).toBe(false);
    expect(contribution.renderHeaderMeta({ forge: "github" })).toBeNull();
    expect(contribution.renderChecksSection({ forge: "github" }, slotContext())).toBeNull();
  });
});

describe("GitLab pipeline section", () => {
  it("renders nothing without a pipeline or while forge providers are off", () => {
    expect(contribution.renderChecksSection(facts({ pipelineId: null }), slotContext())).toBeNull();
    expect(contribution.renderChecksSection(facts(), slotContext({ enabled: false }))).toBeNull();
  });

  it("fetches the pipeline for the merge request and polls while it runs", () => {
    renderSection({ pipelineStatus: "running" });

    expect(harness.options).toEqual({
      serverId: "server-1",
      cwd: "/repo",
      pipelineId: 555,
      changeRequestNumber: 12,
      enabled: true,
      live: true,
    });
  });

  it("does not fetch jobs while collapsed, without the capability, or for a finished run", () => {
    renderSection({}, slotContext({ open: false }));
    expect(harness.options).toMatchObject({ enabled: false, live: false });
    cleanup();

    renderSection({}, slotContext({ canFetchCheckDetails: false }));
    expect(harness.options).toMatchObject({ enabled: false });
  });

  it("links the pipeline with its raw status and opens it on GitLab", () => {
    renderSection();

    const link = screen.getByTestId("pr-pane-pipeline-link");
    expect(link.textContent).toBe("Pipeline #555failed");
    fireEvent.click(link);
    expect(harness.openExternalUrl).toHaveBeenCalledWith(pipelineUrl);
  });

  it("disables the pipeline link when GitLab reports no URL or status", () => {
    renderSection({ pipelineUrl: null, pipelineStatus: null });

    const link = screen.getByTestId("pr-pane-pipeline-link");
    expect(link.textContent).toBe("Pipeline #555");
    expect(link.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(link);
    expect(harness.openExternalUrl).not.toHaveBeenCalled();
  });

  it("says the pipeline is loading", () => {
    harness.result = pipelineResult({ isLoading: true });
    renderSection();

    expect(screen.getByText("Loading pipeline…")).toBeTruthy();
    expect(screen.queryByText("No jobs")).toBeNull();
  });

  it("reports a pipeline with no jobs", () => {
    harness.result = pipelineResult({ pipeline: pipeline([]) });
    renderSection();

    expect(screen.getByText("No jobs")).toBeTruthy();
  });

  it("reports a failed job fetch", () => {
    harness.result = pipelineResult({ error: new Error("403") });
    renderSection();

    expect(screen.getByText("Could not load pipeline jobs")).toBeTruthy();
  });

  it("lists jobs by stage with their duration and counts them by outcome", () => {
    harness.result = pipelineResult({
      pipeline: pipeline([
        {
          name: "build",
          status: "success",
          jobs: [job(1, { name: "compile", durationSeconds: 95 })],
        },
        {
          name: "test",
          status: "failed",
          jobs: [
            job(2, { name: "unit", status: "failed", durationSeconds: 0 }),
            job(3, { name: "flaky", status: "failed", allowFailure: true }),
            job(4, { name: "deploy", status: "manual", url: null }),
            job(5, { name: "docs", status: "running" }),
            job(6, { name: "old", status: "skipped" }),
          ],
        },
      ]),
    });
    renderSection();

    expect(screen.getByText("build")).toBeTruthy();
    expect(screen.getByText("test")).toBeTruthy();
    expect(screen.getByText("compile").parentElement?.textContent).toBe("compile1m 35s");
    // A job with no measured duration shows none, rather than "0s".
    expect(screen.getByText("unit").parentElement?.textContent).toBe("unit");
    expect(screen.getByText("flaky").parentElement?.textContent).toBe("flakyallowed to fail");

    expect(screen.getByTestId("pr-pane-pipeline-success").textContent).toBe("1");
    expect(screen.getByTestId("pr-pane-pipeline-failure").textContent).toBe("1");
    expect(screen.getByTestId("pr-pane-pipeline-warning").textContent).toBe("1");
    expect(screen.getByTestId("pr-pane-pipeline-actionRequired").textContent).toBe("1");
    expect(screen.getByTestId("pr-pane-pipeline-pending").textContent).toBe("1");
    expect(screen.queryByTestId("pr-pane-pipeline-manual")).toBeNull();
  });

  it("opens a job on GitLab, and leaves a job without a URL inert", () => {
    harness.result = pipelineResult({
      pipeline: pipeline([
        {
          name: "test",
          status: "success",
          jobs: [job(2, { name: "unit" }), job(4, { name: "deploy", url: null })],
        },
      ]),
    });
    renderSection();

    fireEvent.click(screen.getByText("unit"));
    expect(harness.openExternalUrl).toHaveBeenCalledWith(
      "https://gitlab.example.com/acme/repo/-/jobs/2",
    );

    harness.openExternalUrl.mockClear();
    fireEvent.click(screen.getByText("deploy"));
    expect(harness.openExternalUrl).not.toHaveBeenCalled();
  });

  it("holds back the previous merge request's job counts while new data loads", () => {
    harness.result = pipelineResult({
      isPlaceholderData: true,
      pipeline: pipeline([{ name: "build", status: "success", jobs: [job(1)] }]),
    });
    renderSection();

    expect(screen.queryByTestId("pr-pane-pipeline-success")).toBeNull();
  });

  it("collapses its body and reports the toggle", () => {
    const ctx = slotContext({ open: false });
    renderSection({}, ctx);

    expect(screen.queryByTestId("pr-pane-pipeline-link")).toBeNull();
    const header = screen.getByText("Pipeline");
    expect(within(header.parentElement as HTMLElement).queryByText("failed")).toBeNull();
    fireEvent.click(header);
    expect(ctx.onToggle).toHaveBeenCalledOnce();
  });
});
