import path from "node:path";
import type { Page } from "@playwright/test";
import { buildHostWorkspaceRoute } from "@/utils/host-routes";
import { expect, test } from "../support/fixtures";
import { repoRoot } from "../support/helpers/ait-daemon";
import { expectComposerEditable, submitMessage } from "../support/helpers/composer";
import {
  chooseQuestionOption,
  continueToNextQuestion,
  expectCurrentQuestion,
  fillQuestionAnswer,
  submitQuestionAnswers,
  waitForQuestionPrompt,
} from "../support/helpers/questions";
import { getServerId } from "../support/helpers/server-id";

// The offline ACP peers of the Rust adapter tests send the question forms of the native CLIs.
test.use({
  e2eDaemonEnvironment: {
    AIT_SERVER_ANTIGRAVITY_BIN: path.join(
      repoRoot,
      "crates/provider/antigravity/src/tests/fixtures/acp.py",
    ),
    AIT_SERVER_MINIMAX_CODE_BIN: path.join(
      repoRoot,
      "crates/provider/minimax/src/tests/fixtures/acp.py",
    ),
  },
});

// Set AIT_E2E_SCREENSHOT_DIR to keep a picture of each card, as the real-provider specs do.
async function screenshot(page: Page, name: string): Promise<void> {
  const directory = process.env.AIT_E2E_SCREENSHOT_DIR;
  if (directory) await page.screenshot({ path: path.join(directory, `${name}.png`) });
}

test("Antigravity ask_question opens the question card and returns the answers", async ({
  page,
  withWorkspace,
  e2eWorkerClient,
}) => {
  const workspace = await withWorkspace({ prefix: "antigravity-question-" });
  const agent = await e2eWorkerClient.createAgent({
    provider: "antigravity",
    cwd: workspace.repoPath,
    workspaceId: workspace.workspaceId,
    title: "Antigravity question",
  });
  const route = buildHostWorkspaceRoute(getServerId(), workspace.workspaceId);
  await page.goto(`${route}?open=${encodeURIComponent(`agent:${agent.id}`)}`);
  await expectComposerEditable(page);
  await submitMessage(page, "question");

  await waitForQuestionPrompt(page);
  const card = page.getByTestId("question-form-card");
  await expect(card.getByRole("tab")).toHaveText(["Q1", "Q2", "Q3"]);
  await screenshot(page, "antigravity-question");
  await expectCurrentQuestion(page, { index: 1, total: 3, question: "Which database?" });
  await chooseQuestionOption(page, "SQLite");
  await expectCurrentQuestion(page, { index: 2, total: 3, question: "Which tools?" });
  await chooseQuestionOption(page, "Rust");
  await chooseQuestionOption(page, "Nix");
  await continueToNextQuestion(page);
  await fillQuestionAnswer(page, { question: "What should it be called?", answer: "ait" });
  await submitQuestionAnswers(page);

  const finished = await e2eWorkerClient.waitForFinish(agent.id, 30_000);
  expect(finished.status).toBe("idle");
  expect(finished.final?.lastError).toBeFalsy();
  await expect(page.getByTestId("assistant-message").last()).toContainText(
    "question accept q1=opt-lite q2=opt-rust+opt-nix q3_other=ait",
  );
});

test("MiniMax Code ask_user opens the question card and returns the answers", async ({
  page,
  withWorkspace,
  e2eWorkerClient,
}) => {
  const workspace = await withWorkspace({ prefix: "minimax-question-" });
  const agent = await e2eWorkerClient.createAgent({
    provider: "minimax-code",
    cwd: workspace.repoPath,
    workspaceId: workspace.workspaceId,
    title: "MiniMax Code question",
  });
  const route = buildHostWorkspaceRoute(getServerId(), workspace.workspaceId);
  await page.goto(`${route}?open=${encodeURIComponent(`agent:${agent.id}`)}`);
  await expectComposerEditable(page);
  await submitMessage(page, "ask-user");

  await waitForQuestionPrompt(page);
  const card = page.getByTestId("question-form-card");
  await expect(card.getByRole("tab")).toHaveText(["Storage", "Language"]);
  await screenshot(page, "minimax-question");
  await expectCurrentQuestion(page, { index: 1, total: 2, question: "Which database?" });
  await chooseQuestionOption(page, "Postgres");
  await fillQuestionAnswer(page, { question: "Which language?", answer: "Zig" });
  await submitQuestionAnswers(page);

  const finished = await e2eWorkerClient.waitForFinish(agent.id, 30_000);
  expect(finished.status).toBe("idle");
  expect(finished.final?.lastError).toBeFalsy();
  await expect(page.getByTestId("assistant-message").last()).toContainText("Postgres, Zig");
});
