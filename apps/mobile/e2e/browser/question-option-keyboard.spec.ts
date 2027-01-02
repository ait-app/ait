import { expect, test } from "../support/fixtures";
import { openAgentRoute } from "../support/helpers/mock-agent";
import { seedWorkspace } from "../support/helpers/seed-client";

// The global shortcut listener sees every key first. Space is the default key for muting voice
// mode, so this runs in the real client: a component test cannot show that the key arrives.
for (const key of ["Enter", "Space"] as const) {
  test(`${key} selects the focused question option`, async ({ page }) => {
    const workspace = await seedWorkspace({ repoPrefix: "question-option-keyboard-" });
    try {
      const agent = await workspace.client.createAgent({
        provider: "codex",
        model: "offline-model",
        cwd: workspace.workspaceDirectory,
        workspaceId: workspace.workspaceId,
        title: "Question option keyboard",
        initialPrompt: "permit-question",
      });
      await openAgentRoute(page, { agentId: agent.id, workspaceId: workspace.workspaceId });
      const card = page.getByTestId("question-form-card");
      await expect(card).toBeVisible();
      const option = card.getByRole("radio", { name: "first", exact: true });
      await option.focus();

      await page.keyboard.press(key);

      await expect(option).toHaveAttribute("aria-checked", "true");
    } finally {
      await workspace.cleanup();
    }
  });
}
