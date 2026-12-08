import { expect, test } from "../support/fixtures";
import { composerLocator, expectComposerVisible } from "../support/helpers/composer";
import { openAgentRoute } from "../support/helpers/mock-agent";
import { seedWorkspace } from "../support/helpers/seed-client";

const head = "https://example.com/reports/2026";
const url = `${head}/quarter-4/regional/sales-by-team/summary.html#q4`;
const short = `${head}…/summary.html#q4`;

test("a long URL is shown short and marked in the composer, and sent in full", async ({ page }) => {
  // Each navigation parses the unminified Metro bundle, which is slow on CI runners.
  test.setTimeout(120_000);
  const workspace = await seedWorkspace({ repoPrefix: "composer-long-url-" });

  try {
    // The offline Codex fixture answers with the prompt it received.
    const agent = await workspace.client.createAgent({
      provider: "codex",
      model: "offline-model",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title: "Composer long URL",
    });
    await openAgentRoute(page, { workspaceId: workspace.workspaceId, agentId: agent.id });
    await expectComposerVisible(page, { timeout: 60_000 });
    const composer = composerLocator(page);

    await test.step("collapse a pasted URL and keep typing after it", async () => {
      await expect(composer).toBeEditable({ timeout: 30_000 });
      await composer.click();
      await page.keyboard.type("read ");
      // One insertion at the caret, as a paste makes.
      await page.keyboard.insertText(url);
      await expect(composer).toHaveValue(`read ${short}`);
      await page.keyboard.type(" now");
      await expect(composer).toHaveValue(`read ${short} now`);
      // A chip is drawn behind the URL's text, and nothing else in the draft.
      await expect(page.locator("[data-composer-link-highlights] span")).toHaveText([short]);
    });

    await test.step("undo and redo the paste", async () => {
      await composer.press("ControlOrMeta+z");
      await expect(composer).toHaveValue(`read ${short}`);
      await composer.press("ControlOrMeta+z");
      await expect(composer).toHaveValue("read ");
      await composer.press("ControlOrMeta+Shift+z");
      await expect(composer).toHaveValue(`read ${short}`);
    });

    await test.step("send the full URL", async () => {
      await composer.press("Enter");
      await expect(page.getByText(`Echo: read ${url}`, { exact: true })).toBeVisible({
        timeout: 30_000,
      });
      await expect(composer).toHaveValue("");
      await expect(page.locator("[data-composer-link-highlights] span")).toHaveCount(0);
    });

    await test.step("show the sent URL as a link chip", async () => {
      const chip = page.getByTestId("user-message").getByRole("link", { name: url, exact: true });
      await expect(chip).toBeVisible();
      await expect(chip).toHaveAttribute("data-link-chip", "");
    });
  } finally {
    await workspace.cleanup();
  }
});
