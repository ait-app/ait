import type { DaemonClient } from "@ait/client/internal/daemon-client";
import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoWorkspace } from "../support/helpers/launcher";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";

async function enableExperimentalFeatures(page: Page): Promise<void> {
  await page.goto("/settings/about");
  const toggle = page.getByTestId("settings-experimental-features");
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
}

test("the sidebar Bots page lists the workspaces that have a Bot and opens their Bot tab", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const withBot = await seedWorkspace({ repoPrefix: "bots-page-with-", title: "Release helper" });
  const withoutBot = await seedWorkspace({ repoPrefix: "bots-page-without-", title: "No Bot" });
  const client = withBot.client as unknown as DaemonClient;
  const botRow = page.getByTestId(`bots-row-${getServerId()}:${withBot.workspaceId}`);
  const otherRow = page.getByTestId(`bots-row-${getServerId()}:${withoutBot.workspaceId}`);
  try {
    await client.botRequest("bot.setup.request", {
      workspaceId: withBot.workspaceId,
      execution: { provider: "codex", model: "offline-model", modeId: null, thinking: null },
    });

    // The row belongs to the experimental Bots feature.
    await gotoWorkspace(page, withoutBot.workspaceId);
    await expect(page.getByTestId("sidebar-schedules")).toBeVisible();
    await expect(page.getByTestId("sidebar-bots")).toHaveCount(0);
    await enableExperimentalFeatures(page);

    await gotoWorkspace(page, withoutBot.workspaceId);
    await page.getByTestId("sidebar-bots").click();
    await expect(page).toHaveURL(/\/bots$/);
    await expect(botRow).toBeVisible();
    await expect(botRow).toContainText("Release helper");
    await expect(botRow).toContainText("offline-model");
    await expect(page.getByTestId("bots-list")).toContainText("Active");
    await expect(otherRow).toHaveCount(0);

    // A paused Bot stays listed, marked as paused.
    await client.botRequest("bot.pause.request", { workspaceId: withBot.workspaceId });
    await page.reload();
    await expect(botRow).toBeVisible();
    await expect(page.getByTestId("bots-list")).toContainText("Paused");

    await botRow.click();
    await expect(page).toHaveURL(/\/workspace\//);
    await expect(page.getByTestId("bot-toggle-state")).toHaveAttribute("aria-checked", "false");
    await expect(page.getByTestId("workspace-tab-bot")).toHaveCount(0);
    await page.getByTestId("bot-toggle-state").click();
    await expect(page.getByTestId("bot-toggle-state")).toHaveAttribute("aria-checked", "true");
    await page.getByTestId("sidebar-bots").click();
    await expect(botRow).toContainText("Active");
    await botRow.click();
    await expect(page.getByTestId("workspace-bot-tab")).toBeVisible();

    // Restoring an old layout must not reopen a Bot paused on another client.
    await client.botRequest("bot.pause.request", { workspaceId: withBot.workspaceId });
    await page.reload();
    await page.getByTestId("workspace-header-menu-trigger").filter({ visible: true }).click();
    await page.getByTestId("workspace-header-open-settings").click();
    await expect(page.getByTestId("bot-toggle-state")).toHaveAttribute("aria-checked", "false");
    await expect(page.getByTestId("workspace-tab-bot")).toHaveCount(0);
  } finally {
    await withBot.cleanup();
    await withoutBot.cleanup();
  }
});
