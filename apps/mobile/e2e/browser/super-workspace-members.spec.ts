import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { buildProjectsSettingsRoute } from "@/utils/host-routes";
import { expect, test } from "../support/fixtures";
import { gotoWorkspace } from "../support/helpers/launcher";
import {
  connectNewWorkspaceDaemonClient,
  openProjectViaDaemon,
} from "../support/helpers/new-workspace";
import { getServerId } from "../support/helpers/server-id";
import { createTempGitRepo } from "../support/helpers/workspace";

const SUPER_GROUP = "sidebar-project-row-ait-super-workspace";

function localBranches(repo: string): string[] {
  return execFileSync("git", ["-C", repo, "branch", "--format=%(refname:short)"], {
    encoding: "utf8",
  })
    .split("\n")
    .filter(Boolean);
}

test.describe("Super workspace projects", () => {
  let client: Awaited<ReturnType<typeof connectNewWorkspaceDaemonClient>>;
  let first: { path: string; cleanup: () => Promise<void> };
  let second: { path: string; cleanup: () => Promise<void> };
  const leftovers = new Set<string>();

  test.describe.configure({ timeout: 180_000 });

  test.beforeEach(async () => {
    client = await connectNewWorkspaceDaemonClient();
    first = await createTempGitRepo("members-a-");
    // The lifecycle commands leave a file behind, so the test can wait for them.
    second = await createTempGitRepo("members-b-", {
      paseoConfig: {
        worktree: {
          setup: ["node -e \"require('fs').writeFileSync('setup-ran', '')\""],
          teardown: [
            "node -e \"require('fs').writeFileSync(require('path').join(process.env.AIT_SOURCE_CHECKOUT_PATH, 'teardown-ran'), '')\"",
          ],
        },
      },
    });
  });

  test.afterEach(async () => {
    for (const workspaceId of leftovers) {
      await client.archiveWorkspace(workspaceId).catch(() => undefined);
    }
    leftovers.clear();
    await client?.close().catch(() => undefined);
    await first?.cleanup().catch(() => undefined);
    await second?.cleanup().catch(() => undefined);
  });

  test("adds and removes a project in the workspace settings, and the group leaves with its last workspace", async ({
    page,
  }) => {
    const serverId = getServerId();
    const firstProject = await openProjectViaDaemon(client, first.path);
    const secondProject = await openProjectViaDaemon(client, second.path);
    const created = await client.createWorkspace({
      source: {
        kind: "super_workspace",
        projectIds: [firstProject.projectId],
        worktreeSlug: `members-otter-${Date.now()}`,
      },
    });
    const workspace = created.workspace;
    if (!workspace) throw new Error(created.error ?? "Failed to create a super workspace");
    leftovers.add(workspace.id);
    const branch = path.basename(workspace.workspaceDirectory);
    const secondCheckout = path.join(workspace.workspaceDirectory, path.basename(second.path));

    // Confirmations are `window.confirm` in a browser.
    const confirmations: string[] = [];
    page.on("dialog", (dialog) => {
      confirmations.push(dialog.message());
      void dialog.accept();
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await gotoWorkspace(page, workspace.id);
    await expect(page.getByTestId(SUPER_GROUP)).toBeVisible();
    // The group is not a project: it has no project menu.
    await expect(page.getByTestId("sidebar-project-kebab-ait-super-workspace")).toHaveCount(0);

    await page.getByTestId("workspace-header-menu-trigger").filter({ visible: true }).click();
    await page.getByTestId("workspace-header-open-settings").click();
    const section = page.getByTestId("super-workspace-projects");
    const firstRow = section.getByTestId(`super-workspace-project-${firstProject.projectId}`);
    const secondRow = section.getByTestId(`super-workspace-project-${secondProject.projectId}`);
    await expect(firstRow).toBeVisible();
    await expect(secondRow).toHaveCount(0);
    // The only project cannot be removed: archive the workspace instead.
    await expect(firstRow.getByRole("button")).toBeDisabled();

    await page.getByTestId("super-workspace-add-project").click();
    await page
      .getByTestId("combobox-desktop-container")
      .getByText(path.basename(second.path), { exact: true })
      .click();
    await expect(secondRow).toBeVisible({ timeout: 60_000 });
    await expect(secondRow).toContainText(branch);
    expect(existsSync(path.join(secondCheckout, "README.md"))).toBe(true);
    expect(localBranches(second.path)).toContain(branch);
    // Only the new member's setup runs, in its own checkout.
    await expect.poll(() => existsSync(path.join(secondCheckout, "setup-ran"))).toBe(true);
    await expect(firstRow.getByRole("button")).toBeEnabled({ timeout: 60_000 });

    await secondRow.getByRole("button").click();
    await expect(secondRow).toHaveCount(0, { timeout: 60_000 });
    expect(confirmations).toHaveLength(1);
    expect(confirmations[0]).toContain(path.basename(second.path));
    expect(confirmations[0]).toContain(branch);
    expect(existsSync(secondCheckout)).toBe(false);
    // Its teardown ran first, and the branch stays for the next time.
    expect(existsSync(path.join(second.path, "teardown-ran"))).toBe(true);
    expect(localBranches(second.path)).toContain(branch);
    await expect(firstRow.getByRole("button")).toBeDisabled();

    // Adding it back continues on the branch it left.
    await page.getByTestId("super-workspace-add-project").click();
    await page
      .getByTestId("combobox-desktop-container")
      .getByText(path.basename(second.path), { exact: true })
      .click();
    await expect(secondRow).toBeVisible({ timeout: 60_000 });
    expect(
      execFileSync("git", ["-C", secondCheckout, "branch", "--show-current"], {
        encoding: "utf8",
      }).trim(),
    ).toBe(branch);

    // The group is not listed as a project, even while it holds a workspace.
    await page.goto(buildProjectsSettingsRoute(serverId));
    await expect(page.getByTestId("projects-list")).toContainText(path.basename(first.path));
    await expect(page.getByTestId("projects-list")).not.toContainText("Super Workspaces");

    // With its last workspace archived, the group leaves the sidebar. Other specs share this
    // daemon, so that holds only when none of them has a super workspace open.
    await gotoWorkspace(page, firstProject.workspaceId);
    await expect(page.getByTestId(SUPER_GROUP)).toBeVisible();
    await client.archiveWorkspace(workspace.id);
    leftovers.delete(workspace.id);
    const remaining = (await client.fetchWorkspaces()).entries.filter(
      (entry) => entry.superWorkspace,
    );
    if (remaining.length === 0) {
      await expect(page.getByTestId(SUPER_GROUP)).toHaveCount(0, { timeout: 30_000 });
    }
  });
});
