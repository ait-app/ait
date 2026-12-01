// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { ShareInvitationForm } from "./share-invitation-form";

const state = vi.hoisted(() => ({
  create: vi.fn<(center: string, shareId: string, recipient: string) => Promise<string>>(),
  copy: vi.fn<(text: string) => Promise<boolean>>(),
}));

vi.mock("@/runtime/account-state", () => ({ createShareInvitation: state.create }));
vi.mock("expo-clipboard", () => ({ setStringAsync: state.copy }));
vi.mock("@/components/ui/form-field", () => ({
  Field: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  FormTextInput: ({
    accessibilityLabel,
    onChangeText,
    onSubmitEditing,
  }: {
    accessibilityLabel: string;
    onChangeText: (value: string) => void;
    onSubmitEditing: () => void;
  }) => (
    <input
      aria-label={accessibilityLabel}
      onChange={(event) => onChangeText(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") onSubmitEditing();
      }}
    />
  ),
}));

const LINK = "https://center.test/dash/share-invite#issued";

function recipient(): HTMLElement {
  return screen.getByRole("textbox", { name: i18n.t("sharing.invitation.recipient") });
}

function generateButton(): HTMLElement {
  return screen.getByRole("button", { name: i18n.t("sharing.invitation.generate") });
}

async function enter(value: string) {
  fireEvent.change(recipient(), { target: { value } });
  await act(async () => fireEvent.keyDown(recipient(), { key: "Enter" }));
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  state.create.mockReset();
  state.copy.mockReset();
});

afterEach(cleanup);

describe("ShareInvitationForm", () => {
  it("generates a link from the keyboard, and does nothing without a recipient", async () => {
    state.create.mockResolvedValue(LINK);
    render(<ShareInvitationForm center="https://center.test/api" shareId="share-1" />);

    await enter("  ");
    await enter("@");
    expect(state.create).not.toHaveBeenCalled();

    await enter(" bob@example.com ");
    expect(state.create).toHaveBeenCalledExactlyOnceWith(
      "https://center.test/api",
      "share-1",
      "bob@example.com",
    );
    expect(screen.getByText(LINK)).toBeTruthy();
  });

  it("shows why an invitation could not be created", async () => {
    state.create.mockRejectedValueOnce(new Error("Unknown recipient")).mockRejectedValueOnce("x");
    render(<ShareInvitationForm center="https://center.test/api" shareId="share-1" />);

    await enter("carol");
    expect(screen.getByRole("alert").textContent).toBe("Unknown recipient");

    await act(async () => fireEvent.click(generateButton()));
    expect(screen.getByRole("alert").textContent).toBe(i18n.t("sharing.invitation.error"));
  });

  it("says when the link cannot be copied, and forgets the link once the recipient changes", async () => {
    state.create.mockResolvedValue(LINK);
    state.copy.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error("denied"));
    render(<ShareInvitationForm center="https://center.test/api" shareId="share-1" />);
    await enter("dave");
    const copyButton = () =>
      screen.getByRole("button", { name: i18n.t("sharing.invitation.copyLink") });

    await act(async () => fireEvent.click(copyButton()));
    expect(screen.getByRole("alert").textContent).toBe(i18n.t("common.errors.unableToCopy"));
    await act(async () => fireEvent.click(copyButton()));
    expect(screen.getByRole("alert").textContent).toBe(i18n.t("common.errors.unableToCopy"));

    fireEvent.change(recipient(), { target: { value: "erin" } });
    expect(screen.queryByText(LINK)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
