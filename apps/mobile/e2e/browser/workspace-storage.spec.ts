import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { buildSettingsHostSectionRoute } from "@/utils/host-routes";
import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import {
  archiveWorkspaceFromDaemon,
  connectNewWorkspaceDaemonClient,
  createWorktreeViaDaemon,
  openProjectViaDaemon,
} from "../support/helpers/new-workspace";
import { getServerId } from "../support/helpers/server-id";
import { createTempGitRepo } from "../support/helpers/workspace";

const MIB = 1024 * 1024;

function row(page: Page, workspaceId: string) {
  return page.getByTestId(`workspace-storage-row-${workspaceId}`);
}

async function top(page: Page, workspaceId: string): Promise<number> {
  const bounds = await row(page, workspaceId).boundingBox();
  if (!bounds) throw new Error(`Storage row ${workspaceId} is not laid out`);
  return bounds.y;
}

test.describe("Host storage settings", () => {
  let client: Awaited<ReturnType<typeof connectNewWorkspaceDaemonClient>>;
  let repo: { path: string; cleanup: () => Promise<void> };
  const worktrees = new Set<string>();
  const leftovers = new Set<string>();

  test.describe.configure({ timeout: 120_000 });

  test.beforeEach(async () => {
    client = await connectNewWorkspaceDaemonClient();
    repo = await createTempGitRepo("storage-");
  });

  test.afterEach(async () => {
    for (const directory of worktrees) {
      await archiveWorkspaceFromDaemon(client, directory).catch(() => undefined);
    }
    worktrees.clear();
    for (const workspaceId of leftovers) {
      await client.archiveWorkspace(workspaceId).catch(() => undefined);
    }
    leftovers.clear();
    await client?.close().catch(() => undefined);
    await repo?.cleanup().catch(() => undefined);
  });

  test("measures every workspace, lists the largest first and archives from the list", async ({
    page,
  }, testInfo) => {
    const serverId = getServerId();
    const checkout = await openProjectViaDaemon(client, repo.path);
    const stamp = Date.now();
    const large = await createWorktreeViaDaemon(client, {
      cwd: repo.path,
      slug: `storage-large-${stamp}`,
    });
    worktrees.add(large.workspaceDirectory);
    const small = await createWorktreeViaDaemon(client, {
      cwd: repo.path,
      slug: `storage-small-${stamp}`,
    });
    worktrees.add(small.workspaceDirectory);
    // Written with content, so the filesystem allocates every block.
    await writeFile(path.join(large.workspaceDirectory, "build.bin"), Buffer.alloc(24 * MIB, 1));
    await writeFile(path.join(small.workspaceDirectory, "build.bin"), Buffer.alloc(6 * MIB, 1));

    // Confirmations are `window.confirm` in a browser.
    const confirmations: string[] = [];
    page.on("dialog", (dialog) => {
      confirmations.push(dialog.message());
      void dialog.accept();
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(buildSettingsHostSectionRoute(serverId, "storage"));
    const scan = page.getByTestId("workspace-storage-scan");
    await expect(scan).toBeEnabled({ timeout: 60_000 });
    await expect(page.getByTestId("settings-host-section-storage")).toBeVisible();

    await scan.click();
    await expect(page.getByTestId("workspace-storage-summary")).toContainText("in total", {
      timeout: 60_000,
    });
    await expect(page.getByTestId(`workspace-storage-size-${large.workspaceId}`)).toHaveText(
      /^2[4-5](\.\d)? MiB$/,
    );
    await expect(page.getByTestId(`workspace-storage-size-${small.workspaceId}`)).toHaveText(
      /^6(\.\d)? MiB$/,
    );
    await expect(row(page, checkout.workspaceId)).toContainText(
      "Archiving keeps these files on disk",
    );
    await expect(row(page, large.workspaceId)).not.toContainText("keeps these files");
    expect(await top(page, large.workspaceId)).toBeLessThan(await top(page, small.workspaceId));
    expect(await top(page, small.workspaceId)).toBeLessThan(await top(page, checkout.workspaceId));
    await page.screenshot({ path: testInfo.outputPath("storage-measured.png"), fullPage: true });

    // A phone shows the same list; every row keeps its size and its Archive button on screen.
    await page.setViewportSize({ width: 390, height: 844 });
    const archiveLarge = page.getByTestId(`workspace-storage-archive-${large.workspaceId}`);
    await expect(archiveLarge).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId(`workspace-storage-size-${large.workspaceId}`)).toBeInViewport({
      ratio: 1,
    });
    // With a row selected the header also says what that frees, and still fits.
    const selectLarge = page.getByTestId(`workspace-storage-select-${large.workspaceId}`);
    const archiveSelected = page.getByTestId("workspace-storage-archive-selected");
    await selectLarge.click();
    await expect(page.getByTestId("workspace-storage-frees")).toBeInViewport({ ratio: 1 });
    await expect(archiveSelected).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: testInfo.outputPath("storage-phone.png"), fullPage: true });
    await selectLarge.click();
    await page.setViewportSize({ width: 1280, height: 800 });

    // One Workspace from its row: the page says what goes, then the daemon deletes the worktree
    // it created.
    await page.getByTestId(`workspace-storage-archive-${small.workspaceId}`).click();
    await expect(row(page, small.workspaceId)).toHaveCount(0, { timeout: 30_000 });
    expect(confirmations).toHaveLength(1);
    expect(confirmations[0]).toMatch(
      new RegExp(`Archiving deletes \\S*storage-small-${stamp} and frees 6(\\.\\d)? MiB\\.`),
    );
    await expect.poll(() => existsSync(small.workspaceDirectory), { timeout: 30_000 }).toBe(false);
    await expect(row(page, large.workspaceId)).toBeVisible();

    // Several through the selection: here the remaining worktree and the user's own checkout.
    await page.getByTestId(`workspace-storage-select-${large.workspaceId}`).click();
    await page.getByTestId(`workspace-storage-select-${checkout.workspaceId}`).click();
    await expect(page.getByTestId("workspace-storage-frees")).toHaveText(
      /^Frees 2[4-5](\.\d)? MiB$/,
    );
    await expect(archiveSelected).toContainText("Archive selected (2)");
    await page.screenshot({ path: testInfo.outputPath("storage-selected.png"), fullPage: true });
    const before = confirmations.length;
    await archiveSelected.click();
    await expect(row(page, large.workspaceId)).toHaveCount(0, { timeout: 30_000 });
    await expect(row(page, checkout.workspaceId)).toHaveCount(0, { timeout: 30_000 });
    expect(confirmations.slice(before).join("\n")).toMatch(/Workspaces selected: 2/);
    expect(confirmations.slice(before).join("\n")).toMatch(/2[4-5](\.\d)? MiB is freed/);
    await expect.poll(() => existsSync(large.workspaceDirectory), { timeout: 30_000 }).toBe(false);
    // Archiving a Workspace on the user's own checkout leaves the checkout alone.
    expect(existsSync(path.join(repo.path, ".git"))).toBe(true);
    // Nothing stays selected. Other specs share this daemon, so the list need not be empty.
    await expect(page.getByTestId("workspace-storage-frees")).toHaveCount(0);
  });

  test("asks before the last workspace in a super workspace folder takes the folder with it", async ({
    page,
  }) => {
    const serverId = getServerId();
    const checkout = await openProjectViaDaemon(client, repo.path);
    const created = await client.createWorkspace({
      source: {
        kind: "super_workspace",
        projectIds: [checkout.projectId],
        worktreeSlug: `storage-otter-${Date.now()}`,
      },
    });
    const combined = created.workspace;
    const member = combined?.superWorkspace?.members[0];
    if (!combined || !member) {
      throw new Error(created.error ?? "Failed to create a super workspace");
    }
    leftovers.add(combined.id);
    const folder = combined.workspaceDirectory;
    // The member worktree opened as a Workspace of its own, then the super workspace archived:
    // the host keeps the folder for the Workspace still inside it.
    const opened = await client.createWorkspace({
      source: { kind: "directory", path: member.worktreeRoot },
      title: "Member only",
    });
    if (!opened.workspace) {
      throw new Error(opened.error ?? "Failed to open the member worktree");
    }
    const inner = opened.workspace;
    leftovers.add(inner.id);
    await client.archiveWorkspace(combined.id);
    expect(existsSync(folder)).toBe(true);

    const confirmations: string[] = [];
    let accept = false;
    page.on("dialog", (dialog) => {
      confirmations.push(dialog.message());
      void (accept ? dialog.accept() : dialog.dismiss());
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(buildSettingsHostSectionRoute(serverId, "storage"));
    const scan = page.getByTestId("workspace-storage-scan");
    await expect(scan).toBeEnabled({ timeout: 60_000 });
    await scan.click();
    await expect(page.getByTestId("workspace-storage-summary")).toContainText("in total", {
      timeout: 60_000,
    });
    await expect(row(page, combined.id)).toHaveCount(0);
    await expect(row(page, inner.id)).toContainText(
      "which is deleted when the last workspace in it is archived",
    );

    const archive = page.getByTestId(`workspace-storage-archive-${inner.id}`);
    await archive.click();
    await expect.poll(() => confirmations.length).toBe(1);
    // The host may spell the folder differently, through a resolved symlink.
    expect(confirmations[0]).toMatch(/Archiving deletes \S+ and frees/);
    expect(confirmations[0]).toContain(path.basename(folder));
    expect(confirmations[0]).toContain(
      "This is the last workspace in that folder, so everything in it is deleted",
    );
    // Declined: nothing is archived and the folder stays.
    await expect(row(page, inner.id)).toBeVisible();
    expect(existsSync(folder)).toBe(true);

    accept = true;
    await archive.click();
    await expect(row(page, inner.id)).toHaveCount(0, { timeout: 30_000 });
    await expect.poll(() => existsSync(folder), { timeout: 30_000 }).toBe(false);
  });
});
