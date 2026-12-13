// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { Devices } from "./devices";

const state = vi.hoisted(() => ({
  listDevices: vi.fn(async () => [
    {
      id: "11111111-1111-4111-8111-111111111111",
      display_name: "MacBook Pro",
      platform: "macOS",
      current: true,
      fingerprint: "A41C0E9B74EF",
    },
    {
      id: "22222222-2222-4222-8222-222222222222",
      display_name: "iPhone",
      platform: "iOS",
      current: false,
      fingerprint: "5D27C3F074FC",
    },
  ]),
  revokeDevice: vi.fn(async (_id: string) => {}),
  copy: vi.fn(async (_value: string) => true),
}));

vi.mock("@/runtime/account-state", () => ({
  useAccountState: (select: (account: { accountId: string }) => unknown) =>
    select({ accountId: "owner" }),
  listDevices: state.listDevices,
  revokeDevice: state.revokeDevice,
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: state.copy }));

beforeEach(async () => {
  vi.clearAllMocks();
  await i18n.changeLanguage("en");
});
afterEach(cleanup);

it("copies the device ID explicitly and lets the user cancel revocation confirmation", async () => {
  const view = render(<Devices />);
  await view.findByText("MacBook Pro");

  fireEvent.click(view.getByRole("button", { name: /Copy device ID · MacBook Pro/ }));
  await waitFor(() =>
    expect(state.copy).toHaveBeenCalledWith("11111111-1111-4111-8111-111111111111"),
  );

  fireEvent.click(view.getByRole("button", { name: i18n.t("sharing.revoke") }));
  expect(view.getByRole("button", { name: i18n.t("sharing.confirm") })).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: i18n.t("common.actions.cancel") }));
  expect(view.queryByRole("button", { name: i18n.t("sharing.confirm") })).toBeNull();
  expect(state.revokeDevice).not.toHaveBeenCalled();

  fireEvent.click(view.getByRole("button", { name: i18n.t("sharing.revoke") }));
  fireEvent.click(view.getByRole("button", { name: i18n.t("sharing.confirm") }));
  await waitFor(() =>
    expect(state.revokeDevice).toHaveBeenCalledWith("22222222-2222-4222-8222-222222222222"),
  );
});
