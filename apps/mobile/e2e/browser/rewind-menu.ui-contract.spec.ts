import { randomUUID } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { repoRoot } from "../support/helpers/ait-daemon";
import { rejectRewind } from "../support/helpers/agent-timeline-gate";
import { seedWorkspace } from "../support/helpers/seed-client";
import type { Locator } from "@playwright/test";
import { expect, test, type Page } from "../support/fixtures";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import { scrollChatAwayFromBottom } from "../support/helpers/agent-bottom-anchor";
import {
  composerLocator,
  expectComposerDraft,
  expectComposerVisible,
  fillComposerDraft,
  submitMessage,
} from "../support/helpers/composer";
import { readReplicaCache, writeReplicaCache } from "../support/helpers/replica-cache-storage";

// The offline Claude Code fixture supports both conversation and file rewind.
const config = path.join(tmpdir(), "ait-rewind-claude-" + randomUUID());
test.use({
  e2eDaemonEnvironment: {
    AIT_SERVER_CLAUDE_BIN: path.join(
      repoRoot,
      "crates/provider/claude/tests/fixtures/claude_code.py",
    ),
    CLAUDE_CONFIG_DIR: config,
  },
});
test.afterAll(async () => {
  await rm(config, { recursive: true, force: true });
});

async function expectUserMessageCount(page: Page, expected: number): Promise<void> {
  await expect(page.getByTestId("user-message")).toHaveCount(expected);
}

function userMessage(page: Page, text: string): Locator {
  return page.getByTestId("user-message").filter({ hasText: text });
}

async function expectUserMessageVisible(page: Page, text: string): Promise<void> {
  await expect(userMessage(page, text)).toBeVisible();
}

async function selectRewindOption(page: Page, name: string): Promise<void> {
  const option = page.getByRole("menuitem", { name, exact: true });
  // Menus mount offscreen while their anchor and content are measured.
  await expect(option).toBeInViewport({ ratio: 1 });
  await option.click();
}

async function rewriteCachedMessageAsLegacyRow(
  page: Page,
  input: { prompt: string; agentId: string; workspaceId: string },
): Promise<void> {
  await expect
    .poll(async () => {
      const cache = await readReplicaCache(page);
      if (!cache) return false;
      for (const host of cache.hosts ?? []) {
        const hasAgent = host.agents.some(
          (agent) =>
            agent.snapshot &&
            typeof agent.snapshot === "object" &&
            Reflect.get(agent.snapshot, "id") === input.agentId,
        );
        const hasWorkspace = host.workspaces.some(
          (workspace) => workspace.id === input.workspaceId,
        );
        if (!hasAgent || !hasWorkspace) continue;
        for (const timeline of host.timelines) {
          for (const item of timeline.items ?? []) {
            if (
              timeline.agentId === input.agentId &&
              item.kind === "user_message" &&
              item.text === input.prompt &&
              item.messageId
            ) {
              return true;
            }
          }
        }
      }
      return false;
    })
    .toBe(true);

  const cache = await readReplicaCache(page);
  if (!cache) throw new Error("Replica cache was not persisted");
  const cachedMessage = cache.hosts
    ?.flatMap((host) => host.timelines.flatMap((timeline) => timeline.items ?? []))
    .find((item) => item.kind === "user_message" && item.text === input.prompt);
  if (!cachedMessage) throw new Error("Cached user message was not found");
  delete cachedMessage.messageId;
  await writeReplicaCache(page, cache);
}

async function waitForCurrentSubmissionExcludedFromCache(
  page: Page,
  prompt: string,
): Promise<void> {
  await expect
    .poll(async () => {
      const cache = await readReplicaCache(page);
      if (!cache) return false;
      return !cache.hosts
        ?.flatMap((host) => host.timelines.flatMap((timeline) => timeline.items ?? []))
        .some(
          (item) =>
            item.kind === "user_message" &&
            item.text === prompt &&
            typeof item.clientMessageId === "string" &&
            item.messageId === undefined,
        );
    })
    .toBe(true);
}

async function waitForCachedMessageWithoutProviderId(page: Page, prompt: string): Promise<void> {
  await expect
    .poll(async () => {
      const cache = await readReplicaCache(page);
      if (!cache) return false;
      return cache.hosts
        ?.flatMap((host) => host.timelines.flatMap((timeline) => timeline.items ?? []))
        .some(
          (item) =>
            item.kind === "user_message" && item.text === prompt && item.messageId === undefined,
        );
    })
    .toBe(true);
}

async function expectPendingSubmissionNotRestoredAfterReload(page: Page): Promise<void> {
  const prompt = "Keep this cached submission pending.";
  const gate = await installDaemonWebSocketGate(page);
  const session = await seedMockAgentWorkspace({
    repoPrefix: "rewind-current-cache-e2e-",
    title: "Current cache submission e2e",
  });

  try {
    await openAgentRoute(page, session);
    await expectComposerVisible(page);
    gate.holdNextClientRequest("agent.message.send.request");
    await submitMessage(page, prompt);
    await gate.waitForHeldClientRequest();
    await waitForCurrentSubmissionExcludedFromCache(page, prompt);
    await gate.drop();
    await page.reload();

    await expect(userMessage(page, prompt)).toHaveCount(0);
  } finally {
    gate.restore();
    await session.cleanup();
  }
}

test.describe("Rewind sheet", () => {
  test("does not restore a local-only submission from the display cache", async ({ page }) => {
    await expectPendingSubmissionNotRestoredAfterReload(page);
  });

  test("does not invent rewind identity for an ID-less cached message", async ({ page }) => {
    const prompt = "Restore this rewind identity from the legacy cache.";
    const gate = await installDaemonWebSocketGate(page);
    const session = await seedMockAgentWorkspace({
      repoPrefix: "rewind-cache-upgrade-e2e-",
      title: "Rewind cache upgrade e2e",
      initialPrompt: prompt,
    });

    try {
      await openAgentRoute(page, session);
      await expectUserMessageVisible(page, prompt);
      await gate.drop();
      await rewriteCachedMessageAsLegacyRow(page, {
        prompt,
        agentId: session.agentId,
        workspaceId: session.workspaceId,
      });
      await page.reload();
      await waitForCachedMessageWithoutProviderId(page, prompt);

      const restoredMessage = userMessage(page, prompt);
      await expect(restoredMessage).toBeVisible();
      await restoredMessage.hover();
      await expect(restoredMessage.getByTestId("rewind-menu-trigger")).toHaveCount(0);
    } finally {
      gate.restore();
      await session.cleanup();
    }
  });

  test("rewinds from a user message sheet option", async ({ page }) => {
    const retainedPrompt = "Keep this completed turn.";
    const firstPrompt = "Rewind to this user prompt.";
    const secondPrompt =
      "Prepare deleted rewind turn assistant content. " + "Long transcript. ".repeat(120);
    const replacementPrompt = "Show the replacement rewind turn.";
    const workspace = await seedWorkspace({ repoPrefix: "rewind-e2e-" });
    const checkpoint = path.join(workspace.repoPath, "tracked.txt");
    try {
      const agent = await workspace.client.createAgent({
        provider: "claude",
        model: "sonnet",
        cwd: workspace.repoPath,
        workspaceId: workspace.workspaceId,
        title: "Rewind e2e",
      });
      await openAgentRoute(page, { workspaceId: workspace.workspaceId, agentId: agent.id });
      await expectComposerVisible(page);

      // Rewind excludes the target prompt and everything after it.
      for (const prompt of [retainedPrompt, firstPrompt, secondPrompt]) {
        await submitMessage(page, prompt);
        await expectUserMessageVisible(page, prompt);
        await expect(page.getByTestId("assistant-message").last()).toContainText(
          "Claude: " + prompt,
        );
        expect((await workspace.client.waitForFinish(agent.id)).status).toBe("idle");
      }
      await expectUserMessageCount(page, 3);

      await scrollChatAwayFromBottom(page, {
        deltaY: -1800,
        minDistanceFromBottom: 300,
      });
      await userMessage(page, firstPrompt).getByText(firstPrompt, { exact: true }).hover();
      await userMessage(page, firstPrompt).getByTestId("rewind-menu-trigger").click();
      const rewindSheet = page.getByTestId("rewind-menu-content");
      await expect(rewindSheet).toBeVisible();
      await expect(
        rewindSheet.getByText("This action cannot be undone", { exact: true }),
      ).toBeVisible();
      await selectRewindOption(page, "Rewind conversation");

      await expect(page.getByTestId("rewind-menu-content")).toHaveCount(0);
      await expect(userMessage(page, secondPrompt)).toHaveCount(0);
      await expect(
        page.getByTestId("assistant-message").filter({ hasText: "Prepare deleted rewind turn" }),
      ).toHaveCount(0);
      await expectUserMessageVisible(page, retainedPrompt);
      await expectUserMessageCount(page, 1);
      await expectComposerDraft(page, firstPrompt);

      await submitMessage(page, replacementPrompt);
      await expectUserMessageVisible(page, replacementPrompt);
      await expect(page.getByTestId("assistant-message").last()).toContainText(
        "Claude: " + replacementPrompt,
      );
      expect((await workspace.client.waitForFinish(agent.id)).status).toBe("idle");
      await expect(userMessage(page, secondPrompt)).toHaveCount(0);
      await expect(
        page.getByTestId("assistant-message").filter({ hasText: "Prepare deleted rewind turn" }),
      ).toHaveCount(0);
      await expectUserMessageVisible(page, retainedPrompt);
      await expectUserMessageCount(page, 2);

      async function rewindFiles(
        mode: "Rewind files" | "Rewind conversation and files",
        draft: string,
      ) {
        await fillComposerDraft(page, draft);
        await composerLocator(page).evaluate((element) => element.blur());
        const message = userMessage(page, replacementPrompt);
        await message.getByText(replacementPrompt, { exact: true }).hover();
        await message.getByTestId("rewind-menu-trigger").click();
        await expect(rewindSheet).toBeVisible();
        await writeFile(checkpoint, "pending");
        await selectRewindOption(page, mode);
        await expect.poll(() => readFile(checkpoint, "utf8")).toBe("checkpoint restored");
        await expect(rewindSheet).toHaveCount(0);
      }
      for (const draft of ["", "Keep this human draft after rewind."]) {
        await rewindFiles("Rewind files", draft);
        await expectComposerDraft(page, draft);
        await expectUserMessageCount(page, 2);
      }

      await rewindFiles("Rewind conversation and files", "");
      await expectComposerDraft(page, replacementPrompt);
      await expectUserMessageCount(page, 1);
    } finally {
      await workspace.cleanup();
    }
  });

  test("surfaces rewind failures without crashing the page", async ({ page }) => {
    const firstPrompt = "emit 1 coalesced agent stream updates for failed rewind turn.";
    const rewindError = "No file checkpoint found for message rewind-failure-e2e.";
    const session = await seedMockAgentWorkspace({
      repoPrefix: "rewind-failure-e2e-",
      title: "Rewind failure e2e",
      initialPrompt: firstPrompt,
    });

    try {
      await rejectRewind(page, session.agentId, rewindError);
      await openAgentRoute(page, session);
      await expectComposerVisible(page);

      await expectUserMessageVisible(page, firstPrompt);

      await userMessage(page, firstPrompt).hover();
      await page.getByTestId("rewind-menu-trigger").first().click();
      const rewindSheet = page.getByTestId("rewind-menu-content");
      await expect(rewindSheet).toBeVisible();
      await expect(
        rewindSheet.getByText("This action cannot be undone", { exact: true }),
      ).toBeVisible();
      await page.getByTestId("rewind-menu-conversation").click();

      await expect(page.getByTestId("app-toast-message")).toHaveText(rewindError);
      await expect(page.getByText("Uncaught Error")).toHaveCount(0);

      await userMessage(page, firstPrompt).hover();
      await page.getByTestId("rewind-menu-trigger").first().click();
      await expect(page.getByTestId("rewind-menu-content")).toBeVisible();
    } finally {
      await session.cleanup();
    }
  });
});
