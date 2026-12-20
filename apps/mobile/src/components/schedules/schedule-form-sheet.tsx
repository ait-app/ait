import { groupHosts } from "@/hosts/host-groups";
import { canManageBackgroundTasks } from "@/hosts/background-task-access";
import { useTranslation } from "react-i18next";
import equal from "fast-deep-equal";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { Bot, Brain, Hourglass, Plus, ShieldCheck } from "lucide-react-native";
import { StyleSheet } from "react-native-unistyles";
import type { AgentFeature, AgentProvider } from "@ait/protocol/agent-types";
import type { ScheduleSummary } from "@ait/protocol/schedule/types";
import { useStoreWithEqualityFn } from "zustand/traditional";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { ComboboxItem } from "@/components/ui/combobox";
import { formatAgentFeatureLabel } from "@/agent-controls/labels";
import { getAgentFeatureIcon } from "@/agent-controls/icons";
import { SPEED_FEATURE_ID } from "@/agent-controls/policy";
import { SpeedToggle } from "@/composer/agent-controls/speed-toggle";
import { Button } from "@/components/ui/button";
import { CombinedModelSelector } from "@/components/combined-model-selector";
import { useIsCompactFormFactor } from "@/constants/layout";
import { HostStatusDotSlot } from "@/components/hosts/host-picker";
import type { FieldControlSize } from "@/components/ui/control-geometry";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { getProviderIcon } from "@/components/provider-icons";
import { CadenceEditor } from "@/components/schedules/cadence-editor";
import { ScheduleTemplatePicker } from "@/components/schedules/schedule-template-picker";
import { PromptToolbarPill, SchedulePromptBox } from "@/components/schedules/schedule-prompt-box";
import {
  SelectField,
  type SelectFieldOption,
  type SelectFieldRenderOptionInput,
} from "@/components/ui/select-field";
import { scheduleModeLabel, scheduleThinkingLabel } from "@/schedules/schedule-control-labels";
import {
  mergeProviderPreferences,
  useFormPreferences,
  type FormPreferences,
} from "@/hooks/use-form-preferences";
import { useScheduleMutations } from "@/hooks/use-schedule-mutations";
import { useAggregatedAgents } from "@/hooks/use-aggregated-agents";
import { useProjects } from "@/hooks/use-projects";
import { useHosts } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { isSuperWorkspaceProject } from "@/projects/workspace-structure";
import { buildScheduleProjectTargets } from "@/schedules/schedule-project-targets";
import { useScheduleFormModel } from "@/schedules/use-schedule-form-model";
import { useScheduleFormProviderSnapshot } from "@/schedules/use-schedule-form-provider-snapshot";
import { useScheduleFormFeatures } from "@/schedules/use-schedule-form-features";
import type {
  ScheduleFormHost,
  ScheduleFormModel,
  ScheduleFormSnapshot,
  ScheduleFormState,
  ScheduleFormWorkspace,
} from "@/schedules/schedule-form-model";
import {
  formatLocalDateTime,
  isValidMaxRuns,
  isValidScheduleTimezone,
  parseLocalDateTime,
} from "@/schedules/schedule-date-time";
import { useScheduleWorkspaces } from "@/schedules/use-schedule-workspaces";
import {
  buildScheduleTemplateDraft,
  type ScheduleTemplate,
  type ScheduleTemplateParams,
} from "@/schedules/schedule-templates";
import { validateCron } from "@/utils/schedule-format";
import { toErrorMessage } from "@/utils/error-messages";
import { getDeviceTimeZone } from "@/utils/device-timezone";

export interface ScheduleFormSheetProps {
  serverId?: string;
  visible: boolean;
  onClose: () => void;
  mode: "create" | "edit";
  schedule?: ScheduleSummary;
}

export function WorkspaceScheduleForm({
  serverId,
  workspace,
  onClose,
  schedule,
  onSaved,
}: {
  serverId: string;
  workspace: ScheduleFormWorkspace;
  onClose: () => void;
  schedule?: ScheduleSummary;
  onSaved?: (schedule: ScheduleSummary) => void;
}): ReactElement | null {
  const hosts = useHosts();
  if (!canManageBackgroundTasks(hosts.find((host) => host.serverId === serverId) ?? serverId)) {
    return null;
  }
  return (
    <ScheduleFormContent
      serverId={serverId}
      workspace={workspace}
      mode={schedule ? "edit" : "create"}
      schedule={schedule}
      onSaved={onSaved}
      visible
      onClose={onClose}
    />
  );
}

function resolveCreateServerId(input: {
  mode: "create" | "edit";
  serverId: string | null | undefined;
  hosts: readonly ScheduleFormHost[];
}): string | null {
  if (input.mode === "edit") {
    return input.serverId ?? null;
  }
  if (input.serverId !== undefined) {
    return input.serverId;
  }
  if (input.hosts.length === 1) {
    return input.hosts[0]?.serverId ?? null;
  }
  return null;
}

function buildScheduleHostOptionTestId(serverId: string): string {
  return `schedule-host-option-${serverId}`;
}

function buildThinkingOptionTestId(optionId: string): string {
  return `schedule-thinking-option-${optionId}`;
}

function openKey(props: ScheduleFormSheetProps): string {
  if (props.mode === "edit") {
    return `edit:${props.serverId ?? ""}:${props.schedule?.id ?? ""}`;
  }
  return `create:${props.serverId ?? ""}`;
}

function selectScheduleHosts(
  hosts: readonly { serverId: string; label: string }[],
): (state: ReturnType<typeof useSessionStore.getState>) => ScheduleFormHost[] {
  return (state) =>
    hosts.map((host) => ({
      serverId: host.serverId,
      label: host.label,
      supportsWorkspaceMultiplicity:
        state.sessions[host.serverId]?.serverInfo?.features?.workspaceMultiplicity === true,
    }));
}

function buildSnapshot(input: {
  mode: "create" | "edit";
  serverId: string | undefined;
  schedule: ScheduleSummary | undefined;
  hosts: readonly ScheduleFormHost[];
  projectTargets: ReturnType<typeof buildScheduleProjectTargets>;
  preferences: FormPreferences;
  timezone: string;
  workspace?: ScheduleFormWorkspace;
  agents: ScheduleFormSnapshot["defaults"]["agents"];
}): ScheduleFormSnapshot {
  const schedule = input.schedule
    ? { ...input.schedule, serverId: input.serverId, serverName: undefined }
    : undefined;
  return {
    mode: input.mode,
    schedule,
    hosts: input.hosts,
    defaults: {
      serverId: resolveCreateServerId({
        mode: input.mode,
        serverId: input.serverId,
        hosts: input.hosts,
      }),
      projectTargets: input.projectTargets,
      preferences: input.preferences,
      timezone: input.timezone,
      workspace: input.workspace,
      agents: input.agents,
    },
  };
}

function updateSelectionPreferences(input: {
  preferences: FormPreferences;
  provider: AgentProvider;
  model: string;
  mode: string;
  thinkingOptionId: string;
  featureValues: Record<string, unknown>;
}): FormPreferences {
  const model = input.model.trim();
  const mode = input.mode.trim();
  const thinkingOptionId = input.thinkingOptionId.trim();
  // Isolation belongs to the new-workspace form, which this sheet has no control for.
  return mergeProviderPreferences({
    preferences: input.preferences,
    provider: input.provider,
    updates: {
      model: model || undefined,
      mode: mode || undefined,
      ...(model && thinkingOptionId ? { thinkingByModel: { [model]: thinkingOptionId } } : {}),
      ...(Object.keys(input.featureValues).length > 0
        ? { featureValues: input.featureValues }
        : {}),
    },
  });
}

export function ScheduleFormSheet(props: ScheduleFormSheetProps): ReactElement | null {
  const [renderedProps, setRenderedProps] = useState<ScheduleFormSheetProps | null>(() =>
    props.visible ? props : null,
  );
  const [sheetVisible, setSheetVisible] = useState(props.visible);
  const livePropsRef = useRef(props);
  const closeRequestedRef = useRef(false);
  livePropsRef.current = props;

  useEffect(() => {
    if (props.visible) {
      if (closeRequestedRef.current) {
        return;
      }
      setRenderedProps(props);
      setSheetVisible(true);
      return;
    }
    if (renderedProps) {
      setSheetVisible(false);
    }
  }, [props, renderedProps]);

  const requestClose = useCallback(() => {
    closeRequestedRef.current = true;
    setSheetVisible(false);
  }, []);

  const handleDismiss = useCallback(() => {
    const dismissedProps = livePropsRef.current;
    closeRequestedRef.current = false;
    setRenderedProps(null);
    setSheetVisible(false);
    if (dismissedProps.visible) {
      dismissedProps.onClose();
    }
  }, []);

  if (!renderedProps) {
    return null;
  }

  return (
    <ScheduleFormScope
      key={openKey(renderedProps)}
      {...renderedProps}
      visible={sheetVisible}
      onClose={requestClose}
      onDismiss={handleDismiss}
    />
  );
}

function ScheduleFormScope(props: ScheduleFormSheetProps & { onDismiss?: () => void }) {
  const { t } = useTranslation();
  const controlSize: FieldControlSize = useIsCompactFormFactor() ? "md" : "sm";
  const hosts = useHosts();
  const workspaces = useScheduleWorkspaces();
  const ownedId = props.schedule?.workspaceId;
  const { projects, isLoading } = useProjects({ enabled: !ownedId });
  const [placement, setPlacement] = useState<{
    serverId: string | null;
    projectId: string | null;
    workspaceId: string | null;
  }>({
    serverId: props.serverId ?? null,
    projectId: null,
    workspaceId: null,
  });
  const hostOptions = useMemo(
    () =>
      groupHosts(
        hosts.filter(
          (host) =>
            canManageBackgroundTasks(host) &&
            (props.mode !== "edit" || host.serverId === props.serverId),
        ),
      ).map((host) => ({
        id: host.serverId,
        value: host.serverId,
        label: host.label,
        memberServerIds: host.memberServerIds,
        testID: buildScheduleHostOptionTestId(host.serverId),
      })),
    [hosts, props.mode, props.serverId],
  );
  const host = hostOptions.find((option) =>
    option.memberServerIds.includes(placement.serverId ?? ""),
  );
  const projectOptions = useMemo(
    () =>
      projects.flatMap((project) =>
        project.hosts
          .filter((entry) => entry.serverId === host?.value && entry.isOnline)
          .map((entry) => ({
            id: entry.projectId,
            value: entry.projectId,
            label: entry.projectName,
            description: isSuperWorkspaceProject(project) ? undefined : entry.repoRoot,
            testID: `schedule-project-option-${entry.serverId}-${entry.projectId}`,
          })),
      ),
    [host?.value, projects],
  );
  const project = projectOptions.find((option) => option.value === placement.projectId);
  const eligibleWorkspaces = useMemo(
    () =>
      workspaces.filter(
        (workspace) => workspace.serverId === host?.value && workspace.projectId === project?.value,
      ),
    [host?.value, project?.value, workspaces],
  );
  const workspaceOptions = useMemo(
    () =>
      eligibleWorkspaces.map((workspace) => ({
        id: workspace.id,
        value: workspace.id,
        label: workspace.name,
        description: workspace.cwd,
        testID: `schedule-workspace-option-${workspace.serverId}-${workspace.id}`,
      })),
    [eligibleWorkspaces],
  );
  const workspace = ownedId
    ? workspaces.find(
        (item) =>
          item.id === ownedId &&
          item.serverId === props.serverId &&
          hostOptions.some((host) => host.memberServerIds.includes(item.serverId)),
      )
    : eligibleWorkspaces.find((item) => item.id === placement.workspaceId);
  const selectHost = useCallback((serverId: string) => {
    setPlacement((current) =>
      current.serverId === serverId ? current : { serverId, projectId: null, workspaceId: null },
    );
  }, []);
  const selectProject = useCallback((projectId: string) => {
    setPlacement((current) =>
      current.projectId === projectId ? current : { ...current, projectId, workspaceId: null },
    );
  }, []);
  const selectWorkspace = useCallback((workspaceId: string) => {
    setPlacement((current) =>
      current.workspaceId === workspaceId ? current : { ...current, workspaceId },
    );
  }, []);
  const renderPlacementFields = (disabled: boolean): ReactNode => (
    <>
      <SelectField
        label={t("schedules.form.host")}
        value={host?.value ?? null}
        selectedDisplay={host ?? null}
        options={hostOptions}
        onChange={selectHost}
        placeholder={t("schedules.form.selectHost")}
        emptyText={t("schedules.form.noHosts")}
        disabled={disabled || props.mode === "edit"}
        size={controlSize}
        triggerTestID="schedule-host-trigger"
        renderOption={renderScheduleHostOption}
        searchable
      />
      <SelectField
        label={t("schedules.form.project")}
        value={project?.value ?? null}
        selectedDisplay={project ?? null}
        options={projectOptions}
        onChange={selectProject}
        placeholder={t("schedules.form.selectProject")}
        emptyText={t("schedules.form.noProjects")}
        hint={!host ? t("schedules.form.chooseHost") : undefined}
        disabled={disabled || !host}
        loading={Boolean(host) && isLoading}
        size={controlSize}
        triggerTestID="schedule-project-trigger"
        searchable
      />
      <SelectField
        label={t("schedules.form.workspace")}
        value={workspace?.id ?? null}
        selectedDisplay={workspaceOptions.find((option) => option.value === workspace?.id) ?? null}
        options={workspaceOptions}
        onChange={selectWorkspace}
        placeholder={t("schedules.form.selectWorkspace")}
        emptyText={t("schedules.form.noWorkspaces")}
        hint={
          !project
            ? t("schedules.form.chooseProject")
            : props.mode === "edit"
              ? t("schedules.legacy")
              : t("schedules.form.workspaceHint")
        }
        disabled={disabled || !project}
        loading={Boolean(project) && isLoading}
        size={controlSize}
        triggerTestID="schedule-workspace-trigger"
        searchable
      />
    </>
  );
  return (
    <AdaptiveModalSheet
      desktopMaxWidth={workspace ? 808 : undefined}
      visible={props.visible}
      onClose={props.onClose}
      onDismiss={props.onDismiss}
      header={{
        title:
          props.mode === "edit"
            ? t("schedules.edit", { product: t("schedules.product.schedule").toLowerCase() })
            : t("schedules.new"),
      }}
      testID={workspace ? "schedule-form-sheet" : "schedule-workspace-sheet"}
    >
      {workspace ? (
        <ScheduleFormContent
          key={`${workspace.serverId}:${workspace.id}`}
          {...props}
          serverId={workspace.serverId}
          workspace={workspace}
          renderPlacementFields={ownedId ? undefined : renderPlacementFields}
          embedded
        />
      ) : ownedId ? (
        <Text style={styles.submitError}>{t("schedules.workspaceUnavailable")}</Text>
      ) : (
        <View style={styles.inlineFields}>{renderPlacementFields(false)}</View>
      )}
    </AdaptiveModalSheet>
  );
}

function ScheduleFormContent({
  serverId,
  onClose,
  mode,
  schedule,
  workspace,
  embedded = false,
  onSaved,
  renderPlacementFields,
}: ScheduleFormSheetProps & {
  workspace?: ScheduleFormWorkspace;
  /** Inside `ScheduleFormScope`'s sheet; otherwise the form is the workspace tab's inline page. */
  embedded?: boolean;
  onSaved?: (schedule: ScheduleSummary) => void;
  renderPlacementFields?: (disabled: boolean) => ReactNode;
}): ReactElement {
  const { t } = useTranslation();
  const controlSize: FieldControlSize = useIsCompactFormFactor() ? "md" : "sm";
  const { projects } = useProjects();
  const allHostProfiles = useHosts();
  const hostProfiles = useMemo(
    () =>
      groupHosts(allHostProfiles.filter(canManageBackgroundTasks)).map((host) =>
        host.memberServerIds.includes(serverId ?? "")
          ? (allHostProfiles.find((profile) => profile.serverId === serverId) ?? host)
          : host,
      ),
    [allHostProfiles, serverId],
  );
  const hosts = useStoreWithEqualityFn(
    useSessionStore,
    useMemo(() => selectScheduleHosts(hostProfiles), [hostProfiles]),
    equal,
  );
  const { preferences, updatePreferences } = useFormPreferences();
  const projectTargets = useMemo(() => buildScheduleProjectTargets(projects), [projects]);
  const timezone = useMemo(getDeviceTimeZone, []);
  const { agents } = useAggregatedAgents({ includeArchived: true });
  const agentOptions = useMemo(
    () =>
      agents
        .filter(
          (agent) =>
            agent.serverId === serverId &&
            agent.workspaceId === workspace?.id &&
            !agent.archivedAt &&
            agent.management !== "observed",
        )
        .map((agent) => ({
          id: agent.id,
          title: agent.title?.trim() || t("schedules.untitledAgent"),
        })),
    [agents, serverId, t, workspace?.id],
  );
  const snapshot = useMemo(
    () =>
      buildSnapshot({
        mode,
        serverId,
        schedule,
        hosts,
        projectTargets,
        preferences,
        timezone,
        workspace,
        agents: agentOptions,
      }),
    [
      hosts,
      mode,
      preferences,
      projectTargets,
      schedule,
      serverId,
      timezone,
      workspace,
      agentOptions,
    ],
  );
  const model = useScheduleFormModel(snapshot);
  const state = useSyncExternalStore(model.subscribe, model.getState, model.getState);
  const providerSnapshot = useScheduleFormProviderSnapshot(model, state);
  useScheduleFormFeatures(model, state);
  const mutationServerId = state.selectedServerId ?? serverId ?? "";
  const canManage = canManageBackgroundTasks(
    allHostProfiles.find((host) => host.serverId === mutationServerId) ?? mutationServerId,
  );
  const { createSchedule, updateSchedule, isCreating, isUpdating } = useScheduleMutations({
    serverId: mutationServerId,
  });

  const isSubmitting = isCreating || isUpdating;
  const now = Date.now();
  const cadenceError =
    state.cadence.type === "cron"
      ? (validateCron(state.cadence.expression, t) ??
        (isValidScheduleTimezone(state.cadence.timezone ?? timezone)
          ? null
          : t("schedules.cadence.invalidTimezone")))
      : !Number.isSafeInteger(state.cadence.everyMs) || state.cadence.everyMs <= 0
        ? t("schedules.cadence.invalidInterval")
        : null;
  const quotaResume = Boolean(schedule?.quotaFailureId);
  const convertingLegacyOnce =
    !quotaResume && schedule?.cadence.type === "once" && Boolean(state.submitCadence);
  const originalStartAt =
    schedule?.cadence.type === "once" ? schedule.cadence.at : schedule?.startAt;
  const startAt =
    state.startAt === formatLocalDateTime(originalStartAt)
      ? (originalStartAt ?? null)
      : state.startAt.trim()
        ? parseLocalDateTime(state.startAt)
        : null;
  const expiresAt = state.expiresAt.trim() ? parseLocalDateTime(state.expiresAt) : null;
  const startAtError =
    (quotaResume || state.startAt.trim()) && !startAt
      ? t("schedules.form.invalidDateTime")
      : startAt &&
          (convertingLegacyOnce || state.startAt !== formatLocalDateTime(originalStartAt)) &&
          Date.parse(startAt) <= now
        ? t("schedules.form.futureTime")
        : null;
  const firstAt = startAt
    ? Date.parse(startAt)
    : state.cadence.type === "every" && mode === "create"
      ? now + state.cadence.everyMs
      : now;
  const expiresAtError =
    state.expiresAt.trim() && !expiresAt
      ? t("schedules.form.invalidDateTime")
      : expiresAt && Date.parse(expiresAt) <= firstAt
        ? t("schedules.form.expiryAfterStart")
        : null;
  const canSubmit =
    canManage &&
    state.canSubmit &&
    !cadenceError &&
    !startAtError &&
    !expiresAtError &&
    !isSubmitting;

  const persistPreferences = useCallback(async () => {
    const provider = state.selectedProvider;
    if (!provider) {
      return;
    }
    await updatePreferences((current) =>
      updateSelectionPreferences({
        preferences: current,
        provider,
        model: state.selectedModel,
        mode: state.selectedMode,
        thinkingOptionId: state.selectedThinkingOptionId,
        featureValues: state.featureValues,
      }),
    );
  }, [
    state.featureValues,
    state.selectedMode,
    state.selectedModel,
    state.selectedProvider,
    state.selectedThinkingOptionId,
    updatePreferences,
  ]);

  const handleSubmit = useCallback(async () => {
    if (!canSubmit) return;
    model.setSubmitError(null);
    try {
      if (!state.workspace) throw new Error(t("schedules.form.selectWorkspace"));
      if (!isValidMaxRuns(state.maxRuns)) throw new Error(t("schedules.form.invalidMaxRuns"));
      const maxRuns = state.maxRuns.trim() ? Number(state.maxRuns) : null;
      const startAt =
        state.startAt === formatLocalDateTime(originalStartAt)
          ? (originalStartAt ?? null)
          : state.startAt.trim()
            ? parseLocalDateTime(state.startAt)
            : null;
      const expiresAt = state.expiresAt.trim() ? parseLocalDateTime(state.expiresAt) : null;
      const config = {
        ...(schedule?.target.type === "new-agent" ? schedule.target.config : {}),
        provider: state.selectedProvider!,
        cwd: state.workspace.cwd,
        model: state.selectedModel || undefined,
        modeId: state.selectedMode || undefined,
        thinkingOptionId: state.selectedThinkingOptionId || undefined,
        featureValues:
          Object.keys(state.submitFeatureValues).length > 0 ? state.submitFeatureValues : undefined,
        archiveOnFinish: state.archiveOnFinish,
        title: state.name.trim() || undefined,
      };
      delete config.isolation;
      const target =
        state.targetKind === "agent"
          ? { type: "agent" as const, agentId: state.selectedAgentId }
          : { type: "new-agent" as const, config };
      if (state.targetKind === "new-agent") await persistPreferences();
      const fields = {
        name: state.name.trim() || null,
        prompt: state.prompt.trim(),
        maxRuns,
        expiresAt,
      };
      if (mode === "edit" && schedule) {
        await updateSchedule({
          id: schedule.id,
          ...fields,
          target,
          ...(!schedule.workspaceId ? { workspaceId: state.workspace.id } : {}),
          ...(quotaResume
            ? startAt && startAt !== originalStartAt
              ? { cadence: { type: "once" as const, at: startAt } }
              : {}
            : {
                ...(state.submitCadence ? { cadence: state.submitCadence } : {}),
                ...(convertingLegacyOnce || state.startAt !== formatLocalDateTime(originalStartAt)
                  ? { startAt }
                  : {}),
              }),
        });
        if (onSaved) onSaved(schedule);
        else onClose();
      } else {
        const created = await createSchedule({
          ...fields,
          name: fields.name ?? undefined,
          workspaceId: state.workspace.id,
          cadence: state.cadence,
          target,
          runOnCreate: false,
          maxRuns: maxRuns ?? undefined,
          expiresAt: expiresAt ?? undefined,
          ...(startAt ? { startAt } : {}),
        });
        if (onSaved) onSaved(created);
        else onClose();
      }
    } catch (error) {
      const isRunning =
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "schedule_running";
      model.setSubmitError(
        isRunning
          ? t("schedules.form.runningError")
          : t("schedules.form.submitError", { message: toErrorMessage(error) }),
      );
    }
  }, [
    canSubmit,
    convertingLegacyOnce,
    quotaResume,
    originalStartAt,
    createSchedule,
    mode,
    model,
    onClose,
    onSaved,
    persistPreferences,
    schedule,
    state,
    t,
    updateSchedule,
  ]);

  const handleSubmitPress = useCallback(() => {
    void handleSubmit();
  }, [handleSubmit]);

  // Text inputs only read their initial value, so remount the fields to show template values.
  const [templateRevision, setTemplateRevision] = useState(0);
  const [browsingTemplates, setBrowsingTemplates] = useState(mode === "create");
  const formScrollRef = useRef<ScrollView>(null);
  useEffect(() => {
    formScrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [browsingTemplates]);
  const handleApplyTemplate = useCallback(
    (template: ScheduleTemplate, params: ScheduleTemplateParams) => {
      model.applyTemplate(buildScheduleTemplateDraft({ template, params, timezone, t }));
      setTemplateRevision((revision) => revision + 1);
    },
    [model, t, timezone],
  );

  const footer = useMemo(
    () => (
      <View style={styles.footer}>
        <Button
          style={[styles.footerButton, controlSize === "md" && styles.footerButtonCompact]}
          variant="secondary"
          onPress={onClose}
          disabled={isSubmitting}
        >
          {t("common.actions.cancel")}
        </Button>
        {canManage ? (
          <Button
            style={[styles.footerButton, controlSize === "md" && styles.footerButtonCompact]}
            variant="default"
            onPress={handleSubmitPress}
            disabled={!canSubmit}
            loading={isSubmitting}
            testID="schedule-form-submit"
          >
            {t(mode === "edit" ? "schedules.save" : "schedules.create")}
          </Button>
        ) : null}
      </View>
    ),
    [canManage, canSubmit, controlSize, handleSubmitPress, isSubmitting, mode, onClose, t],
  );

  const fields = (
    <ScheduleFormFields
      key={templateRevision}
      model={model}
      state={state}
      providerSnapshot={providerSnapshot}
      controlSize={controlSize}
      quotaResume={quotaResume}
      cadenceError={cadenceError}
      startAtError={startAtError}
      expiresAtError={expiresAtError}
      mutationServerId={mutationServerId}
      showWorkspace={!renderPlacementFields}
    />
  );
  const templatePicker =
    mode === "create" ? (
      <ScheduleTemplatePicker
        timezone={timezone}
        size={controlSize}
        disabled={isSubmitting}
        browsing={browsingTemplates}
        onBack={embedded ? undefined : onClose}
        onBrowsingChange={setBrowsingTemplates}
        onApply={handleApplyTemplate}
      />
    ) : null;

  const editor = (
    <View style={[styles.formPanel, browsingTemplates && styles.hiddenPanel]}>
      {renderPlacementFields?.(isSubmitting)}
      {fields}
    </View>
  );

  if (embedded)
    return (
      <View style={styles.inlineFields}>
        {templatePicker}
        {editor}
        {!browsingTemplates ? footer : null}
      </View>
    );

  return (
    <View style={styles.inlineContainer}>
      <ScrollView ref={formScrollRef} contentContainerStyle={styles.inlineContent}>
        <View style={styles.inlineFields} testID="workspace-schedule-form">
          {templatePicker}
          {editor}
        </View>
      </ScrollView>
      {!browsingTemplates ? <View style={styles.inlineFooter}>{footer}</View> : null}
    </View>
  );
}

interface ScheduleFormFieldsProps {
  model: ScheduleFormModel;
  state: ScheduleFormState;
  providerSnapshot: ReturnType<typeof useScheduleFormProviderSnapshot>;
  controlSize: FieldControlSize;
  quotaResume: boolean;
  cadenceError: string | null;
  startAtError: string | null;
  expiresAtError: string | null;
  mutationServerId: string;
  showWorkspace: boolean;
}

function ScheduleFormFields({
  model,
  state,
  providerSnapshot,
  controlSize,
  quotaResume,
  cadenceError,
  startAtError,
  expiresAtError,
  mutationServerId,
  showWorkspace,
}: ScheduleFormFieldsProps): ReactElement {
  const { t } = useTranslation();
  const agentOptions = useMemo<SelectFieldOption<string>[]>(
    () => [
      {
        id: NEW_AGENT_VALUE,
        value: NEW_AGENT_VALUE,
        label: t("schedules.form.newAgent"),
        description: t("schedules.form.keepSessionHint"),
        testID: "schedule-target-new-agent",
      },
      {
        id: TEMP_AGENT_VALUE,
        value: TEMP_AGENT_VALUE,
        label: t("schedules.form.tempAgent"),
        description: t("schedules.form.archiveSessionHint"),
        testID: "schedule-target-temp-agent",
      },
      ...state.agentOptions.map((agent) => ({
        id: agent.id,
        value: agent.id,
        label: agent.title,
        testID: `schedule-agent-option-${agent.id}`,
      })),
    ],
    [state.agentOptions, t],
  );
  const timeLabel = quotaResume ? t("agentPanel.quotaResume.custom") : t("schedules.form.startAt");
  const selectedAgent =
    state.targetKind === "new-agent"
      ? state.archiveOnFinish
        ? TEMP_AGENT_VALUE
        : NEW_AGENT_VALUE
      : state.selectedAgentId;
  const handleSelectAgent = useCallback(
    (value: string) => {
      if (value === NEW_AGENT_VALUE || value === TEMP_AGENT_VALUE) {
        model.setTargetKind("new-agent");
        model.setArchiveOnFinish(value === TEMP_AGENT_VALUE);
      } else model.setAgent(value);
    },
    [model],
  );

  return (
    <View style={styles.formPanel}>
      {state.workspace && showWorkspace ? (
        <Field label={t("schedules.form.workspace")}>
          <View style={styles.workspaceField} testID="schedule-workspace-target">
            <Text style={styles.workspaceName} numberOfLines={1}>
              {state.workspace.name}
            </Text>
            <Text style={styles.workspacePath} numberOfLines={1}>
              {state.workspace.cwd}
            </Text>
          </View>
        </Field>
      ) : null}
      <View style={styles.formPanel} testID="schedule-content-panel">
        <Field label={t("schedules.form.name")}>
          <FormTextInput
            size={controlSize}
            testID="schedule-name-input"
            accessibilityLabel={t("schedules.form.nameLabel")}
            initialValue={state.name}
            onChangeText={model.setName}
            placeholder={t("schedules.form.optional")}
            autoCapitalize="none"
            autoCorrect={false}
          />
        </Field>

        <Field
          label={t("schedules.form.prompt")}
          hint={quotaResume ? undefined : t("schedules.form.executionAgentHint")}
        >
          <SchedulePromptBox
            testID="schedule-prompt-input"
            accessibilityLabel={t("schedules.form.prompt")}
            initialValue={state.prompt}
            onChangeText={model.setPrompt}
            placeholder={t("schedules.form.promptPlaceholder")}
            toolbar={
              <>
                <SelectField
                  disabled={quotaResume}
                  label={t("schedules.form.executionAgent")}
                  value={selectedAgent || null}
                  selectedDisplay={
                    agentOptions.find((option) => option.value === selectedAgent) ?? null
                  }
                  options={agentOptions}
                  onChange={handleSelectAgent}
                  searchable
                  searchPlaceholder={t("schedules.form.searchAgents")}
                  placeholder={t("schedules.form.executionAgent")}
                  emptyText={t("schedules.form.noMatchingAgents")}
                  renderOption={renderExecutionAgentOption}
                  triggerTestID="schedule-execution-agent-trigger"
                  field={false}
                  renderTrigger={({ display, placeholder, hovered, active, disabled }) => (
                    <PromptToolbarPill
                      label={display?.label ?? placeholder}
                      leading={<ExecutionAgentGlyph value={selectedAgent} />}
                      hovered={hovered}
                      active={active}
                      disabled={disabled}
                    />
                  )}
                />
                {state.targetKind === "new-agent" ? (
                  <ScheduleNewAgentFields
                    model={model}
                    state={state}
                    providerSnapshot={providerSnapshot}
                    mutationServerId={mutationServerId}
                  />
                ) : null}
              </>
            }
          />
        </Field>

        {quotaResume ? (
          <Text style={styles.sectionTitle}>{t("schedules.form.runOnce")}</Text>
        ) : (
          <CadenceEditor
            value={state.cadence}
            onChange={model.setCadence}
            error={cadenceError ?? undefined}
            size={controlSize}
          />
        )}
      </View>

      <View style={styles.section} testID="schedule-execution-panel">
        <Text style={styles.sectionTitle}>{t("schedules.templates.execution")}</Text>
        <View style={styles.fieldRow}>
          <View style={styles.fieldCell}>
            <Field
              label={timeLabel}
              error={startAtError ?? undefined}
              hint={t("schedules.cadence.localTime", { timezone: getDeviceTimeZone() })}
            >
              <FormTextInput
                size={controlSize}
                initialValue={state.startAt}
                onChangeText={model.setStartAt}
                placeholder={
                  quotaResume ? "YYYY-MM-DD HH:mm" : t("schedules.form.startAtPlaceholder")
                }
                testID="schedule-start-at-input"
                accessibilityLabel={timeLabel}
                autoCapitalize="none"
                autoCorrect={false}
              />
            </Field>
          </View>
          <View style={styles.fieldCell}>
            <Field
              label={t("schedules.form.expiresAt")}
              error={expiresAtError ?? undefined}
              hint={t("schedules.cadence.localTime", { timezone: getDeviceTimeZone() })}
            >
              <FormTextInput
                size={controlSize}
                initialValue={state.expiresAt}
                onChangeText={model.setExpiresAt}
                placeholder="YYYY-MM-DD HH:mm"
                testID="schedule-expires-at-input"
                accessibilityLabel={t("schedules.form.expiresAt")}
                autoCapitalize="none"
                autoCorrect={false}
              />
            </Field>
          </View>
        </View>
        {!quotaResume ? (
          <MaxRunsField model={model} value={state.maxRuns} size={controlSize} />
        ) : null}
      </View>
      {state.submitError ? <Text style={styles.submitError}>{state.submitError}</Text> : null}
    </View>
  );
}

const MAX_RUN_SHORTCUTS = [
  { key: "once", value: "1" },
  { key: "unlimited", value: "" },
] as const;

/** How many times the schedule may run, with the two common answers one tap away. */
function MaxRunsField({
  model,
  value,
  size,
}: {
  model: ScheduleFormModel;
  value: string;
  size: FieldControlSize;
}): ReactElement {
  const { t } = useTranslation();
  const [resetKey, setResetKey] = useState(0);
  const trimmed = value.trim();
  return (
    <Field
      label={t("schedules.form.maxRuns")}
      hint={t("schedules.form.maxRunsHint")}
      error={!isValidMaxRuns(value) ? t("schedules.form.invalidMaxRuns") : undefined}
    >
      <View style={styles.maxRunsRow}>
        {MAX_RUN_SHORTCUTS.map((shortcut) => {
          const selected = trimmed === shortcut.value;
          return (
            <Pressable
              key={shortcut.key}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              aria-selected={selected}
              testID={`schedule-max-runs-${shortcut.key}`}
              onPress={() => {
                model.setMaxRuns(shortcut.value);
                setResetKey((key) => key + 1);
              }}
              style={[styles.maxRunsChip, selected && styles.maxRunsChipSelected]}
            >
              <Text style={[styles.maxRunsChipText, selected && styles.maxRunsChipTextSelected]}>
                {shortcut.key === "once"
                  ? t("schedules.form.runOnce")
                  : t("schedules.form.unlimited")}
              </Text>
            </Pressable>
          );
        })}
        <View style={styles.maxRunsInput}>
          <FormTextInput
            size={size}
            testID="schedule-max-runs-input"
            accessibilityLabel={t("schedules.form.maxRuns")}
            initialValue={value}
            resetKey={`schedule-max-runs-${resetKey}`}
            onChangeText={model.setMaxRuns}
            placeholder={t("schedules.form.unlimited")}
            keyboardType="number-pad"
          />
        </View>
      </View>
    </Field>
  );
}

/** The picker values for the two kinds of agent a schedule makes for each run. */
const NEW_AGENT_VALUE = "new-agent";
const TEMP_AGENT_VALUE = "temp-agent";

function ExecutionAgentGlyph({ value }: { value: string }): ReactElement {
  const color = styles.providerIcon.color;
  if (value === NEW_AGENT_VALUE) return <Plus size={16} color={color} />;
  if (value === TEMP_AGENT_VALUE) return <Hourglass size={16} color={color} />;
  return <Bot size={16} color={color} />;
}

function renderExecutionAgentOption({
  option,
  selected,
  active,
  onPress,
}: SelectFieldRenderOptionInput<string>): ReactElement {
  const isCreated = option.value === NEW_AGENT_VALUE || option.value === TEMP_AGENT_VALUE;
  return (
    <View style={option.value === TEMP_AGENT_VALUE ? styles.newAgentOption : undefined}>
      <ComboboxItem
        testID={option.testID}
        label={option.label}
        description={option.description}
        descriptionBelow
        selected={selected}
        active={active}
        onPress={onPress}
        leadingSlot={isCreated ? <ExecutionAgentGlyph value={option.value} /> : undefined}
      />
    </View>
  );
}

interface ScheduleNewAgentFieldsProps {
  model: ScheduleFormModel;
  state: ScheduleFormState;
  providerSnapshot: ReturnType<typeof useScheduleFormProviderSnapshot>;
  mutationServerId: string;
}

/**
 * The new agent's controls in the prompt box toolbar, as in the session composer: model,
 * reasoning, mode, then the provider's features such as Codex's speed.
 */
function ScheduleNewAgentFields({
  model,
  state,
  providerSnapshot,
  mutationServerId,
}: ScheduleNewAgentFieldsProps): ReactElement {
  const { t } = useTranslation();
  const modeOptions = useMemo<SelectFieldOption<string>[]>(
    () =>
      state.modeOptions.map((option) => ({
        id: option.id,
        value: option.id,
        label: scheduleModeLabel(option, t),
      })),
    [state.modeOptions, t],
  );
  const thinkingOptions = useMemo<SelectFieldOption<string>[]>(
    () =>
      state.availableThinkingOptions.map((option) => ({
        id: option.id,
        value: option.id,
        label: scheduleThinkingLabel(option, t),
        testID: buildThinkingOptionTestId(option.id),
      })),
    [state.availableThinkingOptions, t],
  );
  const handleSelectModel = useCallback(
    (provider: AgentProvider, modelId: string) => {
      model.setModel(provider, modelId);
    },
    [model],
  );
  const handleSelectMode = useCallback(
    (modeId: string) => {
      model.setSessionMode(modeId);
    },
    [model],
  );
  const handleSelectThinking = useCallback(
    (thinkingOptionId: string) => {
      model.setThinking(thinkingOptionId);
    },
    [model],
  );
  const handleModelOpen = useCallback(() => {
    providerSnapshot.refetchIfStale(state.selectedProvider);
  }, [providerSnapshot, state.selectedProvider]);
  const handleRetryProvider = useCallback(
    (provider: AgentProvider) => {
      void providerSnapshot.refresh([provider]);
    },
    [providerSnapshot],
  );
  const renderThinkingOption = useCallback(
    (input: SelectFieldRenderOptionInput<string>) => <ThinkingOptionItem {...input} />,
    [],
  );
  const modelTriggerLeading = useMemo(
    () => <ProviderGlyph provider={state.selectedProvider} serverId={state.selectedServerId} />,
    [state.selectedProvider, state.selectedServerId],
  );
  const renderModelTrigger = useCallback(
    ({
      selectedModelLabel,
      disabled,
      isOpen,
      hovered,
      pressed,
    }: {
      selectedModelLabel: string;
      onPress: () => void;
      disabled: boolean;
      isOpen: boolean;
      hovered: boolean;
      pressed: boolean;
    }): ReactNode => {
      const displayLabel = state.selectedModelDisplay?.label ?? selectedModelLabel;
      return (
        <PromptToolbarPill
          label={displayLabel}
          leading={modelTriggerLeading}
          disabled={disabled}
          hovered={hovered}
          active={pressed || isOpen}
          testID="schedule-model-trigger"
        />
      );
    },
    [modelTriggerLeading, state.selectedModelDisplay],
  );

  return (
    <>
      {state.disclosure.showModelField ? (
        <CombinedModelSelector
          providers={state.modelSelectorProviders}
          selectedProvider={state.selectedProvider ?? ""}
          selectedModel={state.selectedModel}
          onSelect={handleSelectModel}
          isLoading={providerSnapshot.isLoading || providerSnapshot.isFetching}
          renderTrigger={renderModelTrigger}
          // The list is otherwise as narrow as its pill; give it the composer's width.
          desktopMinWidth={360}
          serverId={mutationServerId}
          disabled={!state.selectedServerId}
          onOpen={handleModelOpen}
          onRetryProvider={handleRetryProvider}
          isRetryingProvider={providerSnapshot.isRefreshing}
        />
      ) : null}

      {state.disclosure.showThinkingField ? (
        <SelectField
          label={t("schedules.form.thinking")}
          value={state.selectedThinkingOptionId || null}
          selectedDisplay={
            state.selectedThinkingOptionId
              ? {
                  label: scheduleThinkingLabel(
                    state.availableThinkingOptions.find(
                      (option) => option.id === state.selectedThinkingOptionId,
                    ) ?? { id: state.selectedThinkingOptionId },
                    t,
                  ),
                }
              : null
          }
          options={thinkingOptions}
          onChange={handleSelectThinking}
          placeholder={t("schedules.form.selectThinking")}
          emptyText={t("schedules.form.noThinking")}
          searchable={thinkingOptions.length > 6}
          title={t("schedules.form.selectThinking")}
          triggerTestID="schedule-thinking-trigger"
          renderOption={renderThinkingOption}
          field={false}
          renderTrigger={({ display, placeholder, hovered, active, disabled }) => (
            <PromptToolbarPill
              label={display?.label ?? placeholder}
              leading={<Brain size={16} color={styles.providerIcon.color} />}
              hovered={hovered}
              active={active}
              disabled={disabled}
            />
          )}
        />
      ) : null}

      {state.disclosure.showModeField ? (
        <SelectField
          label={t("schedules.form.mode")}
          value={state.selectedMode || null}
          selectedDisplay={
            state.selectedMode
              ? {
                  label: scheduleModeLabel(
                    state.modeOptions.find((option) => option.id === state.selectedMode) ?? {
                      id: state.selectedMode,
                    },
                    t,
                  ),
                }
              : { label: t("schedules.form.defaultMode") }
          }
          options={modeOptions}
          onChange={handleSelectMode}
          placeholder={t("schedules.form.defaultMode")}
          emptyText={t("schedules.form.noModes")}
          disabled={modeOptions.length === 0}
          searchable={modeOptions.length > 6}
          title={t("schedules.form.selectMode")}
          triggerTestID="schedule-mode-trigger"
          field={false}
          renderTrigger={({ display, placeholder, hovered, active, disabled }) => (
            <PromptToolbarPill
              label={display?.label ?? placeholder}
              leading={<ShieldCheck size={16} color={styles.providerIcon.color} />}
              hovered={hovered}
              active={active}
              disabled={disabled}
            />
          )}
        />
      ) : null}
      {state.disclosure.showFeaturesField
        ? state.features.map((feature) => (
            <ScheduleFeatureField key={feature.id} feature={feature} model={model} />
          ))
        : null}
    </>
  );
}

function ScheduleFeatureField({
  feature,
  model,
}: {
  feature: AgentFeature;
  model: ScheduleFormModel;
}): ReactElement | null {
  const { t } = useTranslation();
  const label = formatAgentFeatureLabel(feature, t);
  const handleToggle = useCallback(
    () => model.setFeatureValue(feature.id, feature.value !== true),
    [feature.id, feature.value, model],
  );
  const handleSelect = useCallback(
    (value: string) => model.setFeatureValue(feature.id, value),
    [feature.id, model],
  );
  const selectOptions = useMemo<SelectFieldOption<string>[]>(
    () =>
      feature.type === "select"
        ? feature.options.map((option) => ({
            id: option.id,
            value: option.id,
            label: option.label,
            ...(option.description ? { description: option.description } : {}),
            testID: `schedule-feature-option-${feature.id}-${option.id}`,
          }))
        : [],
    [feature],
  );
  const Icon = getAgentFeatureIcon(feature.icon, feature.id);

  // The same Normal/Fast switch as the session composer's toolbar.
  if (feature.type === "select" && feature.id === SPEED_FEATURE_ID) {
    return (
      <SpeedToggle
        feature={feature}
        surface="toolbar"
        disabled={false}
        onSetFeature={model.setFeatureValue}
      />
    );
  }

  if (feature.type === "select") {
    const selected = feature.value
      ? (feature.options.find((option) => option.id === feature.value) ?? null)
      : null;
    return (
      <SelectField
        label={label}
        value={feature.value}
        selectedDisplay={feature.value ? { label: selected?.label ?? feature.value } : null}
        options={selectOptions}
        onChange={handleSelect}
        placeholder={label}
        emptyText={label}
        searchable={selectOptions.length > 6}
        title={label}
        field={false}
        triggerTestID={`schedule-feature-trigger-${feature.id}`}
        renderTrigger={({ display, placeholder, hovered, active, disabled }) => (
          <PromptToolbarPill
            label={display?.label ?? placeholder}
            leading={<Icon size={16} color={styles.providerIcon.color} />}
            hovered={hovered}
            active={active}
            disabled={disabled}
          />
        )}
      />
    );
  }

  const enabled = feature.value === true;
  const status = t(enabled ? "agentControls.features.on" : "agentControls.features.off");
  return (
    <Pressable
      onPress={handleToggle}
      accessibilityRole="switch"
      accessibilityState={{ checked: enabled }}
      aria-checked={enabled}
      accessibilityLabel={t("agentControls.features.withValue", { label, status })}
      testID={`schedule-feature-switch-${feature.id}`}
    >
      {({ hovered }: { hovered?: boolean }) => (
        <PromptToolbarPill
          label={label}
          leading={
            <Icon
              size={16}
              color={enabled ? styles.featureIconOn.color : styles.providerIcon.color}
            />
          }
          hovered={Boolean(hovered)}
          active={enabled}
          placeholder
        />
      )}
    </Pressable>
  );
}

function HostOptionItem({
  option,
  selected,
  active,
  onPress,
}: SelectFieldRenderOptionInput<string>): ReactElement {
  const leadingSlot = useMemo(() => <HostStatusDotSlot serverId={option.value} />, [option.value]);

  return (
    <ComboboxItem
      testID={option.testID}
      label={option.label}
      selected={selected}
      active={active}
      onPress={onPress}
      leadingSlot={leadingSlot}
    />
  );
}

function renderScheduleHostOption(input: SelectFieldRenderOptionInput<string>): ReactElement {
  return <HostOptionItem {...input} />;
}

function ThinkingOptionItem({
  option,
  selected,
  active,
  onPress,
}: SelectFieldRenderOptionInput<string>): ReactElement {
  const leadingSlot = useMemo(
    () => (
      <View style={styles.optionIconBox}>
        <Brain size={16} color={styles.providerIcon.color} />
      </View>
    ),
    [],
  );

  return (
    <ComboboxItem
      testID={option.testID}
      label={option.label}
      selected={selected}
      active={active}
      onPress={onPress}
      leadingSlot={leadingSlot}
    />
  );
}

function ProviderGlyph({
  provider,
  serverId,
}: {
  provider: string | null;
  serverId: string | null;
}): ReactElement | null {
  if (!provider) {
    return null;
  }
  const Icon = getProviderIcon(provider, serverId);
  return <Icon size={16} color={styles.providerIcon.color} />;
}

const styles = StyleSheet.create((theme) => {
  return {
    inlineContainer: {
      flex: 1,
    },
    inlineContent: {
      padding: theme.spacing[6],
      alignItems: "center",
    },
    inlineFields: {
      width: "100%",
      maxWidth: 760,
      gap: theme.spacing[4],
    },
    inlineFooter: {
      paddingHorizontal: theme.spacing[6],
      paddingVertical: theme.spacing[4],
      borderTopWidth: 1,
      borderTopColor: theme.colors.border,
      alignItems: "center",
    },
    featureToggleRow: {
      flexDirection: "row",
      alignItems: "center",
    },
    formPanel: { gap: theme.spacing[4] },
    section: {
      gap: theme.spacing[4],
      paddingTop: theme.spacing[4],
      borderTopWidth: 1,
      borderTopColor: theme.colors.border,
    },
    sectionTitle: {
      fontSize: theme.fontSize.base,
      fontWeight: theme.fontWeight.semibold,
      color: theme.colors.foreground,
    },
    fieldRow: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: theme.spacing[3],
    },
    fieldCell: {
      flexGrow: 1,
      flexBasis: 220,
      minWidth: 180,
    },
    maxRunsRow: {
      flexDirection: "row",
      flexWrap: "wrap",
      alignItems: "center",
      gap: theme.spacing[2],
    },
    maxRunsChip: {
      paddingHorizontal: theme.spacing[3],
      paddingVertical: theme.spacing[1.5],
      borderRadius: theme.borderRadius.full,
      borderWidth: theme.borderWidth[1],
      borderColor: theme.colors.border,
      backgroundColor: theme.colors.surface2,
    },
    maxRunsChipSelected: {
      borderColor: theme.colors.accent,
      backgroundColor: theme.colors.accent,
    },
    maxRunsChipText: {
      fontSize: theme.fontSize.sm,
      color: theme.colors.foreground,
    },
    maxRunsChipTextSelected: {
      color: theme.colors.accentForeground,
      fontWeight: theme.fontWeight.medium,
    },
    maxRunsInput: {
      flexGrow: 1,
      flexBasis: 120,
      minWidth: 100,
    },
    hiddenPanel: { display: "none" },
    workspaceField: {
      gap: theme.spacing[1],
    },
    workspaceName: {
      color: theme.colors.foreground,
      fontSize: theme.fontSize.base,
    },
    workspacePath: {
      color: theme.colors.foregroundMuted,
      fontSize: theme.fontSize.sm,
    },
    optionIconBox: {
      width: 18,
      height: 18,
      alignItems: "center",
      justifyContent: "center",
    },
    newAgentOption: {
      borderBottomWidth: 1,
      borderBottomColor: theme.colors.border,
      paddingBottom: theme.spacing[1],
      marginBottom: theme.spacing[1],
    },
    footer: {
      width: "100%",
      maxWidth: 760,
      flexDirection: "row",
      justifyContent: "flex-end",
      gap: theme.spacing[3],
    },
    footerButton: {
      minWidth: 112,
    },
    footerButtonCompact: { flex: 1 },
    submitError: {
      color: theme.colors.statusDanger,
      fontSize: theme.fontSize.sm,
    },
    providerIcon: {
      color: theme.colors.foregroundMuted,
    },
    featureIconOn: {
      color: theme.colors.accent,
    },
  };
});
