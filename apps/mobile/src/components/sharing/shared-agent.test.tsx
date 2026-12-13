// @vitest-environment jsdom
import "fake-indexeddb/auto";
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HubShare } from "@ait/client/internal/hub";
import { i18n } from "@/i18n/i18next";
import { SharedAgent } from "./shared-agent";

const client = vi.hoisted(() => ({
  fetchAgentTimeline: vi.fn(async () => ({ entries: [] })),
  sendAgentMessage: vi.fn(
    async (_id: string, _text: string, _options: { messageId: string }) => {},
  ),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: (id: string) => (id === "shared:one" ? client : null),
}));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({ children }: { children: ReactNode }) => children,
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
  permission: "read",
};

beforeEach(async () => {
  vi.clearAllMocks();
  await i18n.changeLanguage("en");
});
afterEach(cleanup);

it("only fetches the shared timeline and offers no input for a viewer", async () => {
  const view = render(<SharedAgent share={share} />);
  fireEvent.click(view.getByText(i18n.t("sharing.openAgent")));
  await waitFor(() =>
    expect(client.fetchAgentTimeline).toHaveBeenCalledWith("single", { limit: 100 }),
  );
  expect(view.queryByRole("textbox")).toBeNull();
});

it("retries plain text with one message ID after a failed send, refreshing after admission", async () => {
  client.sendAgentMessage.mockRejectedValueOnce(new Error("busy"));
  const view = render(<SharedAgent share={{ ...share, permission: "read_write" }} />);
  fireEvent.click(view.getByText(i18n.t("sharing.openAgent")));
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
