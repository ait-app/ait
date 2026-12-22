import { writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "../support/fixtures";
import {
  readScrollMetrics,
  scrollChatAwayFromBottom,
} from "../support/helpers/agent-bottom-anchor";
import { openFileExplorer, openFileFromExplorer } from "../support/helpers/file-explorer";
import { openAgentRoute } from "../support/helpers/mock-agent";
import { seedWorkspace } from "../support/helpers/seed-client";

const LIGHT_FOREGROUND = "rgb(26, 26, 30)";
const LIGHT_BACKGROUND = "rgb(255, 255, 255)";

function longMessage(turn: number): string {
  const paragraphs = Array.from({ length: 12 }, (_, index) => `Paragraph ${turn}.${index}`);
  return [`Turn ${turn}`, ...paragraphs].join("\n\n");
}

test("a dark to light system switch keeps the reading position and typed text", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.emulateMedia({ colorScheme: "dark" });
  const workspace = await seedWorkspace({ repoPrefix: "system-theme-switch-" });
  try {
    await writeFile(
      path.join(workspace.repoPath, "code.ts"),
      Array.from({ length: 300 }, (_, index) => `export const value${index} = ${index};`).join(
        "\n",
      ),
    );
    const agent = await workspace.client.createAgent({
      provider: "codex",
      model: "offline-model",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title: "Theme switch",
    });
    for (let turn = 0; turn < 6; turn += 1) {
      await workspace.client.sendAgentMessage(agent.id, longMessage(turn));
      await workspace.client.waitForFinish(agent.id, 30_000);
    }

    await test.step("chat keeps its reading position", async () => {
      await openAgentRoute(page, { workspaceId: workspace.workspaceId, agentId: agent.id });
      await expect(page.getByTestId("assistant-message").last()).toBeVisible({ timeout: 30_000 });
      const before = await scrollChatAwayFromBottom(page, {
        deltaY: -900,
        minDistanceFromBottom: 300,
      });
      await page.emulateMedia({ colorScheme: "light" });
      await expect(page.getByTestId("assistant-message").last().locator("p").first()).toHaveCSS(
        "color",
        LIGHT_FOREGROUND,
      );
      await expect
        .poll(async () => Math.abs((await readScrollMetrics(page)).offsetY - before.offsetY))
        .toBeLessThanOrEqual(24);
    });

    await test.step("editor keeps its scroll position and an edit autosave has not written", async () => {
      await page.emulateMedia({ colorScheme: "dark" });
      await openFileExplorer(page);
      await openFileFromExplorer(page, "code.ts");
      const editor = page.getByTestId("file-source-editor");
      const content = editor.locator(".cm-content");
      const scroller = editor.locator(".cm-scroller");
      await expect(content).toBeVisible({ timeout: 30_000 });
      await content.click();
      await page.keyboard.press("ControlOrMeta+End");
      await page.keyboard.type("// typed just before the switch");
      const before = await scroller.evaluate((element) => element.scrollTop);
      expect(before).toBeGreaterThan(1000);

      await page.emulateMedia({ colorScheme: "light" });
      await expect(editor.locator(".cm-editor")).toHaveCSS("background-color", LIGHT_BACKGROUND);
      await expect(content).toContainText("// typed just before the switch");
      expect(await scroller.evaluate((element) => element.scrollTop)).toBe(before);
    });
  } finally {
    await workspace.cleanup();
  }
});
