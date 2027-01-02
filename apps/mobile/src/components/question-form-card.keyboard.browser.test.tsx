import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { PendingPermission } from "@/types/shared";
import { QuestionFormCard } from "./question-form-card";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

function permissionFor(multiSelect: boolean): PendingPermission {
  return {
    key: "agent:question",
    agentId: "agent",
    request: {
      id: "question",
      provider: "codex",
      name: "request_user_input",
      kind: "question",
      input: {
        questions: [
          {
            header: "Runtime",
            question: "Choose a runtime",
            options: [{ label: "Rust" }, { label: "Python" }],
            multiSelect,
          },
        ],
      },
    },
  };
}

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { value: true, configurable: true });
let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.replaceChildren();
});

async function renderCard(multiSelect: boolean) {
  const host = document.createElement("div");
  host.style.width = "720px";
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <QuestionFormCard
        permission={permissionFor(multiSelect)}
        onRespond={vi.fn()}
        isResponding={false}
      />,
    );
  });
}

// Runs in a real browser: react-native-web decides which keys press an element from its role,
// and jsdom would not show that Space is left out for a radio and a checkbox.
it.each([
  ["radio", "{Enter}"],
  ["radio", " "],
  ["checkbox", "{Enter}"],
  ["checkbox", " "],
] as const)("selects a focused %s option with the %j key", async (role, key) => {
  await renderCard(role === "checkbox");
  const option = page.getByRole(role, { name: "Python" });
  (option.element() as HTMLElement).focus();
  expect(document.activeElement).toBe(option.element());

  await userEvent.keyboard(key);

  await expect.element(option).toHaveAttribute("aria-checked", "true");
});
