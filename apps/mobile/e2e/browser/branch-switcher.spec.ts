import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import {
  expectBaseBranch,
  expectNoBranchSwitcherInWorkspaceHeader,
  expectWorkspaceBranch,
  openChangesPanel,
  setBaseBranchFromChangesPanel,
  switchBranchFromChangesPanel,
} from "../support/helpers/branch-switcher";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import { readWorktreeBranchInfo } from "../support/helpers/workspace";
import {
  switchWorkspaceViaSidebar,
  waitForSidebarHydration,
} from "../support/helpers/workspace-ui";

async function renameWorkspaceViaSidebar(
  page: Page,
  input: { workspaceId: string; title: string },
): Promise<void> {
  const serverId = getServerId();
  const row = page.getByTestId(`sidebar-workspace-row-${serverId}:${input.workspaceId}`);
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.hover();

  const kebab = page.getByTestId(`sidebar-workspace-kebab-${serverId}:${input.workspaceId}`);
  await expect(kebab).toBeVisible({ timeout: 10_000 });
  await kebab.click();

  const renameItem = page.getByTestId(
    `sidebar-workspace-menu-rename-${serverId}:${input.workspaceId}`,
  );
  await expect(renameItem).toBeVisible({ timeout: 10_000 });
  await renameItem.click();

  const modalPrefix = `sidebar-workspace-rename-modal-${serverId}:${input.workspaceId}`;
  const renameInput = page.getByTestId(`${modalPrefix}-input`);
  await expect(renameInput).toBeVisible({ timeout: 10_000 });
  await renameInput.fill(input.title);
  await page.getByTestId(`${modalPrefix}-submit`).click();
  await expect(renameInput).toHaveCount(0, { timeout: 15_000 });
}

function gitDirectory(checkoutPath: string): string {
  return execFileSync("git", ["rev-parse", "--absolute-git-dir"], {
    cwd: checkoutPath,
    stdio: "pipe",
  })
    .toString()
    .trim();
}

/**
 * The offline Codex fixture logs its requests into the directory it runs in, which leaves the
 * checkout with an untracked file. A switch needs a clean tree, so the log is ignored here.
 */
function ignoreProviderFixtureLog(checkoutPath: string): void {
  appendFileSync(
    path.join(gitDirectory(checkoutPath), "info", "exclude"),
    "native-requests.jsonl\n",
  );
}

/** The base branch the host recorded for the checkout, or null when it recorded none. */
function readRecordedBaseBranch(checkoutPath: string): string | null {
  const gitDir = gitDirectory(checkoutPath);
  try {
    return readFileSync(path.join(gitDir, "ait-base"), "utf8").trim();
  } catch {
    return null;
  }
}

test.describe("Branch switcher", () => {
  // The first test after a spec-file switch can fail while the shared daemon
  // releases stale sessions from the previous spec; one retry stabilizes it.
  test.describe.configure({ retries: 1 });

  test("a custom workspace title stays in the header while the diff panel switches the real branch", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const serverId = getServerId();
    const workspace = await seedWorkspace({
      repoPrefix: "branch-coherence-",
      repo: { branches: ["main", "dev"] },
    });

    try {
      expect(workspace.workspaceName).toBe("main");
      ignoreProviderFixtureLog(workspace.repoPath);

      await gotoAppShell(page);
      await waitForSidebarHydration(page);
      await switchWorkspaceViaSidebar({ page, serverId, workspaceId: workspace.workspaceId });

      const customTitle = "Payments Refactor";
      await renameWorkspaceViaSidebar(page, {
        workspaceId: workspace.workspaceId,
        title: customTitle,
      });

      // The header shows the custom title verbatim (a plain static title), never a
      // branch name, and the branch switcher does not live in the header.
      const headerTitle = page
        .getByTestId("workspace-header-title")
        .filter({ visible: true })
        .first();
      await expect(headerTitle).toHaveText(customTitle, { timeout: 30_000 });
      await expectNoBranchSwitcherInWorkspaceHeader(page);

      // The diff panel's switcher tracks the real branch ("main"), not the title,
      // and switching it checks out the real branch on disk.
      await openChangesPanel(page);
      await expectWorkspaceBranch(page, "main");
      await switchBranchFromChangesPanel(page, { from: "main", to: "dev" });
      await expectWorkspaceBranch(page, "dev");

      // The custom title is unaffected by the branch switch.
      await expect(headerTitle).toHaveText(customTitle, { timeout: 30_000 });

      await expect
        .poll(
          async () =>
            (await readWorktreeBranchInfo({ worktreePath: workspace.repoPath })).currentBranch,
          { timeout: 30_000 },
        )
        .toBe("dev");
    } finally {
      await workspace.cleanup();
    }
  });

  test("the Changes panel names the base branch beside the current one and records another", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const serverId = getServerId();
    const workspace = await seedWorkspace({
      repoPrefix: "base-branch-",
      repo: { branches: ["main", "dev"] },
    });

    try {
      await gotoAppShell(page);
      await waitForSidebarHydration(page);
      await switchWorkspaceViaSidebar({ page, serverId, workspaceId: workspace.workspaceId });

      await openChangesPanel(page);
      await expectWorkspaceBranch(page, "main");
      await expectBaseBranch(page, "main");

      await setBaseBranchFromChangesPanel(page, { from: "main", to: "dev" });

      await expectBaseBranch(page, "dev");
      // Choosing a base leaves the checked-out branch alone.
      await expectWorkspaceBranch(page, "main");
      await expect
        .poll(() => readRecordedBaseBranch(workspace.repoPath), { timeout: 30_000 })
        .toBe("dev");

      // The Git panel summarizes the comparison but no longer offers to change its base.
      await page.getByTestId("changes-primary-cta-caret").filter({ visible: true }).first().click();
      const panel = page.getByTestId("changes-primary-cta-menu");
      await expect(panel).toBeVisible({ timeout: 30_000 });
      await expect(panel.getByTestId("changes-git-summary-branch")).toHaveText("main → dev");
      await expect(page.getByTestId("changes-base-branch-trigger")).toHaveCount(0);
    } finally {
      await workspace.cleanup();
    }
  });
});
