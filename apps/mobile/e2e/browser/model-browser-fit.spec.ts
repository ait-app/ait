import type { Locator } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { openNewWorkspaceComposer } from "../support/helpers/new-workspace";
import { seedWorkspace, type SeededWorkspace } from "../support/helpers/seed-client";
import { waitForSidebarHydration } from "../support/helpers/workspace-ui";

function measureScroll(list: Locator) {
  return list.evaluate((node) => ({ content: node.scrollHeight, viewport: node.clientHeight }));
}

test.use({ e2eDaemonEnvironment: { AIT_E2E_SHORT_MODELS: "1", AIT_E2E_PI: "1" } });

test.describe("Desktop model browser height", () => {
  let workspace: SeededWorkspace;

  test.beforeEach(async () => {
    workspace = await seedWorkspace({ repoPrefix: "model-browser-fit-" });
  });

  test.afterEach(async () => {
    await workspace?.cleanup();
  });

  test("a short list shows whole above the thinking footer, without scrolling", async ({
    page,
  }) => {
    // Each navigation parses the unminified Metro bundle, which is slow on CI runners.
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1200, height: 800 });
    await gotoAppShell(page);
    await waitForSidebarHydration(page);
    await openNewWorkspaceComposer(page, {
      projectKey: workspace.projectKey,
      projectDisplayName: workspace.projectDisplayName,
    });
    const trigger = page.getByTestId("combined-model-selector").filter({ visible: true }).first();
    await expect(trigger).toBeVisible({ timeout: 30_000 });
    await trigger.click();
    const popup = page.getByTestId("combobox-desktop-container");
    await expect(popup).toBeVisible();
    await expect(popup.getByTestId("agent-thinking-selector")).toBeVisible();

    await test.step("one provider's models", async () => {
      const models = popup.getByTestId("compact-model-list");
      await expect(models.getByTestId("model-row-codex-offline-model")).toBeVisible();
      const scroll = await measureScroll(models);
      expect(scroll.content).toBeLessThanOrEqual(scroll.viewport);
    });

    await test.step("the provider list", async () => {
      await popup.getByTestId("sheet-header-back").click();
      const providers = popup.getByTestId("compact-provider-list");
      await expect(providers).toBeVisible();
      const scroll = await measureScroll(providers);
      expect(scroll.content).toBeLessThanOrEqual(scroll.viewport);
    });
  });
});
