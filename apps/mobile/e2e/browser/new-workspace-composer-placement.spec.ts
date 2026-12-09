import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { openNewWorkspaceComposer } from "../support/helpers/new-workspace";
import { seedWorkspace, type SeededWorkspace } from "../support/helpers/seed-client";
import { waitForSidebarHydration } from "../support/helpers/workspace-ui";

// The model browser opens upward from the composer's bottom bar. It is at most 400 tall,
// sits 5 above its trigger and keeps 16 clear of the window edge.
const TALLEST_MODEL_BROWSER_REACH = 400 + 5 + 16;
// The desktop app's default window size.
const DEFAULT_DESKTOP_WINDOW = { width: 1200, height: 800 };

test.describe("New workspace composer placement", () => {
  let workspace: SeededWorkspace;

  test.beforeEach(async () => {
    workspace = await seedWorkspace({ repoPrefix: "new-workspace-placement-" });
  });

  test.afterEach(async () => {
    await workspace?.cleanup();
  });

  test("a full recent list leaves the model browser room above the composer", async ({ page }) => {
    // Each navigation parses the unminified Metro bundle, which is slow on CI runners.
    test.setTimeout(120_000);
    for (const title of ["first", "second", "third"]) {
      await workspace.client.createAgent({
        provider: "codex",
        model: "offline-model",
        cwd: workspace.repoPath,
        workspaceId: workspace.workspaceId,
        title: `Recent ${title}`,
      });
    }
    await page.setViewportSize(DEFAULT_DESKTOP_WINDOW);
    await gotoAppShell(page);
    await waitForSidebarHydration(page);
    await openNewWorkspaceComposer(page, {
      projectKey: workspace.projectKey,
      projectDisplayName: workspace.projectDisplayName,
    });

    const recent = page.getByTestId("new-workspace-recent");
    const modelTrigger = page
      .getByTestId("combined-model-selector")
      .filter({ visible: true })
      .first();
    // The list under the composer is part of the centred block, so wait for all of it.
    await expect(recent.getByRole("button")).toHaveCount(3, { timeout: 30_000 });
    await expect(modelTrigger).toBeVisible({ timeout: 30_000 });

    const [triggerBox, recentBox] = await Promise.all([
      modelTrigger.boundingBox(),
      recent.boundingBox(),
    ]);
    expect(triggerBox).not.toBeNull();
    expect(recentBox).not.toBeNull();
    expect(triggerBox!.y).toBeGreaterThanOrEqual(TALLEST_MODEL_BROWSER_REACH);
    expect(recentBox!.y + recentBox!.height).toBeLessThanOrEqual(DEFAULT_DESKTOP_WINDOW.height);
  });
});
