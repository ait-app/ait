// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HubShare } from "@ait/client/internal/hub";
import { i18n } from "@/i18n/i18next";
import { TaskInbox } from "./task-inbox";

const client = vi.hoisted(() => ({
  listSharedTasks: vi.fn(async () => ({
    tasks: [
      { id: "1", title: "First task", status: "running", createdAt: "2026-11-13T12:32:00Z" },
      { id: "2", title: "Older receipt", status: "closed" },
    ],
  })),
  submitSharedTask: vi.fn(async () => ({ id: "3" })),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: (id: string) => (id === "shared:inbox" ? client : null),
}));
vi.mock("@/components/ui/form-field", () => ({
  FormTextInput: ({
    resetKey,
    onChangeText,
  }: {
    resetKey: number;
    onChangeText: (text: string) => void;
  }) => <textarea key={resetKey} onChange={(event) => onChangeText(event.target.value)} />,
}));
const share: HubShare = {
  shareId: "inbox",
  resourceKey: "workspace",
  resourceKind: "workspace",
  permission: "write",
  hostId: "h",
  nodeId: "n",
  hostName: "Host",
  groupId: null,
  groupName: null,
  projectName: null,
  displayName: "Inbox",
  state: "online",
  owner: { userId: "owner", displayName: "Sam" },
};
beforeEach(async () => {
  vi.clearAllMocks();
  await i18n.changeLanguage("en");
});
afterEach(cleanup);

it("keeps dated and legacy receipts above the composer and provides a way back", async () => {
  const back = vi.fn();
  const view = render(<TaskInbox share={share} onBack={back} />);
  const receipt = await view.findByText("First task");
  expect(view.getByText("Older receipt")).toBeTruthy();
  expect(view.getByText(/2026/)).toBeTruthy();
  expect(
    receipt.compareDocumentPosition(view.getByRole("textbox")) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: i18n.t("common.back") }));
  expect(back).toHaveBeenCalledOnce();
});
it("retains failed input and clears the composer only on accepted submission", async () => {
  client.submitSharedTask.mockRejectedValueOnce(new Error("offline"));
  const view = render(<TaskInbox share={share} onBack={vi.fn()} />);
  await view.findByText("First task");
  const send = () => fireEvent.click(view.getByRole("button", { name: i18n.t("sharing.submit") }));
  const input = () => view.getByRole("textbox") as HTMLTextAreaElement;
  send();
  expect(client.submitSharedTask).not.toHaveBeenCalled();
  fireEvent.change(input(), { target: { value: "  Fix it  " } });
  send();
  await view.findByText(i18n.t("sharing.updateError"));
  expect(input().value).toBe("  Fix it  ");
  send();
  await waitFor(() => expect(input().value).toBe(""));
  expect(client.submitSharedTask).toHaveBeenCalledWith({
    prompt: "Fix it",
    provider: "codex",
    workspaceId: undefined,
  });
});
