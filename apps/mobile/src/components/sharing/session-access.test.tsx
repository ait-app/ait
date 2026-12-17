// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { i18n } from "@/i18n/i18next";
import { SharingDetails } from "./session-access";

vi.mock("@/stores/session-store", () => ({
  useSessionStore: () => [
    {
      kind: "user_message",
      timestamp: new Date("2026-11-13T10:00:00Z"),
      author: { kind: "guest", displayName: "Other", shareId: "other", userId: "other" },
    },
    {
      kind: "user_message",
      timestamp: new Date("2026-11-13T11:00:00Z"),
      text: "private content",
      author: { kind: "guest", displayName: "Sam", shareId: "one", userId: "12345678-9" },
    },
  ],
}));
vi.mock("@/sharing/share-lists", () => ({}));
afterEach(cleanup);
it("shows activity for the current grants without copying the message into the sharing panel", async () => {
  await i18n.changeLanguage("en");
  const shares: ComponentProps<typeof SharingDetails>["shares"] = [
    {
      setting: {
        settingId: "id",
        resourceKey: "agent",
        resourceKind: "agent",
        audience: "people",
        state: "accepted",
        shareId: "one",
        permission: "collaborator",
        recipients: [],
        missingRecipients: [],
      },
      groupName: null,
      visits: [
        {
          shareId: "one",
          displayName: "Sam",
          userId: "12345678-9",
          deviceName: "Phone",
          openedAt: "2026-11-13T10:00:00Z",
        },
      ],
    },
  ];
  const onManage = vi.fn();
  const view = render(
    <SharingDetails shares={shares} serverId="host" agentId="agent" onManage={onManage} />,
  );
  const content = view.container.textContent ?? "";
  expect(content).toContain("Phone");
  expect(content).not.toContain("12345678");
  expect(content).toContain(i18n.t("sharing.opened"));
  expect(content).toContain(i18n.t("sharing.sent"));
  expect(content).not.toContain("Other");
  expect(content).not.toContain("private content");
  fireEvent.click(view.getByRole("button"));
  expect(onManage).toHaveBeenCalledOnce();
});
