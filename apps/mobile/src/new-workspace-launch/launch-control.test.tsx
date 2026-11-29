// @vitest-environment jsdom
import React from "react";
import { cleanup, configure, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalProfile } from "@ait/protocol/messages";
import { PROMPT_SENTINEL } from "@ait/protocol/terminal-profiles";
import { i18n } from "@/i18n/i18next";
import { LaunchControl } from "./launch-control";
import type { LaunchTarget } from "./target";

configure({ defaultHidden: true });

const h = vi.hoisted(() => ({ push: vi.fn(), tooltipEnabled: [] as boolean[] }));

vi.mock("expo-router", () => ({ useRouter: () => ({ push: h.push }) }));
// The shared icon stub lacks the chat icon.
vi.mock("lucide-react-native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lucide-react-native")>()),
  MessageCircle: () => <span data-icon="chat" />,
  SquareTerminal: () => <span data-icon="blank-terminal" />,
}));
vi.mock("@/components/terminal-profile-icon", () => ({
  TerminalProfileIcon: ({ iconKey }: { iconKey?: string }) => (
    <span data-icon={`profile:${iconKey ?? "none"}`} />
  ),
}));
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({
    enabledOnDesktop,
    children,
  }: {
    enabledOnDesktop: boolean;
    children: React.ReactNode;
  }) => {
    h.tooltipEnabled.push(enabledOnDesktop);
    return <>{children}</>;
  },
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipContent: ({ children }: { children: React.ReactNode }) => (
    <div role="tooltip">{children}</div>
  ),
}));
vi.mock("@/components/ui/dropdown-menu", async () => {
  const ReactModule = await import("react");
  const Menu = ReactModule.createContext({ open: false, onOpenChange: (_open: boolean) => {} });
  return {
    DropdownMenu: ({
      open,
      onOpenChange,
      children,
    }: {
      open: boolean;
      onOpenChange: (open: boolean) => void;
      children: React.ReactNode;
    }) => <Menu.Provider value={{ open, onOpenChange }}>{children}</Menu.Provider>,
    DropdownMenuTrigger: ({
      testID,
      disabled,
      accessibilityLabel,
      children,
    }: {
      testID: string;
      disabled: boolean;
      accessibilityLabel: string;
      children: React.ReactNode;
    }) => {
      const menu = ReactModule.useContext(Menu);
      return (
        <button
          type="button"
          data-testid={testID}
          aria-label={accessibilityLabel}
          disabled={disabled}
          onClick={() => menu.onOpenChange(!menu.open)}
        >
          {children}
        </button>
      );
    },
    DropdownMenuContent: ({
      sheetTitle,
      testID,
      children,
    }: {
      sheetTitle: string;
      testID: string;
      children: React.ReactNode;
    }) =>
      ReactModule.useContext(Menu).open ? (
        <div role="menu" aria-label={sheetTitle} data-testid={testID}>
          {children}
        </div>
      ) : null,
    DropdownMenuItem: ({
      testID,
      selected,
      leading,
      onSelect,
      children,
    }: {
      testID: string;
      selected?: boolean;
      leading?: React.ReactNode;
      onSelect: () => void;
      children: React.ReactNode;
    }) => {
      const menu = ReactModule.useContext(Menu);
      return (
        <button
          type="button"
          role="menuitemradio"
          aria-checked={selected === true}
          data-testid={testID}
          onClick={() => {
            onSelect();
            menu.onOpenChange(false);
          }}
        >
          {leading}
          {children}
        </button>
      );
    },
    DropdownMenuLabel: ({ children }: { children: React.ReactNode }) => (
      <div role="presentation" data-testid="menu-label">
        {children}
      </div>
    ),
    DropdownMenuSeparator: () => <hr />,
  };
});

const profiles: TerminalProfile[] = [
  { id: "codex", name: "Codex", command: "codex", args: ["--full-auto", PROMPT_SENTINEL] },
  { id: "htop", name: "Monitor", command: "htop", icon: "activity" },
];

function setup(
  target: LaunchTarget,
  patch: Partial<React.ComponentProps<typeof LaunchControl>> = {},
) {
  const onChange = vi.fn();
  const view = render(
    <LaunchControl
      serverId="host a"
      target={target}
      onChange={onChange}
      profiles={profiles}
      badgePressableStyle={undefined}
      {...patch}
    />,
  );
  const openMenu = () => fireEvent.click(view.getByTestId("new-workspace-launch-trigger"));
  const checked = () =>
    view
      .getAllByRole("menuitemradio")
      .filter((item) => item.getAttribute("aria-checked") === "true")
      .map((item) => item.dataset.testid);
  return { ...view, onChange, openMenu, checked };
}

const iconOf = (element: HTMLElement) =>
  element.querySelector<HTMLElement>("[data-icon]")?.dataset.icon;

beforeEach(async () => {
  await i18n.changeLanguage("en");
  h.tooltipEnabled.length = 0;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("LaunchControl", () => {
  it("reads as Chat and keeps the menu closed until asked", () => {
    const { getByTestId, getByRole, queryByTestId } = setup({ kind: "chat" });
    const trigger = getByTestId("new-workspace-launch-trigger");

    expect(trigger.textContent).toBe("Chat");
    expect(trigger.getAttribute("aria-label")).toBe("Choose what to launch");
    expect(iconOf(trigger)).toBe("chat");
    expect(getByRole("tooltip").textContent).toBe("Choose what to launch");
    expect(queryByTestId("new-workspace-launch-menu")).toBeNull();
  });

  it("leads with Terminal and names the selected profile after it", () => {
    const { getByTestId } = setup({ kind: "terminal", profileId: "htop" });
    const trigger = getByTestId("new-workspace-launch-trigger");

    expect(trigger.textContent).toBe("Terminal Monitor");
    expect(iconOf(trigger)).toBe("profile:activity");
  });

  it("reads as a plain Terminal for a blank terminal or a profile that no longer exists", () => {
    const blank = setup({ kind: "terminal", profileId: "blank" });
    const trigger = blank.getByTestId("new-workspace-launch-trigger");
    expect(trigger.textContent).toBe("Terminal");
    expect(iconOf(trigger)).toBe("blank-terminal");
    cleanup();

    const removed = setup({ kind: "terminal", profileId: "deleted" });
    expect(removed.getByTestId("new-workspace-launch-trigger").textContent).toBe("Terminal");
    removed.openMenu();
    expect(removed.checked()).toEqual([]);
  });

  it("groups terminal choices under their own label and previews what each profile runs", () => {
    const { getByTestId, getAllByRole, openMenu } = setup({ kind: "chat" });
    openMenu();

    expect(getByTestId("new-workspace-launch-menu").getAttribute("aria-label")).toBe(
      "What to launch",
    );
    expect(getByTestId("menu-label").textContent).toBe("Terminal");
    expect(getAllByRole("menuitemradio").map((item) => item.textContent)).toEqual([
      "Chat",
      "Terminal",
      "Codex codex --full-auto",
      "Monitor htop",
      "Manage profiles",
    ]);
    expect(iconOf(getByTestId("new-workspace-launch-option-codex"))).toBe("profile:codex");
  });

  it.each<[LaunchTarget, string]>([
    [{ kind: "chat" }, "new-workspace-launch-option-chat"],
    [{ kind: "terminal", profileId: "blank" }, "new-workspace-launch-option-blank"],
    [{ kind: "terminal", profileId: "codex" }, "new-workspace-launch-option-codex"],
  ])("checks only the current target in the menu %#", (target, testId) => {
    const { openMenu, checked } = setup(target);
    openMenu();
    expect(checked()).toEqual([testId]);
  });

  it("reports the chosen target", () => {
    const { getByTestId, onChange, openMenu } = setup({ kind: "terminal", profileId: "codex" });

    openMenu();
    fireEvent.click(getByTestId("new-workspace-launch-option-chat"));
    expect(onChange).toHaveBeenLastCalledWith({ kind: "chat" });

    openMenu();
    fireEvent.click(getByTestId("new-workspace-launch-option-blank"));
    expect(onChange).toHaveBeenLastCalledWith({ kind: "terminal", profileId: "blank" });

    openMenu();
    fireEvent.click(getByTestId("new-workspace-launch-option-htop"));
    expect(onChange).toHaveBeenLastCalledWith({ kind: "terminal", profileId: "htop" });
    expect(onChange).toHaveBeenCalledTimes(3);
  });

  it("opens the host's terminal profile settings without changing the target", () => {
    const { getByTestId, onChange, openMenu } = setup({ kind: "chat" });

    openMenu();
    fireEvent.click(getByTestId("new-workspace-launch-manage-profiles"));
    expect(h.push).toHaveBeenCalledExactlyOnceWith("/settings/hosts/host%20a/terminals");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("suppresses the tooltip while the menu is open", () => {
    const { openMenu } = setup({ kind: "chat" });
    expect(h.tooltipEnabled.at(-1)).toBe(true);
    openMenu();
    expect(h.tooltipEnabled.at(-1)).toBe(false);
  });

  it("cannot be opened while disabled", () => {
    const { getByTestId, queryByTestId, openMenu } = setup({ kind: "chat" }, { disabled: true });

    expect((getByTestId("new-workspace-launch-trigger") as HTMLButtonElement).disabled).toBe(true);
    openMenu();
    expect(queryByTestId("new-workspace-launch-menu")).toBeNull();
  });
});
