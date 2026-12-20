import { describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { confirmDialog } from "@/utils/confirm-dialog";

import {
  buildWorktreeArchiveConfirmationMessage,
  buildWorktreeArchiveRiskReasons,
  confirmSuperWorkspaceArchive,
  toWorktreeArchiveRisk,
} from "@/git/worktree-archive-warning";

vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: vi.fn() }));

describe("super workspace archive warning", () => {
  const members = ["app", "server"].map((name) => ({
    projectId: name,
    name,
    worktreeRoot: `/data/worktrees/holy-gorilla/${name}`,
    branch: "holy-gorilla",
  }));

  it.each([true, false])("asks destructively and returns the answer %s", async (answer) => {
    vi.mocked(confirmDialog).mockResolvedValue(answer);

    expect(await confirmSuperWorkspaceArchive({ workspaceName: "holy-gorilla", members })).toBe(
      answer,
    );
    expect(confirmDialog).toHaveBeenLastCalledWith(
      expect.objectContaining({
        title: 'Archive "holy-gorilla"?',
        message:
          "The worktrees of these projects are removed from disk, together with any uncommitted changes: app, server\n\nCommits already on their branches stay in each repository.",
        destructive: true,
      }),
    );
  });

  it.each(["ar", "en", "es", "fr", "ja", "ko", "pt-BR", "ru", "zh-CN"])(
    "names the projects in %s",
    (lng) => {
      const key = "workspace.git.actions.archiveWarning.superWorkspace";
      expect(i18n.t(key, { lng, projects: "app, server" })).toContain("app, server");
    },
  );
});

describe("workspace archive warning for worktree backing", () => {
  it("does not require a confirmation for clean and pushed worktrees", () => {
    expect(
      buildWorktreeArchiveConfirmationMessage({
        workspaceName: "feature",
        isDirty: false,
        aheadOfOrigin: 0,
        diffStat: null,
      }),
    ).toBeNull();
  });

  it("explains uncommitted line changes", () => {
    expect(
      buildWorktreeArchiveRiskReasons({
        isDirty: true,
        aheadOfOrigin: 0,
        diffStat: { additions: 12, deletions: 1 },
      }),
    ).toEqual(["Uncommitted changes (12 added lines, 1 deleted line)"]);
  });

  it("treats nonzero diff stats as dirty when dirty state is missing", () => {
    expect(
      buildWorktreeArchiveRiskReasons({
        isDirty: undefined,
        aheadOfOrigin: 0,
        diffStat: { additions: 4, deletions: 0 },
      }),
    ).toEqual(["Uncommitted changes (4 added lines)"]);
  });

  it("explains unpushed commits", () => {
    expect(
      buildWorktreeArchiveRiskReasons({
        isDirty: false,
        aheadOfOrigin: 2,
        diffStat: null,
      }),
    ).toEqual(["2 unpushed commits"]);
  });

  it("includes every archive risk in the confirmation copy", () => {
    expect(
      buildWorktreeArchiveConfirmationMessage({
        workspaceName: "risky-feature",
        isDirty: true,
        aheadOfOrigin: 1,
        diffStat: { additions: 1, deletions: 3 },
      }),
    ).toBe("Uncommitted changes (1 added line, 3 deleted lines)\n1 unpushed commit");
  });

  it("maps archive workspace fields into the shared worktree risk shape", () => {
    expect(
      toWorktreeArchiveRisk({
        archiveHasUncommittedChanges: true,
        archiveUnpushedCommitCount: 3,
        diffStat: { additions: 2, deletions: 1 },
      }),
    ).toEqual({
      isDirty: true,
      aheadOfOrigin: 3,
      diffStat: { additions: 2, deletions: 1 },
    });
  });
});
