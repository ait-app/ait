import { execSync } from "node:child_process";
import { rm } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import {
  archiveLocalWorkspaceFromDaemon,
  connectNewWorkspaceDaemonClient,
  expectNewWorkspaceProjectSelected,
  openNewWorkspaceComposer,
  openProjectViaDaemon,
} from "../support/helpers/new-workspace";
import { createTempDirectory, createTempGitRepo } from "../support/helpers/workspace";
import { waitForSidebarHydration } from "../support/helpers/workspace-ui";

// The isolation levels follow what the selected project directory holds when it is selected.
// The kind the host recorded when the project was added goes stale: a plain directory can
// become a repository, and a repository can lose its `.git`.
test.describe("New workspace isolation detection", () => {
  let client: Awaited<ReturnType<typeof connectNewWorkspaceDaemonClient>>;
  const localWorkspaceIds = new Set<string>();

  test.describe.configure({ timeout: 240_000 });

  test.beforeEach(async () => {
    client = await connectNewWorkspaceDaemonClient();
  });

  test.afterEach(async () => {
    if (client) {
      for (const workspaceId of localWorkspaceIds) {
        await archiveLocalWorkspaceFromDaemon(client, workspaceId).catch(() => undefined);
      }
    }
    localWorkspaceIds.clear();
    await client?.close().catch(() => undefined);
  });

  // The project's key can change with its Git state, so the option is found by its name.
  async function selectProjectByName(page: Page, projectDisplayName: string): Promise<void> {
    await page.getByTestId("new-workspace-project-picker-trigger").click();
    const option = page
      .locator('[data-testid^="new-workspace-project-picker-option-"]')
      .filter({ hasText: projectDisplayName });
    await expect(option).toBeVisible({ timeout: 30_000 });
    await option.click();
    await expectNewWorkspaceProjectSelected(page, projectDisplayName);
  }

  // Needs a host that offers the read-only level (macOS and Linux): a directory with nothing
  // but Local to choose has no isolation control to open.
  async function expectIsolationLevels(page: Page, input: { worktree: boolean }): Promise<void> {
    const trigger = page.getByTestId("workspace-create-isolation-trigger");
    await expect(trigger).toBeVisible({ timeout: 30_000 });
    await trigger.click();
    const local = page.getByTestId("workspace-create-isolation-local");
    await expect(local).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("workspace-create-isolation-readonly")).toBeVisible();
    // The list follows the directory once its new status arrives.
    await expect(page.getByTestId("workspace-create-isolation-worktree")).toHaveCount(
      input.worktree ? 1 : 0,
      { timeout: 30_000 },
    );
    await local.click();
    await expect(local).toHaveCount(0);
  }

  function initRepository(directory: string, input: { commit: boolean }): void {
    execSync("git init -b main", { cwd: directory, stdio: "ignore" });
    if (!input.commit) return;
    execSync(
      'git -c user.email=e2e@paseo.test -c user.name="Paseo E2E" -c commit.gpgsign=false commit --allow-empty -m "Initial commit"',
      { cwd: directory, stdio: "ignore" },
    );
  }

  async function removeRepository(directory: string): Promise<void> {
    await rm(path.join(directory, ".git"), { recursive: true, force: true });
  }

  test("offers worktree levels only while the selected directory can host one", async ({
    page,
  }) => {
    const plain = await createTempDirectory("isolation-plain-");
    const repo = await createTempGitRepo("isolation-repo-");

    try {
      const plainProject = await openProjectViaDaemon(client, plain.path);
      localWorkspaceIds.add(plainProject.workspaceId);
      const repoProject = await openProjectViaDaemon(client, repo.path);
      localWorkspaceIds.add(repoProject.workspaceId);

      await gotoAppShell(page);
      await waitForSidebarHydration(page);

      await openNewWorkspaceComposer(page, plainProject);
      await expectIsolationLevels(page, { worktree: false });
      await selectProjectByName(page, repoProject.projectDisplayName);
      await expectIsolationLevels(page, { worktree: true });

      // Every check below starts from the opposite list, so it passes only once the list
      // reflects what the directory holds now. The plain directory becomes a repository with a
      // commit; the repository is replaced by a new one with no commit to branch from.
      initRepository(plain.path, { commit: true });
      await removeRepository(repo.path);
      initRepository(repo.path, { commit: false });

      await selectProjectByName(page, plainProject.projectDisplayName);
      await expectIsolationLevels(page, { worktree: true });
      await selectProjectByName(page, repoProject.projectDisplayName);
      await expectIsolationLevels(page, { worktree: false });

      // The directory stops being a repository at all.
      await removeRepository(plain.path);
      await selectProjectByName(page, plainProject.projectDisplayName);
      await expectIsolationLevels(page, { worktree: false });

      // The list also follows after picking the project that is already selected.
      initRepository(plain.path, { commit: true });
      await selectProjectByName(page, plainProject.projectDisplayName);
      await expectIsolationLevels(page, { worktree: true });
    } finally {
      await plain.cleanup();
      await repo.cleanup();
    }
  });
});
