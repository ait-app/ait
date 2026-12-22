/** @vitest-environment jsdom */
import React from "react";
import "@/i18n/i18next";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { accountCommand, loadAccountInfo } from "@/runtime/account-state";
import { confirmDialog } from "@/utils/confirm-dialog";
import { AccountHostPanel } from "./account-host-panel";

const state = vi.hoisted(() => ({
  loginPending: false,
  status: "logged_out",
  accountId: "first",
  accountExpiresAt: undefined as string | null | undefined,
  credentialPersistenceUnavailable: false as boolean | undefined,
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: vi.fn(async () => false) }));
vi.mock("@/runtime/account-state", () => ({
  accountCommand: vi.fn(async () => ({ status: "connecting" })),
  loadAccountInfo: vi.fn(async () => ({ loginName: "me@example.test", expiresAt: null })),
  useAccountState: <T,>(select?: (snapshot: object) => T) => {
    const snapshot = {
      status: state.status,
      accountId: state.accountId,
      center: "https://aitapp.cn/api",
      error: null,
      loginPending: state.loginPending,
      accountExpiresAt: state.accountExpiresAt,
      credentialPersistenceUnavailable: state.credentialPersistenceUnavailable,
    };
    return select ? select(snapshot) : snapshot;
  },
}));
vi.mock("@/hooks/use-app-visible", () => ({ useAppVisible: () => true }));

// react-native-web's Pressable syncs `disabled` into PressResponder inside a passive useEffect
// (scheduled via setImmediate), which can lag behind waitFor's setTimeout(0) under load.
// Driving async clicks inside async act flushes both the state update and PressResponder's effect.
async function clickAndSettle(element: Element) {
  await act(async () => {
    fireEvent.click(element);
  });
}

beforeEach(() => {
  state.loginPending = false;
  state.status = "logged_out";
  state.accountId = "first";
  state.accountExpiresAt = undefined;
  state.credentialPersistenceUnavailable = false;
  vi.mocked(loadAccountInfo).mockClear();
  vi.mocked(confirmDialog).mockReset().mockResolvedValue(false);
  vi.mocked(accountCommand)
    .mockReset()
    .mockResolvedValue({ status: "connecting" } as Awaited<ReturnType<typeof accountCommand>>);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("AccountHostPanel browser login", () => {
  it("offers only browser registration/login from the first render", async () => {
    const signedIn = vi.fn();
    const view = render(<AccountHostPanel onSignedIn={signedIn} />);
    expect(view.queryByTestId("account-email")).toBeNull();
    expect(view.queryByTestId("account-password")).toBeNull();
    expect(view.queryByTestId("account-legacy-login")).toBeNull();
    expect(view.queryByTestId("account-login")).toBeNull();
    expect(view.queryByTestId("account-delete")).toBeNull();
    await clickAndSettle(view.getByTestId("account-unified-login"));
    expect(accountCommand).toHaveBeenCalledExactlyOnceWith("account_login_hosted");
    expect(signedIn).toHaveBeenCalledOnce();
  });

  it("labels the default entry Automatic and saves a custom service before signing in", async () => {
    const cancel = vi.fn();
    const view = render(<AccountHostPanel onCancel={cancel} />);
    expect(view.queryByTestId("account-center")).toBeNull();
    const entry = view.getByTestId("account-service-entry-trigger");
    expect(entry.textContent).toBe("Automatic");
    fireEvent.click(entry);
    expect(view.getAllByText("Automatic", { exact: true })).toHaveLength(2);
    fireEvent.click(await view.findByText("Custom URL"));
    fireEvent.change(view.getByLabelText("Service URL"), {
      target: { value: "https://private.example/api" },
    });
    await clickAndSettle(view.getByTestId("account-unified-login"));
    expect(accountCommand).toHaveBeenNthCalledWith(1, "account_change_entry", {
      entry: { mode: "custom", center: "https://private.example/api" },
    });
    expect(accountCommand).toHaveBeenNthCalledWith(2, "account_login_hosted");
    expect(view.getByRole("button", { name: "Cancel" }).hasAttribute("disabled")).toBe(false);
    fireEvent.click(view.getByRole("button", { name: "Cancel" }));
    expect(cancel).toHaveBeenCalledOnce();
  });

  it.each([
    "This service does not support client browser sign-in. Update the service or choose another service URL.",
    "Network request failed",
  ])("shows a login failure without offering a password fallback: %s", async (message) => {
    vi.mocked(accountCommand).mockRejectedValueOnce(new Error(message));
    const signedIn = vi.fn();
    const view = render(<AccountHostPanel onSignedIn={signedIn} />);
    await clickAndSettle(view.getByTestId("account-unified-login"));
    expect(view.getByRole("alert").textContent).toBe(message);
    expect(signedIn).not.toHaveBeenCalled();
    expect(view.queryByTestId("account-email")).toBeNull();
    expect(view.queryByTestId("account-password")).toBeNull();
    expect(view.queryByTestId("account-legacy-login")).toBeNull();
    await clickAndSettle(view.getByTestId("account-unified-login"));
    expect(accountCommand).toHaveBeenCalledTimes(2);
    expect(view.queryByRole("alert")).toBeNull();
    expect(
      vi.mocked(accountCommand).mock.calls.every(([command]) => command === "account_login_hosted"),
    ).toBe(true);
  });

  it("lets the user cancel a pending browser login", async () => {
    state.loginPending = true;
    const view = render(<AccountHostPanel />);
    expect(view.getByTestId("account-unified-login").hasAttribute("disabled")).toBe(true);
    await clickAndSettle(view.getByTestId("account-cancel-login"));
    expect(accountCommand).toHaveBeenCalledExactlyOnceWith("account_cancel_login");
  });
});

describe("AccountHostPanel account deletion", () => {
  beforeEach(() => {
    state.status = "online";
  });

  it("places deletion before sign out and leaves the account alone when cancelled", async () => {
    const view = render(<AccountHostPanel />);
    const remove = view.getByRole("button", { name: "Delete account" });
    const signOut = view.getByRole("button", { name: "Sign out" });
    expect(remove.parentElement).toBe(signOut.parentElement);
    expect(remove.compareDocumentPosition(signOut) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await clickAndSettle(remove);
    expect(confirmDialog).toHaveBeenCalledOnce();
    expect(confirmDialog).toHaveBeenCalledWith({
      title: "Delete your account?",
      message: expect.stringContaining("This cannot be undone"),
      confirmLabel: "Delete account",
      cancelLabel: "Cancel",
      destructive: true,
    });
    expect(remove.hasAttribute("disabled")).toBe(false);
    expect(accountCommand).not.toHaveBeenCalled();
  });

  it("waits for confirmation and prevents duplicate requests until deletion completes", async () => {
    let confirm!: (value: boolean) => void;
    vi.mocked(confirmDialog).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          confirm = resolve;
        }),
    );
    let finish!: (value: Awaited<ReturnType<typeof accountCommand>>) => void;
    vi.mocked(accountCommand).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const view = render(<AccountHostPanel />);
    const remove = view.getByTestId("account-delete");
    fireEvent.click(remove);
    fireEvent.click(remove);
    expect(confirmDialog).toHaveBeenCalledOnce();
    expect(accountCommand).not.toHaveBeenCalled();
    await act(async () => confirm(true));
    expect(accountCommand).toHaveBeenCalledExactlyOnceWith("account_delete");
    expect(remove.hasAttribute("disabled")).toBe(true);
    expect(view.getByRole("button", { name: "Sign out" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(remove);
    await act(async () =>
      finish({ status: "logged_out" } as Awaited<ReturnType<typeof accountCommand>>),
    );
    expect(accountCommand).toHaveBeenCalledOnce();
    expect(remove.hasAttribute("disabled")).toBe(false);
  });

  it("reports deletion failures and lets the user retry", async () => {
    vi.mocked(confirmDialog).mockResolvedValueOnce(true);
    vi.mocked(accountCommand).mockRejectedValueOnce(new Error("Account service unavailable"));
    const view = render(<AccountHostPanel />);
    await clickAndSettle(view.getByTestId("account-delete"));
    expect(view.getByRole("alert").textContent).toBe("Account service unavailable");
    expect(view.getByTestId("account-delete").hasAttribute("disabled")).toBe(false);
    expect(view.getByRole("button", { name: "Sign out" })).toBeTruthy();
    expect(accountCommand).toHaveBeenCalledExactlyOnceWith("account_delete");
    vi.mocked(confirmDialog).mockResolvedValueOnce(true);
    await clickAndSettle(view.getByTestId("account-delete"));
    expect(accountCommand).toHaveBeenCalledTimes(2);
    expect(view.queryByRole("alert")).toBeNull();
  });

  it("tells the user to finish deletion in the browser when the session remains", async () => {
    vi.mocked(confirmDialog).mockResolvedValueOnce(true);
    vi.mocked(accountCommand).mockResolvedValueOnce({ status: "online" } as Awaited<
      ReturnType<typeof accountCommand>
    >);
    const view = render(<AccountHostPanel />);
    await clickAndSettle(view.getByTestId("account-delete"));
    expect(view.getByTestId("account-delete-notice").textContent).toBe(
      "Finish deleting your account in the browser. You will be signed out here once you confirm.",
    );
    expect(view.queryByRole("alert")).toBeNull();
  });

  it("does not delete a different account after a delayed confirmation", async () => {
    let confirm!: (value: boolean) => void;
    vi.mocked(confirmDialog).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          confirm = resolve;
        }),
    );
    const view = render(<AccountHostPanel />);
    fireEvent.click(view.getByTestId("account-delete"));
    state.accountId = "second";
    view.rerender(<AccountHostPanel />);
    await act(async () => confirm(true));
    expect(accountCommand).not.toHaveBeenCalled();
  });
});

describe("AccountHostPanel credential persistence warning", () => {
  it("shows a warning when login credentials cannot be persisted", () => {
    state.status = "online";
    state.credentialPersistenceUnavailable = true;
    const view = render(<AccountHostPanel />);
    const warning = view.getByTestId("account-credential-persistence-warning");
    expect(warning.textContent).toContain("No system keyring is available");
    expect(warning.textContent).toContain("--password-store=gnome-libsecret");
    expect(warning.getAttribute("role")).toBe("alert");
  });

  it("also warns before signing in when persistence is unavailable", () => {
    state.credentialPersistenceUnavailable = true;
    const view = render(<AccountHostPanel />);
    expect(view.getByTestId("account-credential-persistence-warning")).toBeTruthy();
  });

  it.each([false, undefined])("hides the warning when persistence is available (%s)", (value) => {
    state.status = "online";
    state.credentialPersistenceUnavailable = value;
    const view = render(<AccountHostPanel />);
    expect(view.queryByTestId("account-credential-persistence-warning")).toBeNull();
  });
});

describe("AccountHostPanel account information", () => {
  it("shows Pro with no end date for an account without an expiry", () => {
    state.status = "online";
    state.accountExpiresAt = null;
    const view = render(<AccountHostPanel />);

    expect(view.getByText("Active")).toBeTruthy();
    expect(view.getByText("No end date")).toBeTruthy();
    expect(view.queryByTestId("account-activate-pro")).toBeNull();
  });

  it("offers Pro, without acting on it yet, once Pro has ended", async () => {
    state.status = "online";
    state.accountExpiresAt = "2020-01-01T00:00:00Z";
    const view = render(<AccountHostPanel />);

    await clickAndSettle(view.getByTestId("account-activate-pro"));

    expect(view.getByTestId("account-activate-pro").textContent).toBe("Activate Pro");
    expect(accountCommand).not.toHaveBeenCalled();
    expect(confirmDialog).not.toHaveBeenCalled();
  });

  // The snapshot only keeps the expiry seen at sign-in until the service is asked again.
  it("asks the service when shown and follows the snapshot it updates", () => {
    state.status = "online";
    state.accountExpiresAt = "2020-01-01T00:00:00Z";
    const view = render(<AccountHostPanel />);
    expect(loadAccountInfo).toHaveBeenCalledOnce();
    expect(view.getByTestId("account-activate-pro")).toBeTruthy();

    state.accountExpiresAt = null;
    view.rerender(<AccountHostPanel />);

    expect(view.getByText("No end date")).toBeTruthy();
    expect(view.queryByTestId("account-activate-pro")).toBeNull();
  });

  it("does not ask the service while the account is not online", () => {
    state.status = "connecting";
    state.accountExpiresAt = null;
    const view = render(<AccountHostPanel />);

    expect(view.getByText("No end date")).toBeTruthy();
    expect(loadAccountInfo).not.toHaveBeenCalled();
  });

  it("offers Pro the moment it ends while the panel is open", () => {
    const now = Date.parse("2026-11-22T00:00:00Z");
    vi.useFakeTimers({ now, toFake: ["Date", "setTimeout", "clearTimeout"] });
    state.status = "online";
    state.accountExpiresAt = new Date(now + 60_000).toISOString();
    const view = render(<AccountHostPanel />);
    expect(view.getByText("Active")).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(60_000);
    });

    expect(view.queryByText("Active")).toBeNull();
    expect(view.getByTestId("account-activate-pro")).toBeTruthy();
  });
});
