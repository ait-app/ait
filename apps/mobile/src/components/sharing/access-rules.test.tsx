// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AccessRule } from "@ait/protocol/messages";
import { i18n } from "@/i18n/i18next";
import { AccessRules } from "./access-rules";

const client = vi.hoisted(() => ({
  listShares: vi.fn(async () => ({
    groups: [],
    shares: [
      {
        state: "accepted",
        settingId: "one",
        shareId: "grant",
        resourceKind: "workspace",
        permission: "read",
        displayName: "Review",
      },
      { state: "pending", settingId: "two", displayName: "Pending share" },
    ],
  })),
  listAccessRules: vi.fn(async () => ({ rules: [] })),
  setAccessRules: vi.fn(async (rules: AccessRule[]) => ({ rules })),
}));
vi.mock("@/runtime/host-runtime", () => ({ useHostRuntimeClient: () => client }));
beforeEach(async () => {
  vi.clearAllMocks();
  await i18n.changeLanguage("en");
});
afterEach(cleanup);

it("shows only published defaults, ordered rule controls and a preview matching the saved rule", async () => {
  const view = render(<AccessRules serverId="host" />);
  await view.findByText("Review");
  expect(view.queryByText("Pending share")).toBeNull();
  const controls = ["who", "operation", "where", "when", "effect"].map((key) =>
    view.getByRole("button", { name: i18n.t("sharing." + key) }),
  );
  for (const [i, control] of controls.slice(1).entries())
    expect(
      controls[i].compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  expect(view.getByText(/22:00.*→/)).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: i18n.t("sharing.add") }));
  await waitFor(() =>
    expect(client.setAccessRules).toHaveBeenCalledWith([
      { subject: "everyone", operation: "write", shareId: null, when: "night", allow: false },
    ]),
  );
  const remove = await view.findByRole("button", { name: /^Remove/ });
  client.setAccessRules.mockRejectedValueOnce(new Error("busy"));
  fireEvent.click(remove);
  await view.findByText(i18n.t("sharing.updateError"));
  expect(view.getByRole("button", { name: /^Remove/ })).toBeTruthy();
  fireEvent.click(remove);
  await waitFor(() => expect(view.queryByRole("button", { name: /^Remove/ })).toBeNull());
});
