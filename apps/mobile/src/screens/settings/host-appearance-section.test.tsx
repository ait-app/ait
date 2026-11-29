/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultHostAppearance, type HostAppearance } from "@/hosts/appearance";
import { i18n } from "@/i18n/i18next";
import type { HostProfile } from "@/types/host-connection";
import { HostAppearanceSection } from "./host-appearance-section";

const mocks = vi.hoisted(() => ({
  localDaemon: { status: "resolved", serverId: null } as {
    status: string;
    serverId?: string | null;
  },
  renameHost: vi.fn(async () => undefined),
  setHostColor: vi.fn(async () => undefined),
  setHostBadgeDisplay: vi.fn(async () => undefined),
  toastError: vi.fn(),
  renameValue: "",
}));

vi.mock("@/hooks/use-is-local-daemon", () => ({
  useLocalDaemonServerIdState: () => mocks.localDaemon,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostMutations: () => ({
    renameHost: mocks.renameHost,
    setHostColor: mocks.setHostColor,
    setHostBadgeDisplay: mocks.setHostBadgeDisplay,
  }),
}));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({ error: mocks.toastError }) }));
vi.mock("@/components/rename-modal", () => ({
  AdaptiveRenameModal: ({
    visible,
    title,
    initialValue,
    submitLabel,
    onClose,
    onSubmit,
    testID,
  }: {
    visible: boolean;
    title: string;
    initialValue: string;
    submitLabel: string;
    onClose: () => void;
    onSubmit: (value: string) => Promise<void>;
    testID: string;
  }) =>
    visible ? (
      <div data-testid={testID} aria-label={title} data-initial={initialValue}>
        <button onClick={() => void onSubmit(mocks.renameValue)}>{submitLabel}</button>
        <button data-testid={`${testID}-close`} onClick={onClose} />
      </div>
    ) : null,
}));
vi.mock("@/components/sidebar/workspace-meta-row", () => ({
  WorkspaceMetaRow: ({ hostBadge }: { hostBadge: unknown }) => (
    <div data-testid="workspace-meta-row" data-host-badge={JSON.stringify(hostBadge)} />
  ),
}));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: React.PropsWithChildren) => <div role="group">{children}</div>,
  DropdownMenuTrigger: ({
    children,
    accessibilityLabel,
  }: React.PropsWithChildren<{ accessibilityLabel: string }>) => (
    <div role="combobox" aria-label={accessibilityLabel}>
      {children}
    </div>
  ),
  DropdownMenuContent: ({ children }: React.PropsWithChildren) => <div role="menu">{children}</div>,
  DropdownMenuItem: ({
    children,
    selected,
    onSelect,
  }: React.PropsWithChildren<{ selected?: boolean; onSelect: () => void }>) => (
    <button role="menuitemradio" aria-checked={selected === true} onClick={onSelect}>
      {children}
    </button>
  ),
}));

function hostWith(appearance: Partial<HostAppearance> = {}, label = "Remote workstation") {
  const host: HostProfile = {
    serverId: "remote",
    label,
    appearance: { ...defaultHostAppearance(), ...appearance },
    lifecycle: {},
    connections: [],
    preferredConnectionId: null,
    createdAt: "",
    updatedAt: "",
  };
  return host;
}

function menuFor(view: ReturnType<typeof render>, triggerLabel: string): HTMLElement {
  const group = view.getByRole("combobox", { name: triggerLabel }).closest('[role="group"]');
  if (!(group instanceof HTMLElement)) throw new Error(`No menu for ${triggerLabel}`);
  return group;
}

function choose(view: ReturnType<typeof render>, triggerLabel: string, option: string) {
  const item = Array.from(menuFor(view, triggerLabel).querySelectorAll("button")).find(
    (button) => button.textContent === option,
  );
  if (!item) throw new Error(`No option ${option} in ${triggerLabel}`);
  fireEvent.click(item);
}

function checkedOptions(view: ReturnType<typeof render>, triggerLabel: string): string[] {
  return Array.from(menuFor(view, triggerLabel).querySelectorAll('[aria-checked="true"]')).map(
    (item) => item.textContent ?? "",
  );
}

function previewBadge(view: ReturnType<typeof render>): unknown {
  return JSON.parse(
    view.getByTestId("workspace-meta-row").getAttribute("data-host-badge") ?? "null",
  );
}

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.localDaemon = { status: "resolved", serverId: null };
  mocks.renameValue = "";
  await i18n.changeLanguage("en");
});
afterEach(() => cleanup());

describe("HostAppearanceSection", () => {
  describe("name", () => {
    it("renames the host to the trimmed value", async () => {
      const view = render(<HostAppearanceSection host={hostWith()} />);
      expect(view.getByText("Remote workstation")).toBeTruthy();
      expect(view.queryByTestId("host-page-rename-modal")).toBeNull();

      fireEvent.click(view.getByRole("button", { name: "Edit label" }));
      const modal = view.getByTestId("host-page-rename-modal");
      expect(modal.getAttribute("aria-label")).toBe("Rename host");
      expect(modal.getAttribute("data-initial")).toBe("Remote workstation");

      mocks.renameValue = "  Build box ";
      fireEvent.click(view.getByText("Rename"));
      await waitFor(() =>
        expect(mocks.renameHost).toHaveBeenCalledExactlyOnceWith("remote", "Build box"),
      );
    });

    it("does not rename when only the surrounding whitespace differs", () => {
      const view = render(<HostAppearanceSection host={hostWith({}, "Remote workstation ")} />);
      fireEvent.click(view.getByRole("button", { name: "Edit label" }));
      mocks.renameValue = " Remote workstation";
      fireEvent.click(view.getByText("Rename"));
      expect(mocks.renameHost).not.toHaveBeenCalled();
    });

    it("closes the rename dialog", () => {
      const view = render(<HostAppearanceSection host={hostWith()} />);
      fireEvent.click(view.getByRole("button", { name: "Edit label" }));
      fireEvent.click(view.getByTestId("host-page-rename-modal-close"));
      expect(view.queryByTestId("host-page-rename-modal")).toBeNull();
    });
  });

  describe("color", () => {
    it("shows the saved color and saves a newly picked one", async () => {
      const view = render(<HostAppearanceSection host={hostWith({ color: "sky" })} />);
      expect(checkedOptions(view, "Color, Sky")).toEqual(["Sky"]);
      choose(view, "Color, Sky", "Violet");
      await waitFor(() =>
        expect(mocks.setHostColor).toHaveBeenCalledExactlyOnceWith("remote", "violet"),
      );
    });

    it("offers going back to no color", async () => {
      const view = render(<HostAppearanceSection host={hostWith({ color: "sky" })} />);
      choose(view, "Color, Sky", "Default");
      await waitFor(() =>
        expect(mocks.setHostColor).toHaveBeenCalledExactlyOnceWith("remote", "none"),
      );
    });
  });

  describe("sidebar badge", () => {
    it("defaults a remote host to a named badge and previews it as the sidebar draws it", () => {
      mocks.localDaemon = { status: "resolved", serverId: "this-machine" };
      const view = render(<HostAppearanceSection host={hostWith({ color: "sky" })} />);
      expect(checkedOptions(view, "Sidebar badge, Name")).toEqual(["Name"]);
      expect(view.getByTestId("host-appearance-preview").textContent).toBe("my-workspace");
      expect(previewBadge(view)).toEqual({
        serverId: "remote",
        label: "Remote workstation",
        color: "sky",
        showLabel: true,
      });
    });

    it("defaults the local host to no badge", () => {
      mocks.localDaemon = { status: "resolved", serverId: "remote" };
      const view = render(<HostAppearanceSection host={hostWith()} />);
      expect(checkedOptions(view, "Sidebar badge, Hidden")).toEqual(["Hidden"]);
      expect(previewBadge(view)).toBeNull();
    });

    it("previews an icon-only badge without its label", () => {
      const view = render(<HostAppearanceSection host={hostWith({ badgeDisplay: "icon" })} />);
      expect(checkedOptions(view, "Sidebar badge, Icon only")).toEqual(["Icon only"]);
      expect(previewBadge(view)).toMatchObject({ showLabel: false });
    });

    it("saves a newly picked badge display", async () => {
      const view = render(<HostAppearanceSection host={hostWith()} />);
      choose(view, "Sidebar badge, Name", "Icon only");
      await waitFor(() =>
        expect(mocks.setHostBadgeDisplay).toHaveBeenCalledExactlyOnceWith("remote", "icon"),
      );
    });

    it.each(["loading", "error"])(
      "is left out while it is unknown whether this is the local host (%s)",
      (status) => {
        mocks.localDaemon = { status };
        const view = render(<HostAppearanceSection host={hostWith()} />);
        expect(view.queryByTestId("host-appearance-preview")).toBeNull();
        expect(view.queryByText("Sidebar badge")).toBeNull();
        // The rest of the section does not depend on that answer.
        expect(view.getByRole("combobox", { name: "Color, Default" })).toBeTruthy();
      },
    );

    it("shows an explicit choice even while the local host is unresolved", () => {
      mocks.localDaemon = { status: "loading" };
      const view = render(<HostAppearanceSection host={hostWith({ badgeDisplay: "hidden" })} />);
      expect(checkedOptions(view, "Sidebar badge, Hidden")).toEqual(["Hidden"]);
    });
  });
});
