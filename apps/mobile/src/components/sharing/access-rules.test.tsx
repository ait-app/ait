// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AccessRule, ShareGroup } from "@ait/protocol/messages";
import { i18n } from "@/i18n/i18next";
import { AccessRules } from "./access-rules";

const client = vi.hoisted(() => ({
  listShares: vi.fn(async () => ({
    groups: [] as ShareGroup[],
    shares: [
      {
        state: "accepted",
        settingId: "one",
        shareId: "grant",
        groupId: null as string | null,
        resourceKind: "workspace",
        permission: "read",
        displayName: "Review",
      },
      { state: "pending", settingId: "two", displayName: "Pending share" },
    ],
  })),
  listAccessRules: vi.fn(async () => ({ rules: [] as AccessRule[] })),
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
    view.getByRole("button", { name: new RegExp("^" + i18n.t("sharing." + key)) }),
  );
  for (const [i, control] of controls.slice(1).entries())
    expect(
      controls[i].compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  expect(view.getByText(/22:00.*→/)).toBeTruthy();
  const add = view.getByRole("button", { name: i18n.t("sharing.add") });
  await act(async () => fireEvent.click(add));
  expect(client.setAccessRules).toHaveBeenCalledExactlyOnceWith([
    { subject: "everyone", operation: "write", shareId: null, when: "night", allow: false },
  ]);

  const remove = () => view.getByRole("button", { name: /^Remove/ });
  client.setAccessRules.mockRejectedValueOnce(new Error("busy"));
  // Pressable re-enables its press handler in an effect after the failed save.
  await act(async () => fireEvent.click(remove()));
  expect(client.setAccessRules).toHaveBeenNthCalledWith(2, []);
  expect(view.getByText(i18n.t("sharing.updateError"))).toBeTruthy();

  await act(async () => fireEvent.click(remove()));
  expect(client.setAccessRules).toHaveBeenNthCalledWith(3, []);
  expect(view.queryByText(i18n.t("sharing.updateError"))).toBeNull();
  expect(view.queryByRole("button", { name: /^Remove/ })).toBeNull();
});

it("avoids repeating a share's group name when the rule targets that same group", async () => {
  const groupId = "11111111-1111-4111-8111-111111111111";
  client.listShares.mockResolvedValueOnce({
    groups: [{ groupId, name: "Frontend", myRole: "member", status: "active" }],
    shares: [
      {
        state: "accepted",
        settingId: "one",
        shareId: "grant",
        groupId,
        resourceKind: "workspace",
        permission: "read",
        displayName: "Review",
      },
    ],
  });
  client.listAccessRules.mockResolvedValueOnce({
    rules: [
      {
        subject: { group: groupId },
        operation: "write",
        shareId: "grant",
        when: "always",
        allow: true,
      },
    ],
  });
  const view = render(<AccessRules serverId="host" />);
  expect(await view.findByText("Frontend writes in Review")).toBeTruthy();
  expect(view.getByText("Extends read-only access")).toBeTruthy();
});

it("shows a readable preview, rule summary and blocked actions with share context", async () => {
  await i18n.changeLanguage("zh-CN");
  const recentDenials = ["agent.message.send.request", "terminal.input", "file.upload.request"].map(
    (method) => ({
      userId: "597b8344-1111-4111-8111-111111111111",
      displayName: "陈雨",
      deviceName: "Web",
      shareId: "grant",
      at: "2026-11-13T14:20:00",
      method,
    }),
  );
  const result = {
    rules: [
      { subject: "everyone", operation: "terminal", when: "night", allow: false },
    ] as AccessRule[],
    recentDenials,
  };
  client.listAccessRules.mockResolvedValueOnce(result);
  const view = render(<AccessRules serverId="host" />);
  await view.findByText("所有访客 在所有共享里 使用终端");
  expect(view.container.textContent).toContain("预览：所有访客 每天 22:00–08:00 写入 → 拒绝");
  expect(view.getByText("这里收紧 · 每天 22:00–08:00")).toBeTruthy();
  for (const action of ["发消息", "在终端输入", "上传文件"])
    expect(view.container.textContent).toContain("14:20　陈雨 · Web " + action);
  expect(view.getAllByText("Review · 只读共享")).toHaveLength(3);
  expect(view.container.textContent).not.toContain("597b8344");
});

it("uses subject-first English rules and logs blocked actions in the past tense", async () => {
  const sample = {
    rules: [
      { subject: "everyone", operation: "terminal", when: "always", allow: false },
      { subject: { kind: "web" }, operation: "write", when: "always", allow: false },
      { subject: { user: "sam" }, operation: "write", when: "always", allow: false },
    ] as AccessRule[],
    recentDenials: ["agent.message.send.request", "terminal.input"].map((method) => ({
      method,
      at: "2026-12-13T14:20:00",
      userId: "sam",
      displayName: "Sam",
      shareId: "grant",
      deviceName: "Web",
    })),
  };
  client.listAccessRules.mockResolvedValueOnce(sample);
  const view = render(<AccessRules serverId="host" />);
  await view.findByText("All guests use the terminal in all shares");
  expect(view.getByText("Browser clients write in all shares")).toBeTruthy();
  expect(view.getByText("Sam writes in all shares")).toBeTruthy();
  expect(view.queryByText("sam")).toBeNull();
  expect(view.container.textContent).toContain(
    "Preview: All guests write in all shares, daily 22:00–08:00 → Deny",
  );
  expect(view.getByText(/Sam · Web sent a message/)).toBeTruthy();
  expect(view.getByText(/Sam · Web typed in the terminal/)).toBeTruthy();
  expect(view.getAllByText("Review · read-only share")).toHaveLength(2);
});
