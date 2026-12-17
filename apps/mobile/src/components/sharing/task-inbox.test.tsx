// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HubShare } from "@ait/client/internal/hub";
import { i18n } from "@/i18n/i18next";
import { TaskInbox } from "./task-inbox";

const client = vi.hoisted(() => ({
  getLastServerInfoMessage: () => ({ shareCapabilities: { submitTask: true } }),
  listSharedTasks: vi.fn(async () => ({
    tasks: [
      { id: "1", title: "First task", status: "running", createdAt: "2026-11-13T12:32:00Z" },
      { id: "2", title: "Older receipt", status: "closed" },
    ],
  })),
  submitSharedTask: vi.fn(async () => ({ id: "3" })),
}));
const visibility = vi.hoisted(() => ({ app: true, focused: true }));
vi.mock("@react-navigation/native", () => ({ useIsFocused: () => visibility.focused }));
vi.mock("@/hooks/use-app-visible", () => ({ useAppVisible: () => visibility.app }));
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
  permission: "submitter",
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
  expect(view.getByText("Sam's Host · Shared")).toBeTruthy();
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

it("refreshes active tasks quickly, then waits for the idle interval, pausing while hidden", async () => {
  vi.useFakeTimers();
  try {
    client.listSharedTasks
      .mockResolvedValueOnce({ tasks: [{ id: "1", status: "initializing", title: "Pending" }] })
      .mockResolvedValueOnce({ tasks: [{ id: "1", status: "running", title: "Running task" }] })
      .mockResolvedValueOnce({ tasks: [{ id: "1", status: "idle", title: "Done" }] });
    const page = () => <TaskInbox share={share} onBack={vi.fn()} />;
    const view = render(page());
    const tick = async (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      }); // virtual time
    await tick(1500);
    expect(view.getByText("Running task")).toBeTruthy();
    expect(view.queryByRole("button", { name: i18n.t("sharing.refresh") })).toBeNull();
    await tick(1500);
    expect(view.getByText("Done")).toBeTruthy();
    await tick(11999);
    expect(client.listSharedTasks).toHaveBeenCalledTimes(3);
    await tick(1);
    expect(client.listSharedTasks).toHaveBeenCalledTimes(4);
    visibility.focused = false;
    view.rerender(page());
    await tick(24000);
    expect(client.listSharedTasks).toHaveBeenCalledTimes(4);
    visibility.focused = true;
    view.rerender(page());
    expect(client.listSharedTasks).toHaveBeenCalledTimes(5);
  } finally {
    visibility.focused = true;
    vi.useRealTimers();
  }
});
