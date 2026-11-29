// @vitest-environment jsdom
import React, { type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSkillsStatus } from "@ait/protocol/messages";
import { AgentSkillsSection } from "./index";

interface SkillsState {
  connected: boolean;
  supported: boolean;
  status: AgentSkillsStatus | null;
  error: Error | null;
  isWorking: boolean;
}

const mocks = vi.hoisted(() => ({
  skills: { current: null as unknown },
  refresh: vi.fn(async () => undefined),
  reconcile: vi.fn(async () => undefined),
  uninstall: vi.fn(async () => undefined),
  saveSelection: vi.fn(),
  confirmDialog: vi.fn(),
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@react-navigation/native", async () => {
  const { useEffect } = await import("react");
  return { useFocusEffect: (effect: () => void) => useEffect(effect, [effect]) };
});
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: mocks.confirmDialog }));
vi.mock("./use-agent-skills", () => ({
  useAgentSkills: () => ({
    ...(mocks.skills.current as SkillsState),
    refresh: mocks.refresh,
    reconcile: mocks.reconcile,
    uninstall: mocks.uninstall,
    saveSelection: mocks.saveSelection,
  }),
}));
vi.mock("./selection-sheet", () => ({
  SkillSelectionSheet: ({
    visible,
    available,
    selection,
    isSaving,
    onSave,
    onClose,
  }: {
    visible: boolean;
    available: readonly string[];
    selection: unknown;
    isSaving: boolean;
    onSave: unknown;
    onClose: () => void;
  }) =>
    visible ? (
      <div
        data-testid="skill-sheet"
        data-available={available.join(",")}
        data-selection={JSON.stringify(selection)}
        data-saving={String(isSaving)}
        data-saves-through-host={String(onSave === mocks.saveSelection)}
      >
        <button data-testid="skill-sheet-close" onClick={onClose} />
      </div>
    ) : null,
}));
vi.mock("@/components/settings/headings/settings-section", () => ({
  SettingsSection: ({ title, children }: { title: string; children: ReactNode }) => (
    <section aria-label={title}>{children}</section>
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    onPress: () => void;
    disabled?: boolean;
    accessibilityLabel?: string;
  }) => (
    <button aria-label={accessibilityLabel} disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));

function status(overrides: Partial<AgentSkillsStatus> = {}): AgentSkillsStatus {
  return {
    state: "not-installed",
    ops: [],
    available: ["ait-loop", "ait-review"],
    installed: [],
    selection: { mode: "all" },
    ...overrides,
  };
}

function setSkills(overrides: Partial<SkillsState> = {}) {
  mocks.skills.current = {
    connected: true,
    supported: true,
    status: status(),
    error: null,
    isWorking: false,
    ...overrides,
  };
}

function button(name: string): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>("button", { name });
}

async function press(name: string) {
  await act(async () => {
    fireEvent.click(button(name));
  });
}

beforeEach(() => {
  setSkills();
  mocks.refresh.mockClear();
  mocks.reconcile.mockClear();
  mocks.uninstall.mockClear();
  mocks.confirmDialog.mockReset().mockResolvedValue(true);
});

afterEach(() => {
  cleanup();
});

describe("AgentSkillsSection", () => {
  it("refreshes on focus and installs the selected skills without asking", async () => {
    render(<AgentSkillsSection serverId="host" />);

    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    expect(screen.getByText("settings.host.skills.description")).toBeTruthy();
    await press("settings.host.skills.actions.install");

    expect(mocks.reconcile).toHaveBeenCalledTimes(1);
    expect(mocks.confirmDialog).not.toHaveBeenCalled();
  });

  it("shows progress and blocks every action while the host is working", () => {
    setSkills({ isWorking: true });
    render(<AgentSkillsSection serverId="host" />);

    expect(button("settings.host.skills.actions.installing").disabled).toBe(true);
    expect(button("settings.host.skills.choose").disabled).toBe(true);
  });

  it.each([
    ["disconnected", { connected: false }, "settings.host.skills.unavailable"],
    ["too old to manage skills", { supported: false }, "settings.host.skills.unsupported"],
  ])("explains a host that is %s and does not ask it for status", (_name, state, message) => {
    setSkills(state);
    render(<AgentSkillsSection serverId="host" />);

    expect(screen.getByTestId("host-agent-skills-unavailable").textContent).toBe(message);
    expect(screen.queryByTestId("host-agent-skills-card")).toBeNull();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it("lists pending changes in add, update order when confirming an update", async () => {
    setSkills({
      status: status({
        state: "drift",
        ops: [
          { kind: "update", name: "ait-ship" },
          { kind: "delete", name: "ait-old" },
          { kind: "add", name: "ait-review" },
          { kind: "add", name: "ait-loop" },
        ],
      }),
    });
    render(<AgentSkillsSection serverId="host" />);
    expect(screen.getByText("settings.host.skills.updateAvailable")).toBeTruthy();

    await press("settings.host.skills.actions.update");

    expect(mocks.confirmDialog).toHaveBeenCalledWith({
      title: "settings.host.skills.updateTitle",
      message: [
        "settings.host.skills.operations.add ait-loop",
        "settings.host.skills.operations.add ait-review",
        "settings.host.skills.operations.update ait-ship",
      ].join("\n"),
      confirmLabel: "settings.host.skills.actions.update",
    });
    expect(mocks.reconcile).toHaveBeenCalledTimes(1);
  });

  it("does not update when the confirmation is declined, or while already working", async () => {
    setSkills({ status: status({ state: "drift", ops: [{ kind: "add", name: "ait-loop" }] }) });
    mocks.confirmDialog.mockResolvedValue(false);
    const view = render(<AgentSkillsSection serverId="host" />);
    await press("settings.host.skills.actions.update");
    expect(mocks.reconcile).not.toHaveBeenCalled();

    setSkills({
      isWorking: true,
      status: status({ state: "drift", ops: [{ kind: "add", name: "ait-loop" }] }),
    });
    view.rerender(<AgentSkillsSection serverId="host" />);
    expect(button("settings.host.skills.actions.working").disabled).toBe(true);
    expect(button("settings.host.skills.actions.uninstall").disabled).toBe(true);
  });

  it("treats leftover deletions alone as installed and uninstalls only after confirmation", async () => {
    setSkills({
      status: status({ state: "drift", ops: [{ kind: "delete", name: "ait-old" }] }),
    });
    render(<AgentSkillsSection serverId="host" />);

    expect(screen.getByText("settings.host.skills.actions.installed")).toBeTruthy();
    expect(screen.getByText("settings.host.skills.description")).toBeTruthy();
    expect(screen.queryByText("settings.host.skills.actions.update")).toBeNull();

    mocks.confirmDialog.mockResolvedValueOnce(false);
    await press("settings.host.skills.actions.uninstall");
    expect(mocks.uninstall).not.toHaveBeenCalled();

    await press("settings.host.skills.actions.uninstall");
    expect(mocks.confirmDialog).toHaveBeenLastCalledWith({
      title: "settings.host.skills.uninstallTitle",
      message: "settings.host.skills.uninstallMessage",
      confirmLabel: "settings.host.skills.actions.uninstall",
      destructive: true,
    });
    expect(mocks.uninstall).toHaveBeenCalledTimes(1);
  });

  it("offers no install action when none of the chosen skills exists on the host", () => {
    setSkills({ status: status({ selection: { mode: "custom", skills: ["ait-gone"] } }) });
    const view = render(<AgentSkillsSection serverId="host" />);
    expect(screen.queryByText("settings.host.skills.actions.install")).toBeNull();

    setSkills({ status: status({ available: [] }) });
    view.rerender(<AgentSkillsSection serverId="host" />);
    expect(screen.queryByText("settings.host.skills.actions.install")).toBeNull();

    setSkills({ status: status({ selection: { mode: "custom", skills: ["ait-review"] } }) });
    view.rerender(<AgentSkillsSection serverId="host" />);
    expect(screen.getByText("settings.host.skills.actions.install")).toBeTruthy();
  });

  it("opens the selection sheet on the host's current selection and closes it again", async () => {
    setSkills({ status: status({ selection: { mode: "custom", skills: ["ait-loop"] } }) });
    render(<AgentSkillsSection serverId="host" />);
    expect(screen.queryByTestId("skill-sheet")).toBeNull();

    await press("settings.host.skills.choose");

    const sheet = screen.getByTestId("skill-sheet");
    expect(sheet.getAttribute("data-available")).toBe("ait-loop,ait-review");
    expect(sheet.getAttribute("data-selection")).toBe('{"mode":"custom","skills":["ait-loop"]}');
    expect(sheet.getAttribute("data-saves-through-host")).toBe("true");
    fireEvent.click(screen.getByTestId("skill-sheet-close"));
    expect(screen.queryByTestId("skill-sheet")).toBeNull();
  });

  it("shows a status failure with a retry and keeps choosing disabled until status arrives", async () => {
    setSkills({ status: null, error: new Error("status request timed out") });
    render(<AgentSkillsSection serverId="host" />);

    expect(screen.getByTestId("host-agent-skills-error").textContent).toContain(
      "status request timed out",
    );
    expect(button("settings.host.skills.choose").disabled).toBe(true);
    expect(screen.queryByText("settings.host.skills.actions.install")).toBeNull();
    mocks.refresh.mockClear();

    await press("common.actions.retry");
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });
});
