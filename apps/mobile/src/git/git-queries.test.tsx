// @vitest-environment jsdom
import React, { type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ParsedDiffFile } from "@ait/protocol/messages";
import "@/i18n/i18next";
import { useWorkspaceAttachmentsStore } from "@/attachments/workspace-attachments-store";
import { RetainedPanelActiveContext } from "@/hooks/use-retained-panel-active";
import { useSessionStore } from "@/stores/session-store";
import { useGitLabPipeline } from "./pull-request-panel/use-pipeline";
import { usePrPaneData } from "./pull-request-panel/use-data";
import {
  checkoutDiffQueryKey,
  checkoutPrStatusQueryKey,
  checkoutStatusQueryKey,
} from "./query-keys";
import { useCheckoutCommitsQuery } from "./use-commits-query";
import { useCommitDiffFiles } from "./use-diff-files";
import { useCheckoutDiffQuery } from "./use-diff-query";
import { useCheckoutPrStatusQuery } from "./use-pr-status-query";
import { useCheckoutStatusQuery } from "./use-status-query";
import { usePublishWorkingDiffAttachment, useWorkingDiff } from "./use-working-diff";
import {
  resetWorkingDiffComparisons,
  resolveWorkingDiffComparison,
  selectWorkingDiffComparison,
} from "./working-diff-comparison";

const runtime = vi.hoisted(() => ({
  connected: true,
  client: null as Record<string, unknown> | null,
  reviewController: null as unknown,
  reviewSnapshot: null as unknown,
  reviewFeedback: null as unknown,
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => runtime.client,
  useHostRuntimeIsConnected: () => runtime.connected,
}));
vi.mock("@/review", () => ({
  buildReviewDraftKey: (input: Record<string, unknown>) => JSON.stringify(input),
  useInlineReviewController: (input: unknown) => {
    runtime.reviewController = input;
    return { controller: true };
  },
  useReviewAttachmentSnapshot: (input: unknown) => {
    runtime.reviewSnapshot = input;
    return { kind: "review", id: "snapshot" };
  },
  useReviewFeedback: (input: unknown) => {
    runtime.reviewFeedback = input;
    return { clearance: 0 };
  },
}));

const serverId = "server-1";
const cwd = "/repo";

function createQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function wrapperFor(queryClient: QueryClient, panelActive = true) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <RetainedPanelActiveContext.Provider value={panelActive}>
          {children}
        </RetainedPanelActiveContext.Provider>
      </QueryClientProvider>
    );
  };
}

function seedFeatures(features: Record<string, boolean>) {
  useSessionStore.setState((state) => ({
    ...state,
    sessions: {
      [serverId]: { serverInfo: { features } } as unknown as (typeof state.sessions)[string],
    },
  }));
}

function gitStatus(overrides: Record<string, unknown> = {}) {
  return {
    cwd,
    requestId: "status-1",
    isGit: true,
    error: null,
    isDirty: true,
    baseRef: "main",
    currentBranch: "feature",
    ...overrides,
  };
}

function diffFile(path: string): ParsedDiffFile {
  return { path, isNew: false, isDeleted: false, additions: 1, deletions: 0, hunks: [] };
}

function prStatus(overrides: Record<string, unknown> = {}) {
  return {
    forge: "github",
    number: 42,
    url: "https://github.com/acme/repo/pull/42",
    title: "Add widgets",
    state: "open",
    baseRefName: "main",
    headRefName: "feature",
    isMerged: false,
    isDraft: false,
    mergeable: "UNKNOWN",
    checks: [],
    reviewDecision: null,
    repoOwner: "acme",
    repoName: "repo",
    ...overrides,
  };
}

function prStatusPayload(overrides: Record<string, unknown> = {}) {
  return {
    cwd,
    status: prStatus(),
    githubFeaturesEnabled: true,
    authState: "authenticated",
    forge: "github",
    error: null,
    requestId: "pr-1",
    ...overrides,
  };
}

function commit(sha: string, overrides: Record<string, unknown> = {}) {
  return {
    sha,
    shortSha: sha.slice(0, 7),
    subject: `Commit ${sha}`,
    authorName: "Ada",
    authorDate: "2026-11-01T10:00:00.000Z",
    isOnRemote: true,
    isOnBase: false,
    files: [],
    ...overrides,
  };
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  runtime.connected = true;
  runtime.client = null;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useSessionStore.setState((state) => ({ ...state, sessions: {} }));
  useWorkspaceAttachmentsStore.setState({ attachmentsByScope: {} });
  resetWorkingDiffComparisons();
});

describe("useCheckoutStatusQuery", () => {
  it("fetches the checkout's status from the host", async () => {
    const getCheckoutStatus = vi.fn(async () => gitStatus());
    runtime.client = { getCheckoutStatus };
    const { result } = renderHook(() => useCheckoutStatusQuery({ serverId, cwd }), {
      wrapper: wrapperFor(createQueryClient()),
    });

    expect(result.current.status).toBeNull();
    expect(result.current.isLoading).toBe(true);
    await waitFor(() => expect(result.current.status).toMatchObject({ currentBranch: "feature" }));
    expect(getCheckoutStatus).toHaveBeenCalledWith(cwd);
    expect(result.current.isError).toBe(false);
  });

  it("stays idle while disconnected, without a client, or without a checkout", () => {
    const getCheckoutStatus = vi.fn(async () => gitStatus());
    runtime.client = { getCheckoutStatus };
    runtime.connected = false;
    const queryClient = createQueryClient();
    const disconnected = renderHook(() => useCheckoutStatusQuery({ serverId, cwd }), {
      wrapper: wrapperFor(queryClient),
    });
    expect(disconnected.result.current.isLoading).toBe(false);

    runtime.connected = true;
    renderHook(() => useCheckoutStatusQuery({ serverId, cwd: "" }), {
      wrapper: wrapperFor(queryClient),
    });
    runtime.client = null;
    renderHook(() => useCheckoutStatusQuery({ serverId, cwd: "/elsewhere" }), {
      wrapper: wrapperFor(queryClient),
    });

    expect(getCheckoutStatus).not.toHaveBeenCalled();
  });

  it("surfaces a failed fetch", async () => {
    runtime.client = {
      getCheckoutStatus: vi.fn(async () => {
        throw new Error("host timed out");
      }),
    };
    const { result } = renderHook(() => useCheckoutStatusQuery({ serverId, cwd }), {
      wrapper: wrapperFor(createQueryClient()),
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toEqual(new Error("host timed out"));
    expect(result.current.status).toBeNull();
  });

  it("clears a stale comparison choice once the fetched tree turns out clean", async () => {
    selectWorkingDiffComparison({ serverId, cwd, comparison: "uncommitted", isDirty: true });
    runtime.client = { getCheckoutStatus: vi.fn(async () => gitStatus({ isDirty: false })) };
    const { result } = renderHook(() => useCheckoutStatusQuery({ serverId, cwd }), {
      wrapper: wrapperFor(createQueryClient()),
    });

    await waitFor(() => expect(result.current.status).not.toBeNull());
    expect(
      resolveWorkingDiffComparison({ serverId, cwd, isDirty: false, allSupported: true }),
    ).toBe("base");
  });
});

describe("useCheckoutPrStatusQuery", () => {
  it("defaults to GitHub with features on until the host answers", () => {
    const { result } = renderHook(() => useCheckoutPrStatusQuery({ serverId, cwd }), {
      wrapper: wrapperFor(createQueryClient()),
    });

    expect(result.current).toMatchObject({
      status: null,
      githubFeaturesEnabled: true,
      forge: "github",
      resolvedForge: null,
      hasData: false,
      payloadError: null,
    });
  });

  it("returns the pull request, the forge and its auth state", async () => {
    const checkoutPrStatus = vi.fn(async () =>
      prStatusPayload({ forge: "gitlab", authState: "unauthenticated" }),
    );
    runtime.client = { checkoutPrStatus };
    const queryClient = createQueryClient();
    const { result } = renderHook(() => useCheckoutPrStatusQuery({ serverId, cwd }), {
      wrapper: wrapperFor(queryClient),
    });

    await waitFor(() => expect(result.current.hasData).toBe(true));
    expect(checkoutPrStatus).toHaveBeenCalledWith(cwd, undefined, { preferCached: true });
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: checkoutPrStatusQueryKey(serverId, cwd) });
    });
    expect(checkoutPrStatus).toHaveBeenLastCalledWith(cwd);
    expect(result.current.status).toMatchObject({ number: 42 });
    expect(result.current.forge).toBe("gitlab");
    expect(result.current.resolvedForge).toBe("gitlab");
    expect(result.current.authState).toBe("unauthenticated");
  });

  it("derives the auth state for a host that only reports the legacy GitHub flag", async () => {
    runtime.client = {
      checkoutPrStatus: vi.fn(async () =>
        prStatusPayload({ authState: undefined, githubFeaturesEnabled: false, status: null }),
      ),
    };
    const { result } = renderHook(() => useCheckoutPrStatusQuery({ serverId, cwd }), {
      wrapper: wrapperFor(createQueryClient()),
    });

    await waitFor(() => expect(result.current.hasData).toBe(true));
    expect(result.current.authState).toBe("unauthenticated");
    expect(result.current.githubFeaturesEnabled).toBe(false);
  });

  it("does not ask the host while disabled", () => {
    const checkoutPrStatus = vi.fn(async () => prStatusPayload());
    runtime.client = { checkoutPrStatus };
    renderHook(() => useCheckoutPrStatusQuery({ serverId, cwd, enabled: false }), {
      wrapper: wrapperFor(createQueryClient()),
    });

    expect(checkoutPrStatus).not.toHaveBeenCalled();
  });
});

describe("useCheckoutDiffQuery", () => {
  it("reports loading until the host pushes a diff, then returns its files", async () => {
    runtime.client = {};
    const queryClient = createQueryClient();
    const { result } = renderHook(
      () => useCheckoutDiffQuery({ serverId, cwd, mode: "uncommitted" }),
      { wrapper: wrapperFor(queryClient) },
    );
    expect(result.current.isLoading).toBe(true);
    expect(result.current.files).toEqual([]);

    const files = [diffFile("src/a.ts")];
    act(() => {
      queryClient.setQueryData(
        checkoutDiffQueryKey(serverId, cwd, "uncommitted", undefined, false),
        {
          cwd,
          files,
          error: null,
          requestId: "diff-1",
        },
      );
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.files).toEqual(files);
  });

  it("keys the base comparison by its trimmed base ref and whitespace setting", () => {
    const queryClient = createQueryClient();
    const files = [diffFile("src/base.ts")];
    queryClient.setQueryData(checkoutDiffQueryKey(serverId, cwd, "base", "main", true), {
      cwd,
      files,
      error: null,
      requestId: "diff-1",
    });

    const matching = renderHook(
      () =>
        useCheckoutDiffQuery({
          serverId,
          cwd,
          mode: "base",
          baseRef: "  main ",
          ignoreWhitespace: true,
        }),
      { wrapper: wrapperFor(queryClient) },
    );
    expect(matching.result.current.files).toEqual(files);

    // The uncommitted comparison never depends on a base ref.
    const other = renderHook(
      () => useCheckoutDiffQuery({ serverId, cwd, mode: "base", baseRef: " " }),
      { wrapper: wrapperFor(queryClient) },
    );
    expect(other.result.current.isLoading).toBe(true);
  });

  it("keeps a scoped query apart from the shared one", () => {
    const queryClient = createQueryClient();
    queryClient.setQueryData(checkoutDiffQueryKey(serverId, cwd, "uncommitted", undefined, false), {
      cwd,
      files: [diffFile("src/shared.ts")],
      error: null,
      requestId: "diff-1",
    });

    const { result } = renderHook(
      () => useCheckoutDiffQuery({ serverId, cwd, mode: "uncommitted", queryScope: " sidebar " }),
      { wrapper: wrapperFor(queryClient) },
    );

    expect(result.current.isLoading).toBe(true);
  });
});

describe("useCheckoutCommitsQuery", () => {
  it("is unsupported on a host without commit base classification", () => {
    seedFeatures({ commitsList: true });
    runtime.client = { listCheckoutCommits: vi.fn() };
    const { result } = renderHook(() => useCheckoutCommitsQuery({ serverId, cwd }), {
      wrapper: wrapperFor(createQueryClient()),
    });

    expect(result.current).toEqual({ status: "unsupported" });
  });

  it("loads the commits ahead of base", async () => {
    seedFeatures({ commitsList: true, commitBaseClassification: true });
    const listCheckoutCommits = vi.fn(async () => ({
      baseRef: "origin/main",
      commits: [commit("aaaaaaa1"), commit("bbbbbbb2", { isOnBase: true })],
    }));
    runtime.client = { listCheckoutCommits };
    const { result } = renderHook(() => useCheckoutCommitsQuery({ serverId, cwd }), {
      wrapper: wrapperFor(createQueryClient()),
    });

    expect(result.current).toEqual({ status: "loading" });
    await waitFor(() => expect(result.current.status).toBe("loaded"));
    expect(listCheckoutCommits).toHaveBeenCalledWith(cwd);
    expect(result.current).toMatchObject({
      data: {
        baseRef: "origin/main",
        commits: [
          { sha: "aaaaaaa1", isOnBase: false },
          { sha: "bbbbbbb2", isOnBase: true },
        ],
      },
    });
  });

  it("fails when the host omits a commit's base classification", async () => {
    seedFeatures({ commitsList: true, commitBaseClassification: true });
    runtime.client = {
      listCheckoutCommits: vi.fn(async () => ({
        baseRef: "main",
        commits: [commit("aaaaaaa1", { isOnBase: undefined })],
      })),
    };
    const { result } = renderHook(() => useCheckoutCommitsQuery({ serverId, cwd }), {
      wrapper: wrapperFor(createQueryClient()),
    });

    await waitFor(() => expect(result.current.status).toBe("error"));
  });

  it("waits for a connection and stays idle in an inactive panel", () => {
    seedFeatures({ commitsList: true, commitBaseClassification: true });
    const listCheckoutCommits = vi.fn();
    runtime.client = { listCheckoutCommits };
    runtime.connected = false;
    const connecting = renderHook(() => useCheckoutCommitsQuery({ serverId, cwd }), {
      wrapper: wrapperFor(createQueryClient()),
    });
    expect(connecting.result.current).toEqual({ status: "connecting" });

    runtime.connected = true;
    const inactive = renderHook(() => useCheckoutCommitsQuery({ serverId, cwd }), {
      wrapper: wrapperFor(createQueryClient(), false),
    });
    expect(inactive.result.current).toEqual({ status: "idle" });
    expect(listCheckoutCommits).not.toHaveBeenCalled();
  });
});

describe("useCommitDiffFiles", () => {
  const sha = "aaaaaaa1";

  function seedCommitHost(getCommitFileDiff: (cwd: string, sha: string, path: string) => unknown) {
    seedFeatures({ commitsList: true, commitBaseClassification: true });
    runtime.client = {
      listCheckoutCommits: vi.fn(async () => ({
        baseRef: "main",
        commits: [
          commit(sha, {
            files: [
              { path: "src/a.ts", additions: 2, deletions: 1, status: "modified" },
              { path: "logo.png", additions: 0, deletions: 0, status: "added" },
            ],
          }),
        ],
      })),
      getCommitFileDiff: vi.fn(async (...args: [string, string, string]) =>
        getCommitFileDiff(...args),
      ),
    };
  }

  it("resolves each of the commit's files, keeping a binary file as a stub", async () => {
    const parsed = { ...diffFile("src/a.ts"), additions: 2, deletions: 1 };
    seedCommitHost((_cwd, _sha, path) => ({ file: path === "src/a.ts" ? parsed : null }));
    const { result } = renderHook(() => useCommitDiffFiles({ serverId, cwd, sha }), {
      wrapper: wrapperFor(createQueryClient()),
    });

    expect(result.current.isLoading).toBe(true);
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    // The host has no text diff for the image, so its commit metadata stands in.
    expect(result.current.files).toEqual([
      parsed,
      {
        path: "logo.png",
        isNew: true,
        isDeleted: false,
        additions: 0,
        deletions: 0,
        hunks: [],
        status: "binary",
      },
    ]);
    expect(runtime.client?.getCommitFileDiff).toHaveBeenCalledWith(cwd, sha, "src/a.ts");
    expect(runtime.client?.getCommitFileDiff).toHaveBeenCalledWith(cwd, sha, "logo.png");
    expect(result.current.error).toBeNull();
    expect(result.current.capabilityMissing).toBe(false);
  });

  it("reports the first file that failed to load", async () => {
    seedCommitHost((_cwd, _sha, path) => {
      if (path === "logo.png") throw new Error("blob missing");
      return { file: diffFile(path) };
    });
    const { result } = renderHook(() => useCommitDiffFiles({ serverId, cwd, sha }), {
      wrapper: wrapperFor(createQueryClient()),
    });

    await waitFor(() => expect(result.current.error).toEqual(new Error("blob missing")));
    expect(result.current.files.map((file) => file.path)).toEqual(["src/a.ts"]);
  });

  it("has no files for an unknown commit, and says when the host cannot list commits", async () => {
    seedCommitHost(() => ({ file: null }));
    const unknown = renderHook(() => useCommitDiffFiles({ serverId, cwd, sha: "ffffffff" }), {
      wrapper: wrapperFor(createQueryClient()),
    });
    await waitFor(() => expect(unknown.result.current.isLoading).toBe(false));
    expect(unknown.result.current.files).toEqual([]);
    expect(runtime.client?.getCommitFileDiff).not.toHaveBeenCalled();

    seedFeatures({});
    const unsupported = renderHook(() => useCommitDiffFiles({ serverId, cwd, sha }), {
      wrapper: wrapperFor(createQueryClient()),
    });
    expect(unsupported.result.current.capabilityMissing).toBe(true);
  });

  it("fetches nothing while disabled", () => {
    seedCommitHost(() => ({ file: null }));
    const { result } = renderHook(
      () => useCommitDiffFiles({ serverId, cwd, sha, enabled: false }),
      { wrapper: wrapperFor(createQueryClient()) },
    );

    expect(result.current).toMatchObject({ files: [], isLoading: false, error: null });
    expect(runtime.client?.listCheckoutCommits).not.toHaveBeenCalled();
  });
});

describe("useGitLabPipeline", () => {
  const options = {
    serverId,
    cwd,
    pipelineId: 555,
    changeRequestNumber: 12,
    enabled: true,
    live: false,
  };

  it("fetches the pipeline's jobs through the forge check-details RPC", async () => {
    const pipeline = { id: 555, status: "success", stages: [] };
    const checkoutForgeGetCheckDetails = vi.fn(async () => ({
      success: true,
      details: { pipeline },
    }));
    runtime.client = { checkoutForgeGetCheckDetails };
    const { result } = renderHook(() => useGitLabPipeline(options), {
      wrapper: wrapperFor(createQueryClient()),
    });

    expect(result.current.isLoading).toBe(true);
    await waitFor(() => expect(result.current.pipeline).toEqual(pipeline));
    expect(checkoutForgeGetCheckDetails).toHaveBeenCalledWith({
      cwd,
      checkRunId: 555,
      changeRequestNumber: 12,
    });
    expect(result.current.isLoading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("returns no pipeline when the host has no details for it", async () => {
    runtime.client = { checkoutForgeGetCheckDetails: vi.fn(async () => ({ success: true })) };
    const { result } = renderHook(() => useGitLabPipeline({ ...options, live: true }), {
      wrapper: wrapperFor(createQueryClient()),
    });

    await waitFor(() => expect(result.current.isFetching).toBe(false));
    expect(result.current.pipeline).toBeNull();
    expect(result.current.error).toBeNull();
  });

  it("turns an unsuccessful response into an error the section can show", async () => {
    runtime.client = {
      checkoutForgeGetCheckDetails: vi
        .fn()
        .mockResolvedValueOnce({ success: false, error: { message: "403 Forbidden" } })
        .mockResolvedValueOnce({ success: false }),
    };
    const first = renderHook(() => useGitLabPipeline(options), {
      wrapper: wrapperFor(createQueryClient()),
    });
    await waitFor(() => expect(first.result.current.error).toEqual(new Error("403 Forbidden")));

    const second = renderHook(() => useGitLabPipeline(options), {
      wrapper: wrapperFor(createQueryClient()),
    });
    await waitFor(() =>
      expect(second.result.current.error).toEqual(new Error("Could not load pipeline jobs")),
    );
    expect(second.result.current.pipeline).toBeNull();
  });

  it("does not fetch while collapsed, disconnected, or without a pipeline id", () => {
    const checkoutForgeGetCheckDetails = vi.fn();
    runtime.client = { checkoutForgeGetCheckDetails };
    const queryClient = createQueryClient();
    const collapsed = renderHook(() => useGitLabPipeline({ ...options, enabled: false }), {
      wrapper: wrapperFor(queryClient),
    });
    renderHook(() => useGitLabPipeline({ ...options, pipelineId: null }), {
      wrapper: wrapperFor(queryClient),
    });
    runtime.connected = false;
    renderHook(() => useGitLabPipeline({ ...options, changeRequestNumber: 13 }), {
      wrapper: wrapperFor(queryClient),
    });

    expect(checkoutForgeGetCheckDetails).not.toHaveBeenCalled();
    expect(collapsed.result.current).toMatchObject({ pipeline: null, isLoading: false });
  });
});

describe("usePrPaneData", () => {
  function timeline(overrides: Record<string, unknown> = {}) {
    return {
      cwd,
      prNumber: 42,
      items: [
        {
          id: "c1",
          kind: "comment",
          author: "octocat",
          body: "Looks good",
          createdAt: Date.parse("2026-11-01T10:00:00.000Z"),
          url: "https://github.com/acme/repo/pull/42#c1",
        },
      ],
      truncated: false,
      error: null,
      requestId: "timeline-1",
      githubFeaturesEnabled: true,
      ...overrides,
    };
  }

  it("combines the pull request's status with its activity timeline", async () => {
    const pullRequestTimeline = vi.fn(async () => timeline());
    runtime.client = {
      checkoutPrStatus: vi.fn(async () => prStatusPayload()),
      pullRequestTimeline,
    };
    const { result } = renderHook(() => usePrPaneData({ serverId, cwd }), {
      wrapper: wrapperFor(createQueryClient()),
    });

    expect(result.current.isLoading).toBe(true);
    await waitFor(() => expect(result.current.data?.activity).toHaveLength(1));
    expect(pullRequestTimeline).toHaveBeenCalledWith({
      cwd,
      prNumber: 42,
      repoOwner: "acme",
      repoName: "repo",
    });
    expect(result.current.data).toMatchObject({
      number: 42,
      title: "Add widgets",
      forge: "github",
    });
    expect(result.current.data?.activity[0]).toMatchObject({
      author: "octocat",
      body: "Looks good",
    });
    expect(result.current.prNumber).toBe(42);
    expect(result.current.activityLoading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("withholds the pane and never asks for activity while the timeline is switched off", async () => {
    const pullRequestTimeline = vi.fn(async () => timeline());
    runtime.client = {
      checkoutPrStatus: vi.fn(async () => prStatusPayload()),
      pullRequestTimeline,
    };
    const { result } = renderHook(() => usePrPaneData({ serverId, cwd, timelineEnabled: false }), {
      wrapper: wrapperFor(createQueryClient()),
    });

    await waitFor(() => expect(result.current.prNumber).toBe(42));
    expect(result.current.data).toBeNull();
    expect(result.current.activityLoading).toBe(false);
    expect(pullRequestTimeline).not.toHaveBeenCalled();
  });

  it("reports a timeline failure while keeping the status it has", async () => {
    runtime.client = {
      checkoutPrStatus: vi.fn(async () => prStatusPayload()),
      pullRequestTimeline: vi.fn(async () => timeline({ items: [], error: { message: "" } })),
    };
    const { result } = renderHook(() => usePrPaneData({ serverId, cwd }), {
      wrapper: wrapperFor(createQueryClient()),
    });

    await waitFor(() =>
      expect(result.current.error).toEqual(new Error("Unable to load pull request activity")),
    );
    expect(result.current.data).toMatchObject({ number: 42 });
  });

  it("has nothing to show for a checkout without a pull request", async () => {
    const pullRequestTimeline = vi.fn();
    runtime.client = {
      checkoutPrStatus: vi.fn(async () => prStatusPayload({ status: null })),
      pullRequestTimeline,
    };
    const { result } = renderHook(() => usePrPaneData({ serverId, cwd }), {
      wrapper: wrapperFor(createQueryClient()),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.data).toBeNull();
    expect(result.current.prNumber).toBeNull();
    expect(pullRequestTimeline).not.toHaveBeenCalled();
  });
});

describe("useWorkingDiff", () => {
  function mountWorkingDiff(queryClient: QueryClient, workspaceId: string | undefined = "ws-1") {
    return renderHook(
      () =>
        useWorkingDiff({
          serverId,
          workspaceId,
          cwd,
          ignoreWhitespace: false,
          enabled: true,
          presentation: "combined",
        }),
      { wrapper: wrapperFor(queryClient) },
    );
  }

  it("shows every change against the base once the user selects all changes", () => {
    runtime.client = {};
    seedFeatures({ checkoutDiffAll: true });
    const queryClient = createQueryClient();
    queryClient.setQueryData(checkoutStatusQueryKey(serverId, cwd), gitStatus());
    const files = [diffFile("src/a.ts")];
    queryClient.setQueryData(checkoutDiffQueryKey(serverId, cwd, "all", "main", false), {
      cwd,
      files,
      error: null,
      requestId: "diff-1",
    });
    const { result } = mountWorkingDiff(queryClient);
    expect(result.current.diffMode).toBe("uncommitted");

    act(() => result.current.selectAll?.());
    expect(result.current).toMatchObject({ diffMode: "all", files, isDiffLoading: false });
    expect(runtime.reviewSnapshot).toMatchObject({
      diffFiles: files,
      mode: "all",
      baseRef: "main",
    });

    act(() => result.current.selectUncommitted());
    expect(result.current.diffMode).toBe("uncommitted");
  });

  it("shows the uncommitted changes of a dirty checkout and lets the user switch to base", () => {
    runtime.client = {};
    const queryClient = createQueryClient();
    queryClient.setQueryData(checkoutStatusQueryKey(serverId, cwd), gitStatus());
    const files = [diffFile("src/a.ts")];
    queryClient.setQueryData(checkoutDiffQueryKey(serverId, cwd, "uncommitted", undefined, false), {
      cwd,
      files,
      error: null,
      requestId: "diff-1",
    });
    const { result } = mountWorkingDiff(queryClient);

    expect(result.current).toMatchObject({
      isGit: true,
      notGit: false,
      statusErrorMessage: null,
      baseRef: "main",
      currentBranchName: "feature",
      diffMode: "uncommitted",
      files,
      isDiffLoading: false,
      diffTooLarge: false,
    });
    // COMPAT(checkoutDiffAll): added in v0.3.17, remove after 2027-03-14 with the gate.
    expect(result.current.selectAll).toBeUndefined();
    expect(runtime.reviewSnapshot).toMatchObject({ diffFiles: files, mode: "uncommitted", cwd });
    expect(runtime.reviewController).toMatchObject({ presentation: "combined" });

    act(() => result.current.selectBase());
    expect(result.current.diffMode).toBe("base");
    // Nothing has been pushed for the base comparison yet.
    expect(result.current.isDiffLoading).toBe(true);
    expect(runtime.reviewFeedback).toMatchObject({
      reviewDraftKey: expect.stringContaining('"mode":"base"'),
    });

    act(() => result.current.selectUncommitted());
    expect(result.current.diffMode).toBe("uncommitted");
  });

  it("compares a clean checkout against its base and hides a detached HEAD's name", () => {
    runtime.client = {};
    const queryClient = createQueryClient();
    queryClient.setQueryData(
      checkoutStatusQueryKey(serverId, cwd),
      gitStatus({ isDirty: false, currentBranch: "HEAD", baseRef: null }),
    );
    const { result } = mountWorkingDiff(queryClient, undefined);

    expect(result.current.diffMode).toBe("base");
    expect(result.current.currentBranchName).toBeNull();
    expect(result.current.baseRef).toBeUndefined();
  });

  it("recognises a directory that is not a repository", () => {
    runtime.client = {};
    const queryClient = createQueryClient();
    queryClient.setQueryData(checkoutStatusQueryKey(serverId, cwd), {
      cwd,
      requestId: "status-1",
      isGit: false,
      error: null,
    });
    const { result } = mountWorkingDiff(queryClient);

    expect(result.current).toMatchObject({ isGit: false, notGit: true, files: [] });
  });

  it("reports the status payload's error, or the fetch error when there is no payload", async () => {
    runtime.client = {};
    const queryClient = createQueryClient();
    queryClient.setQueryData(checkoutStatusQueryKey(serverId, cwd), {
      cwd,
      requestId: "status-1",
      isGit: false,
      error: { message: "permission denied" },
    });
    const withPayload = mountWorkingDiff(queryClient);
    expect(withPayload.result.current.statusErrorMessage).toBe("permission denied");
    expect(withPayload.result.current.notGit).toBe(false);

    runtime.client = {
      getCheckoutStatus: vi.fn(async () => {
        throw new Error("host timed out");
      }),
    };
    const failed = mountWorkingDiff(createQueryClient());
    await waitFor(() => expect(failed.result.current.statusErrorMessage).toBe("host timed out"));
  });
});

describe("usePublishWorkingDiffAttachment", () => {
  const scopeKey = "workspace-attachments:server=server-1:workspace=ws-1";
  const attachment = { kind: "review", id: "snapshot" } as unknown as Parameters<
    typeof usePublishWorkingDiffAttachment
  >[0]["attachment"];

  function attachments() {
    return useWorkspaceAttachmentsStore.getState().attachmentsByScope[scopeKey];
  }

  it("publishes the review attachment for the workspace and withdraws it on unmount", () => {
    const { unmount } = renderHook(() =>
      usePublishWorkingDiffAttachment({
        serverId,
        workspaceId: "ws-1",
        cwd,
        attachment,
        enabled: true,
      }),
    );
    expect(attachments()).toEqual([attachment]);

    unmount();
    expect(attachments() ?? []).toEqual([]);
  });

  it("publishes an empty list when there is nothing to review", () => {
    renderHook(() =>
      usePublishWorkingDiffAttachment({
        serverId,
        workspaceId: "ws-1",
        cwd,
        attachment: null as unknown as typeof attachment,
        enabled: true,
      }),
    );

    expect(attachments() ?? []).toEqual([]);
  });

  it("leaves another publisher's attachments alone on unmount, and nothing when disabled", () => {
    const { unmount } = renderHook(() =>
      usePublishWorkingDiffAttachment({
        serverId,
        workspaceId: "ws-1",
        cwd,
        attachment,
        enabled: true,
      }),
    );
    const replacement = [{ kind: "review", id: "newer" }] as unknown as NonNullable<
      ReturnType<typeof attachments>
    >;
    act(() =>
      useWorkspaceAttachmentsStore
        .getState()
        .setWorkspaceAttachments({ scopeKey, attachments: replacement }),
    );
    unmount();
    expect(attachments()).toBe(replacement);

    useWorkspaceAttachmentsStore.setState({ attachmentsByScope: {} });
    renderHook(() =>
      usePublishWorkingDiffAttachment({
        serverId,
        workspaceId: "ws-1",
        cwd,
        attachment,
        enabled: false,
      }),
    );
    expect(attachments()).toBeUndefined();
  });
});
