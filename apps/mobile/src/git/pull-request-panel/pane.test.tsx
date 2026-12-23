// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n/i18next";
import { useWorkspaceAttachmentsStore } from "@/attachments/workspace-attachments-store";
import type { ToastApi } from "@/components/toast-host";
import { ToastApiProvider } from "@/contexts/toast-context";
import { useCheckoutGitActionsStore } from "@/git/actions-store";
import { APP_SETTINGS_QUERY_KEY, DEFAULT_CLIENT_SETTINGS } from "@/hooks/use-settings/storage";
import { useSessionStore, type Agent } from "@/stores/session-store";
import * as composerActions from "@/composer/actions";
import { useDraftStore } from "@/stores/draft-store";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import type { PrPaneActivity, PrPaneCheck, PrPaneData } from "./data";
import { PullRequestPane } from "./pane";

const harness = vi.hoisted(() => ({
  compact: false,
  confirm: vi.fn(async () => false),
  isDirty: false,
  mergeState: "CLEAN",
  client: null as Record<string, unknown> | null,
  openExternalUrl: vi.fn(async (_url: string) => undefined),
  writeMarkdownToRichClipboard: vi.fn(async (_markdown: string, _environment: unknown) => true),
  pipeline: {
    pipeline: null,
    isLoading: false,
    isFetching: false,
    isPlaceholderData: false,
    error: null,
  },
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => undefined),
    removeItem: vi.fn(async () => undefined),
  },
}));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useIsCompactFormFactor: () => harness.compact,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => harness.client,
  useHostRuntimeIsConnected: () => true,
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: harness.confirm }));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  useActiveWorkspaceSelection: () => null,
}));
vi.mock("@/git/use-status-query", () => ({
  useCheckoutStatusQuery: () => ({
    status: {
      isGit: true,
      isDirty: harness.isDirty,
      currentBranch: "feature",
      baseRef: "main",
      hasRemote: true,
      aheadBehind: { ahead: 1, behind: 0 },
      upstreamRef: "origin/feature",
      aheadOfOrigin: 0,
      behindOfOrigin: 0,
    },
  }),
}));
vi.mock("@/git/use-pr-status-query", () => ({
  useCheckoutPrStatusQuery: () => ({
    status: {
      number: 7,
      url: prUrl,
      state: "open",
      mergeable: "MERGEABLE",
      forgeSpecific: {
        forge: "github",
        mergeStateStatus: harness.mergeState,
        repository: { rebaseMergeAllowed: true },
      },
    },
    forge: "github",
    hasData: true,
    githubFeaturesEnabled: true,
  }),
}));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: harness.openExternalUrl }));
vi.mock("@/utils/rich-clipboard", () => ({
  writeMarkdownToRichClipboard: harness.writeMarkdownToRichClipboard,
}));
vi.mock("@/git/pull-request-panel/use-pipeline", () => ({
  useGitLabPipeline: () => harness.pipeline,
}));
vi.mock("@/components/ui/skeleton-pulse", () => ({
  SkeletonPulse: () => null,
  useSkeletonPulse: () => null,
}));
vi.mock("@/components/markdown/renderer", () => ({
  MarkdownRenderer: ({
    text,
    onLinkPress,
  }: {
    text: string;
    onLinkPress: (url: string) => boolean;
  }) => (
    <div data-testid="markdown">
      {text}
      <button
        data-testid="markdown-link"
        onClick={(event) => {
          event.currentTarget.dataset.handled = String(onLinkPress("https://example.com/docs"));
        }}
      />
    </div>
  ),
}));
vi.mock("@/components/ui/dropdown-menu", async () => {
  const { createContext, useContext } = await import("react");
  const MenuContext = createContext<((open: boolean) => void) | undefined>(undefined);
  return {
    DropdownMenu: ({
      children,
      onOpenChange,
    }: {
      children: ReactNode;
      onOpenChange?: (open: boolean) => void;
    }) => <MenuContext.Provider value={onOpenChange}>{children}</MenuContext.Provider>,
    DropdownMenuSeparator: () => <hr />,
    DropdownMenuContent: ({ children }: { children: ReactNode }) => (
      <div data-testid="menu">{children}</div>
    ),
    DropdownMenuTrigger: ({
      children,
      accessibilityLabel,
    }: {
      children: ReactNode | ((state: { hovered: boolean; pressed: boolean }) => ReactNode);
      accessibilityLabel?: string;
    }) => {
      const onOpenChange = useContext(MenuContext);
      return (
        <button
          aria-label={accessibilityLabel}
          onClick={(event) => {
            event.stopPropagation();
            onOpenChange?.(true);
          }}
        >
          {typeof children === "function" ? children({ hovered: false, pressed: false }) : children}
        </button>
      );
    },
    DropdownMenuItem: ({ children, onSelect }: { children: ReactNode; onSelect: () => void }) => (
      <button
        role="menuitem"
        onClick={(event) => {
          event.stopPropagation();
          onSelect();
        }}
      >
        {children}
      </button>
    ),
  };
});

const serverId = "server-1";
const cwd = "/repo";
const scopeKey = "workspace-attachments:test";
const prUrl = "https://github.com/acme/repo/pull/7";

function comment(id: string, overrides: Partial<PrPaneActivity> = {}): PrPaneActivity {
  return {
    provider: "github",
    id,
    kind: "comment",
    author: "octocat",
    avatarColor: "#336699",
    body: `Body of ${id}`,
    age: "2h",
    url: `${prUrl}#${id}`,
    ...overrides,
  };
}

function review(id: string, overrides: Partial<PrPaneActivity> = {}): PrPaneActivity {
  return comment(id, { kind: "review", reviewState: "commented", author: "hubot", ...overrides });
}

function check(name: string, overrides: Partial<PrPaneCheck> = {}): PrPaneCheck {
  return {
    provider: "github",
    name,
    status: "success",
    url: `https://ci.example.com/${name}`,
    ...overrides,
  };
}

function paneData(overrides: Partial<PrPaneData> = {}): PrPaneData {
  return {
    provider: { id: "github", label: "GitHub" },
    forge: "github",
    number: 7,
    repoOwner: "acme",
    repoName: "repo",
    title: "Add widgets",
    state: "open",
    url: prUrl,
    reviewDecision: "pending",
    awaitingReviewers: [],
    checks: [],
    activity: [],
    ...overrides,
  };
}

function seedSession(features: Record<string, boolean> = {}) {
  useSessionStore.setState((state) => ({
    ...state,
    sessions: {
      [serverId]: { serverInfo: { features } } as unknown as (typeof state.sessions)[string],
    },
  }));
}

function toastApi(): ToastApi {
  return { show: vi.fn(), copied: vi.fn(), error: vi.fn() };
}

function renderPane(
  data: PrPaneData,
  options: { attach?: boolean; activityLoading?: boolean; api?: ToastApi } = {},
) {
  const api = options.api ?? toastApi();
  const view = render(
    <ToastApiProvider api={api}>
      <PullRequestPane
        serverId={serverId}
        cwd={cwd}
        data={data}
        activityLoading={options.activityLoading ?? false}
        workspaceAttachmentScopeKey={options.attach === false ? undefined : scopeKey}
      />
    </ToastApiProvider>,
  );
  return { ...view, api };
}

function attachments() {
  return useWorkspaceAttachmentsStore.getState().attachmentsByScope[scopeKey] ?? [];
}

function rows() {
  return screen.getAllByTestId("pr-pane-activity-row");
}

/** The slot around a row's kebab menu, which fades out until the row is hovered. */
function kebabSlot(trigger: HTMLElement): HTMLElement {
  const slot = trigger.parentElement;
  if (!slot) throw new Error("kebab trigger has no slot");
  return slot;
}

const initialGitActionsState = useCheckoutGitActionsStore.getState();

beforeEach(() => {
  vi.stubGlobal("React", React);
  harness.compact = false;
  harness.confirm.mockResolvedValue(false);
  harness.isDirty = false;
  harness.mergeState = "CLEAN";
  harness.client = null;
  harness.pipeline = {
    pipeline: null,
    isLoading: false,
    isFetching: false,
    isPlaceholderData: false,
    error: null,
  };
  seedSession();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  useSessionStore.setState((state) => ({ ...state, sessions: {} }));
  useWorkspaceAttachmentsStore.setState({ attachmentsByScope: {} });
  useCheckoutGitActionsStore.setState(initialGitActionsState, true);
});

describe("PullRequestPane header", () => {
  it("shows the title, number, state and repository, and opens the pull request", () => {
    renderPane(paneData());

    expect(screen.getByTestId("pr-pane-title").textContent).toBe("Add widgets #7");
    expect(screen.getByTestId("pr-pane-state").textContent).toBe("Open");
    expect(screen.getByText("acme/repo")).toBeTruthy();

    fireEvent.click(screen.getByTestId("pr-pane-title"));
    fireEvent.click(screen.getByTestId("pr-pane-view-pr"));
    expect(harness.openExternalUrl.mock.calls).toEqual([[prUrl], [prUrl]]);
  });

  it.each([
    ["draft", "Draft", "rgb(102, 102, 102)"],
    ["merged", "Merged", "rgb(124, 58, 237)"],
    ["closed", "Closed", "rgb(185, 28, 28)"],
    ["open", "Open", "rgb(21, 128, 61)"],
  ] as const)("labels a %s pull request in its state colour", (state, label, color) => {
    renderPane(paneData({ state }));

    const stateLabel = screen.getByTestId("pr-pane-state");
    expect(stateLabel.textContent).toBe(label);
    expect(stateLabel.style.color).toBe(color);
  });

  it("prefers the forge's project path and uses its number prefix", () => {
    renderPane(
      paneData({
        forge: "gitlab",
        provider: { id: "gitlab", label: "GitLab" },
        projectPath: "group/sub/project",
      }),
    );

    expect(screen.getByTestId("pr-pane-title").textContent).toBe("Add widgets !7");
    expect(screen.getByText("group/sub/project")).toBeTruthy();
    expect(screen.queryByText("acme/repo")).toBeNull();
  });

  it("omits the repository when the status carries no identity", () => {
    renderPane(paneData({ repoOwner: undefined, repoName: undefined }));

    expect(screen.queryByText("acme/repo")).toBeNull();
  });

  it("marks a pull request waiting in the merge queue", () => {
    renderPane(paneData({ forgeSpecific: { forge: "github", isInMergeQueue: true } }));

    // The badge's label is left unasserted: it reads an i18n key no locale defines.
    expect(screen.getByTestId("pr-pane-merge-queue")).toBeTruthy();
  });

  it("shows no merge queue badge outside the queue", () => {
    renderPane(paneData({ forgeSpecific: { forge: "github", isInMergeQueue: false } }));

    expect(screen.queryByTestId("pr-pane-merge-queue")).toBeNull();
    expect(screen.getByTestId("pr-pane-checks")).toBeTruthy();
  });
});

describe("PullRequestPane actions", () => {
  it("offers review and close on drafts and publishes the displayed PR", async () => {
    seedSession({ checkoutPrUpdate: true });
    const updatePr = vi.fn(async () => undefined);
    useCheckoutGitActionsStore.setState({ updatePr });
    const { api } = renderPane(paneData({ state: "draft" }));
    expect(screen.queryByTestId("pr-pane-merge")).toBeNull();
    expect(screen.getByTestId("pr-pane-close").textContent).toBe("Close PR");
    fireEvent.click(screen.getByTestId("pr-pane-ready"));
    expect(updatePr).toHaveBeenCalledWith({ serverId, cwd, expectedUrl: prUrl, action: "ready" });
    await waitFor(() =>
      expect(api.show).toHaveBeenCalledWith("PR #7 is ready for review", { variant: "success" }),
    );
    expect(harness.openExternalUrl).not.toHaveBeenCalled();
  });

  it.each([false, true])("confirms the allowed PR merge method (dirty %s)", async (isDirty) => {
    seedSession({ checkoutPrUpdate: true });
    harness.isDirty = isDirty;
    const mergePr = vi.fn(async () => undefined);
    useCheckoutGitActionsStore.setState({ mergePr });
    renderPane(paneData());
    expect(screen.queryByTestId("pr-pane-ready")).toBeNull();
    const button = screen.getByTestId("pr-pane-merge");
    expect(button.textContent).toBe("Merge PR (rebase)");
    await act(async () => fireEvent.click(button));
    expect(harness.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Merge PR #7?",
        message: "Add widgets",
        confirmLabel: "Merge PR (rebase)",
      }),
    );
    expect(mergePr).not.toHaveBeenCalled();
    harness.confirm.mockResolvedValue(true);
    await act(async () => fireEvent.click(button));
    expect(mergePr).toHaveBeenCalledWith({ serverId, cwd, expectedUrl: prUrl, method: "rebase" });
  });

  it("never offers the merge action of a different PR while switching branches", () => {
    seedSession({ checkoutPrUpdate: true });
    renderPane(paneData({ number: 8, url: "https://github.com/acme/repo/pull/8" }));
    expect(screen.queryByTestId("pr-pane-merge")).toBeNull();
  });

  it("explains a blocked merge and still permits closing", () => {
    seedSession({ checkoutPrUpdate: true });
    harness.mergeState = "BLOCKED";
    renderPane(paneData());
    expect(screen.getByText("PR isn't ready to merge")).toBeTruthy();
    expect(screen.getByTestId("pr-pane-merge").getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByTestId("pr-pane-close").getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(screen.getByTestId("pr-pane-merge"));
    expect(harness.confirm).not.toHaveBeenCalled();
  });

  it("confirms closing an MR and reports a refusal", async () => {
    seedSession({ checkoutPrUpdate: true });
    const updatePr = vi.fn(async () => {
      throw new Error("Permission denied");
    });
    useCheckoutGitActionsStore.setState({ updatePr });
    const url = "https://gitlab.com/acme/repo/-/merge_requests/7";
    const { api } = renderPane(paneData({ state: "draft", forge: "gitlab", url }));
    const close = screen.getByTestId("pr-pane-close");
    await act(async () => fireEvent.click(close));
    expect(harness.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Close MR !7 without merging?",
        confirmLabel: "Close MR",
        destructive: true,
      }),
    );
    expect(updatePr).not.toHaveBeenCalled();
    harness.confirm.mockResolvedValue(true);
    await act(async () => fireEvent.click(close));
    expect(updatePr).toHaveBeenCalledWith({ serverId, cwd, expectedUrl: url, action: "close" });
    expect(api.error).toHaveBeenCalledWith("Permission denied");
    expect(api.show).not.toHaveBeenCalled();
  });

  it("locks both buttons while an update is pending", () => {
    seedSession({ checkoutPrUpdate: true });
    useCheckoutGitActionsStore.setState({
      getStatus: ({ actionId }) => (actionId === "ready-pr" ? "pending" : "idle"),
    });
    renderPane(paneData({ state: "draft" }));
    for (const id of ["pr-pane-ready", "pr-pane-close"]) {
      expect(screen.getByTestId(id).getAttribute("aria-disabled")).toBe("true");
    }
  });

  it.each(["closed", "merged", "open", "draft"] as const)(
    "hides unsafe actions for %s PRs on unsupported hosts or terminal states",
    (state) => {
      seedSession({ checkoutPrUpdate: state === "closed" || state === "merged" });
      renderPane(paneData({ state }));
      for (const id of ["pr-pane-ready", "pr-pane-merge", "pr-pane-close"]) {
        expect(screen.queryByTestId(id)).toBeNull();
      }
    },
  );
});

describe("PullRequestPane refresh", () => {
  it("is hidden on a host without checkout refresh", () => {
    renderPane(paneData());

    expect(screen.queryByTestId("pr-pane-refresh")).toBeNull();
  });

  it("refreshes git and forge state and reports a failure", async () => {
    seedSession({ checkoutRefresh: true });
    const refresh = vi.fn(async () => {
      throw new Error("offline");
    });
    useCheckoutGitActionsStore.setState({ refresh });
    const { api } = renderPane(paneData());

    const button = screen.getByTestId("pr-pane-refresh");
    expect(button.getAttribute("aria-label")).toBe("Refresh git and GitHub state");
    fireEvent.click(button);

    expect(refresh).toHaveBeenCalledWith({ serverId, cwd });
    await waitFor(() => expect(api.error).toHaveBeenCalledWith("offline"));
  });

  it("reports a generic failure when the refresh rejects without an error", async () => {
    seedSession({ checkoutRefresh: true });
    useCheckoutGitActionsStore.setState({ refresh: vi.fn(() => Promise.reject("nope")) });
    const { api } = renderPane(paneData());

    fireEvent.click(screen.getByTestId("pr-pane-refresh"));

    await waitFor(() => expect(api.error).toHaveBeenCalledWith("Failed to refresh git state."));
  });

  it("is disabled while a refresh is running", () => {
    seedSession({ checkoutRefresh: true });
    const refresh = vi.fn(async () => undefined);
    useCheckoutGitActionsStore.setState({ refresh, getStatus: () => "pending" });
    renderPane(paneData());

    const button = screen.getByTestId("pr-pane-refresh");
    expect(button.getAttribute("aria-label")).toBe("Refreshing");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button);
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("PullRequestPane activity", () => {
  it("counts approvals, change requests and comments in the section header", () => {
    renderPane(
      paneData({
        activity: [
          review("r1", { reviewState: "approved", body: "" }),
          review("r2", { reviewState: "changes_requested" }),
          review("r3", { reviewState: "changes_requested" }),
          review("r4"),
          comment("c1"),
          comment("c2"),
        ],
      }),
    );

    const header = screen.getByText("Activity").parentElement;
    expect(header?.textContent).toBe("Activity123");
  });

  it("says so when there is no activity", () => {
    renderPane(paneData());

    expect(screen.getByText("No activity yet")).toBeTruthy();
    expect(screen.queryByText("Add all to chat")).toBeNull();
  });

  it("shows a skeleton instead of entries while activity loads", () => {
    renderPane(paneData({ activity: [comment("c1")] }), { activityLoading: true });

    expect(screen.getByTestId("pr-pane-activity-skeleton")).toBeTruthy();
    expect(screen.queryByTestId("pr-pane-activity-row")).toBeNull();
    expect(screen.queryByText("No activity yet")).toBeNull();
    fireEvent.click(screen.getByText("Add all to chat"));
    expect(attachments()).toEqual([]);
  });

  it("collapses the section from its header", () => {
    renderPane(paneData({ activity: [comment("c1")] }));

    fireEvent.click(screen.getByText("Activity"));
    expect(screen.queryByTestId("pr-pane-activity-row")).toBeNull();

    fireEvent.click(screen.getByText("Activity"));
    expect(rows()).toHaveLength(1);
  });

  it("renders a comment with its author, verb, age and body", () => {
    renderPane(paneData({ activity: [comment("c1", { age: "5m" })] }));

    const row = within(rows()[0]);
    expect(row.getByText("octocat")).toBeTruthy();
    expect(row.getByText("commented")).toBeTruthy();
    expect(row.getByText("5m")).toBeTruthy();
    expect(row.getByTestId("markdown").textContent).toBe("Body of c1");
    // No avatar image, so the author's initial stands in.
    expect(row.getByText("O")).toBeTruthy();
    expect(rows()[0].querySelector("img")).toBeNull();
  });

  it("shows the author's avatar image when the forge provides one", () => {
    renderPane(
      paneData({ activity: [comment("c1", { avatarUrl: "https://avatars.example.com/1.png" })] }),
    );

    expect(within(rows()[0]).queryByText("O")).toBeNull();
    expect(rows()[0].innerHTML).toContain("https://avatars.example.com/1.png");
  });

  it("colours an approval and a change request by their verdict", () => {
    renderPane(
      paneData({
        activity: [
          review("r1", { reviewState: "approved" }),
          review("r2", { reviewState: "changes_requested" }),
          review("r3"),
        ],
      }),
    );

    expect(screen.getByText("approved").style.color).toBe("rgb(21, 128, 61)");
    expect(screen.getByText("requested changes").style.color).toBe("rgb(185, 28, 28)");
    expect(screen.getByText("reviewed").style.color).toBe("rgb(102, 102, 102)");
  });

  it("collapses and expands a comment from its header", () => {
    renderPane(paneData({ activity: [comment("c1")] }));

    // Expanded: the menu item and the footer button both offer "Add to chat".
    expect(screen.getAllByText("Add to chat")).toHaveLength(2);

    fireEvent.click(screen.getByText("octocat"));
    expect(screen.queryByTestId("markdown")).toBeNull();
    expect(screen.getAllByText("Add to chat")).toHaveLength(1);

    fireEvent.click(screen.getByText("octocat"));
    expect(screen.getByTestId("markdown")).toBeTruthy();
  });

  it("opens a bodyless event on the forge instead of expanding it", () => {
    const approval = review("r1", { reviewState: "approved", body: "  " });
    renderPane(paneData({ activity: [approval] }));

    expect(screen.queryByTestId("markdown")).toBeNull();
    fireEvent.click(screen.getByText("hubot"));

    expect(harness.openExternalUrl).toHaveBeenCalledWith(approval.url);
  });

  it("opens markdown links externally rather than in the pane", () => {
    renderPane(paneData({ activity: [comment("c1")] }));

    const link = screen.getByTestId("markdown-link");
    fireEvent.click(link);

    expect(harness.openExternalUrl).toHaveBeenCalledWith("https://example.com/docs");
    expect(link.dataset.handled).toBe("false");
  });
});

describe("PullRequestPane add to chat", () => {
  it("attaches a comment from its footer button", () => {
    renderPane(paneData({ activity: [comment("c1")] }));

    fireEvent.click(within(rows()[0]).getAllByText("Add to chat").at(-1)!);

    expect(attachments()).toEqual([
      expect.objectContaining({
        kind: "forge.change_request_comment",
        id: "7:c1",
        title: "octocat",
        url: `${prUrl}#c1`,
      }),
    ]);
  });

  it("attaches a review as a review", () => {
    renderPane(paneData({ activity: [review("r1", { reviewState: "changes_requested" })] }));

    fireEvent.click(within(rows()[0]).getAllByText("Add to chat").at(-1)!);

    expect(attachments()).toEqual([
      expect.objectContaining({ kind: "forge.change_request_review", id: "7:r1" }),
    ]);
  });

  it("offers no attach affordance outside a workspace", () => {
    renderPane(
      paneData({
        activity: [comment("c1")],
        checks: [check("build", { status: "failure" })],
      }),
      { attach: false },
    );

    expect(screen.queryByText("Add to chat")).toBeNull();
    expect(screen.queryByText("Add all to chat")).toBeNull();
  });

  it("adds every visible comment, review and unresolved thread at once", () => {
    renderPane(
      paneData({
        activity: [
          comment("c1"),
          review("r1", { body: "Please fix" }),
          comment("t1", {
            reviewId: "r1",
            location: { path: "src/a.ts", line: 4, threadId: "t-a" },
          }),
          comment("t2", {
            reviewId: "r1",
            location: { path: "src/b.ts", line: 9, threadId: "t-b", isResolved: true },
          }),
          comment("t3", { location: { path: "src/c.ts", line: 1, threadId: "t-c" } }),
          comment("t4", {
            location: { path: "src/d.ts", line: 2, threadId: "t-d", isResolved: true },
          }),
          review("r2", { reviewState: "approved", body: "" }),
        ],
      }),
    );

    fireEvent.click(screen.getByText("Add all to chat"));

    expect(attachments().map((attachment) => "id" in attachment && attachment.id)).toEqual([
      "7:c1",
      "7:r1",
      "7:thread:t-a",
      "7:thread:t-c",
    ]);
  });
});

describe("PullRequestPane activity menu", () => {
  it("copies a comment, opens it on the forge, and attaches it", () => {
    const activity = comment("c1");
    renderPane(paneData({ activity: [activity] }));
    const menu = within(within(rows()[0]).getByTestId("menu"));

    fireEvent.click(menu.getByText("Copy"));
    expect(harness.writeMarkdownToRichClipboard).toHaveBeenCalledWith(
      "Body of c1",
      expect.objectContaining({ writePlainText: expect.any(Function) }),
    );

    fireEvent.click(menu.getByText("Open on GitHub"));
    expect(harness.openExternalUrl).toHaveBeenCalledWith(activity.url);

    fireEvent.click(menu.getByText("Add to chat"));
    expect(attachments()).toHaveLength(1);
  });

  it("offers only the forge link for an event with no body", () => {
    renderPane(paneData({ activity: [review("r1", { reviewState: "approved", body: "" })] }));
    const menu = within(within(rows()[0]).getByTestId("menu"));

    expect(menu.queryByText("Copy")).toBeNull();
    expect(menu.queryByText("Add to chat")).toBeNull();
    expect(menu.getByText("Open on GitHub")).toBeTruthy();
  });

  it("reveals the menu on hover and keeps it while the menu is open", () => {
    renderPane(paneData({ activity: [comment("c1")] }));
    const trigger = screen.getByLabelText("Comment actions");

    expect(kebabSlot(trigger).style.opacity).toBe("0");
    fireEvent.pointerEnter(rows()[0]);
    expect(kebabSlot(trigger).style.opacity).toBe("");
    fireEvent.pointerLeave(rows()[0]);
    expect(kebabSlot(trigger).style.opacity).toBe("0");

    fireEvent.click(trigger);
    expect(kebabSlot(trigger).style.opacity).toBe("");
  });

  it("always shows the menu on a compact form factor, where nothing hovers", () => {
    harness.compact = true;
    renderPane(paneData({ activity: [comment("c1")] }));

    expect(kebabSlot(screen.getByLabelText("Comment actions")).style.opacity).toBe("");
  });
});

describe("PullRequestPane threads", () => {
  const root = comment("t1", {
    author: "alice",
    location: { path: "src/a.ts", startLine: 10, line: 12, threadId: "t-a" },
  });
  const reply = comment("t2", {
    author: "bob",
    location: { path: "src/a.ts", startLine: 10, line: 12, threadId: "t-a" },
  });

  it("groups a thread under its file location with the root and its replies", () => {
    renderPane(paneData({ activity: [root, reply] }));

    expect(rows()).toHaveLength(1);
    const row = within(rows()[0]);
    expect(row.getByText("src/a.ts:10-12")).toBeTruthy();
    expect(row.getAllByTestId("markdown").map((node) => node.textContent)).toEqual([
      "Body of t1",
      "Body of t2",
    ]);
    expect(row.queryByText("Resolved")).toBeNull();
    expect(row.queryByText("Outdated")).toBeNull();
  });

  it("attaches the whole thread and opens it at its root comment", () => {
    renderPane(paneData({ activity: [root, reply] }));
    const row = within(rows()[0]);

    fireEvent.click(row.getAllByText("Add to chat").at(-1)!);
    expect(attachments()).toEqual([
      expect.objectContaining({
        id: "7:thread:t-a",
        title: "src/a.ts:10-12",
        url: root.url,
        text: expect.stringContaining("bob (2h):\nBody of t2"),
      }),
    ]);

    const threadMenu = screen.getByLabelText("Thread actions").parentElement as HTMLElement;
    fireEvent.click(within(threadMenu).getByText("Open on GitHub"));
    expect(harness.openExternalUrl).toHaveBeenCalledWith(root.url);
  });

  it("keeps a resolved or outdated thread collapsed until its header is pressed", () => {
    renderPane(
      paneData({
        activity: [
          comment("t1", {
            location: {
              path: "src/a.ts",
              line: 3,
              threadId: "t-a",
              isResolved: true,
              isOutdated: true,
            },
          }),
          comment("t2", { location: { path: "src/a.ts", line: 3, threadId: "t-a" } }),
        ],
      }),
    );
    const row = within(rows()[0]);

    expect(row.getByText("Resolved")).toBeTruthy();
    expect(row.getByText("Outdated")).toBeTruthy();
    expect(row.queryByTestId("markdown")).toBeNull();
    // The collapsed header counts the comments it hides.
    expect(row.getByText("2")).toBeTruthy();

    fireEvent.click(row.getByText("src/a.ts:3"));
    expect(row.getAllByTestId("markdown")).toHaveLength(2);
    expect(row.queryByText("2")).toBeNull();

    fireEvent.click(row.getByText("src/a.ts:3"));
    expect(row.queryByTestId("markdown")).toBeNull();
  });

  it("titles a thread without a file position as a discussion", () => {
    renderPane(
      paneData({
        activity: [
          comment("d1", { threadId: "disc-1", body: "" }),
          comment("d2", { threadId: "disc-1" }),
        ],
      }),
    );
    const row = within(rows()[0]);

    expect(row.getByText("Discussion thread")).toBeTruthy();
    // A root with no body renders no markdown block; its reply still does.
    expect(row.getAllByTestId("markdown").map((node) => node.textContent)).toEqual(["Body of d2"]);
  });
});

describe("PullRequestPane reviews", () => {
  const activity = [
    review("r1", { body: "Two things" }),
    comment("t1", { reviewId: "r1", location: { path: "src/a.ts", line: 4, threadId: "t-a" } }),
    comment("t2", { reviewId: "r1", location: { path: "src/b.ts", line: 9, threadId: "t-b" } }),
  ];

  it("nests a review's threads under the review", () => {
    renderPane(paneData({ activity }));

    expect(rows()).toHaveLength(1);
    const row = within(rows()[0]);
    expect(row.getByText("hubot")).toBeTruthy();
    expect(row.getByText("src/a.ts:4")).toBeTruthy();
    expect(row.getByText("src/b.ts:9")).toBeTruthy();
    expect(row.getAllByTestId("markdown").map((node) => node.textContent)).toEqual([
      "Two things",
      "Body of t1",
      "Body of t2",
    ]);
  });

  it("collapses to a header that counts its threads and still offers add to chat", () => {
    renderPane(paneData({ activity }));
    const row = within(rows()[0]);

    fireEvent.click(row.getByText("hubot"));

    expect(row.queryByTestId("markdown")).toBeNull();
    expect(row.queryByText("src/a.ts:4")).toBeNull();
    expect(row.getByText("2")).toBeTruthy();
    fireEvent.click(row.getAllByText("Add to chat")[0]);
    expect(attachments()).toEqual([
      expect.objectContaining({ kind: "forge.change_request_review", id: "7:r1" }),
    ]);

    fireEvent.click(row.getByText("hubot"));
    expect(row.getAllByTestId("markdown")).toHaveLength(3);
  });

  it("collapses one nested thread without collapsing the review", () => {
    renderPane(paneData({ activity }));
    const row = within(rows()[0]);

    fireEvent.click(row.getByText("src/a.ts:4"));

    expect(row.getAllByTestId("markdown").map((node) => node.textContent)).toEqual([
      "Two things",
      "Body of t2",
    ]);
  });

  it("shows a bodyless review with threads without a body block or an attach button", () => {
    renderPane(
      paneData({
        activity: [
          review("r1", { body: "" }),
          comment("t1", {
            reviewId: "r1",
            location: { path: "src/a.ts", line: 4, threadId: "t-a" },
          }),
        ],
      }),
    );
    const row = within(rows()[0]);

    expect(row.getAllByTestId("markdown").map((node) => node.textContent)).toEqual(["Body of t1"]);
    // Only the nested thread offers "Add to chat"; the empty review has nothing to attach.
    fireEvent.click(row.getByText("hubot"));
    expect(row.queryByText("Add to chat")).toBeNull();
  });
});

describe("PullRequestPane checks", () => {
  const checks = [
    check("build", { timing: "2m", workflow: "CI" }),
    check("lint", { status: "failure", detailRef: { checkRunId: 99 } }),
    check("deploy", { status: "pending", timing: "running 1m" }),
  ];

  it("summarises the run and groups the checks by status", () => {
    renderPane(paneData({ checks }));
    const section = within(screen.getByTestId("pr-pane-checks"));

    expect(section.getByText("Some checks were not successful")).toBeTruthy();
    expect(section.getByTestId("pr-pane-check-summary").textContent).toBe(
      "1 failing, 1 in progress, 1 successful checks",
    );
    expect(section.getByTestId("pr-pane-check-failed").textContent).toBe("1 failing");
    expect(
      within(section.getByTestId("pr-pane-check-group-failure")).getByText("lint"),
    ).toBeTruthy();
    const passed = within(section.getByTestId("pr-pane-check-group-success"));
    expect(passed.getByText("build")).toBeTruthy();
    expect(passed.getByText("CI")).toBeTruthy();
    expect(passed.getByText("2m")).toBeTruthy();
  });

  it("reports a run with no checks", () => {
    renderPane(paneData());
    const section = within(screen.getByTestId("pr-pane-checks"));

    expect(section.getByText("No checks")).toBeTruthy();
    expect(section.queryByTestId("pr-pane-check-summary")).toBeNull();
    expect(section.queryByTestId("pr-pane-check-row")).toBeNull();
  });

  it("collapses the list from the header and one group from its label", () => {
    renderPane(paneData({ checks }));
    const section = within(screen.getByTestId("pr-pane-checks"));

    fireEvent.click(section.getByText("1 successful check"));
    expect(section.queryByText("build")).toBeNull();
    expect(section.getByText("lint")).toBeTruthy();
    fireEvent.click(section.getByText("1 successful check"));
    expect(section.getByText("build")).toBeTruthy();

    fireEvent.click(section.getByText("Some checks were not successful"));
    expect(section.queryByTestId("pr-pane-check-row")).toBeNull();
    expect(section.getByTestId("pr-pane-check-summary")).toBeTruthy();
  });

  it("opens a check on its CI page", () => {
    renderPane(paneData({ checks }));

    fireEvent.click(screen.getByText("build"));

    expect(harness.openExternalUrl).toHaveBeenCalledWith("https://ci.example.com/build");
  });

  it("offers logs only for a failing check", () => {
    renderPane(paneData({ checks }));

    expect(
      within(screen.getByTestId("pr-pane-check-group-failure")).getByText("Add to chat"),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId("pr-pane-check-group-success")).queryByText("Add to chat"),
    ).toBeNull();
  });

  it("fetches a failing check's details through the forge RPC and attaches them", async () => {
    seedSession({ forgeCheckDetails: true });
    const settled = Promise.withResolvers<unknown>();
    const checkoutForgeGetCheckDetails = vi.fn(() => settled.promise);
    harness.client = { checkoutForgeGetCheckDetails };
    renderPane(paneData({ checks }));
    const failing = within(screen.getByTestId("pr-pane-check-group-failure"));

    fireEvent.click(failing.getByText("Add to chat"));

    expect(checkoutForgeGetCheckDetails).toHaveBeenCalledWith({
      cwd,
      repoOwner: "acme",
      repoName: "repo",
      checkRunId: 99,
      workflowRunId: undefined,
      changeRequestNumber: 7,
    });
    expect(await failing.findByText("Adding...")).toBeTruthy();
    // Pressing the button does not also open the check's page.
    expect(harness.openExternalUrl).not.toHaveBeenCalled();

    await act(async () => {
      settled.resolve({
        success: true,
        details: { checkRunId: 99, name: "lint", detailsUrl: "https://ci.example.com/lint/logs" },
      });
      await settled.promise;
    });

    await waitFor(() => expect(attachments()).toHaveLength(1));
    expect(attachments()[0]).toEqual(
      expect.objectContaining({
        kind: "forge.change_request_check",
        id: "7:check-run:99",
        title: "lint",
        url: "https://ci.example.com/lint/logs",
      }),
    );
    expect(await failing.findByText("Add to chat")).toBeTruthy();
  });

  it("uses the legacy GitHub RPC against a host that predates the forge one", async () => {
    seedSession({ githubCheckDetails: true });
    const checkoutGithubGetCheckDetails = vi.fn(async () => ({ success: false }));
    harness.client = { checkoutGithubGetCheckDetails };
    renderPane(paneData({ checks }));

    fireEvent.click(
      within(screen.getByTestId("pr-pane-check-group-failure")).getByText("Add to chat"),
    );

    await waitFor(() => expect(attachments()).toHaveLength(1));
    expect(checkoutGithubGetCheckDetails).toHaveBeenCalledOnce();
    // An unsuccessful response still attaches the check, pointing at its own page.
    expect(attachments()[0]).toEqual(
      expect.objectContaining({ id: "7:check-run:99", url: "https://ci.example.com/lint" }),
    );
  });

  it("attaches the check without details when the host cannot fetch them", async () => {
    const checkoutForgeGetCheckDetails = vi.fn();
    harness.client = { checkoutForgeGetCheckDetails };
    renderPane(paneData({ checks }));

    fireEvent.click(
      within(screen.getByTestId("pr-pane-check-group-failure")).getByText("Add to chat"),
    );

    await waitFor(() => expect(attachments()).toHaveLength(1));
    expect(checkoutForgeGetCheckDetails).not.toHaveBeenCalled();
  });

  it("still attaches the check when fetching its details fails", async () => {
    seedSession({ forgeCheckDetails: true });
    harness.client = {
      checkoutForgeGetCheckDetails: vi.fn(async () => {
        throw new Error("timeout");
      }),
    };
    renderPane(paneData({ checks }));

    fireEvent.click(
      within(screen.getByTestId("pr-pane-check-group-failure")).getByText("Add to chat"),
    );

    await waitFor(() => expect(attachments()).toHaveLength(1));
    expect(attachments()[0]).toEqual(
      expect.objectContaining({ url: "https://ci.example.com/lint" }),
    );
  });

  it("identifies a check without a run id by its name when attaching", async () => {
    renderPane(paneData({ checks: [check("unit", { status: "failure" })] }));

    fireEvent.click(screen.getByText("Add to chat"));

    await waitFor(() => expect(attachments()).toHaveLength(1));
    expect(attachments()[0]).toEqual(expect.objectContaining({ id: "7:check:unit" }));
  });
});

describe("PullRequestPane GitLab surfaces", () => {
  const gitlab = {
    forge: "gitlab" as const,
    provider: { id: "gitlab" as const, label: "GitLab" },
  };

  it("shows approvals and replaces the checks with the pipeline", () => {
    seedSession({ forgeProviders: true });
    renderPane(
      paneData({
        ...gitlab,
        forgeSpecific: {
          forge: "gitlab",
          approvalsRequired: 2,
          approvalsGiven: 1,
          pipelineId: 555,
          pipelineStatus: "running",
          pipelineUrl: "https://gitlab.example.com/acme/repo/-/pipelines/555",
        },
      }),
    );

    expect(screen.getByTestId("pr-pane-approvals").textContent).toBe("1 of 2 approvals");
    expect(screen.getByText("Pipeline #555")).toBeTruthy();
    expect(screen.queryByTestId("pr-pane-checks")).toBeNull();

    // The pane's checks toggle drives the pipeline section too.
    fireEvent.click(screen.getByText("Pipeline"));
    expect(screen.queryByText("Pipeline #555")).toBeNull();
  });

  it("falls back to the neutral checks when the host has no forge providers", () => {
    renderPane(
      paneData({
        ...gitlab,
        checks: [check("pipeline", { provider: "gitlab" })],
        forgeSpecific: { forge: "gitlab", pipelineId: 555, pipelineStatus: "success" },
      }),
    );

    expect(screen.queryByText("Pipeline #555")).toBeNull();
    expect(screen.getByTestId("pr-pane-checks")).toBeTruthy();
    expect(screen.queryByTestId("pr-pane-approvals")).toBeNull();
  });
});

describe("GitHub review snapshot", () => {
  function renderReview(
    line = 2,
    writing = false,
    status: PrPaneCheck["status"] = "failure",
    repository = false,
    merge?: NonNullable<PrPaneData["summary"]>["merge"],
    state: PrPaneData["state"] = "open",
    pages = false,
    githubCheckParts = false,
  ) {
    seedSession({
      checkoutPrDiff: true,
      checkoutPrRerun: true,
      forgeCheckDetails: true,
      checkoutGithubChange: writing,
      githubMerge: !!merge,
      githubChoices: pages,
      githubEditDeltas: pages,
      githubCommits: pages,
      githubCheckParts,
    });
    const checkoutPrDiff = vi.fn(async ({ path }: { path?: string }) =>
      path
        ? { source: "hidden line\nnew line\n", files: [] }
        : {
            files: [
              {
                path: "src/file.ts",
                isNew: false,
                isDeleted: false,
                additions: 1,
                deletions: 1,
                hunks: [
                  {
                    oldStart: 2,
                    newStart: 2,
                    oldCount: 1,
                    newCount: 1,
                    lines: [
                      { type: "header", content: "@@ -2 +2 @@" },
                      { type: "remove", content: "old line" },
                      { type: "add", content: "new line" },
                    ],
                  },
                ],
              },
            ],
          },
    );
    const checkoutPrRerun = vi.fn(async () => ({ success: true }));
    const checkoutForgeGetCheckDetails = vi.fn(async () => ({
      success: true,
      details: {
        name: "lint",
        annotations: [],
        failedJobs: status === "failure" ? [{ jobId: 42, logTail: "error: unused" }] : [],
        logTail: status === "success" ? "lint passed" : undefined,
        steps: [{ name: "Run lint", status }],
      },
    }));
    const checkoutGithubBrowse = vi.fn(async ({ action }: { action: string }) => ({
      data:
        action === "identity"
          ? { scope: "test-user" }
          : action === "commits"
            ? {
                items: [
                  {
                    oid: "123456789",
                    messageHeadline: "First commit",
                    author: { name: "Bob" },
                    url: "https://github.com/test/app/commit/123456789",
                    committedDate: "2026-12-20T12:00:00Z",
                  },
                ],
                next: "more",
              }
            : { items: [{ name: "bug,urgent", color: "af1030" }] },
      error: null,
    }));
    const checkoutGithubChange = vi.fn(async () => ({ error: null, data: { success: true } }));
    harness.client = {
      checkoutPrDiff,
      checkoutPrRerun,
      checkoutForgeGetCheckDetails,
      checkoutGithubChange,
      checkoutGithubBrowse,
    };
    const data = paneData({
      state,
      summary: {
        merge,
        url: prUrl,
        headSha: "abc",
        baseSha: "def",
        events: pages
          ? ["LabeledEvent", "LabeledEvent", "NewEvent"].map((kind, i) => ({
              kind,
              id: "evt" + i,
              at: "2026-12-22",
              actor: "bob",
              text: "t" + i,
            }))
          : [],
        body: "Review description",
        author: "author",
        updatedAt: "2026-01-01",
        additions: 1,
        deletions: 1,
        changedFiles: 1,
        assignees: ["owner"],
        reviewers: { peer: "APPROVED" },
        labels: [],
        issues: [],
        bots: ["robot"],
        threads: { a: { side: "RIGHT", patch: "@@ -2 +2 @@\n+new line" } },
      },
      checks: [check("lint", { status, detailRef: { checkRunId: 42, workflowRunId: 7 } })],
      activity: [
        comment("one", { location: { path: "src/file.ts", threadId: "a", line } }),
        comment("two", { author: "robot" }),
      ],
    });
    const queryClient = new QueryClient();
    const view = (
      revision: Partial<NonNullable<PrPaneData["summary"]>> = {},
      workspaceId = repository ? undefined : "ws",
    ) => (
      <QueryClientProvider client={queryClient}>
        <ToastApiProvider api={toastApi()}>
          <PullRequestPane
            data={{ ...data, summary: data.summary && { ...data.summary, ...revision } }}
            serverId={serverId}
            workspaceId={workspaceId}
            repositoryReview={
              repository
                ? { actions: <span>Open task workspace</span>, refresh: vi.fn(), refreshing: false }
                : undefined
            }
            cwd={cwd}
            activityLoading={false}
          />
        </ToastApiProvider>
      </QueryClientProvider>
    );
    const { rerender } = render(view());
    return {
      queryClient,
      refreshReview: (...args: Parameters<typeof view>) => rerender(view(...args)),
      checkoutPrDiff,
      checkoutPrRerun,
      checkoutForgeGetCheckDetails,
      checkoutGithubChange,
      checkoutGithubBrowse,
    };
  }
  it("loads choices only when opened and preserves commas in a label", async () => {
    const { checkoutGithubBrowse, checkoutGithubChange } = renderReview(
      2,
      true,
      "success",
      true,
      undefined,
      "open",
      true,
    );
    expect(checkoutGithubBrowse).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Details"));
    fireEvent.click(screen.getByTestId("gh-edit-labels"));
    fireEvent.click(await screen.findByText("bug,urgent"));
    expect(checkoutGithubChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("gh-choices-save"));
    await waitFor(() =>
      expect(checkoutGithubChange).toHaveBeenCalledWith(
        expect.objectContaining({ action: "labels", addNames: ["bug,urgent"], removeNames: [] }),
      ),
    );
  });
  it("keeps a rejected description and sends its original text", async () => {
    const { checkoutGithubChange } = renderReview(
      2,
      true,
      "success",
      true,
      undefined,
      "open",
      true,
    );
    checkoutGithubChange.mockRejectedValueOnce(new Error("description changed"));
    fireEvent.click(screen.getByText("Edit description"));
    const input = screen.getByTestId("pr-write-body") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "still editing" } });
    fireEvent.click(screen.getByTestId("pr-write-submit"));
    await waitFor(() =>
      expect(checkoutGithubChange).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "description",
          body: "still editing",
          originalBody: "Review description",
        }),
      ),
    );
    expect(input.value).toBe("still editing");
  });
  it("loads commits on demand and sends a cursor with the pinned head", async () => {
    const { checkoutGithubBrowse } = renderReview(
      2,
      true,
      "success",
      true,
      undefined,
      "open",
      true,
    );
    expect(checkoutGithubBrowse).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("pr-tab-commits"));
    expect(screen.getByTestId("gh-commits-pending")).toBeTruthy();
    expect(await screen.findByText("First commit")).toBeTruthy();
    expect(screen.getByText("1234567")).toBeTruthy();
    fireEvent.click(screen.getByText("Next"));
    await waitFor(() =>
      expect(checkoutGithubBrowse).toHaveBeenCalledWith(
        expect.objectContaining({ action: "commits", cursor: "more", headSha: "abc" }),
      ),
    );
  });
  it("groups related timeline events without fabricating comments", () => {
    renderReview(2, true, "success", true, undefined, "open", true);
    expect(screen.getAllByTestId("gh-event-LabeledEvent")).toHaveLength(1);
    expect(screen.queryByTestId("gh-event-NewEvent")).toBeNull();
  });
  const policy = {
    allowed: ["SQUASH", "REBASE"],
    preferred: "SQUASH",
    state: "CLEAN",
    write: true,
    canUpdate: true,
    canReady: true,
    canDelete: true,
    canReopen: true,
    canEnableAuto: false,
    canDisableAuto: false,
    squashTitle: "Default title",
    squashBody: "Default body",
  } satisfies NonNullable<NonNullable<PrPaneData["summary"]>["merge"]>;
  it.each([true, false])(
    "confirms a pinned merge once and retains edits on rejection (task %s)",
    async (repository) => {
      const { checkoutGithubChange } = renderReview(2, true, "success", repository, policy);
      expect(screen.queryByText("Create a merge commit")).toBeNull();
      fireEvent.click(screen.getByTestId("gh-merge"));
      expect(screen.getByDisplayValue("Default title")).toBeTruthy();
      fireEvent.click(screen.getByTestId("gh-cancel"));
      expect(checkoutGithubChange).not.toHaveBeenCalled();
      fireEvent.click(screen.getByTestId("gh-merge"));
      fireEvent.change(screen.getByTestId("gh-merge-title"), { target: { value: "My title" } });
      checkoutGithubChange.mockRejectedValueOnce(new Error("HEAD_CHANGED"));
      const submit = screen.getByTestId("gh-confirm");
      fireEvent.click(submit);
      fireEvent.click(submit);
      expect(await screen.findByText(/New commits/)).toBeTruthy();
      expect(screen.getByDisplayValue("My title")).toBeTruthy();
      expect(checkoutGithubChange).toHaveBeenCalledTimes(1);
      expect(checkoutGithubChange).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "merge",
          method: "SQUASH",
          prNumber: 7,
          expectedUrl: prUrl,
          headSha: "abc",
          headline: "My title",
          body: "Default body",
        }),
      );
    },
  );
  it.each([
    ["merged", "successfully merged"],
    ["closed", "Closed without merging"],
    ["draft", "Ready for review"],
  ] as const)("shows the %s state", (state, label) => {
    renderReview(2, true, "success", true, policy, state);
    expect(screen.getByText(new RegExp(label))).toBeTruthy();
    expect(screen.queryByTestId("gh-merge")).toBeNull();
  });
  it.each([
    ["BEHIND", "Update branch"],
    ["DIRTY", "Resolve conflicts"],
    ["BLOCKED", "Branch protection"],
    ["UNKNOWN", "Waiting for GitHub"],
  ] as const)("blocks immediate merge for %s", (state, label) => {
    renderReview(2, true, "pending", true, { ...policy, state });
    expect(screen.getByText(new RegExp(label))).toBeTruthy();
    fireEvent.click(screen.getByTestId("gh-merge"));
    expect(screen.queryByTestId("gh-confirm")).toBeNull();
  });
  it("allows an unstable rebase without commit fields", () => {
    renderReview(2, true, "failure", true, { ...policy, state: "UNSTABLE", preferred: "REBASE" });
    fireEvent.click(screen.getByTestId("gh-merge"));
    expect(screen.getByTestId("gh-confirm")).toBeTruthy();
    expect(screen.queryByTestId("gh-merge-title")).toBeNull();
  });
  it("offers auto merge only when GitHub allows it", () => {
    renderReview(2, true, "pending", true, { ...policy, state: "BLOCKED", canEnableAuto: true });
    expect(screen.getByText("Enable auto-merge")).toBeTruthy();
    cleanup();
    renderReview(2, true, "pending", true, {
      ...policy,
      state: "BLOCKED",
      autoMethod: "SQUASH",
      autoBy: "jo",
      canDisableAuto: true,
    });
    expect(screen.getByText("Disable auto-merge")).toBeTruthy();
  });
  it("explains missing write access", () => {
    renderReview(2, true, "success", true, { ...policy, write: false });
    expect(screen.getByText(/Only users with write/)).toBeTruthy();
    expect(screen.queryByTestId("gh-merge")).toBeNull();
  });
  it("addresses the selected repository PR for checks, files and context without a workspace", async () => {
    const { checkoutPrDiff, checkoutPrRerun } = renderReview(2, false, "success", true);
    fireEvent.click(screen.getByTestId("pr-more"));
    expect(screen.getByText("Open task workspace")).toBeTruthy();
    fireEvent.click(screen.getByTestId("pr-more"));
    fireEvent.click(screen.getByTestId("pr-tab-checks"));
    fireEvent.click(await screen.findByTestId("pr-action-rerun"));
    expect(checkoutPrRerun).toHaveBeenCalledWith(
      expect.objectContaining({ prNumber: 7, expectedUrl: prUrl, headSha: "abc", jobId: 42 }),
    );
    fireEvent.click(screen.getByTestId("pr-tab-files"));
    fireEvent.click(await screen.findByRole("button", { name: "Expand up (1)" }));
    await screen.findByText(/hidden line/);
    expect(checkoutPrDiff).toHaveBeenCalledTimes(2);
    for (const [params] of checkoutPrDiff.mock.calls) {
      expect(params).toMatchObject({
        prNumber: 7,
        expectedUrl: prUrl,
        headSha: "abc",
        baseSha: "def",
      });
    }
  });
  it("isolates both sides of an inline draft and restores a staged review after remount", async () => {
    const { checkoutGithubChange } = renderReview(2, true);
    fireEvent.click(screen.getByTestId("pr-tab-files"));
    const left = await screen.findByTestId("pr-gutter-old-2");
    const right = screen.getByTestId("pr-gutter-new-2");
    fireEvent.click(left);
    fireEvent.change(screen.getByTestId("pr-line-draft"), { target: { value: "left only" } });
    fireEvent.click(right);
    expect((screen.getByTestId("pr-line-draft") as HTMLTextAreaElement).value).toBe("");
    fireEvent.change(screen.getByTestId("pr-line-draft"), { target: { value: "right only" } });
    fireEvent.click(left);
    expect(screen.getByDisplayValue("left only")).toBeTruthy();
    fireEvent.click(screen.getByText("Start a review"));
    expect(checkoutGithubChange).not.toHaveBeenCalled();
    cleanup();
    renderReview(2, true);
    fireEvent.click(screen.getByTestId("pr-tab-files"));
    fireEvent.click(await screen.findByTestId("pr-gutter-new-2"));
    expect(screen.getByDisplayValue("right only")).toBeTruthy();
    fireEvent.change(screen.getByTestId("pr-line-draft"), { target: { value: "" } });
    fireEvent.click(screen.getByText(/Review changes.*1/));
    expect(await screen.findByText("left only")).toBeTruthy();
    expect(screen.getByText("Finish your review")).toBeTruthy();
    fireEvent.click(screen.getByText("Remove"));
  });
  it.each(["headSha", "baseSha"] as const)(
    "keeps the review body and queued lines together as read-only drafts when %s changes",
    async (field) => {
      const { refreshReview, checkoutGithubChange } = renderReview(2, true);
      fireEvent.click(screen.getByTestId("pr-tab-files"));
      fireEvent.click(await screen.findByTestId("pr-gutter-new-2"));
      fireEvent.change(screen.getByTestId("pr-line-draft"), {
        target: { value: "Check this line" },
      });
      fireEvent.click(screen.getByText("Start a review"));
      fireEvent.click(screen.getByText(/Review changes.*1/));
      fireEvent.change(await screen.findByTestId("pr-write-body"), {
        target: { value: "Original review" },
      });
      fireEvent.click(screen.getByText("Approve"));

      refreshReview({ [field]: "new" });
      expect(screen.getByText("Pull request changed")).toBeTruthy();
      expect(screen.queryByTestId("pr-write-submit")).toBeNull();
      expect(screen.queryByTestId("pr-write-body")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      fireEvent.click(screen.getByText("View drafts"));
      expect(screen.getByText("Original review")).toBeTruthy();
      expect(screen.getByText(/Check this line/)).toBeTruthy();
      fireEvent.click(screen.getByText("Discard this revision’s drafts"));
      fireEvent.click(screen.getByText(/Review changes/));
      expect(await screen.findByTestId("pr-write-body")).toHaveProperty("value", "");
      expect(screen.queryByText(/Check this line/)).toBeNull();
      expect(checkoutGithubChange).not.toHaveBeenCalled();
    },
  );
  it("keeps a comment local through editing and writes against the displayed head", async () => {
    const { checkoutGithubChange } = renderReview(2, true);
    const box = screen.getByTestId("pr-write-comment-input") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Ready to review" } });
    fireEvent.click(screen.getByTestId("pr-write-comment-preview"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("Ready to review")).toBeTruthy();
    fireEvent.click(screen.getByTestId("pr-write-comment-write"));
    expect(screen.getByDisplayValue("Ready to review")).toBeTruthy();
    expect(checkoutGithubChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("pr-write-comment-send"));
    await waitFor(() =>
      expect(checkoutGithubChange).toHaveBeenCalledWith(
        expect.objectContaining({
          cwd,
          action: "comment",
          expectedUrl: prUrl,
          headSha: "abc",
          body: "Ready to review",
        }),
      ),
    );
    await waitFor(() =>
      expect((screen.getByTestId("pr-write-comment-input") as HTMLTextAreaElement).value).toBe(""),
    );
  });
  it("replies inline to the selected review thread and only submits on confirmation", async () => {
    const { checkoutGithubChange } = renderReview(2, true, "success", true);
    fireEvent.click(screen.getByTestId("pr-reply-a"));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.change(screen.getByTestId("pr-reply-a-input"), {
      target: { value: "Reviewed line 2" },
    });
    expect(checkoutGithubChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("pr-reply-a-send"));
    await waitFor(() => expect(screen.queryByTestId("pr-reply-a-input")).toBeNull());
    expect(checkoutGithubChange).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "reply",
        target: "a",
        body: "Reviewed line 2",
        headSha: "abc",
        expectedUrl: prUrl,
      }),
    );
  });
  it("renders people, toggles original thread patches and filters bots without fetching files", () => {
    const { checkoutPrDiff } = renderReview();
    expect(screen.getByText("Review description")).toBeTruthy();
    fireEvent.click(screen.getByText("Details"));
    expect(screen.getByText("owner")).toBeTruthy();
    expect(screen.getByText("peer")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    const patch = screen.getByTestId("pr-patch-thread:a");
    expect(screen.getByText("@@ -2 +2 @@").parentElement?.parentElement?.textContent).toContain(
      "new line",
    );
    fireEvent.click(patch);
    expect(screen.queryByText("@@ -2 +2 @@")).toBeNull();
    fireEvent.click(patch);
    fireEvent.click(screen.getByTestId("pr-filter-bots"));
    expect(screen.queryByText("Body of one")).toBeNull();
    expect(screen.getByText("Body of two")).toBeTruthy();
    expect(checkoutPrDiff).not.toHaveBeenCalled();
  });
  it("shows steps before the split log and reuses finished jobs", async () => {
    const { checkoutForgeGetCheckDetails: get } = renderReview(
      2,
      false,
      "success",
      false,
      undefined,
      "open",
      false,
      true,
    );
    const log = Promise.withResolvers<Awaited<ReturnType<typeof get>>>();
    const details = {
      name: "lint",
      annotations: [],
      failedJobs: [],
      logTail: undefined,
      steps: [{ name: "Run lint", status: "success" as const }],
    };
    get.mockResolvedValueOnce({ success: true, details }).mockReturnValueOnce(log.promise);
    fireEvent.click(screen.getByTestId("pr-tab-checks"));
    expect(await screen.findByText("Run lint")).toBeTruthy();
    expect(screen.queryByText("lint passed")).toBeNull();
    expect(get).toHaveBeenCalledWith(expect.objectContaining({ part: "overview", checkRunId: 42 }));
    expect(get).toHaveBeenCalledWith(expect.objectContaining({ part: "log", checkRunId: 42 }));
    log.resolve({ success: true, details: { ...details, logTail: "lint passed", steps: [] } });
    expect(await screen.findByText("lint passed")).toBeTruthy();
    fireEvent.click(screen.getByTestId("pr-tab-conversation"));
    fireEvent.click(screen.getByTestId("pr-tab-checks"));
    expect(screen.getByText("lint passed")).toBeTruthy();
    expect(get).toHaveBeenCalledTimes(2);
  });
  it("shows logs first on successful Actions jobs and only reruns on request", async () => {
    const { checkoutPrRerun } = renderReview(2, false, "success");
    fireEvent.click(screen.getByTestId("pr-tab-checks"));
    expect(await screen.findByText("lint passed")).toBeTruthy();
    expect(screen.queryByText(/^1 passed$/)).toBeNull();
    fireEvent.click(screen.getByTestId("pr-log-find"));
    fireEvent.change(screen.getByTestId("pr-log-search"), { target: { value: "lint" } });
    fireEvent.click(screen.getByTestId("pr-log-next"));
    expect(screen.getByText("1/1")).toBeTruthy();
    fireEvent.click(screen.getByTestId("pr-step-0"));
    expect(screen.getByText("Run lint")).toBeTruthy();
    expect(screen.queryByText("lint passed")).toBeNull();
    fireEvent.click(screen.getByTestId("pr-tab-conversation"));
    fireEvent.click(screen.getByTestId("pr-tab-checks"));
    expect(screen.getByText("Run lint")).toBeTruthy();
    expect(screen.queryByTestId("pr-log-line-1")).toBeNull();
    fireEvent.click(screen.getByTestId("pr-step-0"));
    expect(screen.getByTestId("pr-log-line-1")).toBeTruthy();
    expect(checkoutPrRerun).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("pr-action-rerun"));
    expect(checkoutPrRerun).toHaveBeenCalledWith({
      cwd,
      expectedUrl: prUrl,
      headSha: "abc",
      runId: 7,
      jobId: 42,
    });
  });
  it.each(["pending", "skipped"] as const)("hides rerun for %s jobs", async (status) => {
    renderReview(2, false, status);
    fireEvent.click(screen.getByTestId("pr-tab-checks"));
    await screen.findByText("Run lint");
    expect(screen.queryByTestId("pr-action-rerun")).toBeNull();
  });
  it("loads the selected failed job and reruns only that job for the displayed head", async () => {
    const { checkoutPrRerun } = renderReview();
    fireEvent.click(screen.getByTestId("pr-tab-checks"));
    expect(await screen.findByText("error: unused")).toBeTruthy();
    fireEvent.click(screen.getByText("Rerun job"));
    await waitFor(() =>
      expect(checkoutPrRerun).toHaveBeenCalledWith({
        cwd,
        expectedUrl: prUrl,
        headSha: "abc",
        runId: 7,
        jobId: 42,
      }),
    );
  });
  it.each(["reading", "previewing"])(
    "rejects previous-head CI evidence while %s",
    async (stage) => {
      const { refreshReview, checkoutForgeGetCheckDetails: get } = renderReview();
      const log = Promise.withResolvers<Awaited<ReturnType<typeof get>>>();
      const result = await get();
      get.mockClear().mockReturnValueOnce(log.promise);
      fireEvent.click(screen.getByText("Fix with Agent"));
      await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
      if (stage === "previewing") {
        log.resolve(result);
        await screen.findByTestId("pr-send-confirm");
      }
      refreshReview({ headSha: "new-head" });
      if (stage === "reading") log.resolve(result);
      expect(await screen.findByText("Pull request changed")).toBeTruthy();
      expect(screen.queryByTestId("pr-send-confirm")).toBeNull();
      expect(screen.queryByText(/error: unused/)).toBeNull();
    },
  );
  it("uses the linked worktree or selected agent directory for task handoffs only", async () => {
    const { refreshReview, checkoutForgeGetCheckDetails: get } = renderReview(
      2,
      false,
      "failure",
      true,
    );
    act(() =>
      useSessionStore.setState((state) => ({
        sessions: {
          [serverId]: {
            ...state.sessions[serverId],
            workspaces: new Map([["linked", { workspaceDirectory: "/worktrees/linked" }]]),
            agents: new Map([
              [
                "worker",
                {
                  id: "worker",
                  workspaceId: "linked",
                  title: "Linked worker",
                  cwd: "/worktrees/linked/subdir",
                  lastActivityAt: new Date(),
                },
              ],
            ]),
          } as unknown as (typeof state.sessions)[string],
        },
      })),
    );
    refreshReview({}, "linked");
    fireEvent.click(screen.getByText("Fix with Agent"));
    await screen.findByTestId("pr-send-confirm");
    expect(get).toHaveBeenCalledWith(expect.objectContaining({ cwd }));
    expect(screen.getByText(/Do not commit/).textContent).toContain("/worktrees/linked/subdir");
    fireEvent.click(screen.getByText("New agent draft"));
    expect(screen.getByText(/Do not commit/).textContent).toContain("/worktrees/linked");
    expect(screen.getByText(/Do not commit/).textContent).not.toContain("/subdir");
  });
  it("previews the failed log with safety instructions before creating a draft", async () => {
    const { checkoutPrRerun } = renderReview();
    fireEvent.click(screen.getByText("Fix with Agent"));
    const confirm = await screen.findByTestId("pr-send-confirm");
    expect(confirm.textContent).toContain("New agent draft");
    expect(screen.getByText(/Do not commit/).textContent).toContain("error: unused");
    fireEvent.click(screen.getByTestId("pr-include-job-0"));
    expect(screen.getByText(/Do not commit/).textContent).not.toContain("error: unused");
    expect(checkoutPrRerun).not.toHaveBeenCalled();
    const edit = vi.spyOn(useDraftStore.getState(), "editDraftText").mockImplementation(() => {});
    const open = vi
      .spyOn(useWorkspaceLayoutStore.getState(), "openTab")
      .mockReturnValue("draft-tab");
    try {
      fireEvent.click(confirm);
      expect(edit).not.toHaveBeenCalled();
      fireEvent.click(screen.getByTestId("pr-include-job-0"));
      fireEvent.click(confirm);
      expect(edit).toHaveBeenCalledWith(
        expect.objectContaining({ text: expect.stringContaining("error: unused") }),
      );
      expect(open).toHaveBeenCalledWith(
        expect.objectContaining({ target: expect.objectContaining({ kind: "draft" }) }),
      );
    } finally {
      edit.mockRestore();
      open.mockRestore();
    }
  });
  it("only offers live workspace agents and queues the edited prompt on confirmation", async () => {
    const send = vi
      .spyOn(composerActions, "dispatchComposerAgentMessage")
      .mockResolvedValue(undefined);
    try {
      const { queryClient } = renderReview();
      queryClient.setQueryData(APP_SETTINGS_QUERY_KEY, {
        ...DEFAULT_CLIENT_SETTINGS,
        sendBehavior: "queue",
      });
      act(() =>
        useSessionStore.setState((state) => {
          const session = state.sessions[serverId];
          const agent = {
            id: "worker",
            title: "Workspace worker",
            status: "running" as const,
            workspaceId: "ws",
            cwd,
            lastActivityAt: new Date(),
          };
          return {
            sessions: {
              [serverId]: {
                ...session,
                agentDetails: new Map(),
                messageSubmissions: new Map(),
                agents: new Map<string, Partial<Agent>>([
                  ["worker", agent],
                  [
                    "other",
                    { ...agent, id: "other", title: "Other workspace", workspaceId: "ws2" },
                  ],
                  [
                    "observer",
                    { ...agent, id: "observer", title: "Observed session", management: "observed" },
                  ],
                  [
                    "archived",
                    { ...agent, id: "archived", title: "Archived worker", archivedAt: new Date() },
                  ],
                ]),
              } as unknown as typeof session,
            },
          };
        }),
      );
      fireEvent.click(screen.getByText("Fix with Agent"));
      const button = await screen.findByTestId("pr-send-confirm");
      expect(screen.getByText("Workspace worker")).toBeTruthy();
      expect(screen.queryByText("Other workspace")).toBeNull();
      expect(screen.queryByText("Observed session")).toBeNull();
      expect(screen.queryByText("Archived worker")).toBeNull();
      fireEvent.change(screen.getByDisplayValue("Fix the selected failing CI checks."), {
        target: { value: "Fix lint only" },
      });
      expect(send).not.toHaveBeenCalled();
      fireEvent.click(button);
      await waitFor(() => expect(screen.queryByTestId("pr-send-confirm")).toBeNull());
      expect(send).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({
          agentId: "worker",
          activeTurnBehavior: "queue",
          activeTurnId: undefined,
          text: expect.stringMatching(/^Fix lint only[\s\S]*error: unused/),
        }),
      );
    } finally {
      send.mockRestore();
    }
  });
  it("includes only the selected conversation and its original patch in the preview", async () => {
    renderReview();
    fireEvent.click(screen.getByTestId("pr-filter-people"));
    expect(screen.queryByText("Select all")).toBeNull();
    fireEvent.click(screen.getByTestId("pr-more"));
    fireEvent.click(screen.getByTestId("pr-bulk"));
    fireEvent.click(screen.getByText("Select all"));
    fireEvent.click(screen.getByText("Send to Agent (1)"));
    const context = await screen.findByText(/Do not commit/);
    expect(context.textContent).toContain("Body of one");
    expect(context.textContent).toContain("+new line");
    expect(context.textContent).not.toContain("Body of two");
  });
  it("reveals hidden context when jumping from a thread to its line", async () => {
    const { checkoutPrDiff } = renderReview(1);
    fireEvent.click(screen.getByRole("button", { name: "View in files" }));
    expect(await screen.findByText(/hidden line/)).toBeTruthy();
    expect(checkoutPrDiff).toHaveBeenCalledTimes(2);
  });
  it("opens committed files on demand and loads hidden lines only on expansion", async () => {
    const { checkoutPrDiff } = renderReview();
    fireEvent.click(screen.getByTestId("pr-tab-files"));
    const expand = await screen.findByRole("button", { name: "Expand up (1)" });
    expect(checkoutPrDiff).toHaveBeenCalledTimes(1);
    fireEvent.click(expand);
    expect(await screen.findByText(/hidden line/)).toBeTruthy();
    expect(checkoutPrDiff).toHaveBeenLastCalledWith({
      cwd,
      expectedUrl: prUrl,
      headSha: "abc",
      baseSha: "def",
      path: "src/file.ts",
    });
  });
});
