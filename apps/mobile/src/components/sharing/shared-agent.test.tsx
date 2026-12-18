// @vitest-environment jsdom
import "fake-indexeddb/auto";

import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HubShare } from "@ait/client/internal/hub";
import { i18n } from "@/i18n/i18next";
import { SharedAgent } from "./shared-agent";

vi.mock("@/runtime/account-state", () => ({
  useAccountState: (select: (state: { centerUserId: string }) => unknown) =>
    select({ centerUserId: "current" }),
}));

const client = vi.hoisted(() => ({
  getLastServerInfoMessage: vi.fn(() => ({ shareCapabilities: { sendMessage: false } })),
  fetchAgentTimeline: vi.fn(
    async (): Promise<{ agentRunning?: boolean; entries: unknown[] }> => ({ entries: [] }),
  ),
  sendAgentMessage: vi.fn(
    async (_id: string, _text: string, _options: { messageId: string }) => {},
  ),
}));
const visibility = vi.hoisted(() => ({ app: true, focused: true }));
vi.mock("@react-navigation/native", () => ({ useIsFocused: () => visibility.focused }));
vi.mock("@/hooks/use-app-visible", () => ({ useAppVisible: () => visibility.app }));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: (id: string) => (id === "shared:one" ? client : null),
}));
vi.mock("@/components/ui/form-field", () => ({
  FormTextInput: ({ onChangeText }: { onChangeText: (text: string) => void }) => (
    <textarea onChange={(event) => onChangeText(event.target.value)} />
  ),
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));

const share: HubShare = {
  shareId: "one",
  hostId: "h",
  nodeId: "n",
  hostName: "Work",
  owner: { userId: "owner", displayName: "Owner" },
  groupId: null,
  groupName: null,
  resourceKind: "agent",
  resourceKey: "single",
  displayName: "One session",
  projectName: null,
  state: "online",
  permission: "viewer",
};

beforeEach(async () => {
  vi.clearAllMocks();
  client.getLastServerInfoMessage.mockReturnValue({ shareCapabilities: { sendMessage: false } });
  await i18n.changeLanguage("en");
});
afterEach(cleanup);

it("omits the current guest byline but keeps other senders on identical messages", async () => {
  const authors = [
    { kind: "owner" },
    { kind: "guest", userId: "current", shareId: "one", displayName: "Me" },
    { kind: "agent", shortId: "af13d075" },
    { kind: "guest", userId: "12345678", shareId: "one", displayName: "Alex" },
    undefined,
  ];
  client.fetchAgentTimeline.mockResolvedValueOnce({
    entries: authors.map((author, seqStart) => ({
      seqStart,
      item: { type: "user_message", text: "Hello", author },
    })),
  });
  const view = render(<SharedAgent onBack={vi.fn()} share={share} />);
  expect(await view.findByText("Agent · af13d075")).toBeTruthy();
  expect(view.getAllByText("Hello")).toHaveLength(5);
  expect(view.queryByText("Me")).toBeNull();
  expect(view.getByText("Alex")).toBeTruthy();
  expect(view.getAllByText("Owner")).toHaveLength(2);
});

it("only fetches the shared timeline and offers no input for a viewer", async () => {
  const view = render(<SharedAgent onBack={vi.fn()} share={share} />);

  await waitFor(() =>
    expect(client.fetchAgentTimeline).toHaveBeenCalledWith("single", { limit: 100 }),
  );
  expect(view.queryByRole("textbox")).toBeNull();
  expect(view.getByText("Owner's Work · Shared")).toBeTruthy();
});

it("retries plain text with one message ID after a failed send, refreshing after admission", async () => {
  client.sendAgentMessage.mockRejectedValueOnce(new Error("busy"));
  client.getLastServerInfoMessage.mockReturnValue({ shareCapabilities: { sendMessage: true } });
  const view = render(
    <SharedAgent onBack={vi.fn()} share={{ ...share, permission: "collaborator" }} />,
  );

  const input = await view.findByRole("textbox");
  const submit = () =>
    fireEvent.click(view.getByRole("button", { name: i18n.t("composer.input.send") }));
  fireEvent.change(input, { target: { value: "/command" } });
  submit();
  expect(client.sendAgentMessage).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: " hello " } });
  submit();
  await view.findByText(i18n.t("sharing.agentSendError"));
  submit();
  await waitFor(() => expect(client.fetchAgentTimeline).toHaveBeenCalledTimes(2));
  const [first, second] = client.sendAgentMessage.mock.calls;
  expect(first).toEqual(["single", "hello", { messageId: expect.any(String) }]);
  expect(second).toEqual(first);
});

it("polls a running turn, disables send and slows down after the reply arrives", async () => {
  vi.useFakeTimers();
  try {
    client.fetchAgentTimeline
      .mockResolvedValueOnce({ agentRunning: true, entries: [] })
      .mockResolvedValueOnce({
        agentRunning: false,
        entries: [{ seqStart: 1, item: { type: "assistant_message", text: "All done" } }],
      });
    const back = vi.fn();
    client.getLastServerInfoMessage.mockReturnValue({ shareCapabilities: { sendMessage: true } });
    const view = render(
      <SharedAgent onBack={back} share={{ ...share, permission: "collaborator" }} />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(view.getByText(i18n.t("sharing.agentBusy"))).toBeTruthy();
    fireEvent.change(view.getByRole("textbox"), { target: { value: "test" } });
    fireEvent.click(view.getByRole("button", { name: i18n.t("composer.input.send") }));
    expect(client.sendAgentMessage).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    }); // virtual time
    expect(view.getByText("All done")).toBeTruthy();
    expect(view.queryByText(i18n.t("sharing.agentBusy"))).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    }); // virtual time
    expect(client.fetchAgentTimeline).toHaveBeenCalledTimes(2);
    fireEvent.click(view.getByRole("button", { name: i18n.t("common.back") }));
    expect(back).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("follows the reply after sending and cancels an outstanding poll on exit", async () => {
  vi.useFakeTimers();
  try {
    client.fetchAgentTimeline
      .mockResolvedValueOnce({ agentRunning: false, entries: [] })
      .mockResolvedValueOnce({ agentRunning: true, entries: [] })
      .mockResolvedValueOnce({
        agentRunning: true,
        entries: [{ seqStart: 1, item: { type: "assistant_message", text: "Working" } }],
      });
    client.getLastServerInfoMessage.mockReturnValue({ shareCapabilities: { sendMessage: true } });
    const view = render(
      <SharedAgent onBack={vi.fn()} share={{ ...share, permission: "collaborator" }} />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.change(view.getByRole("textbox"), { target: { value: "hello" } });
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: i18n.t("composer.input.send") }));
    });
    expect(view.getByText(i18n.t("sharing.agentBusy"))).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    }); // virtual time
    expect(view.getByText("Working")).toBeTruthy();
    view.unmount();
    await vi.advanceTimersByTimeAsync(5000); // virtual time
    expect(client.fetchAgentTimeline).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});

it("discovers an owner's new turn for an idle viewer and pauses offscreen", async () => {
  vi.useFakeTimers();
  try {
    client.fetchAgentTimeline
      .mockResolvedValueOnce({ agentRunning: false, entries: [] })
      .mockResolvedValueOnce({
        agentRunning: true,
        entries: [{ seqStart: 1, item: { type: "assistant_message", text: "New turn" } }],
      });
    const page = () => <SharedAgent onBack={vi.fn()} share={share} />;
    const view = render(page());
    const tick = async (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      }); // virtual time
    await tick(11999);
    expect(client.fetchAgentTimeline).toHaveBeenCalledTimes(1);
    await tick(1);
    expect(view.getByText("New turn")).toBeTruthy();
    visibility.app = false;
    view.rerender(page());
    await tick(30000);
    expect(client.fetchAgentTimeline).toHaveBeenCalledTimes(2);
    visibility.app = true;
    view.rerender(page());
    await tick(0);
    expect(client.fetchAgentTimeline).toHaveBeenCalledTimes(3);
    visibility.focused = false;
    view.rerender(page());
    await tick(30000);
    expect(client.fetchAgentTimeline).toHaveBeenCalledTimes(3);
  } finally {
    visibility.app = true;
    visibility.focused = true;
    vi.useRealTimers();
  }
});

it("hides the composer when a collaborator's Host denies sending", async () => {
  const view = render(
    <SharedAgent onBack={vi.fn()} share={{ ...share, permission: "collaborator" }} />,
  );
  await waitFor(() => expect(client.fetchAgentTimeline).toHaveBeenCalled());
  expect(view.queryByRole("textbox")).toBeNull();
});
