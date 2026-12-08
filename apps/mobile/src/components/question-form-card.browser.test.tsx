import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { PendingPermission } from "@/types/shared";
import { QuestionFormCard } from "./question-form-card";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const question = "请提供 `joe/pdf2office` 的仓库地址。";
const description = "当前仓库需要 Reporter 权限。";
const permission: PendingPermission = {
  key: "agent:question",
  agentId: "agent",
  request: {
    id: "question",
    provider: "codex",
    name: "request_user_input",
    kind: "question",
    input: {
      questions: [{ header: "仓库权限", question, description, options: [], allowOther: true }],
    },
  },
};

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { value: true, configurable: true });
let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  window.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
});

it.each([
  ["question-form-current-question", question],
  ["question-form-current-description", description],
])("selects and copies %s inside the non-selectable agent panel", async (testId, text) => {
  const host = document.createElement("div");
  host.style.userSelect = "none";
  host.style.width = "720px";
  document.body.append(host);
  root = createRoot(host);
  const onRespond = vi.fn();
  await act(async () => {
    root!.render(
      <QuestionFormCard permission={permission} onRespond={onRespond} isResponding={false} />,
    );
  });

  expect(getComputedStyle(host).userSelect).toBe("none");
  await page.getByTestId(testId).tripleClick();
  expect(window.getSelection()?.toString().trim()).toBe(text);
  await userEvent.copy();
  await page.getByRole("textbox", { name: question }).click();
  await userEvent.paste();
  await expect.element(page.getByRole("textbox", { name: question })).toHaveValue(text);
  expect(onRespond).not.toHaveBeenCalled();
  await expect.element(page.getByTestId("question-form-card")).toBeVisible();
});
