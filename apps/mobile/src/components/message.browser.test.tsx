import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { UserMessage } from "./message";

vi.mock("@/components/rewind/use-rewind-agent-mutation", () => ({
  useRewindAgentMutation: () => ({ rewindAgent: async () => undefined, isPending: false }),
}));

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { value: true, configurable: true });

let root: Root | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.replaceChildren();
});

// An agent notice quotes another agent's final message, cut at a character count, so it often
// carries a table whose cells hold paths that cannot wrap.
const NOTICE = [
  'Agent "Sync fixes" (f2e8625c) finished at 2026-12-23T03:42:47.095Z.',
  "Final message (first 2000 of 4682 chars; read the rest with agent_activity_read):",
  "12 of 13 items are fixed.",
  "",
  "| # | Commit | Changed files | Verification |",
  "|---|---|---|---|",
  "| 1 | `251b73f24` | `crates/filesystem/src/workspace_runtime/{watch.rs,reads.rs,watch/tests.rs}` | `cargo test -p filesystem --lib workspace_runtime`: 31 passed |",
  "| 2 | `9333bd8a7` | `crates/provider/core/src/protocol/agent_config{.rs,/tests.rs}`, `crates/provider/runtime/src/service/agent_manager{.rs,/tests.rs}` | `cargo test -p provider-core --lib -- agent_config`: 3 passed |",
].join("\n");

it("keeps a message with a table wider than the stream inside the stream column", async () => {
  const column = document.body.appendChild(document.createElement("div"));
  column.style.cssText = "width:640px;margin-left:200px";
  root = createRoot(column);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root!.render(
      <QueryClientProvider client={client}>
        <UserMessage message={NOTICE} origin={{ kind: "agent_notice" }} timestamp={0} />
      </QueryClientProvider>,
    ),
  );
  await expect.poll(() => column.querySelector("table")).not.toBeNull();
  const scroller = column.querySelector("table")!.parentElement!;
  const origin = column.querySelector('[data-testid="user-message-origin"]')!;
  const left = column.getBoundingClientRect().left;

  // The table is wider than the column, so it must scroll inside the bubble.
  expect(column.querySelector("table")!.getBoundingClientRect().width).toBeGreaterThan(640);
  expect(origin.getBoundingClientRect().left).toBeGreaterThanOrEqual(left);
  expect(scroller.getBoundingClientRect().left).toBeGreaterThanOrEqual(left);
  expect(scroller.getBoundingClientRect().width).toBeLessThanOrEqual(640);
  expect(scroller.scrollWidth).toBeGreaterThan(scroller.clientWidth);
});
