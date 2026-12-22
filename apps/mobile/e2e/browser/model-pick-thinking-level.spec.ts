import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "../support/fixtures";
import { expectComposerVisible } from "../support/helpers/composer";
import { connectDaemonClient } from "../support/helpers/daemon-client-loader";
import { clickNewChat, gotoWorkspace } from "../support/helpers/launcher";
import { openAgentRoute } from "../support/helpers/mock-agent";
import { seedWorkspace, type SeededWorkspace } from "../support/helpers/seed-client";

// Each navigation parses the unminified Metro bundle, which is slow on CI runners.
test.setTimeout(120_000);

function codexModel(id: string, displayName: string, efforts: string[], defaultEffort: string) {
  return {
    id,
    model: id,
    displayName,
    isDefault: id === "offline-model",
    hidden: false,
    supportedReasoningEfforts: efforts.map((reasoningEffort) => ({ reasoningEffort })),
    defaultReasoningEffort: defaultEffort,
    serviceTiers: [],
  };
}

// One model with a single level, two with a choice of levels.
async function seedModels(workspace: SeededWorkspace) {
  await writeFile(
    path.join(workspace.repoPath, "speed-models.json"),
    JSON.stringify({
      data: [
        codexModel("offline-model", "Offline model", ["high"], "high"),
        codexModel("offline-wide", "Offline wide", ["low", "medium", "high"], "medium"),
        codexModel("offline-deep", "Offline deep", ["low", "high"], "high"),
      ],
      nextCursor: null,
    }),
  );
}

function picker(page: Page) {
  return page.getByTestId("combobox-desktop-container");
}

function level(page: Page, id: string) {
  return picker(page).getByTestId(`agent-thinking-option-${id}`);
}

async function openPicker(page: Page) {
  await page.getByTestId("combined-model-selector").filter({ visible: true }).first().click();
  await expect(picker(page)).toBeVisible();
  const providerRow = picker(page).getByTestId("model-provider-codex");
  const modelRow = picker(page).getByTestId("model-row-codex-offline-model");
  await expect(providerRow.or(modelRow)).toBeVisible({ timeout: 30_000 });
  if (await providerRow.isVisible()) await providerRow.click();
  await expect(modelRow).toBeVisible();
}

async function pickModel(page: Page, modelId: string) {
  await picker(page).getByTestId(`model-row-codex-${modelId}`).click();
}

async function expectTrigger(page: Page, model: string, detail: string) {
  const trigger = page.getByTestId("combined-model-selector").filter({ visible: true }).first();
  await expect(trigger).toContainText(model);
  await expect(trigger.getByTestId("combined-model-detail")).toHaveText(`· ${detail}`);
}

test.describe("Model pick and thinking level in the desktop picker", () => {
  let workspace: SeededWorkspace;
  let client: DaemonClient;

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    workspace = await seedWorkspace({ repoPrefix: "model-pick-thinking-" });
    await seedModels(workspace);
    client = await connectDaemonClient<DaemonClient>({ clientIdPrefix: "model-pick-thinking" });
  });

  test.afterEach(async () => {
    await client?.close();
    await workspace?.cleanup();
  });

  test("a running agent's picker waits for the level of a model that offers several", async ({
    page,
  }) => {
    const agent = await workspace.client.createAgent({
      provider: "codex",
      model: "offline-model",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title: "Model pick thinking level",
    });
    const config = async () => {
      const snapshot = (await client.fetchAgent(agent.id))?.agent;
      return { model: snapshot?.model, thinking: snapshot?.thinkingOptionId ?? null };
    };
    await openAgentRoute(page, { workspaceId: workspace.workspaceId, agentId: agent.id });
    await expectComposerVisible(page);

    await test.step("the model is applied, the levels become the new model's, and one closes it", async () => {
      await openPicker(page);
      await pickModel(page, "offline-wide");
      await expect.poll(async () => (await config()).model).toBe("offline-wide");
      await expect(picker(page)).toBeVisible();
      await expect(picker(page).getByTestId("model-row-codex-offline-wide")).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(level(page, "low")).toBeVisible();
      await expect(level(page, "medium")).toHaveAttribute("aria-selected", "true");
      await level(page, "low").click();
      await expect(picker(page)).toHaveCount(0);
      await expect.poll(config).toEqual({ model: "offline-wide", thinking: "low" });
      await expectTrigger(page, "Offline wide", "Low");
    });

    await test.step("a press on the level in force accepts it", async () => {
      await openPicker(page);
      await pickModel(page, "offline-deep");
      await expect.poll(async () => (await config()).model).toBe("offline-deep");
      await expect(level(page, "medium")).toHaveCount(0);
      await expect(level(page, "low")).toHaveAttribute("aria-selected", "true");
      await level(page, "low").click();
      await expect(picker(page)).toHaveCount(0);
      await expect.poll(config).toEqual({ model: "offline-deep", thinking: "low" });
    });

    await test.step("dismissing keeps the model with the level it came with", async () => {
      await openPicker(page);
      await pickModel(page, "offline-wide");
      await expect.poll(async () => (await config()).model).toBe("offline-wide");
      await expect(picker(page)).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(picker(page)).toHaveCount(0);
      await expectTrigger(page, "Offline wide", "Low");
    });

    await test.step("a level chosen on its own leaves the picker open", async () => {
      await openPicker(page);
      await level(page, "high").click();
      await expect.poll(config).toEqual({ model: "offline-wide", thinking: "high" });
      await expect(picker(page)).toBeVisible();
      await expect(level(page, "high")).toHaveAttribute("aria-selected", "true");
    });

    await test.step("the model already selected, or one with a single level, closes at once", async () => {
      await pickModel(page, "offline-wide");
      await expect(picker(page)).toHaveCount(0);
      await openPicker(page);
      await pickModel(page, "offline-model");
      await expect(picker(page)).toHaveCount(0);
      await expect.poll(async () => (await config()).model).toBe("offline-model");
      await expectTrigger(page, "Offline model", "High");
    });
  });

  test("a draft's picker waits for the level of a model that offers several", async ({ page }) => {
    await gotoWorkspace(page, workspace.workspaceId);
    await clickNewChat(page);
    await expectComposerVisible(page);
    await expectTrigger(page, "Offline model", "High");

    await openPicker(page);
    await pickModel(page, "offline-wide");
    await expect(picker(page)).toBeVisible();
    await expect(level(page, "medium")).toHaveAttribute("aria-selected", "true");
    await level(page, "high").click();
    await expect(picker(page)).toHaveCount(0);
    await expectTrigger(page, "Offline wide", "High");

    await openPicker(page);
    await pickModel(page, "offline-model");
    await expect(picker(page)).toHaveCount(0);
    await expectTrigger(page, "Offline model", "High");
  });
});
