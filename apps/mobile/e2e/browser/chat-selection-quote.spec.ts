import { expect, test } from "../support/fixtures";
import { composerLocator, submitMessage } from "../support/helpers/composer";
import { openAgentRoute } from "../support/helpers/mock-agent";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";

test("right-clicking a selected passage quotes it into the composer", async ({ page }) => {
  // Each navigation parses the unminified Metro bundle, which is slow on CI runners.
  test.setTimeout(120_000);
  const workspace = await seedWorkspace({ repoPrefix: "ait-chat-quote-" });
  try {
    const agent = await workspace.client.createAgent({
      provider: "codex",
      model: "offline-model",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title: "Quote a selection",
    });

    await page.goto("/");
    await expect(
      page.getByTestId(`sidebar-workspace-row-${getServerId()}:${workspace.workspaceId}`),
    ).toBeVisible({ timeout: 30_000 });
    await openAgentRoute(page, { workspaceId: workspace.workspaceId, agentId: agent.id });

    // The offline provider echoes the prompt, so the reply is Markdown this test chose.
    await submitMessage(page, "Use **the cache** here");
    const reply = page.getByTestId("assistant-message").filter({ hasText: "Echo:" });
    await expect(reply).toBeVisible({ timeout: 30_000 });
    const composer = composerLocator(page);
    await composer.fill("About this part:");

    // A triple click selects the paragraph; the right click lands inside that selection.
    await reply.getByText("the cache").click({ clickCount: 3 });
    await reply.getByText("the cache").click({ button: "right" });
    await page.getByTestId("chat-selection-quote").click();

    await expect(composer).toHaveValue("About this part:\n\n> Echo: Use **the cache** here\n\n");
    await expect(composer).toBeFocused();
    await expect(page.getByTestId("chat-selection-quote")).toHaveCount(0);
  } finally {
    await workspace.cleanup();
  }
});
