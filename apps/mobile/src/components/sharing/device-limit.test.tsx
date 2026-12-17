// @vitest-environment jsdom
import "fake-indexeddb/auto";
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ShareSetting } from "@ait/protocol/messages";
import { i18n } from "@/i18n/i18next";
import { devicesForShare, deviceRestriction } from "@/sharing/share-devices";
import { queryClient } from "@/data/query-client";
import { DeviceLimit, DevicePicker } from "./device-limit";

const lookup = vi.hoisted(() => vi.fn<() => Promise<string | null>>());
vi.mock("@/runtime/account-state", () => ({
  useAccountState: (select: (value: unknown) => unknown) =>
    select({ accountId: "owner", center: "center" }),
  soleShareRecipient: lookup,
}));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => <div data-testid="menu">{children}</div>,
  DropdownMenuTrigger: () => null,
  DropdownMenuContent: ({ children }: { children: ReactNode }) => children,
  DropdownMenuItem: ({
    children,
    onSelect,
    disabled,
  }: {
    children: ReactNode;
    onSelect: () => void;
    disabled?: boolean;
  }) => (
    <button disabled={disabled} onClick={onSelect}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({ visible, children }: { visible: boolean; children: ReactNode }) =>
    visible ? children : null,
}));
vi.mock("@/components/ui/form-field", () => ({
  Field: ({
    label,
    error,
    children,
  }: {
    label: string;
    error?: string | null;
    children: ReactNode;
  }) => (
    <div>
      <span>{label}</span>
      {children}
      {error ? <span>{error}</span> : null}
    </div>
  ),
  FormTextInput: ({
    accessibilityLabel,
    initialValue,
    onChangeText,
  }: {
    accessibilityLabel: string;
    initialValue?: string;
    onChangeText: (value: string) => void;
  }) => (
    <input
      aria-label={accessibilityLabel}
      defaultValue={initialValue}
      onChange={(event) => onChangeText(event.target.value)}
    />
  ),
}));

const setting: ShareSetting = {
  settingId: "s1",
  shareId: "mine",
  resourceKind: "workspace",
  resourceKey: "work",
  audience: "people",
  recipients: [],
  missingRecipients: [],
  permission: "viewer",
  state: "accepted",
};

beforeEach(async () => {
  lookup.mockReset();
  queryClient.clear();
  await i18n.changeLanguage("en");
});
afterEach(cleanup);

it("keeps manual entry folded and never shows an unknown installation ID", () => {
  const onChange = vi.fn();
  const view = render(
    <DevicePicker
      recipient="11111111-1234"
      setting={setting}
      onClose={vi.fn()}
      disabled={false}
      onChange={onChange}
    />,
  );
  expect(view.getByText(i18n.t("sharing.deviceLimitEmpty"))).toBeTruthy();
  expect(view.queryByRole("textbox")).toBeNull();
  const manual = view.getByRole("button", { name: "Enter manually" });
  expect(manual.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(manual);
  expect(manual.getAttribute("aria-expanded")).toBe("true");
  const input = view.getByRole("textbox");
  fireEvent.change(input, { target: { value: "not-an-id" } });
  expect(view.getByText(i18n.t("sharing.invalidDevice"))).toBeTruthy();
  const valid = "11111111-1111-4111-8111-111111111111";
  fireEvent.change(input, { target: { value: valid } });
  fireEvent.click(view.getByRole("button", { name: "Save" }));
  expect(onChange).toHaveBeenCalledWith(valid);
  view.unmount();
  const restricted = render(
    <DevicePicker
      recipient="11111111-1234"
      setting={{ ...setting, requiredDeviceId: valid }}
      onClose={vi.fn()}
      disabled={false}
      onChange={onChange}
    />,
  );
  expect(restricted.container.textContent).not.toContain("11111111");
  fireEvent.click(restricted.getByText("Any device"));
  fireEvent.click(restricted.getByRole("button", { name: "Save" }));
  expect(onChange).toHaveBeenLastCalledWith(null);
});
it("offers only the latest known device of the accepted recipient for this share", () => {
  const onChange = vi.fn();
  const sam = {
    userId: "11111111-1234",
    deviceId: "phone",
    displayName: "Sam",
    deviceName: "iPhone",
    shareId: "mine",
    openedAt: "2026-10-04T12:30:00Z",
  };
  const devices = devicesForShare(
    {
      timelineVisits: [
        sam,
        { ...sam, shareId: "other", deviceId: "other" },
        { ...sam, deviceName: "old", openedAt: "2025-01-01T00:00:00Z" },
        { ...sam, deviceId: null },
      ],
      recentDevices: [
        {
          ...sam,
          deviceId: "tablet",
          userId: "22222222-1234",
          deviceName: "iPad",
          lastSeenAt: sam.openedAt,
        },
      ],
    },
    "mine",
  );
  expect(devices).toHaveLength(2);
  const phone = devices.find((d) => d.deviceId === "phone");
  expect(deviceRestriction(i18n.t, phone)).toContain("iPhone");
  const view = render(
    <DevicePicker
      recipient="11111111-1234"
      setting={setting}
      devices={devices}
      disabled={false}
      onChange={onChange}
      onClose={vi.fn()}
    />,
  );
  expect(view.getByText(i18n.t("sharing.deviceLimitHint"))).toBeTruthy();
  expect(view.queryByText(/iPad/)).toBeNull();
  expect(view.container.textContent).not.toContain("11111111");
  const phoneRow = view.getByRole("radio", { name: /Sam.*iPhone/ });
  expect(phoneRow.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(phoneRow);
  expect(phoneRow.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(view.getByRole("button", { name: "Save" }));
  expect(onChange).toHaveBeenCalledWith("phone");
});

it.each(["group", "members"] as const)(
  "omits the menu for %s grants and only lets owners clear a legacy restriction",
  (audience) => {
    const onChange = vi.fn();
    const row = (requiredDeviceId?: string) => (
      <DeviceLimit
        verifiedClients
        serverId="host"
        setting={{ ...setting, audience, groupId: "team", requiredDeviceId }}
        disabled={false}
        onChange={onChange}
      />
    );
    const view = render(row());
    expect(view.queryByTestId("menu")).toBeNull();
    const slot = view.container.firstElementChild;
    expect(slot?.getAttribute("aria-hidden")).toBe("true");
    expect(view.queryByRole("button")).toBeNull();
    view.rerender(row("old"));
    expect(view.queryByText(i18n.t("sharing.limitDevice"))).toBeNull();
    fireEvent.click(view.getByText(i18n.t("sharing.clearDeviceLimit")));
    expect(onChange).toHaveBeenCalledWith(null);
    expect(lookup).not.toHaveBeenCalled();
  },
);
it("hides the menu for direct shares until there is exactly one confirmed recipient", async () => {
  lookup.mockResolvedValueOnce(null).mockResolvedValueOnce("sam");
  const row = (shareId: string) => (
    <DeviceLimit
      verifiedClients
      serverId="host"
      setting={{ ...setting, shareId }}
      disabled={false}
      onChange={vi.fn()}
    />
  );
  const view = render(row("many"));
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  expect(lookup).toHaveBeenCalledWith("center", "many");
  expect(view.queryByTestId("menu")).toBeNull();
  view.rerender(row("one"));
  fireEvent.click(await view.findByText(i18n.t("sharing.limitDevice")));
  expect(view.getByText(i18n.t("sharing.anyDevice"))).toBeTruthy();
});

it("explains unavailable device verification and still permits clearing a previous lock", async () => {
  lookup.mockResolvedValue("sam");
  const onChange = vi.fn();
  const view = render(
    <DeviceLimit
      serverId="host"
      verifiedClients={false}
      setting={{ ...setting, requiredDeviceId: "old" }}
      disabled={false}
      onChange={onChange}
    />,
  );
  const unavailable = await view.findByText(i18n.t("sharing.deviceLimitUnsupported"));
  expect(unavailable.hasAttribute("disabled")).toBe(true);
  fireEvent.click(unavailable);
  expect(view.queryByText(i18n.t("sharing.anyDevice"))).toBeNull();
  fireEvent.click(view.getByText(i18n.t("sharing.clearDeviceLimit")));
  expect(onChange).toHaveBeenCalledWith(null);
});
