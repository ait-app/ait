// @vitest-environment jsdom
import React, { useEffect } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { create } from "zustand";
import type { ScheduleSummary } from "@ait/protocol/schedule/types";
import type { HostChoice } from "@/hosts/host-groups";
import { i18n } from "@/i18n/i18next";
import type { ScheduleFormModel, ScheduleFormState } from "@/schedules/schedule-form-model";
import type { ProjectSummary } from "@/utils/projects";
import { ScheduleFormSheet, WorkspaceScheduleForm } from "./schedule-form-sheet";

const harness = vi.hoisted(() => ({
  createSchedule: vi.fn(async (_input: unknown): Promise<unknown> => ({ id: "created" })),
  updateSchedule: vi.fn(async (_input: unknown) => {}),
  updatePreferences: vi.fn(async (_update: unknown) => {}),
  refetchIfStale: vi.fn(),
  refresh: vi.fn(async () => {}),
  preferences: {},
  features: [] as unknown[],
}));
const FAST_FEATURE = { type: "toggle", id: "fast", label: "Fast", value: false };
const hosts: HostChoice[] = [{ serverId: "host-a", label: "Host A" }];
const projects: ProjectSummary[] = [];
const scopeWorkspaces = [
  {
    id: "workspace-a",
    projectId: "project-a",
    serverId: "host-a",
    serverName: "Host A",
    name: "Feature",
    cwd: "/worktrees/feature",
  },
];
const agentId = "11111111-1111-4111-8111-111111111111";
const agents = [
  {
    id: agentId,
    serverId: "host-a",
    workspaceId: "workspace-a",
    title: "My agent",
    archivedAt: null,
  },
];

vi.mock("@/hooks/use-projects", () => ({ useProjects: () => ({ projects, isLoading: false }) }));
vi.mock("@/schedules/use-schedule-workspaces", () => ({
  useScheduleWorkspaces: () => scopeWorkspaces,
}));
vi.mock("@/hooks/use-aggregated-agents", () => ({ useAggregatedAgents: () => ({ agents }) }));
vi.mock("@/runtime/host-runtime", () => ({ useHosts: () => hosts }));
vi.mock("@/stores/session-store", () => ({ useSessionStore: create(() => ({ sessions: {} })) }));
vi.mock("@/hooks/use-form-preferences", () => ({
  useFormPreferences: () => ({
    preferences: harness.preferences,
    updatePreferences: harness.updatePreferences,
  }),
  mergeProviderPreferences: ({ preferences }: { preferences: object }) => preferences,
}));
vi.mock("@/hooks/use-schedule-mutations", () => ({
  useScheduleMutations: () => ({
    createSchedule: harness.createSchedule,
    updateSchedule: harness.updateSchedule,
    isCreating: false,
    isUpdating: false,
  }),
}));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
// One provider with a model that has a reasoning level and a session mode.
vi.mock("@/schedules/use-schedule-form-provider-snapshot", () => ({
  useScheduleFormProviderSnapshot: (model: ScheduleFormModel) => {
    useEffect(() => {
      model.applyProviderSnapshot("host-a", {
        entries: [
          {
            provider: "mock",
            label: "Mock",
            status: "ready",
            enabled: true,
            fetchedAt: "2026-10-12T00:00:00Z",
            modes: [{ id: "plan", label: "Plan" }],
            models: [
              {
                provider: "mock",
                id: "model-a",
                label: "Model A",
                thinkingOptions: [{ id: "high", label: "High" }],
              },
            ],
          },
        ],
      });
    }, [model]);
    return {
      isLoading: false,
      isFetching: false,
      isRefreshing: false,
      refetchIfStale: harness.refetchIfStale,
      refresh: harness.refresh,
    };
  },
}));
vi.mock("@/schedules/use-schedule-form-features", () => ({
  useScheduleFormFeatures: (model: ScheduleFormModel, state: ScheduleFormState) => {
    const requestKey = state.featureRequestKey;
    useEffect(() => {
      if (!requestKey) return;
      model.applyFeatures(requestKey, harness.features as never);
    }, [model, requestKey]);
  },
}));
vi.mock("@/components/ui/switch", () => ({
  Switch: ({
    value,
    onValueChange,
    testID,
  }: {
    value: boolean;
    onValueChange: (value: boolean) => void;
    testID: string;
  }) => (
    <button
      type="button"
      data-testid={testID}
      aria-pressed={value}
      onClick={() => onValueChange(!value)}
    />
  ),
}));
vi.mock("@/components/combined-model-selector", () => ({
  CombinedModelSelector: ({
    onSelect,
    onOpen,
    onRetryProvider,
    renderTrigger,
    desktopMinWidth,
  }: {
    onSelect: (provider: string, model: string) => void;
    onOpen: () => void;
    onRetryProvider: (provider: string) => void;
    renderTrigger: (input: Record<string, unknown>) => React.ReactNode;
    desktopMinWidth?: number;
  }) => (
    <div data-testid="model-selector" data-desktop-min-width={desktopMinWidth}>
      {renderTrigger({
        selectedModelLabel: "Pick a model",
        onPress: () => {},
        disabled: false,
        isOpen: false,
        hovered: false,
        pressed: false,
      })}
      <button onClick={() => onSelect("mock", "model-a")}>Choose model</button>
      <button onClick={onOpen}>Open models</button>
      <button onClick={() => onRetryProvider("mock")}>Retry provider</button>
    </div>
  ),
}));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    children,
    testID,
    visible,
    onClose,
    onDismiss,
  }: {
    children: React.ReactNode;
    testID?: string;
    visible: boolean;
    onClose: () => void;
    onDismiss?: () => void;
  }) => (
    <div data-testid={testID} data-visible={String(visible)}>
      <button type="button" data-testid="sheet-close" onClick={onClose} />
      <button type="button" data-testid="sheet-dismissed" onClick={() => onDismiss?.()} />
      {children}
    </div>
  ),
}));
vi.mock("@/components/ui/combobox", () => ({
  ComboboxItem: ({ testID, label }: { testID?: string; label: string }) => (
    <span data-testid={`rendered-${testID ?? label}`}>{label}</span>
  ),
}));
// A native select per field, plus each option as the field's own renderer draws it.
vi.mock("@/components/ui/select-field", () => ({
  SelectField: ({
    label,
    triggerTestID,
    options,
    value,
    onChange,
    disabled,
    renderOption,
  }: {
    label: string;
    triggerTestID?: string;
    options: { id: string; value: string; label: string; testID?: string }[];
    value: string;
    onChange: (value: string) => void;
    disabled?: boolean;
    renderOption?: (input: Record<string, unknown>) => React.ReactNode;
  }) => (
    <div>
      <select
        aria-label={label}
        data-testid={triggerTestID}
        value={value ?? ""}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">Choose</option>
        {options.map((option) => (
          <option key={option.id} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      {renderOption
        ? options.map((option) => (
            <div key={option.id}>
              {renderOption({ option, selected: false, active: false, onPress: () => {} })}
            </div>
          ))
        : null}
    </div>
  ),
  SelectFieldTrigger: ({
    label,
    leading,
    testID,
  }: {
    label: string;
    leading?: React.ReactNode;
    testID?: string;
  }) => (
    <span data-testid={testID}>
      {leading}
      {label}
    </span>
  ),
}));
vi.mock("@/components/hosts/host-picker", () => ({ HostStatusDotSlot: () => null }));
vi.mock("@/components/provider-icons", () => ({
  getProviderIcon: () => () => <i data-testid="provider-glyph" />,
}));
vi.mock("@/components/ui/form-field", () => ({
  Field: ({ label, children }: { label: string; children: React.ReactNode }) => (
    <div>
      <span>{label}</span>
      {children}
    </div>
  ),
  FormTextInput: ({
    accessibilityLabel,
    initialValue,
    onChangeText,
  }: {
    accessibilityLabel: string;
    initialValue: string;
    onChangeText: (value: string) => void;
  }) => (
    <input
      aria-label={accessibilityLabel}
      defaultValue={initialValue}
      onChange={(event) => onChangeText(event.target.value)}
    />
  ),
}));

const workspace = { id: "workspace-a", name: "Feature", cwd: "/worktrees/feature" };

// The form is one page now; a section only needs the template picker out of the way.
function showSection(_section: "content" | "execution") {
  const blank = screen.queryByTestId("schedule-template-blank");
  if (blank) fireEvent.click(blank);
}

function setPrompt(value: string) {
  showSection("content");
  fireEvent.change(screen.getByRole("textbox", { name: "Prompt" }), { target: { value } });
}

function submit() {
  fireEvent.click(screen.getByRole("button", { name: /Create schedule|Save/ }));
}

const stored: ScheduleSummary = {
  id: "stored",
  workspaceId: "workspace-a",
  name: "Stored",
  prompt: "Review",
  cadence: { type: "every", everyMs: 3_600_000 },
  target: { type: "agent", agentId },
  status: "active",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  nextRunAt: null,
  lastRunAt: null,
  pausedAt: null,
  maxRuns: null,
  expiresAt: null,
} as ScheduleSummary;

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("React", React);
  hosts.splice(0, hosts.length, { serverId: "host-a", label: "Host A" });
  harness.createSchedule.mockImplementation(async () => ({ id: "created" }));
  harness.features = [FAST_FEATURE];
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("ScheduleFormSheet presentation", () => {
  it("closes on request, stays closed until dismissed, then tells the owner", () => {
    const onClose = vi.fn();
    const { rerender } = render(<ScheduleFormSheet visible mode="create" onClose={onClose} />);
    const sheet = () => screen.queryByTestId("schedule-workspace-sheet");

    fireEvent.click(screen.getByTestId("sheet-close"));
    expect(sheet()?.getAttribute("data-visible")).toBe("false");
    rerender(<ScheduleFormSheet visible mode="create" onClose={onClose} />);
    expect(sheet()?.getAttribute("data-visible")).toBe("false");
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("sheet-dismissed"));
    expect(onClose).toHaveBeenCalledOnce();
    // The owner answers by hiding it; the sheet animates away instead of reopening.
    rerender(<ScheduleFormSheet visible={false} mode="create" onClose={onClose} />);
    expect(sheet()?.getAttribute("data-visible")).toBe("false");
  });

  it("hides when its owner closes it, without calling back", () => {
    const onClose = vi.fn();
    const { rerender } = render(<ScheduleFormSheet visible mode="create" onClose={onClose} />);

    rerender(<ScheduleFormSheet visible={false} mode="create" onClose={onClose} />);
    expect(screen.getByTestId("schedule-workspace-sheet").getAttribute("data-visible")).toBe(
      "false",
    );
    fireEvent.click(screen.getByTestId("sheet-dismissed"));

    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByTestId("schedule-workspace-sheet")).toBeNull();

    rerender(<ScheduleFormSheet visible mode="create" onClose={onClose} />);
    expect(screen.getByTestId("schedule-workspace-sheet")).toBeTruthy();
  });

  it("asks which Host to use when there is more than one, drawing each with its status", () => {
    hosts.push({ serverId: "host-b", label: "Host B" });
    render(<ScheduleFormSheet visible mode="create" onClose={vi.fn()} />);

    expect((screen.getByLabelText("Host") as HTMLSelectElement).value).toBe("");
    expect(screen.getByTestId("rendered-schedule-host-option-host-a").textContent).toBe("Host A");
    expect(screen.getByTestId("rendered-schedule-host-option-host-b").textContent).toBe("Host B");
  });

  it("edits a stored task inside its own workspace", () => {
    render(
      <ScheduleFormSheet
        visible
        mode="edit"
        serverId="host-a"
        schedule={stored}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByTestId("schedule-form-sheet")).toBeTruthy();
    expect(screen.queryByLabelText("Host")).toBeNull();
  });

  it("says when a stored task's workspace is gone", () => {
    render(
      <ScheduleFormSheet
        visible
        mode="edit"
        serverId="host-a"
        schedule={{ ...stored, workspaceId: "missing" }}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText(i18n.t("schedules.workspaceUnavailable"))).toBeTruthy();
  });
});

describe("WorkspaceScheduleForm execution settings", () => {
  it("draws each execution agent option through the field's renderer", () => {
    render(<WorkspaceScheduleForm serverId="host-a" workspace={workspace} onClose={vi.fn()} />);
    showSection("execution");

    // Once as the field's value list, once as the field draws the option.
    expect(screen.getAllByText("My agent")).toHaveLength(2);
    expect(screen.getAllByTestId(/^rendered-/).map((node) => node.textContent)).toContain(
      "My agent",
    );
  });

  it("opens the model list at the composer's width, not at the width of its pill", () => {
    render(<WorkspaceScheduleForm serverId="host-a" workspace={workspace} onClose={vi.fn()} />);
    showSection("execution");
    expect(screen.getByTestId("model-selector").dataset.desktopMinWidth).toBe("360");
  });

  it("chooses a model, reasoning, mode and feature, and submits them all", async () => {
    render(<WorkspaceScheduleForm serverId="host-a" workspace={workspace} onClose={vi.fn()} />);
    showSection("execution");
    expect(screen.getByTestId("schedule-model-trigger").textContent).toBe("Pick a model");

    fireEvent.click(screen.getByRole("button", { name: "Choose model" }));
    expect(screen.getByTestId("schedule-model-trigger").textContent).toBe("Model A");
    expect(screen.getByTestId("provider-glyph")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open models" }));
    fireEvent.click(screen.getByRole("button", { name: "Retry provider" }));
    expect(harness.refetchIfStale).toHaveBeenCalledWith("mock");
    expect(harness.refresh).toHaveBeenCalledWith(["mock"]);

    expect(screen.getByTestId("rendered-schedule-thinking-option-high")).toBeTruthy();
    fireEvent.change(screen.getByTestId("schedule-thinking-trigger"), {
      target: { value: "high" },
    });
    fireEvent.change(screen.getByTestId("schedule-mode-trigger"), { target: { value: "plan" } });
    fireEvent.click(screen.getByTestId("schedule-feature-switch-fast"));
    setPrompt("Check the build");
    submit();

    await waitFor(() => expect(harness.createSchedule).toHaveBeenCalledOnce());
    expect(harness.createSchedule).toHaveBeenCalledWith(
      expect.objectContaining({
        target: {
          type: "new-agent",
          config: expect.objectContaining({
            model: "model-a",
            thinkingOptionId: "high",
            modeId: "plan",
            featureValues: { fast: true },
          }),
        },
      }),
    );
  });
});

describe("WorkspaceScheduleForm model roles", () => {
  it("offers a role model at each of its efforts and submits the one picked", async () => {
    harness.features = [
      {
        type: "select",
        id: "modelRole.task",
        label: "Task model (task)",
        value: "native",
        options: [
          { id: "native", label: "Native" },
          { id: "test/model", label: "Model · test/model", metadata: { efforts: ["high"] } },
        ],
      },
    ];
    render(<WorkspaceScheduleForm serverId="host-a" workspace={workspace} onClose={vi.fn()} />);
    showSection("execution");
    fireEvent.click(screen.getByRole("button", { name: "Choose model" }));

    const role = screen.getByTestId("schedule-feature-trigger-modelRole.task");
    expect(within(role).getByText("Model · test/model (high)")).toBeTruthy();
    fireEvent.change(role, { target: { value: "test/model:high" } });
    setPrompt("Check the build");
    submit();

    await waitFor(() => expect(harness.createSchedule).toHaveBeenCalledOnce());
    expect(harness.createSchedule).toHaveBeenCalledWith(
      expect.objectContaining({
        target: {
          type: "new-agent",
          config: expect.objectContaining({
            featureValues: { "modelRole.task": "test/model:high" },
          }),
        },
      }),
    );
  });
});

describe("WorkspaceScheduleForm submit failures", () => {
  async function failWith(error: unknown) {
    harness.createSchedule.mockRejectedValueOnce(error);
    render(<WorkspaceScheduleForm serverId="host-a" workspace={workspace} onClose={vi.fn()} />);
    showSection("execution");
    fireEvent.change(screen.getByLabelText("Execution agent"), { target: { value: agentId } });
    setPrompt("Review");
    submit();
    await waitFor(() => expect(harness.createSchedule).toHaveBeenCalledOnce());
  }

  it("explains a task that is still running", async () => {
    await failWith(Object.assign(new Error("busy"), { code: "schedule_running" }));

    expect(await screen.findByText(i18n.t("schedules.form.runningError"))).toBeTruthy();
  });

  it("shows any other failure with its message", async () => {
    await failWith(new Error("Host went away"));

    expect(await screen.findByText(/Host went away/)).toBeTruthy();
  });
});

describe("WorkspaceScheduleForm edits", () => {
  it("keeps a quota continuation one-shot when editing the time", async () => {
    const schedule: ScheduleSummary = {
      ...stored,
      quotaFailureId: "22222222-2222-4222-8222-222222222222",
      cadence: { type: "once", at: "2099-04-01T01:30:00.000Z" },
      maxRuns: 1,
    };
    render(
      <WorkspaceScheduleForm
        serverId="host-a"
        workspace={workspace}
        schedule={schedule}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );
    const time = screen.getByLabelText("Custom time");
    expect(screen.queryByText("Max runs")).toBeNull();
    fireEvent.change(time, { target: { value: "" } });
    submit();
    expect(harness.updateSchedule).not.toHaveBeenCalled();
    fireEvent.change(time, { target: { value: "2099-05-02 14:20" } });
    submit();
    await waitFor(() =>
      expect(harness.updateSchedule).toHaveBeenCalledWith(
        expect.objectContaining({
          target: stored.target,
          cadence: { type: "once", at: new Date(2099, 4, 2, 14, 20).toISOString() },
        }),
      ),
    );
    expect(harness.updateSchedule.mock.calls[0][0]).not.toHaveProperty("startAt");
  });

  it("hands the saved task to the owner instead of closing", async () => {
    const onSaved = vi.fn();
    const onClose = vi.fn();
    render(
      <WorkspaceScheduleForm
        serverId="host-a"
        workspace={workspace}
        schedule={stored}
        onClose={onClose}
        onSaved={onSaved}
      />,
    );
    setPrompt("Review again");
    submit();

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(stored));
    expect(harness.updateSchedule).toHaveBeenCalledWith(
      expect.objectContaining({ id: "stored", prompt: "Review again" }),
    );
    expect(onClose).not.toHaveBeenCalled();
  });
});
