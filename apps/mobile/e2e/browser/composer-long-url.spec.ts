import { expect, test } from "../support/fixtures";
import { composerLocator, expectComposerVisible } from "../support/helpers/composer";
import { openAgentRoute } from "../support/helpers/mock-agent";
import { seedWorkspace } from "../support/helpers/seed-client";

const url = "https://example.com/reports/2026/quarter-4/regional/sales-by-team/summary.html#q4";
const edited = url.replace("quarter-4", "quarter-3");

test("a long URL is shown in full and marked in the composer, and sent as edited", async ({
  page,
}) => {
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
    const marks = page.locator("[data-composer-link-highlights] span");

    await test.step("keep every character of a pasted URL and keep typing after it", async () => {
      await expect(composer).toBeEditable({ timeout: 30_000 });
      await composer.click();
      await page.keyboard.type("read ");
      // One insertion at the caret, as a paste makes.
      await page.keyboard.insertText(url);
      await expect(composer).toHaveValue(`read ${url}`);
      await page.keyboard.type(" now");
      await expect(composer).toHaveValue(`read ${url} now`);
    });

    await test.step("draw the URL, and nothing else in the draft, in link colour", async () => {
      await expect(marks).toHaveText([url]);
      const colors = await marks.first().evaluate((mark) => ({
        link: getComputedStyle(mark).color,
        text: getComputedStyle(mark.parentElement as HTMLElement).color,
      }));
      expect(colors.link).not.toBe(colors.text);
    });

    await test.step("edit the middle of the URL in place", async () => {
      const start = "read ".length + url.indexOf("quarter-4");
      await composer.evaluate(
        (element, range) =>
          (element as HTMLTextAreaElement).setSelectionRange(range.start, range.end),
        { start, end: start + "quarter-4".length },
      );
      await page.keyboard.type("quarter-3");
      await expect(composer).toHaveValue(`read ${edited} now`);
      await expect(marks).toHaveText([edited]);
    });

    await test.step("send the URL as it was edited", async () => {
      await composer.press("Enter");
      await expect(page.getByText(`Echo: read ${edited} now`, { exact: true })).toBeVisible({
        timeout: 30_000,
      });
      await expect(composer).toHaveValue("");
      await expect(marks).toHaveCount(0);
    });

    await test.step("show the sent URL as a link chip", async () => {
      const chip = page
        .getByTestId("user-message")
        .getByRole("link", { name: edited, exact: true });
      await expect(chip).toBeVisible();
      await expect(chip).toHaveAttribute("data-link-chip", "");
    });
  } finally {
    await workspace.cleanup();
  }
});
