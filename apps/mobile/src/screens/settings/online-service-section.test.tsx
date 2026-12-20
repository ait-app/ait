/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import type { AccountInfo } from "@ait/client/internal/account-session";
import { OnlineServiceSection } from "./online-service-section";

const mocks = vi.hoisted(() => ({
  load: vi.fn<() => Promise<AccountInfo>>(),
  account: {
    status: "online",
    center: "https://example.test/api",
    name: "Nickname",
    accountId: "first",
  },
  visible: true,
}));
vi.mock("@/runtime/account-state", () => ({
  useAccountState: () => mocks.account,
  loadAccountInfo: mocks.load,
}));
vi.mock("@/hooks/use-app-visible", () => ({ useAppVisible: () => mocks.visible }));
vi.mock("@/components/account-host-panel", () => ({
  AccountHostPanel: ({
    onRefresh,
    children,
  }: {
    onRefresh: () => void;
    children: React.ReactNode;
  }) => (
    <>
      {children}
      <button onClick={onRefresh}>Refresh</button>
    </>
  ),
}));

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.visible = true;
  mocks.account.status = "online";
  mocks.account.accountId = "first";
  mocks.load.mockResolvedValue({
    loginName: "me@example.test",
    expiresAt: null,
  });
  await i18n.changeLanguage("en");
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("groups the login name, Pro and service address in the account card", async () => {
  const view = render(<OnlineServiceSection />);
  await waitFor(() =>
    expect(view.getByTestId("account-info-login-name").textContent).toContain("me@example.test"),
  );
  // An account without an expiry has Pro with no end date.
  expect(view.getByTestId("account-info-pro").textContent).toBe("ProActiveNo end date");
  expect(view.queryByTestId("account-activate-pro")).toBeNull();
  expect(
    view.getByTestId("settings-online-service").contains(view.getByTestId("settings-account-info")),
  ).toBeTruthy();
  expect(view.getByTestId("settings-account-info").textContent).toContain(mocks.account.center);
});

it("refreshes when Pro ends from the existing Refresh action", async () => {
  const view = render(<OnlineServiceSection />);
  await waitFor(() => expect(mocks.load).toHaveBeenCalledOnce());
  const expiresAt = "2099-03-04T05:06:07Z";
  mocks.load.mockResolvedValue({
    loginName: "me@example.test",
    expiresAt,
  });
  fireEvent.click(view.getByText("Refresh"));
  await waitFor(() =>
    expect(view.getByTestId("account-info-pro").textContent).toBe(
      `ProActiveEnds ${new Date(expiresAt).toLocaleString("en")}`,
    ),
  );
});

it("offers Pro once it has ended, with a button that does nothing yet", async () => {
  mocks.load.mockResolvedValue({
    loginName: "me@example.test",
    expiresAt: "2020-01-01T00:00:00Z",
  });
  const view = render(<OnlineServiceSection />);
  await waitFor(() =>
    expect(view.getByTestId("account-activate-pro").textContent).toBe("Activate Pro"),
  );
  expect(view.getByTestId("account-info-pro").textContent).toBe(
    "ProActivate Pro to keep several hosts online at once and receive push notifications.Activate Pro",
  );

  fireEvent.click(view.getByTestId("account-activate-pro"));

  expect(view.getByTestId("account-activate-pro").getAttribute("aria-disabled")).not.toBe("true");
  expect(view.getByTestId("account-info-pro").textContent).toContain("Activate Pro");
  expect(mocks.load).toHaveBeenCalledOnce();
});

it("reports failures and clears stale account information", async () => {
  const view = render(<OnlineServiceSection />);
  await waitFor(() =>
    expect(view.getByTestId("account-info-login-name").textContent).toContain("me@example.test"),
  );
  mocks.load.mockRejectedValue(new Error("offline"));
  fireEvent.click(view.getByText("Refresh"));
  await waitFor(() =>
    expect(view.getByRole("alert").textContent).toContain("Could not load account information"),
  );
  expect(view.getByTestId("account-info-pro").textContent).toBe("Pro—");
  expect(view.getByTestId("account-info-login-name").textContent).toBe("Login name—");
});

it("discards delayed results after an account switch and hides the section on logout", async () => {
  let finish!: (value: AccountInfo) => void;
  mocks.load.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const view = render(<OnlineServiceSection />);
  mocks.account.accountId = "second";
  mocks.load.mockResolvedValue({
    loginName: "new@example.test",
    expiresAt: null,
  });
  view.rerender(<OnlineServiceSection />);
  await waitFor(() =>
    expect(view.getByTestId("account-info-login-name").textContent).toContain("new@example.test"),
  );
  await act(async () => finish({ loginName: "old@example.test", expiresAt: null }));
  expect(view.queryByText("old@example.test")).toBeNull();
  mocks.account.status = "logged_out";
  view.rerender(<OnlineServiceSection />);
  expect(view.queryByTestId("settings-account-info")).toBeNull();
});

it("polls while visible and stops polling while hidden or unmounted", async () => {
  vi.useFakeTimers();
  const view = render(<OnlineServiceSection />);
  await act(async () => {});
  expect(mocks.load).toHaveBeenCalledOnce();
  await act(() => vi.advanceTimersByTimeAsync(15_000));
  expect(mocks.load).toHaveBeenCalledTimes(2);
  mocks.visible = false;
  view.rerender(<OnlineServiceSection />);
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(mocks.load).toHaveBeenCalledTimes(2);
  mocks.visible = true;
  view.rerender(<OnlineServiceSection />);
  await act(async () => {});
  expect(mocks.load).toHaveBeenCalledTimes(3);
  view.unmount();
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(mocks.load).toHaveBeenCalledTimes(3);
});
