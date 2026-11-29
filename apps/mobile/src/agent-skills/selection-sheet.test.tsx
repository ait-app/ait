// @vitest-environment jsdom
import React, { type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSkillSelection, AgentSkillsSaveResult } from "@ait/protocol/messages";
import { SkillSelectionSheet } from "./selection-sheet";

const mocks = vi.hoisted(() => ({ confirmDialog: vi.fn() }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key} ${JSON.stringify(params)}` : key,
  }),
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: mocks.confirmDialog }));
vi.mock("@/components/settings/headings/settings-section", () => ({
  SettingsSection: ({ title, children }: { title: string; children: ReactNode }) => (
    <section aria-label={title}>{children}</section>
  ),
}));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    visible,
    header,
    footer,
    children,
    onClose,
    testID,
  }: {
    visible: boolean;
    header: { title: string };
    footer: ReactNode;
    children: ReactNode;
    onClose: () => void;
    testID: string;
  }) =>
    visible ? (
      <div data-testid={testID}>
        <h2>{header.title}</h2>
        <button data-testid="sheet-dismiss" onClick={onClose} />
        {children}
        {footer}
      </div>
    ) : null,
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
    loading,
    testID,
  }: {
    children: ReactNode;
    onPress: () => void;
    disabled?: boolean;
    loading?: boolean;
    testID?: string;
  }) => (
    <button
      data-testid={testID}
      data-loading={String(Boolean(loading))}
      disabled={disabled}
      onClick={onPress}
    >
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/switch", () => ({
  Switch: ({
    value,
    onValueChange,
    disabled,
    testID,
  }: {
    value: boolean;
    onValueChange: (value: boolean) => void;
    disabled?: boolean;
    testID?: string;
  }) => (
    <input
      type="checkbox"
      data-testid={testID}
      checked={value}
      disabled={disabled}
      onChange={() => onValueChange(!value)}
    />
  ),
}));

const available = ["ait-loop", "ait-review", "ait-ship"];

function saved(confirmationRequired: AgentSkillsSaveResult["confirmationRequired"] = null) {
  return {
    state: "up-to-date",
    ops: [],
    available,
    installed: [],
    selection: { mode: "all" },
    confirmationRequired,
  } satisfies AgentSkillsSaveResult;
}

const onSave =
  vi.fn<
    (
      selection: AgentSkillSelection,
      confirmedRemovals?: readonly string[],
    ) => Promise<AgentSkillsSaveResult>
  >();
const onClose = vi.fn();

function sheet(props: Partial<React.ComponentProps<typeof SkillSelectionSheet>> = {}) {
  return (
    <SkillSelectionSheet
      visible
      available={available}
      selection={{ mode: "custom", skills: ["ait-review"] }}
      isSaving={false}
      onSave={onSave}
      onClose={onClose}
      {...props}
    />
  );
}

function checkbox(name: string): HTMLElement {
  return screen.getByRole("checkbox", { name });
}

function checkedSkills(): string[] {
  return available.filter((name) => checkbox(name).getAttribute("aria-checked") === "true");
}

function allSwitch(): HTMLInputElement {
  return screen.getByTestId<HTMLInputElement>("skill-selection-all");
}

async function save() {
  await act(async () => {
    fireEvent.click(screen.getByTestId("skill-selection-save"));
  });
}

beforeEach(() => {
  onSave.mockReset().mockResolvedValue(saved());
  onClose.mockReset();
  mocks.confirmDialog.mockReset().mockResolvedValue(true);
});

afterEach(() => {
  cleanup();
});

describe("SkillSelectionSheet", () => {
  it("saves the toggled skills in sorted order and closes", async () => {
    render(sheet());
    expect(screen.getByText("settings.host.skills.choose")).toBeTruthy();
    expect(allSwitch().checked).toBe(false);
    expect(checkedSkills()).toEqual(["ait-review"]);

    fireEvent.click(checkbox("ait-ship"));
    fireEvent.click(checkbox("ait-loop"));
    fireEvent.click(checkbox("ait-review"));
    expect(checkedSkills()).toEqual(["ait-loop", "ait-ship"]);
    await save();

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith({ mode: "custom", skills: ["ait-loop", "ait-ship"] });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mocks.confirmDialog).not.toHaveBeenCalled();
  });

  it("locks the list while every skill is selected and starts from all of them when turned off", async () => {
    render(sheet({ selection: { mode: "all" } }));
    expect(allSwitch().checked).toBe(true);
    expect(checkedSkills()).toEqual(available);
    expect(checkbox("ait-loop").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(checkbox("ait-loop"));
    expect(checkedSkills()).toEqual(available);

    fireEvent.click(allSwitch());
    expect(checkedSkills()).toEqual(available);
    expect(checkbox("ait-loop").getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(checkbox("ait-loop"));
    expect(checkedSkills()).toEqual(["ait-review", "ait-ship"]);

    fireEvent.click(allSwitch());
    await save();
    expect(onSave).toHaveBeenCalledWith({ mode: "all" });
  });

  it("asks before removing installed skills and resends the save with the confirmed names", async () => {
    onSave
      .mockResolvedValueOnce(saved({ removals: ["ait-loop", "ait-ship"] }))
      .mockResolvedValueOnce(saved());
    render(sheet());
    await save();

    expect(mocks.confirmDialog).toHaveBeenCalledWith({
      title: "settings.host.skills.removeTitle",
      message: 'settings.host.skills.removeMessage {"skills":"ait-loop, ait-ship"}',
      confirmLabel: "settings.host.skills.actions.remove",
      destructive: true,
    });
    expect(onSave).toHaveBeenCalledTimes(2);
    expect(onSave).toHaveBeenLastCalledWith({ mode: "custom", skills: ["ait-review"] }, [
      "ait-loop",
      "ait-ship",
    ]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("stays open with nothing removed when the removal is declined", async () => {
    onSave.mockResolvedValueOnce(saved({ removals: ["ait-loop"] }));
    mocks.confirmDialog.mockResolvedValue(false);
    render(sheet());
    await save();

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByText("settings.host.skills.saveFailed")).toBeNull();
  });

  it("reports a failure instead of deleting a list that changed while the dialog was open", async () => {
    onSave
      .mockResolvedValueOnce(saved({ removals: ["ait-loop"] }))
      .mockResolvedValueOnce(saved({ removals: ["ait-loop", "ait-ship"] }));
    render(sheet());
    await save();

    expect(mocks.confirmDialog).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledTimes(2);
    expect(screen.getByText("settings.host.skills.saveFailed")).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("shows a save failure and clears it on the next attempt", async () => {
    onSave.mockRejectedValueOnce(new Error("host went away"));
    render(sheet());
    await save();
    expect(screen.getByText("settings.host.skills.saveFailed")).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();

    await save();
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("settings.host.skills.saveFailed")).toBeNull();
  });

  it("cannot be dismissed or edited while a save is in flight", () => {
    render(sheet({ isSaving: true }));

    const saveButton = screen.getByTestId("skill-selection-save");
    expect(saveButton.textContent).toBe("settings.host.skills.actions.saving");
    expect(saveButton.getAttribute("data-loading")).toBe("true");
    expect(allSwitch().disabled).toBe(true);
    expect(checkbox("ait-loop").getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText<HTMLButtonElement>("common.actions.cancel").disabled).toBe(true);

    fireEvent.click(screen.getByTestId("sheet-dismiss"));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes from cancel without saving", () => {
    render(sheet());
    fireEvent.click(checkbox("ait-loop"));

    fireEvent.click(screen.getByText("common.actions.cancel"));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("keeps edits across a background status refresh and reseeds only when reopened", () => {
    const view = render(sheet());
    fireEvent.click(checkbox("ait-loop"));
    expect(checkedSkills()).toEqual(["ait-loop", "ait-review"]);

    // A refresh hands back a new selection object while the sheet is still open.
    view.rerender(sheet({ selection: { mode: "custom", skills: ["ait-ship"] } }));
    expect(checkedSkills()).toEqual(["ait-loop", "ait-review"]);

    view.rerender(sheet({ visible: false, selection: { mode: "custom", skills: ["ait-ship"] } }));
    view.rerender(sheet({ selection: { mode: "custom", skills: ["ait-ship"] } }));
    expect(checkedSkills()).toEqual(["ait-ship"]);
  });

  it("says so when the host offers no skills", () => {
    render(sheet({ available: [], selection: { mode: "all" } }));

    expect(screen.getByText("settings.host.skills.chooseEmpty")).toBeTruthy();
    expect(screen.queryAllByRole("checkbox", { name: /ait-/ })).toEqual([]);
  });
});
