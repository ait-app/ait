import type {
  AgentFeature,
  AgentMode,
  AgentModelDefinition,
  ProviderSnapshotEntry,
} from "@ait/protocol/agent-types";
import type { ScheduleSummary } from "@ait/protocol/schedule/types";
import type { FormPreferences } from "@/create-agent-preferences/preferences";
import { describe, expect, it } from "vitest";
import { buildProjectOptionId, type ScheduleProjectTarget } from "./schedule-project-targets";
import { openScheduleForm, type ScheduleFormSnapshot } from "./schedule-form-model";

type TestSchedule = ScheduleSummary & { serverId: string; serverName: string };

const HOSTS = [
  { serverId: "host-a", label: "Host A", supportsWorkspaceMultiplicity: true },
  { serverId: "host-b", label: "Host B", supportsWorkspaceMultiplicity: true },
] as const;

const MOCK_MODES: AgentMode[] = [{ id: "load-test", label: "Load test" }];

const HOST_A_MODELS: AgentModelDefinition[] = [
  {
    provider: "mock",
    id: "model-a",
    label: "Model A",
    isDefault: true,
  },
];

const HOST_B_MODELS: AgentModelDefinition[] = [
  {
    provider: "mock",
    id: "model-b",
    label: "Model B",
    aliases: ["model-b-legacy"],
    isDefault: true,
    defaultThinkingOptionId: "high",
    thinkingOptions: [
      { id: "low", label: "Low" },
      { id: "high", label: "High", isDefault: true },
    ],
  },
];

const THINKING_MODELS: AgentModelDefinition[] = [
  HOST_B_MODELS[0]!,
  {
    provider: "mock",
    id: "model-c",
    label: "Model C",
    defaultThinkingOptionId: "low",
    thinkingOptions: [
      { id: "low", label: "Low", isDefault: true },
      { id: "high", label: "High" },
    ],
  },
];

const ALL_MODELS = [...HOST_A_MODELS, ...HOST_B_MODELS];

const PERMISSION_FEATURE: AgentFeature = {
  type: "select",
  id: "permissionMode",
  label: "Permission",
  value: "auto",
  options: [
    { id: "default", label: "Default" },
    { id: "auto", label: "Auto" },
    { id: "bypassPermissions", label: "Bypass permissions" },
  ],
};

function target(input: {
  serverId: string;
  projectKey: string;
  projectName: string;
  cwd: string;
  isGit?: boolean;
}): ScheduleProjectTarget {
  return {
    optionId: buildProjectOptionId(input.serverId, input.projectKey),
    serverId: input.serverId,
    serverName: input.serverId === "host-a" ? "Host A" : "Host B",
    projectViewKey: input.projectKey,
    projectName: input.projectName,
    cwd: input.cwd,
    isGit: input.isGit ?? true,
  };
}

const PROJECT_TARGETS = [
  target({
    serverId: "host-a",
    projectKey: "project-a",
    projectName: "Project A",
    cwd: "/repo/a",
  }),
  target({
    serverId: "host-b",
    projectKey: "project-b",
    projectName: "Project B",
    cwd: "/repo/b",
  }),
];

function scheduleOnHost(input: {
  serverId: string;
  serverName: string;
  cwd: string;
  model: string;
  thinkingOptionId?: string | null;
  cadence?: ScheduleSummary["cadence"];
}): TestSchedule {
  return {
    id: `schedule-${input.serverId}`,
    serverId: input.serverId,
    serverName: input.serverName,
    name: "Nightly",
    prompt: "Run the schedule",
    cadence: input.cadence ?? { type: "cron", expression: "0 9 * * *" },
    target: {
      type: "new-agent",
      config: {
        provider: "mock",
        cwd: input.cwd,
        model: input.model,
        modeId: "load-test",
        thinkingOptionId:
          input.thinkingOptionId === undefined ? "high" : (input.thinkingOptionId ?? undefined),
        archiveOnFinish: false,
        isolation: "worktree",
      },
    },
    status: "active",
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
    nextRunAt: "2026-07-02T00:00:00.000Z",
    lastRunAt: null,
    pausedAt: null,
    expiresAt: null,
    maxRuns: 3,
  };
}

function heartbeatOnHost(cadence: ScheduleSummary["cadence"]): TestSchedule {
  return {
    id: "heartbeat-host-a",
    serverId: "host-a",
    serverName: "Host A",
    name: "Babysit",
    prompt: "Check status",
    cadence,
    target: { type: "agent", agentId: "agent-1" },
    status: "active",
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
    nextRunAt: "2026-07-02T00:00:00.000Z",
    lastRunAt: null,
    pausedAt: null,
    expiresAt: null,
    maxRuns: null,
  };
}

function providerSnapshot(
  models: AgentModelDefinition[],
  status: ProviderSnapshotEntry["status"] = "ready",
): { entries: ProviderSnapshotEntry[] } {
  return {
    entries: [
      {
        provider: "mock",
        label: "Mock",
        status,
        enabled: true,
        fetchedAt: "2026-07-01T00:00:00.000Z",
        models,
        modes: MOCK_MODES,
        defaultModeId: "load-test",
      },
    ],
  };
}

function open(snapshot: Omit<ScheduleFormSnapshot, "hosts">) {
  return openScheduleForm({
    ...snapshot,
    hosts: HOSTS,
  });
}

function openWithHosts(snapshot: ScheduleFormSnapshot) {
  return openScheduleForm(snapshot);
}

function applyPreferences(form: ReturnType<typeof open>, preferences: FormPreferences) {
  form.applyPreferences(preferences);
}

describe("schedule form model", () => {
  it("creates from a workspace directory without substituting its project root or another host", () => {
    const workspace = { id: "workspace-a", name: "Feature branch", cwd: "/worktrees/feature" };
    const form = open({
      mode: "create",
      defaults: { serverId: "host-a", workspace, projectTargets: PROJECT_TARGETS },
    });

    expect(form.getState()).toMatchObject({
      workspace,
      selectedServerId: "host-a",
      workingDir: "/worktrees/feature",
      providerSnapshotRequest: { serverId: "host-a", cwd: "/worktrees/feature" },
      disclosure: { showProjectField: false, showModelField: true },
      canSubmit: false,
    });

    form.setHost("host-b");
    form.setProject(buildProjectOptionId("host-a", "project-a"), { label: "Project A" });
    form.applyProjectTargets([...PROJECT_TARGETS]);
    form.applyProviderSnapshot("host-a", providerSnapshot(HOST_A_MODELS));
    form.setModel("mock", "model-a");
    form.setPrompt("Check this workspace");

    expect(form.getState()).toMatchObject({
      selectedServerId: "host-a",
      workingDir: "/worktrees/feature",
      selectedProvider: "mock",
      selectedModel: "model-a",
      canSubmit: true,
    });
    form.close();
  });

  it("opens edit from the schedule host snapshot and completes that host resolution", () => {
    const previous = open({
      mode: "edit",
      schedule: scheduleOnHost({
        serverId: "host-a",
        serverName: "Host A",
        cwd: "/repo/a",
        model: "model-a",
      }),
      defaults: { serverId: null, projectTargets: PROJECT_TARGETS, preferences: {} },
    });
    previous.applyProviderSnapshot("host-a", providerSnapshot(HOST_A_MODELS));
    previous.close();

    const form = open({
      mode: "edit",
      schedule: scheduleOnHost({
        serverId: "host-b",
        serverName: "Host B",
        cwd: "/repo/b",
        model: "model-b",
      }),
      defaults: { serverId: null, projectTargets: PROJECT_TARGETS, preferences: {} },
    });

    expect(form.getState()).toMatchObject({
      mode: "edit",
      selectedServerId: "host-b",
      workingDir: "/repo/b",
      selectedProvider: "mock",
      selectedModel: "model-b",
      selectedMode: "load-test",
      selectedThinkingOptionId: "high",
      projectDisplay: { label: "Project B" },
      selectedProjectOptionId: buildProjectOptionId("host-b", "project-b"),
      archiveOnFinish: false,
      isolation: "worktree",
      effectiveIsolation: "worktree",
      providerResolutionByServerId: { "host-b": "pending" },
      providerSnapshotRequest: {
        serverId: "host-b",
        cwd: "/repo/b",
      },
    });

    form.applyProviderSnapshot("host-b", providerSnapshot(HOST_B_MODELS));

    expect(form.getState()).toMatchObject({
      selectedServerId: "host-b",
      selectedModelDisplay: { label: "Model B" },
      selectedModeDisplay: { label: "Load test" },
      selectedThinkingDisplay: { label: "High" },
      providerResolutionByServerId: { "host-b": "complete" },
      providerSnapshotRequest: null,
    });
  });

  // COMPAT(modelRouteIds): a schedule saved before ADR-329 holds the JSON route of its model.
  it("keeps an edited schedule's model when it was saved as a JSON route", () => {
    const form = open({
      mode: "edit",
      schedule: scheduleOnHost({
        serverId: "host-a",
        serverName: "Host A",
        cwd: "/repo/a",
        model: '["mafia","MiniMax-M78"]',
      }),
      defaults: { serverId: null, projectTargets: PROJECT_TARGETS, preferences: {} },
    });

    form.applyProviderSnapshot(
      "host-a",
      providerSnapshot([
        { provider: "mock", id: "mafia/other", label: "Other", isDefault: true },
        {
          provider: "mock",
          id: "mafia/MiniMax-M78",
          label: "MiniMax M78",
          thinkingOptions: [{ id: "high", label: "High" }],
        },
      ]),
    );

    expect(form.getState()).toMatchObject({
      selectedModelDisplay: { label: "MiniMax M78" },
      selectedThinkingDisplay: { label: "High" },
      canSubmit: true,
    });
  });

  it("reconciles untouched thinking when a loading provider snapshot becomes ready", () => {
    const form = open({
      mode: "edit",
      schedule: scheduleOnHost({
        serverId: "host-b",
        serverName: "Host B",
        cwd: "/repo/b",
        model: "model-b",
        thinkingOptionId: null,
      }),
      defaults: { serverId: null, projectTargets: PROJECT_TARGETS, preferences: {} },
    });
    const loadingModel = { ...HOST_B_MODELS[0] };
    delete loadingModel.thinkingOptions;
    delete loadingModel.defaultThinkingOptionId;

    form.applyProviderSnapshot("host-b", providerSnapshot([loadingModel], "loading"));
    expect(form.getState().selectedThinkingOptionId).toBe("");

    form.applyProviderSnapshot("host-b", providerSnapshot(HOST_B_MODELS));

    expect(form.getState()).toMatchObject({
      selectedModel: "model-b",
      selectedThinkingOptionId: "high",
      selectedThinkingDisplay: { label: "High" },
    });

    form.setThinking("low");
    form.applyProviderSnapshot("host-b", providerSnapshot(HOST_B_MODELS));
    expect(form.getState().selectedThinkingOptionId).toBe("low");
  });

  it("preserves per-model thinking across model switches and snapshot updates", () => {
    const form = open({
      mode: "edit",
      schedule: scheduleOnHost({
        serverId: "host-b",
        serverName: "Host B",
        cwd: "/repo/b",
        model: "model-b-legacy",
        thinkingOptionId: "low",
      }),
      defaults: { serverId: null, projectTargets: PROJECT_TARGETS, preferences: {} },
    });
    form.applyProviderSnapshot("host-b", providerSnapshot(THINKING_MODELS));

    form.setModel("mock", "model-b");
    expect(form.getState().selectedThinkingOptionId).toBe("low");

    form.setThinking("high");
    form.setModel("mock", "model-c");
    expect(form.getState().selectedThinkingOptionId).toBe("low");

    form.setModel("mock", "model-b");
    expect(form.getState().selectedThinkingOptionId).toBe("high");

    form.setModel("mock", "model-b");
    expect(form.getState().selectedThinkingOptionId).toBe("high");

    form.applyProviderSnapshot("host-b", providerSnapshot(THINKING_MODELS));
    expect(form.getState().selectedThinkingOptionId).toBe("high");
  });

  it("opens create pristine after an edit instance closes", () => {
    const edit = open({
      mode: "edit",
      schedule: scheduleOnHost({
        serverId: "host-b",
        serverName: "Host B",
        cwd: "/repo/b",
        model: "model-b",
      }),
      defaults: { serverId: null, projectTargets: PROJECT_TARGETS, preferences: {} },
    });
    edit.close();

    const create = open({
      mode: "create",
      defaults: { serverId: "host-a", projectTargets: PROJECT_TARGETS, preferences: {} },
    });

    expect(create.getState()).toMatchObject({
      mode: "create",
      selectedServerId: "host-a",
      workingDir: "",
      selectedProvider: null,
      selectedModel: "",
      selectedMode: "",
      selectedThinkingOptionId: "",
      projectDisplay: null,
      selectedProjectOptionId: "",
      selectedModelDisplay: null,
      selectedThinkingDisplay: null,
      archiveOnFinish: true,
      isolation: "local",
      effectiveIsolation: "local",
      providerResolutionByServerId: {},
    });
  });

  it("derives the host to project to model disclosure chain from model state", () => {
    const form = open({
      mode: "create",
      defaults: { serverId: "host-a", projectTargets: PROJECT_TARGETS, preferences: {} },
    });

    expect(form.getState().disclosure).toEqual({
      showProjectField: true,
      showModelField: false,
      showThinkingField: false,
      showModeField: false,
      showFeaturesField: false,
      showIsolationField: false,
      showArchiveOnFinishField: false,
    });

    form.setProject(buildProjectOptionId("host-a", "project-a"), { label: "Project A" });

    expect(form.getState().disclosure).toEqual({
      showProjectField: true,
      showModelField: true,
      showThinkingField: false,
      showModeField: false,
      showFeaturesField: false,
      showIsolationField: true,
      showArchiveOnFinishField: true,
    });

    form.applyProviderSnapshot("host-a", providerSnapshot(HOST_B_MODELS));
    form.setModel("mock", "model-b");

    expect(form.getState().disclosure).toEqual({
      showProjectField: true,
      showModelField: true,
      showThinkingField: true,
      showModeField: true,
      showFeaturesField: false,
      showIsolationField: true,
      showArchiveOnFinishField: true,
    });
  });

  it("hides isolation unless the selected project can create a worktree", () => {
    const nonGitTarget = target({
      serverId: "host-a",
      projectKey: "plain-project",
      projectName: "Plain Project",
      cwd: "/tmp/plain",
      isGit: false,
    });
    const nonGit = open({
      mode: "create",
      defaults: { serverId: "host-a", projectTargets: [nonGitTarget], preferences: {} },
    });

    nonGit.setProject(nonGitTarget.optionId, { label: "Plain Project" });

    expect(nonGit.getState().disclosure).toMatchObject({
      showIsolationField: false,
      showArchiveOnFinishField: true,
    });

    const gitTarget = target({
      serverId: "host-a",
      projectKey: "git-project",
      projectName: "Git Project",
      cwd: "/tmp/git",
      isGit: true,
    });
    const unsupportedHost = openWithHosts({
      mode: "create",
      hosts: [{ serverId: "host-a", label: "Host A" }],
      defaults: { serverId: "host-a", projectTargets: [gitTarget], preferences: {} },
    });

    unsupportedHost.setProject(gitTarget.optionId, { label: "Git Project" });

    expect(unsupportedHost.getState().disclosure).toMatchObject({
      showIsolationField: false,
      showArchiveOnFinishField: false,
    });
    expect(
      Object.prototype.hasOwnProperty.call(unsupportedHost.getState(), "submitIsolation"),
    ).toBe(true);
    expect(
      Object.prototype.hasOwnProperty.call(unsupportedHost.getState(), "submitArchiveOnFinish"),
    ).toBe(true);
    expect(
      (unsupportedHost.getState() as unknown as { submitIsolation?: string }).submitIsolation,
    ).toBeUndefined();
    expect(
      (unsupportedHost.getState() as unknown as { submitArchiveOnFinish?: boolean })
        .submitArchiveOnFinish,
    ).toBeUndefined();
  });

  it("shows modes for providers without selectable models", () => {
    const form = open({
      mode: "create",
      defaults: { serverId: "host-a", projectTargets: PROJECT_TARGETS, preferences: {} },
    });

    form.setProject(buildProjectOptionId("host-a", "project-a"), { label: "Project A" });
    form.applyProviderSnapshot("host-a", providerSnapshot([]));
    form.setModel("mock", "");

    expect(form.getState()).toMatchObject({
      selectedProvider: "mock",
      selectedModel: "",
      disclosure: {
        showModeField: true,
        showThinkingField: false,
      },
    });
  });

  it("preserves stored worktree isolation until host resolution proves it unavailable", () => {
    const nonGitTarget = target({
      serverId: "host-b",
      projectKey: "plain-project",
      projectName: "Plain Project",
      cwd: "/repo/b",
      isGit: false,
    });
    const form = open({
      mode: "edit",
      schedule: scheduleOnHost({
        serverId: "host-b",
        serverName: "Host B",
        cwd: "/repo/b",
        model: "model-b",
      }),
      defaults: { serverId: null, projectTargets: [nonGitTarget], preferences: {} },
    });

    expect(form.getState()).toMatchObject({
      isolation: "worktree",
      effectiveIsolation: "worktree",
      canUseWorktreeIsolation: false,
      providerResolutionByServerId: { "host-b": "pending" },
    });

    form.applyProviderSnapshot("host-b", providerSnapshot(HOST_B_MODELS));

    expect(form.getState()).toMatchObject({
      isolation: "worktree",
      effectiveIsolation: "local",
      canUseWorktreeIsolation: false,
      providerResolutionByServerId: { "host-b": "complete" },
    });
  });

  it("displays a representable legacy interval without submitting a cadence change", () => {
    const form = open({
      mode: "edit",
      schedule: scheduleOnHost({
        serverId: "host-a",
        serverName: "Host A",
        cwd: "/repo/a",
        model: "model-a",
        cadence: { type: "every", everyMs: 60_000 },
      }),
      defaults: {
        serverId: null,
        projectTargets: PROJECT_TARGETS,
        preferences: {},
        timezone: "Europe/Madrid",
      },
    });

    expect(form.getState().cadence).toEqual({ type: "every", everyMs: 60_000 });
    form.setName("Renamed without touching cadence");

    expect(form.getState().submitCadence).toBeUndefined();
  });

  it("does not rewrite an unrepresentable legacy interval until cadence changes", () => {
    const originalCadence = { type: "every" as const, everyMs: 90 * 60_000 };
    const form = open({
      mode: "edit",
      schedule: scheduleOnHost({
        serverId: "host-a",
        serverName: "Host A",
        cwd: "/repo/a",
        model: "model-a",
        cadence: originalCadence,
      }),
      defaults: {
        serverId: null,
        projectTargets: PROJECT_TARGETS,
        preferences: {},
        timezone: "Europe/Madrid",
      },
    });

    expect(form.getState().cadence).toEqual(originalCadence);

    form.setName("Renamed without touching cadence");

    expect(form.getState().submitCadence).toBeUndefined();

    form.setCadence({
      type: "cron",
      expression: "0 9 * * *",
      timezone: "Europe/Madrid",
    });

    expect(form.getState().submitCadence).toEqual({
      type: "cron",
      expression: "0 9 * * *",
      timezone: "Europe/Madrid",
    });
  });

  it("requires an available workspace agent before updating an existing-agent schedule", () => {
    const form = open({
      mode: "edit",
      schedule: heartbeatOnHost({ type: "every", everyMs: 90 * 60_000 }),
      defaults: {
        serverId: null,
        projectTargets: PROJECT_TARGETS,
        preferences: {},
        timezone: "Europe/Madrid",
      },
    });

    expect(form.getState()).toMatchObject({ targetKind: "agent", canSubmit: false });

    const heartbeat = heartbeatOnHost({ type: "every", everyMs: 90 * 60_000 });
    if (heartbeat.target.type !== "agent") throw new Error("agent fixture");
    form.applyAgents([{ id: heartbeat.target.agentId, title: "Existing agent" }]);
    expect(form.getState().canSubmit).toBe(true);
    form.setPrompt("Changed prompt");
    form.setMaxRuns("3");
    expect(form.getState()).toMatchObject({
      prompt: "Changed prompt",
      maxRuns: "3",
      canSubmit: true,
    });
    form.setCadence({ type: "cron", expression: "0 9 * * *", timezone: "Europe/Madrid" });

    expect(form.getState()).toMatchObject({
      submitCadence: { type: "cron", expression: "0 9 * * *", timezone: "Europe/Madrid" },
      canSubmit: true,
    });
  });

  it("clears provider selection while resolving a different project", () => {
    const form = open({
      mode: "create",
      defaults: { serverId: "host-a", projectTargets: PROJECT_TARGETS, preferences: {} },
    });
    form.setPrompt("Run on a selected project.");
    form.setProject(buildProjectOptionId("host-a", "project-a"), { label: "Project A" });
    form.applyProviderSnapshot("host-a", providerSnapshot(HOST_A_MODELS));
    form.setModel("mock", "model-a");

    expect(form.getState()).toMatchObject({
      selectedServerId: "host-a",
      workingDir: "/repo/a",
      selectedProvider: "mock",
      selectedModel: "model-a",
      canSubmit: true,
    });

    form.setProject(buildProjectOptionId("host-b", "project-b"), { label: "Project B" });

    expect(form.getState()).toMatchObject({
      selectedServerId: "host-b",
      workingDir: "/repo/b",
      selectedProvider: null,
      selectedModel: "",
      modelSelectorProviders: [],
      canSubmit: false,
      providerResolutionByServerId: { "host-a": "complete", "host-b": "pending" },
      providerSnapshotRequest: { serverId: "host-b", cwd: "/repo/b" },
    });

    form.applyProviderSnapshot("host-b", providerSnapshot(HOST_B_MODELS));

    expect(form.getState()).toMatchObject({
      selectedServerId: "host-b",
      selectedProvider: null,
      selectedModel: "",
      providerResolutionByServerId: { "host-a": "complete", "host-b": "complete" },
      providerSnapshotRequest: null,
      modelSelectorProviders: [expect.objectContaining({ id: "mock", label: "Mock" })],
    });
  });

  it("applies new project targets without resetting selected values", () => {
    const projectA = PROJECT_TARGETS[0];
    const form = open({
      mode: "create",
      defaults: { serverId: "host-a", projectTargets: [projectA], preferences: {} },
    });
    form.setName("Draft name");
    form.setPrompt("Draft prompt");
    form.setProject(projectA.optionId, { label: "Project A" });

    form.applyProjectTargets([
      projectA,
      target({
        serverId: "host-a",
        projectKey: "project-c",
        projectName: "Project C",
        cwd: "/repo/c",
      }),
    ]);

    expect(form.getState()).toMatchObject({
      name: "Draft name",
      prompt: "Draft prompt",
      selectedServerId: "host-a",
      workingDir: "/repo/a",
      projectDisplay: { label: "Project A" },
      selectedProjectOptionId: projectA.optionId,
      projectOptions: [
        {
          id: projectA.optionId,
          value: projectA.optionId,
          label: "Project A",
          testID: "schedule-project-option-project-a",
        },
        {
          id: buildProjectOptionId("host-a", "project-c"),
          value: buildProjectOptionId("host-a", "project-c"),
          label: "Project C",
          testID: "schedule-project-option-project-c",
        },
      ],
    });
  });

  it("hydrates an edited schedule's project label when its host targets arrive", () => {
    const form = open({
      mode: "edit",
      schedule: scheduleOnHost({
        serverId: "host-b",
        serverName: "Host B",
        cwd: "/repo/b",
        model: "model-b",
      }),
      defaults: { serverId: null, projectTargets: [], preferences: {} },
    });

    expect(form.getState().projectDisplay).toEqual({ label: "/repo/b" });

    form.applyProjectTargets(PROJECT_TARGETS);

    expect(form.getState()).toMatchObject({
      projectDisplay: { label: "Project B" },
      selectedProjectOptionId: buildProjectOptionId("host-b", "project-b"),
    });
  });

  it("hydrates late create preferences without overwriting user changes or edited schedules", () => {
    const savedPreferences: FormPreferences = {
      provider: "mock",
      providerPreferences: {
        mock: {
          model: "model-b",
          mode: "load-test",
          thinkingByModel: { "model-b": "high" },
        },
      },
      isolation: "worktree",
    };

    const create = open({
      mode: "create",
      defaults: { serverId: "host-a", projectTargets: PROJECT_TARGETS, preferences: {} },
    });
    create.applyProviderSnapshot("host-a", providerSnapshot(ALL_MODELS));

    applyPreferences(create, savedPreferences);

    expect(create.getState()).toMatchObject({
      selectedProvider: "mock",
      selectedModel: "model-b",
      selectedMode: "load-test",
      selectedThinkingOptionId: "high",
      isolation: "worktree",
    });

    const userEdited = open({
      mode: "create",
      defaults: { serverId: "host-a", projectTargets: PROJECT_TARGETS, preferences: {} },
    });
    userEdited.applyProviderSnapshot("host-a", providerSnapshot(ALL_MODELS));
    userEdited.setModel("mock", "model-a");
    userEdited.setIsolation("local");

    applyPreferences(userEdited, savedPreferences);

    expect(userEdited.getState()).toMatchObject({
      selectedProvider: "mock",
      selectedModel: "model-a",
      isolation: "local",
    });

    const edit = open({
      mode: "edit",
      schedule: scheduleOnHost({
        serverId: "host-a",
        serverName: "Host A",
        cwd: "/repo/a",
        model: "model-a",
      }),
      defaults: { serverId: null, projectTargets: PROJECT_TARGETS, preferences: {} },
    });
    edit.applyProviderSnapshot("host-a", providerSnapshot(ALL_MODELS));

    applyPreferences(edit, { ...savedPreferences, isolation: "local" });

    expect(edit.getState()).toMatchObject({
      selectedProvider: "mock",
      selectedModel: "model-a",
      selectedMode: "load-test",
      isolation: "worktree",
    });
  });

  it("starts schedules on a plain worktree when the remembered choice is sandboxed", () => {
    const initial = open({
      mode: "create",
      defaults: {
        serverId: "host-a",
        projectTargets: PROJECT_TARGETS,
        preferences: { isolation: "sandboxed-worktree" },
      },
    });
    expect(initial.getState().isolation).toBe("worktree");

    const late = open({
      mode: "create",
      defaults: { serverId: "host-a", projectTargets: PROJECT_TARGETS, preferences: {} },
    });
    late.applyProviderSnapshot("host-a", providerSnapshot(ALL_MODELS));
    applyPreferences(late, { isolation: "sandboxed-worktree" });
    expect(late.getState().isolation).toBe("worktree");
    applyPreferences(late, { isolation: "readonly" });
    applyPreferences(late, { isolation: "super-workspace" });
    expect(late.getState().isolation).toBe("worktree");
  });

  it("starts schedules on a local workspace when the remembered choice is read-only", () => {
    const initial = open({
      mode: "create",
      defaults: {
        serverId: "host-a",
        projectTargets: PROJECT_TARGETS,
        preferences: { isolation: "readonly" },
      },
    });
    expect(initial.getState().isolation).toBe("local");

    const late = open({
      mode: "create",
      defaults: { serverId: "host-a", projectTargets: PROJECT_TARGETS, preferences: {} },
    });
    late.applyProviderSnapshot("host-a", providerSnapshot(ALL_MODELS));
    applyPreferences(late, { isolation: "worktree" });
    expect(late.getState().isolation).toBe("worktree");
    applyPreferences(late, { isolation: "readonly" });
    expect(late.getState().isolation).toBe("local");
  });

  it("lists provider features for a new agent and submits the chosen permission", () => {
    const form = open({
      mode: "create",
      defaults: {
        serverId: "host-a",
        projectTargets: PROJECT_TARGETS,
        preferences: {
          providerPreferences: {
            mock: { featureValues: { permissionMode: "default", retiredFeature: true } },
          },
        },
      },
    });
    form.setProject(buildProjectOptionId("host-a", "project-a"), { label: "Project A" });
    form.applyProviderSnapshot("host-a", providerSnapshot(HOST_A_MODELS));
    form.setModel("mock", "model-a");

    const { featureRequest, featureRequestKey } = form.getState();
    expect(featureRequest).toEqual({
      serverId: "host-a",
      cwd: "/repo/a",
      provider: "mock",
      model: "model-a",
      modeId: "load-test",
    });
    // Preferences may name features the provider no longer offers; until a listing
    // answers, only values chosen in this form are submitted.
    expect(form.getState()).toMatchObject({
      features: [],
      submitFeatureValues: {},
      disclosure: { showFeaturesField: false },
    });

    form.applyFeatures("stale-key", [PERMISSION_FEATURE]);
    expect(form.getState().features).toEqual([]);

    form.applyFeatures(featureRequestKey!, [PERMISSION_FEATURE]);
    expect(form.getState()).toMatchObject({
      features: [{ id: "permissionMode", value: "default" }],
      submitFeatureValues: { permissionMode: "default" },
      disclosure: { showFeaturesField: true },
    });

    form.setFeatureValue("permissionMode", "bypassPermissions");
    expect(form.getState()).toMatchObject({
      featureValues: { permissionMode: "bypassPermissions" },
      features: [{ id: "permissionMode", value: "bypassPermissions" }],
      submitFeatureValues: { permissionMode: "bypassPermissions" },
    });

    form.setTargetKind("agent");
    expect(form.getState()).toMatchObject({
      featureRequest: null,
      disclosure: { showFeaturesField: false },
    });
    form.close();
  });

  it("keeps an edited schedule's stored feature values until a listing prunes them", () => {
    const schedule = scheduleOnHost({
      serverId: "host-a",
      serverName: "Host A",
      cwd: "/repo/a",
      model: "model-a",
    });
    if (schedule.target.type !== "new-agent") throw new Error("expected a new-agent schedule");
    schedule.target.config.featureValues = { permissionMode: "default", retiredFeature: true };
    const form = open({
      mode: "edit",
      schedule,
      defaults: {
        serverId: null,
        projectTargets: PROJECT_TARGETS,
        preferences: {
          providerPreferences: { mock: { featureValues: { permissionMode: "auto" } } },
        },
      },
    });
    form.applyProviderSnapshot("host-a", providerSnapshot(HOST_A_MODELS));

    expect(form.getState().submitFeatureValues).toEqual({
      permissionMode: "default",
      retiredFeature: true,
    });

    const requestKey = form.getState().featureRequestKey!;
    form.applyFeaturesUnavailable(requestKey);
    expect(form.getState().submitFeatureValues).toEqual({
      permissionMode: "default",
      retiredFeature: true,
    });

    form.applyFeatures(requestKey, [PERMISSION_FEATURE]);
    expect(form.getState()).toMatchObject({
      features: [{ id: "permissionMode", value: "default" }],
      submitFeatureValues: { permissionMode: "default" },
    });
    form.close();
  });
});

it("defaults new tasks to one run while preserving an existing unlimited limit", () => {
  const defaults = { projectTargets: PROJECT_TARGETS, serverId: "host-a" };
  expect(openScheduleForm({ mode: "create", hosts: HOSTS, defaults }).getState().maxRuns).toBe("1");
  expect(
    openScheduleForm({
      mode: "edit",
      hosts: HOSTS,
      defaults,
      schedule: { ...heartbeatOnHost({ type: "every", everyMs: 60_000 }), maxRuns: null },
    }).getState().maxRuns,
  ).toBe("");
});
it("edits legacy single triggers through the shared time and count controls", () => {
  const once = {
    ...heartbeatOnHost({ type: "once", at: "2030-01-01T09:00:45.123Z" }),
    maxRuns: null,
  };
  const model = openScheduleForm({
    mode: "edit",
    schedule: once,
    hosts: HOSTS,
    defaults: { projectTargets: PROJECT_TARGETS },
  });
  expect(model.getState()).toMatchObject({
    cadence: { type: "every", everyMs: 3_600_000 },
    maxRuns: "1",
    submitCadence: undefined,
  });
  expect(model.getState().startAt).not.toBe("");
  model.setMaxRuns("2");
  expect(model.getState().submitCadence).toEqual({ type: "every", everyMs: 3_600_000 });
});

it("preselects the only host and leaves the choice open when there are several", () => {
  const only = openScheduleForm({
    mode: "create",
    hosts: [{ serverId: "host-a", label: "Host A" }],
    defaults: { projectTargets: PROJECT_TARGETS },
  });
  expect(only.getState().selectedServerId).toBe("host-a");

  const several = openScheduleForm({
    mode: "create",
    hosts: HOSTS,
    defaults: { projectTargets: PROJECT_TARGETS },
  });
  expect(several.getState().selectedServerId).toBeNull();

  const explicitlyNone = openScheduleForm({
    mode: "create",
    hosts: [{ serverId: "host-a", label: "Host A" }],
    defaults: { serverId: null, projectTargets: PROJECT_TARGETS },
  });
  expect(explicitlyNone.getState().selectedServerId).toBeNull();
});

describe("schedule form model lifecycle and no-op changes", () => {
  function openCreate(serverId: string | null = "host-a") {
    return open({
      mode: "create",
      defaults: { serverId, projectTargets: PROJECT_TARGETS, preferences: {} },
    });
  }

  it("ignores every change once closed", () => {
    const form = openCreate();
    const notified: number[] = [];
    form.subscribe(() => notified.push(1));
    form.close();
    const closedState = form.getState();
    const unsubscribe = form.subscribe(() => notified.push(2));

    form.applyAgents([]);
    form.setTargetKind("agent");
    form.setAgent("agent-1");
    form.setStartAt("2026-07-02T09:00");
    form.setExpiresAt("2026-07-03T09:00");
    form.applyHosts([...HOSTS]);
    form.applyProjectTargets([...PROJECT_TARGETS]);
    form.applyPreferences({ providerPreferences: {} });
    form.applyProviderSnapshot("host-a", providerSnapshot(HOST_A_MODELS));
    form.setHost("host-b");
    form.setProject(buildProjectOptionId("host-a", "project-a"), { label: "Project A" });
    form.setModel("mock", "model-a");
    form.setThinking("high");
    form.setSessionMode("load-test");
    form.applyFeatures("key", [PERMISSION_FEATURE]);
    form.applyFeaturesUnavailable("key");
    form.setFeatureValue("permissionMode", "auto");
    unsubscribe();

    expect(form.getState()).toBe(closedState);
    expect(notified).toEqual([]);
  });

  it("does not republish for the same hosts, host, or an unknown project", () => {
    const form = openCreate();
    const notified: string[] = [];
    form.subscribe(() => notified.push("change"));

    form.applyHosts(HOSTS);
    form.setHost("host-a");
    form.setProject("missing-option", { label: "Missing" });

    expect(notified).toEqual([]);
    expect(form.getState()).toMatchObject({ selectedServerId: "host-a", workingDir: "" });

    form.applyHosts([HOSTS[0]]);
    expect(notified).toEqual(["change"]);
    expect(form.getState().hosts).toEqual([HOSTS[0]]);
    form.close();
  });

  it("starts without host resolution when no host is chosen", () => {
    const form = openCreate(null);

    expect(form.getState()).toMatchObject({
      selectedServerId: null,
      providerResolutionByServerId: {},
    });
    form.close();
  });

  it("keeps the model when another project shares the same directory", () => {
    const form = openCreate();
    const sibling = target({
      serverId: "host-a",
      projectKey: "project-a-alias",
      projectName: "Project A alias",
      cwd: "/repo/a",
    });
    form.applyProjectTargets([...PROJECT_TARGETS, sibling]);
    form.setProject(buildProjectOptionId("host-a", "project-a"), { label: "Project A" });
    form.applyProviderSnapshot("host-a", providerSnapshot(HOST_A_MODELS));
    form.setModel("mock", "model-a");
    const notified: string[] = [];
    form.subscribe(() => notified.push("change"));

    form.setProject(buildProjectOptionId("host-a", "project-a"), { label: "Project A" });
    expect(notified).toEqual([]);
    form.setProject(sibling.optionId, { label: "Project A (renamed)" });

    expect(form.getState()).toMatchObject({
      selectedProvider: "mock",
      selectedModel: "model-a",
      // The directory decides the project, so the first target for it stays selected.
      selectedProjectOptionId: buildProjectOptionId("host-a", "project-a"),
      workingDir: "/repo/a",
    });
    form.close();
  });

  it("chooses the provider default when no model is named and keeps thinking per model", () => {
    const form = open({
      mode: "create",
      defaults: { serverId: "host-b", projectTargets: PROJECT_TARGETS, preferences: {} },
    });
    form.setProject(buildProjectOptionId("host-b", "project-b"), { label: "Project B" });
    form.applyProviderSnapshot("host-b", providerSnapshot(THINKING_MODELS));

    form.setModel("mock", "");
    expect(form.getState().selectedModel).toBe("model-b");

    form.setModel("mock", "model-c");
    form.setThinking("high");
    form.setSessionMode("load-test");
    form.setModel("mock", "model-b");
    form.setModel("mock", "model-c");

    expect(form.getState()).toMatchObject({
      selectedModel: "model-c",
      selectedThinkingOptionId: "high",
      selectedMode: "load-test",
    });
    form.close();
  });

  it("submits the form's own feature values when the host cannot list features", () => {
    const form = openCreate();
    form.setProject(buildProjectOptionId("host-a", "project-a"), { label: "Project A" });
    form.applyProviderSnapshot("host-a", providerSnapshot(HOST_A_MODELS));
    form.setModel("mock", "model-a");
    form.setFeatureValue("permissionMode", "bypassPermissions");
    const key = form.getState().featureRequestKey!;

    form.applyFeaturesUnavailable("stale-key");
    form.applyFeaturesUnavailable(key);

    expect(form.getState()).toMatchObject({
      features: [],
      submitFeatureValues: { permissionMode: "bypassPermissions" },
    });
    form.close();
  });
});
