/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { i18n } from "@/i18n/i18next";
import { useAccountState } from "@/runtime/account-state";
import { useHubServices } from "@/runtime/hub-service-store";
import { createUserMessage, type UserMessageItem } from "@/types/stream";
import type { HubAccountSnapshot, HubShare } from "@ait/client/internal/hub";
import type { UserMessageSender } from "@ait/protocol/agent-types";
import { useUserMessageSenderLabel } from "./use-user-message-sender-label";

const vera: UserMessageSender = {
  kind: "guest",
  userId: "u-vera",
  username: "vera",
  displayName: "Vera",
  groupId: "g-team",
  groupName: "Team",
};

function sent(sender?: UserMessageSender): UserMessageItem {
  return createUserMessage({ messageId: "m1", text: "hello", timestamp: new Date(1), sender });
}

function share(owner: HubShare["owner"]): HubShare {
  return {
    shareId: "grant",
    groupId: null,
    groupName: null,
    hostId: "h",
    nodeId: "n",
    hostName: "Workstation",
    owner,
    resourceKind: "node",
    resourceKey: "",
    displayName: "Workstation",
    projectName: null,
    permission: "operate",
    state: "online",
  };
}

function snapshot(shares: HubShare[], userId: string | null = "u-vera"): HubAccountSnapshot {
  return {
    state: "online",
    linkId: "link",
    centerUrl: "https://example.test",
    methods: [],
    userId,
    shares,
  };
}

const account = useAccountState.getState();
const hub = useHubServices.getState();

beforeEach(async () => {
  await i18n.changeLanguage("en");
});

afterEach(() => {
  useAccountState.setState(account, true);
  useHubServices.setState(hub, true);
});

it("labels a visitor's messages for the owner and nobody's own messages", () => {
  // The access token's subject is not the ID senders carry, and plays no part.
  useAccountState.setState({ accountId: "oidc:u-owner" });
  const { result } = renderHook(() => useUserMessageSenderLabel("own-host"));

  expect(result.current(sent(vera))).toBe("Vera · Team");
  expect(result.current(sent({ ...vera, groupName: undefined }))).toBe("Vera");
  expect(result.current(sent({ kind: "guest", userId: "u-anon" }))).toBe("Guest");
  expect(result.current(sent({ kind: "owner", userId: "u-owner" }))).toBeUndefined();
  expect(result.current(sent())).toBeUndefined();
  // Sent from this client and not confirmed yet.
  expect(
    result.current(
      createUserMessage({ clientMessageId: "c1", text: "hi", timestamp: new Date(1) }),
    ),
  ).toBeUndefined();
});

it("names the Host's owner to a visitor from the share, and follows a rename", () => {
  useAccountState.setState({ accountId: "oidc:u-vera" });
  useHubServices.setState({
    snapshot: snapshot([share({ userId: "u-owner", displayName: null })]),
  });
  const { result } = renderHook(() => useUserMessageSenderLabel("shared:grant"));

  expect(result.current(sent({ kind: "owner" }))).toBe("Owner");
  expect(result.current(sent(vera))).toBeUndefined();
  expect(result.current(sent({ ...vera, userId: "u-other", displayName: "Omar" }))).toBe(
    "Omar · Team",
  );

  act(() => {
    useHubServices.setState({
      snapshot: snapshot([share({ userId: "u-owner", displayName: "Olga", username: "olga" })]),
    });
  });
  expect(result.current(sent({ kind: "owner" }))).toBe("Olga");
  // The daemon's own record of the owner's name wins over the share's.
  expect(result.current(sent({ kind: "owner", displayName: "Olga P." }))).toBe("Olga P.");
});

it("cannot tell a visitor's own messages apart until the center names the account", () => {
  useAccountState.setState({ accountId: "oidc:u-vera" });
  useHubServices.setState({
    snapshot: snapshot([share({ userId: "u-owner", displayName: null })], null),
  });
  const { result } = renderHook(() => useUserMessageSenderLabel("shared:grant"));

  expect(result.current(sent(vera))).toBe("Vera · Team");

  act(() => {
    useHubServices.setState({
      snapshot: snapshot([share({ userId: "u-owner", displayName: null })], "u-vera"),
    });
  });
  expect(result.current(sent(vera))).toBeUndefined();
});
