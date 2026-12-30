import type {
  CreateWorkspaceRequestOptions,
  DaemonClient,
} from "@ait/client/internal/daemon-client";
import type {
  AgentAttachment,
  AgentSnapshotPayload,
  CreationSnapshot,
  ForgeSearchItem,
  TerminalProfile,
} from "@ait/protocol/messages";
import { encodeImages } from "@/attachments/encode-images";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { ReactElement, ReactNode, RefObject } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Pressable, Text, View } from "react-native";
import type { PressableStateCallbackType } from "react-native";
import { StyleSheet, useUnistyles, withUnistyles } from "react-native-unistyles";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChevronDown,
  Folder,
  FolderGit2,
  FolderPlus,
  GitBranch,
  GitPullRequest,
  Layers,
  Lock,
  ShieldCheck,
} from "lucide-react-native";
import { Composer } from "@/composer";
import { ComposerDock } from "@/composer/dock";
import { useComposerEditingSession, useComposerFullscreen } from "@/composer/editing-session";
import { FileDropZone } from "@/components/file-drop/file-drop-zone";
import {
  resolveComposerAttachmentSubmitFormat,
  splitComposerAttachmentsForSubmit,
} from "@/composer/attachments/submit";
import { HostStatusDot } from "@/components/host-status-dot";
import { HostPicker } from "@/components/hosts/host-picker";
import {
  getHostGroupServerIds,
  getSharedHostScope,
  groupHosts,
  resolveHostGroupServerId,
} from "@/hosts/host-groups";
import { ProjectIconView } from "@/components/project-icon-view";
import { Combobox, ComboboxItem } from "@/components/ui/combobox";
import type { ComboboxOption as ComboboxOptionType, ComboboxProps } from "@/components/ui/combobox";
import { ComboboxTrigger } from "@/components/ui/combobox-trigger";
import { Shortcut } from "@/components/ui/shortcut";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { extraMutedIconColorMapping, mutedIconColorMapping } from "@/components/ui/icon-color";
import { TitlebarDragRegion } from "@/components/desktop/titlebar-drag-region";
import { SidebarMenuToggle } from "@/components/headers/menu-header";
import { ScreenHeader } from "@/components/headers/screen-header";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useAggregatedAgents, type AggregatedAgent } from "@/hooks/use-aggregated-agents";
import { useTimeAgo } from "@/hooks/use-time-ago";
import { navigateToAgent } from "@/navigation/navigate-to-agent";
import { useAgentInputDraft } from "@/composer/draft/input-draft";
import { useForgeSearchQuery } from "@/git/use-forge-search-query";
import { useCheckoutStatusQuery } from "@/git/use-status-query";
import { ensureCheckoutStatus } from "@/git/checkout-status-cache";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { resolveTerminalProfiles } from "@ait/protocol/terminal-profiles";
import { LaunchControl } from "@/new-workspace-launch/launch-control";
import { resolveLaunchTarget, type LaunchTarget } from "@/new-workspace-launch/target";
import { useTerminalComposerState } from "@/new-workspace-launch/composer-state";
import { runCreateTerminalWorkspace } from "./new-workspace-terminal";
import { createWorkspaceVoiceAgent } from "./new-workspace-voice";
import { normalizeAgentSnapshot } from "@/utils/agent-snapshots";
import {
  useHostRuntimeClient,
  useHostRuntimeConnectionStatuses,
  useHostRuntimeIsConnected,
  useHosts,
  type HostRuntimeConnectionStatus,
} from "@/runtime/host-runtime";
import { useHostFeature, useHostFeatureMap } from "@/runtime/host-features";
import type { HostProfile } from "@/types/host-connection";
import {
  navigateToWorkspace,
  useLastWorkspaceSelection,
} from "@/stores/navigation-active-workspace-store";
import { normalizeWorkspaceDescriptor, type WorkspaceDescriptor } from "@/stores/session-store";
import { useWorkspace } from "@/stores/session-store-hooks";
import { buildNewWorkspaceDraftKey, generateDraftId } from "@/stores/draft-keys";
import { useOpenAddProject } from "@/hooks/use-open-add-project";
import { isActiveCreateFlowForDraft, useCreateFlowStore } from "@/stores/create-flow-store";
import {
  useWorkspaceDraftSubmissionStore,
  type PendingWorkspaceDraftSetup,
} from "@/stores/workspace-draft-submission-store";
import { useKeyboardActionHandler } from "@/hooks/use-keyboard-action-handler";
import type { KeyboardActionId } from "@/keyboard/keyboard-action-dispatcher";
import type { WorkspaceIsolation } from "@/create-agent-preferences/preferences";
import { useFormPreferences } from "@/hooks/use-form-preferences";
import { useShortcutKeys } from "@/hooks/use-shortcut-keys";
import { toErrorMessage } from "@/utils/error-messages";
import { projectIconPlaceholderLabelFromDisplayName } from "@/utils/project-display-name";
import {
  getHostProjectSourceDirectory,
  getHostProjectId,
  getWorktreeSupportForHostProject,
  hostProjectFromRoute,
  hostProjectFromWorkspace,
  resolveHostProjectCandidate,
  useHostProjects,
  type HostProjectListItem,
} from "@/projects/host-projects";
import { useProjectIcons } from "@/projects/icons";
import { isSuperWorkspaceProject } from "@/projects/workspace-structure";
import { SUPER_WORKSPACE_PROJECT_KEY } from "@ait/protocol/super-workspace";
import { ICON_SIZE } from "@/styles/theme";
import type { ComposerAttachment, UserComposerAttachment } from "@/attachments/types";
import { useDraftWorkspaceAttachmentScopeKey } from "@/attachments/workspace-attachments-store";
import type { MessagePayload } from "@/composer/types";
import type { AgentProvider } from "@ait/protocol/agent-types";
import type { WorkspaceDraftTabSetup, WorkspaceTabTarget } from "@/workspace-tabs/model";
import { isEmptyWorkspaceSubmission, runCreateEmptyWorkspace } from "./new-workspace-empty";
import {
  getWorkspaceNamingAttachments,
  remapDraftCwdToWorkspace,
} from "./new-workspace-fork-context";
import {
  buildPickerOptionData,
  defaultBasePickerItem,
  pickerItemLabel,
  pickerItemToCheckoutRequest,
  pickerOptionId,
  type BranchPickerDetail,
  type PickerCheckoutRequest,
  type PickerItem,
  type PickerOptionData,
} from "./new-workspace-picker-item";
import {
  clearPickerPrAttachmentForTargetChange,
  initialPickerSelectionState,
  reducePickerSelection,
  syncPickerPrAttachment,
} from "./new-workspace-picker-state";
import {
  resolveNewWorkspaceAutomaticServerId,
  resolveNewWorkspaceInitialServerId,
} from "./new-workspace-initial-context";
import { buildNewWorkspaceProjectIconTargets } from "./new-workspace/project-icon-targets";
import { projectOptionId, useNewWorkspaceProjectPicker } from "./new-workspace/project-picker";
import { useSuperWorkspaceProjects } from "./new-workspace/super-workspace-projects";
import { buildWorkspaceCreateSource, withWorktreeSlug } from "./new-workspace/create-source";
import {
  buildTerminalsQueryKey,
  type ListTerminalsPayload,
  upsertCreatedTerminalPayload,
} from "./workspace/terminals/state";
import { captureWorkspaceDraftCleanup } from "./new-workspace/background-handoff";
import { useNewWorkspaceScreenPresence } from "./new-workspace/screen-presence";
import { createSharedProjectAgent } from "./new-workspace/shared-project-agent";
import {
  availableIsolations,
  copiesDirectory,
  createsWorktree,
  parseIsolationOptionId,
  resolveEffectiveIsolation,
  resolveWorktreeSupport,
  type WorktreeSupport,
} from "./new-workspace/isolation";
import {
  buildWorkspaceCreationRequestKey,
  canReuseCreatedWorkspace,
} from "./new-workspace/creation-request-key";
import { projectMonogram } from "@/utils/display-initial";

const ThemedFolderPlus = withUnistyles(FolderPlus);
const addProjectIcon = <ThemedFolderPlus size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />;

function useIsNewWorkspaceDraftHandoffActive(input: {
  draftId: string | undefined;
  selectedServerId: string;
}): boolean {
  const normalizedDraftId = input.draftId?.trim() ?? "";
  return useCreateFlowStore((state) =>
    isActiveCreateFlowForDraft({
      draftId: normalizedDraftId,
      serverId: input.selectedServerId,
      pending: normalizedDraftId ? state.pendingByDraftId[normalizedDraftId] : null,
    }),
  );
}

function resolveVisibleDraftContextScopeKeys(input: {
  isDraftHandoffActive: boolean;
  draftContextScopeKey: string;
}): readonly string[] {
  if (input.isDraftHandoffActive || !input.draftContextScopeKey) {
    return [];
  }
  return [input.draftContextScopeKey];
}

function buildFirstAgentContext(input: {
  prompt: string;
  attachments: AgentAttachment[];
}): { prompt?: string; attachments?: AgentAttachment[] } | undefined {
  const trimmedPrompt = input.prompt.trim();
  if (!trimmedPrompt && input.attachments.length === 0) {
    return undefined;
  }

  return {
    ...(trimmedPrompt ? { prompt: trimmedPrompt } : {}),
    attachments: input.attachments,
  };
}

interface NewWorkspaceScreenProps {
  serverId: string;
  sourceDirectory?: string;
  projectId?: string;
  displayName?: string;
  draftId?: string;
}

// A terminal launch sends argv, not a message: there is nothing to attach and
// no draft to persist, so the composer's attachment and draft seams are inert.
const NO_TERMINAL_ATTACHMENTS: UserComposerAttachment[] = [];
function noopChangeAttachments() {}
function noopClearDraft() {}

const PROJECT_ICON_FALLBACK_FONT_SIZE = 10;
const ThemedChevronDown = withUnistyles(ChevronDown);

// Every picker chip on this screen shares one chevron so they stay a single
// visual family. Extra-muted: the chevron is an affordance, not information,
// and it should sit behind the label it belongs to.
function MetaChevron(): ReactElement {
  return (
    <View style={styles.chevronContainer}>
      <ThemedChevronDown size={ICON_SIZE.sm} uniProps={extraMutedIconColorMapping} />
    </View>
  );
}

const metaChevron = <MetaChevron />;

// Stable reference so the keyboard-action handler doesn't re-register each render.
const PROJECT_PICK_ACTIONS: readonly KeyboardActionId[] = ["workspace.project.pick"];
// Height of a single picker-trigger badge. The Base-row spacer reserves exactly
// this so toggling Isolation to Local hides the row without shifting the form.
const BADGE_HEIGHT = 28;

function RefPickerBadgeContent({
  selectedItem,
  triggerLabel,
  iconColor,
  iconSize,
}: {
  selectedItem: PickerItem | null;
  triggerLabel: string;
  iconColor: string;
  iconSize: number;
}) {
  return (
    <>
      <View style={styles.badgeIconBox}>
        {selectedItem?.kind === "github-pr" ? (
          <GitPullRequest size={iconSize} color={iconColor} />
        ) : (
          <GitBranch size={iconSize} color={iconColor} />
        )}
      </View>
      <Text style={styles.badgeText} numberOfLines={1}>
        {triggerLabel}
      </Text>
    </>
  );
}

function RefPickerTrigger({
  pickerAnchorRef,
  onPress,
  disabled,
  badgePressableStyle,
  selectedItem,
  triggerLabel,
  accessibilityLabel,
  tooltipLabel,
  iconColor,
  iconSize,
}: {
  pickerAnchorRef: React.RefObject<View | null>;
  onPress: () => void;
  disabled: boolean;
  badgePressableStyle: React.ComponentProps<typeof Pressable>["style"];
  selectedItem: PickerItem | null;
  triggerLabel: string;
  accessibilityLabel: string;
  tooltipLabel: string;
  iconColor: string;
  iconSize: number;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild triggerRefProp="ref">
        <ComboboxTrigger
          chevron={metaChevron}
          ref={pickerAnchorRef}
          testID="new-workspace-ref-picker-trigger"
          onPress={onPress}
          disabled={disabled}
          style={badgePressableStyle}
          accessibilityRole="button"
          accessibilityLabel={accessibilityLabel}
        >
          <RefPickerBadgeContent
            selectedItem={selectedItem}
            triggerLabel={triggerLabel}
            iconColor={iconColor}
            iconSize={iconSize}
          />
        </ComboboxTrigger>
      </TooltipTrigger>
      <TooltipContent side="top" align="center" offset={8}>
        <Text style={styles.tooltipText}>{tooltipLabel}</Text>
      </TooltipContent>
    </Tooltip>
  );
}

function ProjectPickerTrigger({
  pickerAnchorRef,
  onPress,
  disabled,
  badgePressableStyle,
  label,
  tooltipLabel,
  projectViewKey,
  iconDataUri,
  iconColor,
  iconSize,
}: {
  pickerAnchorRef: React.RefObject<View | null>;
  onPress: () => void;
  disabled: boolean;
  badgePressableStyle: React.ComponentProps<typeof Pressable>["style"];
  label: string;
  tooltipLabel: string;
  projectViewKey: string | null;
  iconDataUri: string | null;
  iconColor: string;
  iconSize: number;
}) {
  const { t } = useTranslation();
  const placeholderLabel = projectIconPlaceholderLabelFromDisplayName(label);
  const placeholderInitial = projectMonogram(placeholderLabel) || "?";
  return (
    <Tooltip>
      <TooltipTrigger asChild triggerRefProp="ref">
        <ComboboxTrigger
          chevron={metaChevron}
          ref={pickerAnchorRef}
          testID="new-workspace-project-picker-trigger"
          onPress={onPress}
          disabled={disabled}
          style={badgePressableStyle}
          accessibilityRole="button"
          accessibilityLabel={t("newWorkspace.projectPicker.accessibilityLabel")}
        >
          <View style={styles.badgeIconBox}>
            {projectViewKey ? (
              <ProjectIconView
                iconDataUri={iconDataUri}
                initial={placeholderInitial}
                projectViewKey={projectViewKey}
                size={ICON_SIZE.md}
                textStyle={styles.projectIconFallbackText}
              />
            ) : (
              <Folder size={iconSize} color={iconColor} />
            )}
          </View>
          <Text style={styles.badgeText} numberOfLines={1}>
            {label}
          </Text>
        </ComboboxTrigger>
      </TooltipTrigger>
      <TooltipContent side="top" align="center" offset={8}>
        <Text style={styles.tooltipText}>{tooltipLabel}</Text>
      </TooltipContent>
    </Tooltip>
  );
}

function PickerOptionItem({
  testID,
  label,
  description,
  selected,
  active,
  disabled,
  onPress,
  isBranch,
  trailingLabel,
  accessibilityLabel,
  iconColor,
  iconSize,
}: {
  testID: string;
  label: string;
  description: string | undefined;
  selected: boolean;
  active: boolean;
  disabled: boolean;
  onPress: () => void;
  isBranch: boolean;
  trailingLabel?: string;
  accessibilityLabel?: string;
  iconColor: string;
  iconSize: number;
}) {
  const leadingSlot = useMemo(
    () => (
      <View style={styles.rowIconBox}>
        {isBranch ? (
          <GitBranch size={iconSize} color={iconColor} />
        ) : (
          <GitPullRequest size={iconSize} color={iconColor} />
        )}
      </View>
    ),
    [isBranch, iconSize, iconColor],
  );
  const trailingSlot = useMemo(
    () =>
      trailingLabel ? <Text style={styles.refDivergenceLabel}>{trailingLabel}</Text> : undefined,
    [trailingLabel],
  );
  return (
    <ComboboxItem
      testID={testID}
      label={label}
      description={description}
      selected={selected}
      active={active}
      disabled={disabled}
      onPress={onPress}
      leadingSlot={leadingSlot}
      trailingSlot={trailingSlot}
      accessibilityLabel={accessibilityLabel}
    />
  );
}

function IsolationIcon({
  isolation,
  iconSize,
  iconColor,
}: {
  isolation: WorkspaceIsolation;
  iconSize: number;
  iconColor: string;
}) {
  if (isolation === "sandboxed-worktree") return <ShieldCheck size={iconSize} color={iconColor} />;
  if (isolation === "super-workspace") return <Layers size={iconSize} color={iconColor} />;
  if (isolation === "readonly") return <Lock size={iconSize} color={iconColor} />;
  if (isolation === "worktree") return <FolderGit2 size={iconSize} color={iconColor} />;
  return <Folder size={iconSize} color={iconColor} />;
}

function IsolationOptionItem({
  optionId,
  label,
  selected,
  active,
  disabled,
  onPress,
  iconColor,
  iconSize,
}: {
  optionId: string;
  label: string;
  selected: boolean;
  active: boolean;
  disabled: boolean;
  onPress: () => void;
  iconColor: string;
  iconSize: number;
}) {
  const leadingSlot = useMemo(
    () => (
      <View style={styles.rowIconBox}>
        <IsolationIcon
          isolation={parseIsolationOptionId(optionId)}
          iconSize={iconSize}
          iconColor={iconColor}
        />
      </View>
    ),
    [optionId, iconSize, iconColor],
  );
  return (
    <ComboboxItem
      testID={`workspace-create-isolation-${optionId}`}
      label={label}
      selected={selected}
      active={active}
      disabled={disabled}
      onPress={onPress}
      leadingSlot={leadingSlot}
    />
  );
}

function ProjectOptionItem({
  testID,
  projectViewKey,
  iconDataUri,
  label,
  description,
  selected,
  active,
  disabled,
  onPress,
}: {
  testID: string;
  projectViewKey: string;
  iconDataUri: string | null;
  label: string;
  description: string | undefined;
  selected: boolean;
  active: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const placeholderLabel = projectIconPlaceholderLabelFromDisplayName(label);
  const placeholderInitial = projectMonogram(placeholderLabel) || "?";
  const leadingSlot = useMemo(
    () => (
      <View style={styles.rowIconBox}>
        <ProjectIconView
          iconDataUri={iconDataUri}
          initial={placeholderInitial}
          projectViewKey={projectViewKey}
          size={ICON_SIZE.md}
          textStyle={styles.projectIconFallbackText}
        />
      </View>
    ),
    [iconDataUri, placeholderInitial, projectViewKey],
  );

  return (
    <ComboboxItem
      testID={testID}
      label={label}
      description={description}
      selected={selected}
      active={active}
      disabled={disabled}
      onPress={onPress}
      leadingSlot={leadingSlot}
    />
  );
}

function NewWorkspacePickerOption({
  option,
  selected,
  active,
  onPress,
  itemById,
  isPending,
}: {
  option: ComboboxOptionType;
  selected: boolean;
  active: boolean;
  onPress: () => void;
  itemById: Map<string, PickerItem>;
  isPending: boolean;
}) {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  const item = itemById.get(option.id);
  if (!item) return <View key={option.id} />;

  const isBranch = item.kind === "branch";
  const testID = isBranch
    ? `new-workspace-ref-picker-branch-${item.name}`
    : `new-workspace-ref-picker-pr-${item.item.number}`;
  const description =
    !isBranch && item.item.baseRefName
      ? t("newWorkspace.refPicker.intoBase", { baseRef: item.item.baseRefName })
      : undefined;

  return (
    <PickerOptionItem
      testID={testID}
      label={pickerItemLabel(item)}
      description={description}
      selected={selected}
      active={active}
      disabled={isPending}
      onPress={onPress}
      isBranch={isBranch}
      trailingLabel={isBranch ? item.divergenceLabel : undefined}
      accessibilityLabel={isBranch ? item.accessibilityLabel : undefined}
      iconColor={theme.colors.foregroundMuted}
      iconSize={theme.iconSize.sm}
    />
  );
}

function NewWorkspaceProjectPickerOption({
  option,
  selected,
  active,
  onPress,
  projectByOptionId,
  projectIconDataByProjectViewKey,
  selectedServerId,
  isPending,
  supportsWorkspaceMultiplicity,
}: {
  option: ComboboxOptionType;
  selected: boolean;
  active: boolean;
  onPress: () => void;
  projectByOptionId: Map<string, HostProjectListItem>;
  projectIconDataByProjectViewKey: Map<string, string | null>;
  selectedServerId: string;
  isPending: boolean;
  supportsWorkspaceMultiplicity: boolean;
}) {
  const project = projectByOptionId.get(option.id);
  if (!project) return <View key={option.id} />;
  const sourceDirectory =
    getHostProjectSourceDirectory(project, selectedServerId) ?? project.iconWorkingDir;

  return (
    <ProjectOptionItem
      testID={`new-workspace-project-picker-option-${project.viewKey}`}
      projectViewKey={project.viewKey}
      iconDataUri={projectIconDataByProjectViewKey.get(project.viewKey) ?? null}
      label={project.projectName}
      description={sourceDirectory}
      selected={selected}
      active={active}
      disabled={
        isPending ||
        (!supportsWorkspaceMultiplicity &&
          !project.hosts.some((host) => host.worktreeSupport !== "unsupported"))
      }
      onPress={onPress}
    />
  );
}

function AddProjectPickerAction({ onPress }: { onPress: () => void }) {
  const { t } = useTranslation();
  const openProjectKeys = useShortcutKeys("new-agent");
  const shortcut = useMemo(
    () => (openProjectKeys ? <Shortcut chord={openProjectKeys} /> : null),
    [openProjectKeys],
  );

  return (
    <ComboboxItem
      testID="new-workspace-project-picker-add-project"
      label={t("sidebar.actions.addProject")}
      onPress={onPress}
      leadingSlot={addProjectIcon}
      trailingSlot={shortcut}
    />
  );
}

function newWorkspaceHostOptionTestID(serverId: string): string {
  return `new-workspace-host-picker-option-${serverId}`;
}

function IsolationPickerTrigger({
  pickerAnchorRef,
  onPress,
  disabled,
  badgePressableStyle,
  isolation,
  label,
  tooltipLabel,
  iconColor,
  iconSize,
}: {
  pickerAnchorRef: React.RefObject<View | null>;
  onPress: () => void;
  disabled: boolean;
  badgePressableStyle: React.ComponentProps<typeof Pressable>["style"];
  isolation: WorkspaceIsolation;
  label: string;
  tooltipLabel: string;
  iconColor: string;
  iconSize: number;
}) {
  const { t } = useTranslation();
  return (
    <Tooltip>
      <TooltipTrigger asChild triggerRefProp="ref">
        <ComboboxTrigger
          chevron={metaChevron}
          ref={pickerAnchorRef}
          testID="workspace-create-isolation-trigger"
          onPress={onPress}
          disabled={disabled}
          style={badgePressableStyle}
          accessibilityRole="button"
          accessibilityLabel={t("newWorkspace.isolation.accessibilityLabel")}
        >
          <View style={styles.badgeIconBox}>
            <IsolationIcon isolation={isolation} iconSize={iconSize} iconColor={iconColor} />
          </View>
          <Text style={styles.badgeText} numberOfLines={1}>
            {label}
          </Text>
        </ComboboxTrigger>
      </TooltipTrigger>
      <TooltipContent side="top" align="center" offset={8}>
        <Text style={styles.tooltipText}>{tooltipLabel}</Text>
      </TooltipContent>
    </Tooltip>
  );
}

// Wraps a single argument control in the mobile vertical stack. On desktop the
// controls are laid out in one horizontal row, so no per-control wrapper is used.
// Decorative padding must not block the dock background from iOS hit testing.
function FormRow({ children }: { children: React.ReactNode }) {
  return (
    <View style={styles.row} pointerEvents="box-none">
      {children}
    </View>
  );
}

interface WorkspaceIsolationState {
  needsSelection: boolean;
  setIsolation: (value: WorkspaceIsolation) => void;
  effectiveIsolation: WorkspaceIsolation;
  canCreateWorktree: boolean;
  canSandboxWorktree: boolean;
  canCreateSuperWorkspace: boolean;
  canReadOnly: boolean;
  showRefPicker: boolean;
}

// Preserve the user's worktree choice while the project's worktree support is still unknown.
// Once the selected directory has been read, unsupported projects fall back to local.
function useWorkspaceIsolation(input: {
  embeddedAgent: boolean;
  supportsMultiplicity: boolean;
  supportsSandbox: boolean;
  supportsReadOnly: boolean;
  supportsSuperWorkspace: boolean;
  hasSuperWorkspaceProject: boolean;
  /** The screen was opened to add a super workspace, whatever choice is remembered. */
  opensSuperWorkspace: boolean;
  worktreeSupport: WorktreeSupport;
  /** The worktree levels copy a directory outside Git, whatever `worktreeSupport` says. */
  copiesDirectory: boolean;
}): WorkspaceIsolationState {
  const { supportsMultiplicity, supportsSandbox, supportsReadOnly, worktreeSupport } = input;
  // The last isolation choice is remembered alongside the other New Workspace
  // form preferences (provider, model, mode). A manual in-screen pick overrides
  // the remembered default until the screen remounts.
  const { preferences, updatePreferences } = useFormPreferences();
  const [manualIsolation, setManualIsolation] = useState<WorkspaceIsolation | null>(null);
  const [embeddedPlacement, setEmbeddedPlacement] = useState<WorkspaceIsolation | null>(null);
  const initialIsolation = input.opensSuperWorkspace ? "super-workspace" : preferences.isolation;
  const requested = manualIsolation ?? initialIsolation ?? "local";
  // An explicit placement for an embedded agent must not weaken the remembered
  // confinement policy when switching back to an external provider.
  const separatePlacement =
    input.embeddedAgent && (requested === "sandboxed-worktree" || requested === "readonly");
  const needsSelection = separatePlacement && !embeddedPlacement;
  const isolation = separatePlacement ? (embeddedPlacement ?? requested) : requested;
  const canCreateWorktree =
    supportsMultiplicity && (input.copiesDirectory || worktreeSupport !== "unsupported");
  const canSandboxWorktree = canCreateWorktree && supportsSandbox && !input.embeddedAgent;
  // Its members are picked separately, so the selected project's support does not matter.
  const canCreateSuperWorkspace =
    supportsMultiplicity && input.supportsSuperWorkspace && input.hasSuperWorkspaceProject;
  // Read-only keeps the local directory, so it needs no worktree support.
  const canReadOnly = supportsMultiplicity && supportsReadOnly && !input.embeddedAgent;
  const effectiveIsolation = resolveEffectiveIsolation(isolation, {
    canCreateWorktree,
    canSandboxWorktree,
    canCreateSuperWorkspace,
    canReadOnly,
  });

  const setIsolation = useCallback(
    (value: WorkspaceIsolation) => {
      if (input.embeddedAgent && (value === "sandboxed-worktree" || value === "readonly")) return;
      if (separatePlacement) {
        setEmbeddedPlacement(value);
        return;
      }
      setEmbeddedPlacement(null);
      setManualIsolation(value);
      void updatePreferences({ isolation: value });
    },
    [input.embeddedAgent, separatePlacement, updatePreferences],
  );

  return {
    needsSelection,
    setIsolation,
    effectiveIsolation,
    canCreateWorktree,
    canSandboxWorktree,
    canCreateSuperWorkspace,
    canReadOnly,
    showRefPicker:
      !needsSelection &&
      !input.copiesDirectory &&
      (!supportsMultiplicity || createsWorktree(effectiveIsolation)),
  };
}

function isolationLabel(
  t: TFunction,
  isolation: WorkspaceIsolation,
  copiesDirectory: boolean,
): string {
  if (copiesDirectory && createsWorktree(isolation)) {
    return isolation === "worktree"
      ? t("newWorkspace.isolation.isolatedDirectory")
      : t("newWorkspace.isolation.sandboxedDirectory");
  }
  if (isolation === "sandboxed-worktree") return t("newWorkspace.isolation.sandboxedWorktree");
  if (isolation === "super-workspace") return t("newWorkspace.isolation.superWorkspace");
  if (isolation === "readonly") return t("newWorkspace.isolation.readOnly");
  if (isolation === "worktree") return t("newWorkspace.isolation.worktree");
  return t("newWorkspace.isolation.local");
}

function normalizeBranchDetails(
  data: { branchDetails?: BranchPickerDetail[]; branches?: string[] } | undefined,
): BranchPickerDetail[] {
  const details = data?.branchDetails;
  if (details && details.length > 0) return details;
  const names = data?.branches ?? [];
  return names.map((name) => ({ name, committerDate: 0 }));
}

/**
 * "background" means the user left the New workspace screen mid-creation, so nothing navigated
 * and the screen — if still mounted under another route — has to drop its pending state itself.
 */
type SubmitOutcome = "navigated" | "background";

interface SubmitDraftInput {
  clearConsumedDraft: () => void;
  agentCreation?: {
    clientMessageId: string;
    result: Promise<AgentSnapshotPayload>;
  };
  serverId: string;
  draftKey: string;
  clearDraft: (lifecycle: "sent" | "abandoned") => void;
  draftId?: string;
  draftContextScopeKey: string | null;
  initialSetup?: WorkspaceDraftTabSetup;
  workspaceId: string;
  workspaceDirectory: string;
  text: string;
  attachments: ComposerAttachment[];
  provider: AgentProvider;
  composerState: NewWorkspaceComposerState;
  supportsForgeSearch: boolean;
  resolveClient: () => DaemonClient;
  isStillOnCreateScreen: () => boolean;
}

type NewWorkspaceComposerState = NonNullable<
  ReturnType<typeof useAgentInputDraft>["composerState"]
>;

interface WorkspaceDraftSubmissionConfig {
  cwd: string;
  provider: AgentProvider;
  modeId: string | null;
  model: string | null;
  thinkingOptionId: string | null;
  featureValues: Record<string, unknown> | undefined;
  target: WorkspaceTabTarget;
}

interface WorkspaceCreationResult {
  workspace: ReturnType<typeof normalizeWorkspaceDescriptor>;
  agent?: AgentSnapshotPayload;
}

function superWorkspaceProjectIds(
  projects: readonly HostProjectListItem[],
  serverId: string,
): string[] {
  return projects.flatMap((project) => getHostProjectId(project, serverId) ?? []);
}

/**
 * The Agent's directory is chosen before the workspace exists, and the host maps it into the new
 * checkout. A super workspace has no single source, so its first project's directory stands in and
 * the host starts the Agent at the workspace root.
 */
function agentForCreation(input: {
  agent?: CreateWorkspaceRequestOptions["agent"];
  isolation: WorkspaceIsolation;
  superWorkspaceProjects: readonly HostProjectListItem[];
  serverId: string;
}): CreateWorkspaceRequestOptions["agent"] {
  const { agent, superWorkspaceProjects } = input;
  const firstProject = superWorkspaceProjects[0];
  if (input.isolation !== "super-workspace" || !agent?.config || !firstProject) return agent;
  const cwd = getHostProjectSourceDirectory(firstProject, input.serverId) ?? agent.config.cwd;
  return { ...agent, config: { ...agent.config, cwd } };
}

async function createMultiplicityWorkspace(input: {
  draftId: string;
  client: NonNullable<ReturnType<typeof useHostRuntimeClient>>;
  isolation: WorkspaceIsolation;
  project: HostProjectListItem;
  sourceDirectory: string;
  superWorkspaceProjects: readonly HostProjectListItem[];
  checkoutRequest: PickerCheckoutRequest | undefined;
  withInitialAgent: boolean;
  agent?: CreateWorkspaceRequestOptions["agent"];
  onEvent?: (snapshot: CreationSnapshot) => void;
  prompt: string;
  attachments: AgentAttachment[];
  mergeWorkspaces: (
    serverId: string,
    workspaces: ReturnType<typeof normalizeWorkspaceDescriptor>[],
  ) => void;
  serverId: string;
  createFailedMessage: string;
}): Promise<WorkspaceCreationResult> {
  const projectId = getHostProjectId(input.project, input.serverId);
  if (!projectId) throw new Error("Project is not available on the selected host");
  const firstAgentContext = buildFirstAgentContext({
    prompt: input.prompt,
    attachments: input.attachments,
  });
  const request: CreateWorkspaceRequestOptions = {
    agent: agentForCreation(input),
    source: buildWorkspaceCreateSource({
      isolation: input.isolation,
      projectId,
      sourceDirectory: input.sourceDirectory,
      checkoutRequest: input.checkoutRequest,
      superWorkspaceProjectIds: superWorkspaceProjectIds(
        input.superWorkspaceProjects,
        input.serverId,
      ),
    }),
    ...(firstAgentContext ? { firstAgentContext } : {}),
  };
  const attempt = useWorkspaceDraftSubmissionStore.getState().prepareWorkspaceCreation({
    draftId: input.draftId,
    serverId: input.serverId,
    intent: request,
  });
  const payload = await input.client.createWorkspace({
    ...request,
    idempotencyKey: attempt.idempotencyKey,
    source: withWorktreeSlug(request.source, attempt.worktreeSlug),
    onEvent: input.onEvent,
  });
  if (payload.error || !payload.workspace) {
    throw new Error(payload.error ?? input.createFailedMessage);
  }
  const normalizedWorkspace = normalizeWorkspaceDescriptor(payload.workspace);
  const startsAgentTurn = Boolean(
    input.agent?.initialPrompt?.trim() ||
    input.agent?.images?.length ||
    input.agent?.attachments?.length,
  );
  const workspaceForInitialMerge =
    input.withInitialAgent && startsAgentTurn
      ? { ...normalizedWorkspace, status: "running" as const, statusEnteredAt: new Date() }
      : normalizedWorkspace;
  input.mergeWorkspaces(input.serverId, [workspaceForInitialMerge]);
  return { workspace: normalizedWorkspace, agent: payload.agent };
}

interface CreateChatAgentInput {
  payload: MessagePayload;
  composerState: ReturnType<typeof useAgentInputDraft>["composerState"];
  forkDraftSetup?: PendingWorkspaceDraftSetup | null;
  ensureWorkspace: (input: {
    cwd: string;
    prompt: string;
    attachments: AgentAttachment[];
    withInitialAgent: boolean;
    agent?: CreateWorkspaceRequestOptions["agent"];
    onEvent?: (snapshot: CreationSnapshot) => void;
  }) => Promise<WorkspaceCreationResult>;
  serverId: string;
  draftKey: string;
  clearDraft: (lifecycle: "sent" | "abandoned") => void;
  draftId?: string;
  draftContextScopeKey: string | null;
  supportsForgeSearch: boolean;
  resolveClient: () => DaemonClient;
  isStillOnCreateScreen: () => boolean;
  labels: {
    composerStateRequired: string;
    selectModel: string;
  };
}

function buildWorkspaceDraftSetupFromComposer(input: {
  cwd: string;
  provider: AgentProvider;
  composerState: NewWorkspaceComposerState;
}): WorkspaceDraftTabSetup {
  return {
    provider: input.provider,
    cwd: input.cwd,
    modeId: input.composerState.selectedMode || null,
    model: input.composerState.effectiveModelId || null,
    thinkingOptionId: input.composerState.effectiveThinkingOptionId || null,
    featureValues: input.composerState.featureValues ?? {},
  };
}

function buildWorkspaceDraftSetupForCreatedWorkspace(input: {
  forkDraftSetup: PendingWorkspaceDraftSetup | null | undefined;
  workspace: WorkspaceDescriptor;
  provider: AgentProvider;
  composerState: NewWorkspaceComposerState;
}): WorkspaceDraftTabSetup | undefined {
  if (!input.forkDraftSetup) {
    return undefined;
  }
  const { workspaceDirectory } = input.workspace;
  return buildWorkspaceDraftSetupFromComposer({
    // A super workspace's root is not a copy of the forked directory, so its Agent starts there.
    cwd: input.workspace.superWorkspace
      ? workspaceDirectory
      : remapDraftCwdToWorkspace({
          cwd: input.forkDraftSetup.setup.cwd,
          sourceDirectory: input.forkDraftSetup.sourceDirectory,
          workspaceDirectory,
        }),
    provider: input.provider,
    composerState: input.composerState,
  });
}

const pendingWorkspaceSubmissions = new Map<string, Promise<SubmitOutcome>>();
function runCreateChatAgent(input: CreateChatAgentInput): Promise<SubmitOutcome> {
  const key = JSON.stringify([input.serverId, input.draftId]);
  const pending = pendingWorkspaceSubmissions.get(key);
  if (pending) return pending;
  const submission = Promise.resolve().then(() => createWorkspaceChatAgent(input));
  pendingWorkspaceSubmissions.set(key, submission);
  void submission.finally(() => pendingWorkspaceSubmissions.delete(key)).catch(() => undefined);
  return submission;
}

async function createWorkspaceChatAgent(input: CreateChatAgentInput): Promise<SubmitOutcome> {
  const { payload, composerState, ensureWorkspace, serverId, clearDraft } = input;
  const clearConsumedDraft = captureWorkspaceDraftCleanup(input);
  const { text, attachments, cwd } = payload;
  if (!composerState) {
    throw new Error(input.labels.composerStateRequired);
  }
  const provider = composerState.selectedProvider;
  if (!provider) {
    throw new Error(input.labels.selectModel);
  }
  const wirePayload = splitComposerAttachmentsForSubmit(attachments, {
    format: resolveComposerAttachmentSubmitFormat({
      supportsForgeAttachments: input.supportsForgeSearch,
    }),
  });
  const workspaceNamingAttachments = getWorkspaceNamingAttachments(wirePayload.attachments);
  const images = await encodeImages(wirePayload.images, {
    text,
    attachments: wirePayload.attachments,
    clientMessageId: `${input.draftId}:initial-message`,
  });
  let navigated = false;
  let outcome: SubmitOutcome = "background";
  const initialAgent = {
    config: {
      provider,
      cwd,
      modeId: composerState.selectedMode || undefined,
      model: composerState.effectiveModelId || undefined,
      thinkingOptionId: composerState.effectiveThinkingOptionId || undefined,
      featureValues: composerState.featureValues,
    },
    ...(composerState.modelPreset ? { modelPreset: composerState.modelPreset } : {}),
    initialPrompt: text,
    clientMessageId: `${input.draftId}:initial-message`,
    images: images?.length ? images : undefined,
    attachments: wirePayload.attachments?.length ? wirePayload.attachments : undefined,
  } satisfies NonNullable<CreateWorkspaceRequestOptions["agent"]>;
  const execute = async (): Promise<AgentSnapshotPayload> => {
    const createWorkspace = (agent?: CreateWorkspaceRequestOptions["agent"]) =>
      ensureWorkspace({
        cwd,
        prompt: text,
        attachments: workspaceNamingAttachments,
        withInitialAgent: Boolean(agent),
        agent,
        onEvent: (snapshot) => {
          if (!snapshot.workspace || navigated) return;
          navigated = true;
          if (!input.isStillOnCreateScreen()) return;
          const workspace = normalizeWorkspaceDescriptor(snapshot.workspace);
          getHostRuntimeStore().acceptWorkspaceSnapshots(serverId, [
            { ...workspace, status: "running" },
          ]);
          const initialSetup = buildWorkspaceDraftSetupForCreatedWorkspace({
            forkDraftSetup: input.forkDraftSetup,
            workspace,
            provider,
            composerState,
          });
          outcome = submitWorkspaceDraft({
            clearConsumedDraft,
            draftKey: input.draftKey,
            draftContextScopeKey: input.draftContextScopeKey,
            resolveClient: input.resolveClient,
            isStillOnCreateScreen: input.isStillOnCreateScreen,
            serverId,
            clearDraft,
            draftId: input.draftId,
            initialSetup,
            workspaceId: workspace.id,
            workspaceDirectory: workspace.workspaceDirectory,
            text,
            attachments,
            provider,
            composerState,
            supportsForgeSearch: input.supportsForgeSearch,
            agentCreation,
          });
        },
      });
    if (serverId.startsWith("shared:")) {
      return createSharedProjectAgent({
        createWorkspace: async () => (await createWorkspace()).workspace,
        createAgent: (request) => input.resolveClient().createAgent(request),
        agent: initialAgent,
      });
    }
    const { agent } = await createWorkspace(initialAgent);
    if (!agent) throw new Error("Workspace creation returned no agent");
    return agent;
  };
  const agentCreation = {
    clientMessageId: initialAgent.clientMessageId!,
    result: Promise.resolve().then(() => execute()),
  };
  await agentCreation.result;
  if (outcome === "background") clearConsumedDraft();
  return outcome;
}

function buildComposerConfig(input: {
  serverId: string;
  workspaceDirectory: string | null;
  sourceDirectory: string | null;
  initialSetup?: WorkspaceDraftTabSetup | null;
}): Parameters<typeof useAgentInputDraft>[0]["composer"] {
  const { serverId, workspaceDirectory, sourceDirectory, initialSetup } = input;
  const workingDir = workspaceDirectory || sourceDirectory || undefined;
  return {
    initialServerId: serverId || null,
    initialValues: initialSetup
      ? {
          provider: initialSetup.provider,
          modeId: initialSetup.modeId,
          model: initialSetup.model,
          thinkingOptionId: initialSetup.thinkingOptionId,
        }
      : undefined,
    initialFeatureValues: initialSetup?.featureValues,
    isVisible: true,
    lockedWorkingDir: workingDir,
  };
}

function usePendingWorkspaceDraftSetup(
  draftId: string | undefined,
): PendingWorkspaceDraftSetup | null {
  const normalizedDraftId = draftId?.trim() ?? "";
  return useWorkspaceDraftSubmissionStore((state) => {
    if (!normalizedDraftId) {
      return null;
    }
    return state.setupByDraftId[normalizedDraftId] ?? null;
  });
}

function resolveWorkspaceDraftSubmissionConfig(input: {
  draftId: string;
  workspaceDirectory: string;
  provider: AgentProvider;
  composerState: NewWorkspaceComposerState;
  initialSetup?: WorkspaceDraftTabSetup;
}): WorkspaceDraftSubmissionConfig {
  const { draftId, workspaceDirectory, provider, composerState, initialSetup } = input;
  if (initialSetup) {
    return {
      cwd: initialSetup.cwd,
      provider: initialSetup.provider,
      modeId: initialSetup.modeId,
      model: initialSetup.model,
      thinkingOptionId: initialSetup.thinkingOptionId,
      featureValues: initialSetup.featureValues,
      target: { kind: "draft", draftId, setup: initialSetup },
    };
  }
  return {
    cwd: workspaceDirectory,
    provider,
    modeId: composerState.selectedMode || null,
    model: composerState.effectiveModelId || null,
    thinkingOptionId: composerState.effectiveThinkingOptionId || null,
    featureValues: composerState.featureValues,
    target: { kind: "draft", draftId },
  };
}

function submitWorkspaceDraft(input: SubmitDraftInput): SubmitOutcome {
  const {
    serverId,
    clearDraft,
    draftId: draftIdInput,
    workspaceId,
    workspaceDirectory,
    text,
    attachments,
    provider,
    composerState,
    initialSetup,
  } = input;
  const draftId = draftIdInput?.trim() || generateDraftId();
  const clientMessageId = `${draftId}:initial-message`;
  const timestamp = Date.now();
  const wirePayload = splitComposerAttachmentsForSubmit(attachments, {
    format: resolveComposerAttachmentSubmitFormat({
      supportsForgeAttachments: input.supportsForgeSearch,
    }),
  });
  const submission = resolveWorkspaceDraftSubmissionConfig({
    draftId,
    workspaceDirectory,
    provider,
    composerState,
    initialSetup,
  });
  const started = useCreateFlowStore.getState().trySetPending({
    serverId,
    draftId,
    workspaceId,
    agentId: null,
    clientMessageId,
    text: text.trim(),
    timestamp,
    ...(wirePayload.images.length > 0 ? { images: wirePayload.images } : {}),
    ...(wirePayload.attachments.length > 0 ? { attachments: wirePayload.attachments } : {}),
  });
  if (!started) return "navigated";
  useWorkspaceDraftSubmissionStore.getState().setPending({
    serverId,
    workspaceId,
    draftId,
    text: text.trim(),
    attachments,
    cwd: submission.cwd,
    provider: submission.provider,
    clientMessageId,
    timestamp,
    ...(submission.modeId ? { modeId: submission.modeId } : {}),
    ...(submission.model ? { model: submission.model } : {}),
    ...(submission.thinkingOptionId ? { thinkingOptionId: submission.thinkingOptionId } : {}),
    ...(submission.featureValues ? { featureValues: submission.featureValues } : {}),
    agentCreation: input.agentCreation,
  });
  clearDraft("sent");
  navigateToWorkspace({
    serverId,
    workspaceId,
    target: submission.target,
  });
  return "navigated";
}

function useNewWorkspaceHostSelector(input: {
  initialServerId: string;
  allServerIds: string[];
  projects: HostProjectListItem[];
  lastActiveProject: HostProjectListItem | null;
  hostConnectionStatusByServerId: ReadonlyMap<string, HostRuntimeConnectionStatus>;
  workspaceMultiplicityByServerId: ReadonlyMap<string, boolean>;
}) {
  const routeServerId = input.initialServerId.trim();
  const defaultServerId = useMemo(
    () =>
      resolveNewWorkspaceInitialServerId({
        allServerIds: input.allServerIds,
        routeServerId: input.initialServerId,
        lastActiveProject: input.lastActiveProject,
        projects: input.projects,
        hostConnectionStatusByServerId: input.hostConnectionStatusByServerId,
        workspaceMultiplicityByServerId: input.workspaceMultiplicityByServerId,
      }),
    [
      input.allServerIds,
      input.hostConnectionStatusByServerId,
      input.initialServerId,
      input.lastActiveProject,
      input.projects,
      input.workspaceMultiplicityByServerId,
    ],
  );
  const [automaticSelection, setAutomaticSelection] = useState(() => ({
    routeServerId,
    serverId: defaultServerId,
  }));
  const [manualSelection, setManualSelection] = useState<{
    routeServerId: string;
    serverId: string;
  } | null>(null);
  const [hostPickerOpen, setHostPickerOpen] = useState(false);

  useEffect(() => {
    setAutomaticSelection((current) => {
      const nextServerId =
        current.routeServerId === routeServerId
          ? resolveNewWorkspaceAutomaticServerId({
              allServerIds: input.allServerIds,
              routeServerId: input.initialServerId,
              lastActiveProject: input.lastActiveProject,
              projects: input.projects,
              hostConnectionStatusByServerId: input.hostConnectionStatusByServerId,
              workspaceMultiplicityByServerId: input.workspaceMultiplicityByServerId,
              currentServerId: current.serverId,
              nextServerId: defaultServerId,
            })
          : defaultServerId;

      if (current.routeServerId === routeServerId && current.serverId === nextServerId) {
        return current;
      }

      return { routeServerId, serverId: nextServerId };
    });
  }, [
    defaultServerId,
    input.allServerIds,
    input.hostConnectionStatusByServerId,
    input.initialServerId,
    input.lastActiveProject,
    input.projects,
    input.workspaceMultiplicityByServerId,
    routeServerId,
  ]);

  const automaticServerId =
    automaticSelection.routeServerId === routeServerId &&
    input.allServerIds.includes(automaticSelection.serverId)
      ? automaticSelection.serverId
      : defaultServerId;
  const selectedServerId =
    manualSelection?.routeServerId === routeServerId &&
    input.allServerIds.includes(manualSelection.serverId)
      ? manualSelection.serverId
      : automaticServerId;

  const handleSelectHost = useCallback(
    (id: string) => {
      setManualSelection({ routeServerId, serverId: id });
      setHostPickerOpen(false);
    },
    [routeServerId],
  );

  const openHostPicker = useCallback(() => {
    setHostPickerOpen(true);
  }, []);

  return {
    selectedServerId,
    hostPickerOpen,
    handleSelectHost,
    handleHostPickerOpenChange: setHostPickerOpen,
    openHostPicker,
  };
}

interface NewWorkspaceInitialContextState {
  allHosts: HostProfile[];
  selectedServerId: string;
  hostPickerOpen: boolean;
  handleSelectHost: (id: string) => void;
  handleHostPickerOpenChange: (open: boolean) => void;
  openHostPicker: () => void;
  projects: HostProjectListItem[];
  routeProject: HostProjectListItem | null;
  routeProjectContextViewKey: string | null;
  lastActiveProject: HostProjectListItem | null;
}

function useNewWorkspaceInitialContext({
  serverId,
  sourceDirectory: sourceDirectoryProp,
  projectId,
  displayName: displayNameProp,
}: NewWorkspaceScreenProps): NewWorkspaceInitialContextState {
  const hostProfiles = useHosts();
  // A workspace grant permits using that workspace, not creating another one.
  const allHosts = useMemo(
    () => hostProfiles.filter((host) => getSharedHostScope(host) !== "workspace"),
    [hostProfiles],
  );
  const allServerIds = useMemo(() => allHosts.map((h) => h.serverId), [allHosts]);
  const projects = useHostProjects(allServerIds);
  const routeDisplayName = displayNameProp?.trim() ?? "";
  const routePlacement = useMemo(
    () =>
      hostProjectFromRoute({
        serverId,
        projectId,
        displayName: routeDisplayName,
        sourceDirectory: sourceDirectoryProp,
      }),
    [projectId, routeDisplayName, serverId, sourceDirectoryProp],
  );
  const hydratedRouteProject = useMemo(
    () =>
      routePlacement
        ? resolveHostProjectCandidate({ candidate: routePlacement, projects, serverId })
        : null,
    [projects, routePlacement, serverId],
  );
  // The group of super workspaces leaves the project list with its last workspace, which can be
  // archived while this screen is open. The route still asks for a super workspace then.
  const [superRouteViewKey, setSuperRouteViewKey] = useState<string | null>(null);
  const routeViewKey = routePlacement?.viewKey ?? null;
  const routeNamesSuperProject =
    hydratedRouteProject !== null && isSuperWorkspaceProject(hydratedRouteProject);
  useEffect(() => {
    if (routeNamesSuperProject) setSuperRouteViewKey(routeViewKey);
  }, [routeNamesSuperProject, routeViewKey]);
  const routeProject = useMemo(() => {
    if (hydratedRouteProject || !routePlacement) return hydratedRouteProject;
    return superRouteViewKey === routePlacement.viewKey
      ? { ...routePlacement, projectKey: SUPER_WORKSPACE_PROJECT_KEY }
      : routePlacement;
  }, [hydratedRouteProject, routePlacement, superRouteViewKey]);
  const lastWorkspaceSelection = useLastWorkspaceSelection();
  const lastWorkspaceServerId = useMemo(
    () =>
      lastWorkspaceSelection && allServerIds.includes(lastWorkspaceSelection.serverId)
        ? lastWorkspaceSelection.serverId
        : null,
    [allServerIds, lastWorkspaceSelection],
  );
  const lastWorkspaceId = lastWorkspaceServerId ? lastWorkspaceSelection!.workspaceId : null;
  const lastWorkspace = useWorkspace(lastWorkspaceServerId, lastWorkspaceId);
  const lastActiveProject = useMemo(
    () =>
      lastWorkspaceServerId
        ? hostProjectFromWorkspace({ serverId: lastWorkspaceServerId, workspace: lastWorkspace })
        : null,
    [lastWorkspace, lastWorkspaceServerId],
  );
  const hostConnectionStatusByServerId = useHostRuntimeConnectionStatuses(allServerIds);
  const workspaceMultiplicityByServerId = useHostFeatureMap(allServerIds, "workspaceMultiplicity");
  const {
    selectedServerId,
    hostPickerOpen,
    handleSelectHost,
    handleHostPickerOpenChange,
    openHostPicker,
  } = useNewWorkspaceHostSelector({
    initialServerId: allHosts.some((host) => host.serverId === serverId)
      ? serverId
      : resolveHostGroupServerId(hostProfiles, serverId),
    allServerIds,
    projects,
    lastActiveProject,
    hostConnectionStatusByServerId,
    workspaceMultiplicityByServerId,
  });

  return {
    allHosts,
    selectedServerId,
    hostPickerOpen,
    handleSelectHost,
    handleHostPickerOpenChange,
    openHostPicker,
    projects,
    routeProject,
    routeProjectContextViewKey: routePlacement?.viewKey ?? null,
    lastActiveProject,
  };
}

type RefPickerRenderOption = NonNullable<ComboboxProps["renderOption"]>;

interface FormPickerControl {
  anchorRef: RefObject<View | null>;
  open: () => void;
  openState: boolean;
  onOpenChange: (open: boolean) => void;
}

interface NewWorkspaceFormStackInput {
  isCompact: boolean;
  isPending: boolean;
  project: FormPickerControl & {
    options: ComboboxOptionType[];
    /** Every project of a super workspace is picked here, so the picker stays open. */
    multiple: boolean;
    triggerLabel: string;
    selectedProject: HostProjectListItem | null;
    iconDataByProjectViewKey: Map<string, string | null>;
    selectedOptionId: string;
    onSelect: (id: string) => void;
    onAddProject: () => void;
    renderOption: RefPickerRenderOption;
  };
  host: FormPickerControl & {
    allHosts: HostProfile[];
    selectedServerId: string;
    onSelect: (id: string) => void;
  };
  isolation: FormPickerControl & {
    effectiveIsolation: WorkspaceIsolation;
    copiesDirectory: boolean;
    needsSelection: boolean;
    options: ComboboxOptionType[];
    onSelect: (id: string) => void;
    renderOption: RefPickerRenderOption;
    showPicker: boolean;
  };
  base: FormPickerControl & {
    selectedSourceDirectory: string | null;
    selectedItem: PickerItem | null;
    triggerLabel: string;
    options: ComboboxOptionType[];
    selectedOptionId: string;
    onSelect: (id: string) => void;
    setSearchQuery: (query: string) => void;
    emptyText: string;
    renderOption: RefPickerRenderOption;
    showRefPicker: boolean;
  };
  launch: {
    serverId: string;
    target: LaunchTarget;
    onChange: (target: LaunchTarget) => void;
    profiles: readonly TerminalProfile[];
    disabled: boolean;
  };
}

function useNewWorkspaceFormStack(input: NewWorkspaceFormStackInput): ReactElement {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  const { isCompact, isPending, project, host, isolation, base, launch } = input;

  const selectedHostLabel =
    host.allHosts.find((h) => h.serverId === host.selectedServerId)?.label ?? t("hostPicker.host");
  const showHostControl = groupHosts(host.allHosts).length > 1;
  const isolationTriggerLabel = isolation.needsSelection
    ? t("newWorkspace.tooltips.isolation")
    : isolationLabel(t, isolation.effectiveIsolation, isolation.copiesDirectory);
  const addProjectAction = useMemo(
    () => <AddProjectPickerAction onPress={project.onAddProject} />,
    [project.onAddProject],
  );

  const badgePressableStyle = useCallback(
    ({ pressed, hovered }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.badge,
      Boolean(hovered) && !isPending && styles.badgeHovered,
      pressed && !isPending && styles.badgePressed,
      isPending && styles.badgeDisabled,
    ],
    [isPending],
  );

  const desktopControlStyle = isCompact ? undefined : styles.desktopControl;

  const projectControl = (
    <View style={desktopControlStyle}>
      <ProjectPickerTrigger
        pickerAnchorRef={project.anchorRef}
        onPress={project.open}
        disabled={isPending}
        badgePressableStyle={badgePressableStyle}
        label={project.triggerLabel}
        tooltipLabel={
          project.multiple
            ? t("newWorkspace.projectPicker.multipleTitle")
            : t("newWorkspace.tooltips.project")
        }
        projectViewKey={project.selectedProject?.viewKey ?? null}
        iconDataUri={
          project.selectedProject
            ? (project.iconDataByProjectViewKey.get(project.selectedProject.viewKey) ?? null)
            : null
        }
        iconColor={theme.colors.foregroundMuted}
        iconSize={theme.iconSize.sm}
      />
      <Combobox
        options={project.options}
        value={project.selectedOptionId}
        onSelect={project.onSelect}
        searchable
        searchPlaceholder={t("newWorkspace.projectPicker.searchPlaceholder")}
        keepOpenOnSelect={project.multiple}
        title={
          project.multiple
            ? t("newWorkspace.projectPicker.multipleTitle")
            : t("newWorkspace.projectPicker.title")
        }
        open={project.openState}
        onOpenChange={project.onOpenChange}
        desktopPlacement="bottom-start"
        desktopMinWidth={360}
        anchorRef={project.anchorRef}
        emptyText={t("newWorkspace.projectPicker.empty")}
        renderOption={project.renderOption}
        footer={addProjectAction}
      />
    </View>
  );

  const hostControl = showHostControl ? (
    <View style={desktopControlStyle}>
      <HostPicker
        hosts={host.allHosts}
        value={host.selectedServerId}
        onSelect={host.onSelect}
        open={host.openState}
        onOpenChange={host.onOpenChange}
        anchorRef={host.anchorRef}
        searchable={false}
        desktopPlacement="bottom-start"
        desktopMinWidth={200}
        hostOptionTestID={newWorkspaceHostOptionTestID}
      >
        <Tooltip>
          <TooltipTrigger asChild triggerRefProp="ref">
            <Pressable
              ref={host.anchorRef}
              accessibilityRole="button"
              accessibilityLabel={t("hostPicker.host")}
              onPress={host.open}
              disabled={isPending || host.allHosts.length === 0}
              style={badgePressableStyle}
              testID="host-picker-trigger"
            >
              <View style={styles.badgeIconBox}>
                <HostStatusDot serverId={host.selectedServerId} />
              </View>
              <Text style={styles.badgeText} numberOfLines={1}>
                {selectedHostLabel}
              </Text>
              {metaChevron}
            </Pressable>
          </TooltipTrigger>
          <TooltipContent side="top" align="center" offset={8}>
            <Text style={styles.tooltipText}>{t("newWorkspace.tooltips.host")}</Text>
          </TooltipContent>
        </Tooltip>
      </HostPicker>
    </View>
  ) : null;

  const isolationControl = isolation.showPicker ? (
    <View style={desktopControlStyle}>
      <IsolationPickerTrigger
        pickerAnchorRef={isolation.anchorRef}
        onPress={isolation.open}
        disabled={isPending}
        badgePressableStyle={badgePressableStyle}
        isolation={isolation.effectiveIsolation}
        label={isolationTriggerLabel}
        tooltipLabel={t("newWorkspace.tooltips.isolation")}
        iconColor={theme.colors.foregroundMuted}
        iconSize={theme.iconSize.sm}
      />
      <Combobox
        options={isolation.options}
        value={isolation.needsSelection ? "" : isolation.effectiveIsolation}
        onSelect={isolation.onSelect}
        title={t("newWorkspace.isolation.label")}
        open={isolation.openState}
        onOpenChange={isolation.onOpenChange}
        desktopPlacement="bottom-start"
        anchorRef={isolation.anchorRef}
        renderOption={isolation.renderOption}
      />
    </View>
  ) : null;

  const baseControl = base.showRefPicker ? (
    <View style={desktopControlStyle}>
      <RefPickerTrigger
        pickerAnchorRef={base.anchorRef}
        onPress={base.open}
        disabled={isPending || !base.selectedSourceDirectory}
        badgePressableStyle={badgePressableStyle}
        selectedItem={base.selectedItem}
        triggerLabel={base.triggerLabel}
        accessibilityLabel={t("newWorkspace.refPicker.startingRef")}
        tooltipLabel={t("newWorkspace.tooltips.startingRef")}
        iconColor={theme.colors.foregroundMuted}
        iconSize={theme.iconSize.sm}
      />
      <Combobox
        options={base.options}
        value={base.selectedOptionId}
        onSelect={base.onSelect}
        searchable
        searchPlaceholder={t("newWorkspace.refPicker.searchPlaceholder")}
        title={t("newWorkspace.refPicker.title")}
        open={base.openState}
        onOpenChange={base.onOpenChange}
        onSearchQueryChange={base.setSearchQuery}
        desktopPlacement="bottom-start"
        anchorRef={base.anchorRef}
        emptyText={base.emptyText}
        renderOption={base.renderOption}
      />
    </View>
  ) : null;

  const launchControl = (
    <LaunchControl
      serverId={launch.serverId}
      target={launch.target}
      onChange={launch.onChange}
      profiles={launch.profiles}
      disabled={launch.disabled}
      badgePressableStyle={badgePressableStyle}
    />
  );

  return isCompact ? (
    <View testID="new-workspace-ref-picker-row" style={styles.formStack} pointerEvents="box-none">
      {hostControl ? <FormRow>{hostControl}</FormRow> : null}
      <FormRow>{projectControl}</FormRow>
      {isolationControl ? <FormRow>{isolationControl}</FormRow> : null}
      {baseControl ? <FormRow>{baseControl}</FormRow> : null}
      <FormRow>{launchControl}</FormRow>
      {/* Keep fixed stack height without separating the visible controls. */}
      {isolationControl ? null : <View style={styles.baseSpacer} pointerEvents="none" />}
      {baseControl ? null : <View style={styles.baseSpacer} pointerEvents="none" />}
    </View>
  ) : (
    <View
      testID="new-workspace-ref-picker-row"
      style={styles.formStackDesktop}
      pointerEvents="box-none"
    >
      {hostControl}
      {projectControl}
      {isolationControl}
      {baseControl}
      <View style={styles.launchSpacer} pointerEvents="none" />
      {launchControl}
    </View>
  );
}

export function NewWorkspaceScreen({
  serverId,
  sourceDirectory: sourceDirectoryProp,
  projectId,
  displayName: displayNameProp,
  draftId,
}: NewWorkspaceScreenProps) {
  const queryClient = useQueryClient();
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const composerEditing = useNewWorkspaceComposerEditing();
  const { leaveFullscreen } = composerEditing;
  const mergeWorkspaces = useCallback(
    (targetServerId: string, workspaces: Iterable<WorkspaceDescriptor>) => {
      getHostRuntimeStore().acceptWorkspaceSnapshots(targetServerId, Array.from(workspaces));
    },
    [],
  );
  const {
    allHosts,
    selectedServerId,
    hostPickerOpen,
    handleSelectHost,
    handleHostPickerOpenChange,
    openHostPicker,
    projects,
    routeProject,
    routeProjectContextViewKey,
    lastActiveProject,
  } = useNewWorkspaceInitialContext({
    serverId,
    sourceDirectory: sourceDirectoryProp,
    projectId,
    displayName: displayNameProp,
  });
  // COMPAT(workspaceMultiplicity): added in v0.1.97, drop the gate when floor >= v0.1.97
  const supportsWorkspaceMultiplicity = useHostFeature(selectedServerId, "workspaceMultiplicity");
  const supportsForgeSearch = useHostFeature(selectedServerId, "forgeSearch");
  const supportsWorkspaceSandbox = useHostFeature(selectedServerId, "workspaceSandbox");
  const supportsWorkspaceReadOnly = useHostFeature(selectedServerId, "workspaceReadOnly");
  const supportsSuperWorkspace = useHostFeature(selectedServerId, "workspaceSuper");
  const [creationDraftId] = useState(() => draftId?.trim() || generateDraftId());
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [creationResult, setCreationResult] = useState<
    (WorkspaceCreationResult & { requestKey: string }) | { workspace: null; requestKey: null }
  >({ workspace: null, requestKey: null });
  const [pendingAction, setPendingAction] = useState<
    "chat" | "empty" | "terminal" | "voice" | null
  >(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [projectPickerOpen, setProjectPickerOpen] = useState(false);
  const openAddProjectPicker = useOpenAddProject();
  const [isolationPickerOpen, setIsolationPickerOpen] = useState(false);
  const [pickerSearchQuery, setPickerSearchQuery] = useState("");
  const [debouncedPickerSearchQuery, setDebouncedPickerSearchQuery] = useState("");
  const pickerAnchorRef = useRef<View>(null);
  const projectPickerAnchorRef = useRef<View>(null);
  const isolationPickerAnchorRef = useRef<View>(null);
  const hostPickerAnchorRef = useRef<View | null>(null);
  const isDraftHandoffActive = useIsNewWorkspaceDraftHandoffActive({ draftId, selectedServerId });
  const isStillOnCreateScreen = useNewWorkspaceScreenPresence();

  // Launch target: what the composer submits to (chat agent, or a terminal
  // profile). Mirrors useWorkspaceIsolation's pattern below: the derived
  // value reads live from preferences until the user manually picks
  // something in this screen, so the async preferences load doesn't race a
  // frozen useState initializer.
  const { preferences: formPreferences, updatePreferences: updateFormPreferences } =
    useFormPreferences();
  const { config: daemonConfig } = useDaemonConfig(selectedServerId);
  const terminalProfiles: readonly TerminalProfile[] = useMemo(
    () => resolveTerminalProfiles(daemonConfig?.terminalProfiles),
    [daemonConfig?.terminalProfiles],
  );
  // Manual selection wins once the user picks something; until then the target
  // reads live from preferences so the async load can't race a frozen
  // initializer. Both go through `resolveLaunchTarget`, so a profile deleted
  // daemon-side falls back to chat rather than leaving a dead selection.
  const [manualLaunchTarget, setManualLaunchTarget] = useState<LaunchTarget | null>(null);
  const launchTarget = useMemo(
    () => resolveLaunchTarget(manualLaunchTarget ?? formPreferences.launchTarget, terminalProfiles),
    [manualLaunchTarget, formPreferences.launchTarget, terminalProfiles],
  );
  const [terminalPromptText, setTerminalPromptText] = useState("");
  const {
    isTerminalLaunch,
    selectedTerminalProfile,
    terminalTakesPrompt,
    terminalComposerValue,
    terminalPlaceholder,
    terminalSubmitLabel,
    launchFocusKey,
  } = useTerminalComposerState({ launchTarget, terminalProfiles, terminalPromptText });
  const terminalTextSource = useMemo(
    () => ({
      getSnapshot: () => terminalComposerValue,
      subscribe: (_listener: () => void) => () => {},
    }),
    [terminalComposerValue],
  );
  const terminalTextReplacement = useMemo(
    () => ({ kind: "replace" as const, key: launchFocusKey, text: terminalComposerValue }),
    [launchFocusKey, terminalComposerValue],
  );

  useEffect(() => {
    const trimmed = pickerSearchQuery.trim();
    const timer = setTimeout(() => setDebouncedPickerSearchQuery(trimmed), 180);
    return () => clearTimeout(timer);
  }, [pickerSearchQuery]);

  const { workspace } = creationResult;
  const client = useHostRuntimeClient(selectedServerId);
  const isConnected = useHostRuntimeIsConnected(selectedServerId);
  const projectServerIds = useMemo(
    () => getHostGroupServerIds(allHosts, selectedServerId),
    [allHosts, selectedServerId],
  );
  const {
    selectedProject,
    selectedSourceDirectory,
    projectPickerOptions,
    projectByOptionId,
    selectedProjectOptionId,
    projectTriggerLabel,
    handleSelectProjectOption: selectProjectOption,
  } = useNewWorkspaceProjectPicker({
    selectedServerId,
    projectServerIds,
    onSelectServerId: handleSelectHost,
    projects,
    routeProject,
    routeProjectContextViewKey,
    lastActiveProject,
    allowAllProjects: supportsWorkspaceMultiplicity,
  });
  const projectIconTargets = useMemo(
    () => buildNewWorkspaceProjectIconTargets(projects, [selectedServerId, ...projectServerIds]),
    [projects, selectedServerId, projectServerIds],
  );

  const projectIconDataByProjectViewKey = useProjectIcons({
    projects: projectIconTargets,
  });
  const draftKey = buildNewWorkspaceDraftKey(draftId);
  const forkDraftSetup = usePendingWorkspaceDraftSetup(draftId);
  const draftContextScopeKey = useDraftWorkspaceAttachmentScopeKey(draftId);
  const visibleDraftContextScopeKeys = useMemo(
    () => resolveVisibleDraftContextScopeKeys({ isDraftHandoffActive, draftContextScopeKey }),
    [draftContextScopeKey, isDraftHandoffActive],
  );
  const chatDraft = useAgentInputDraft({
    draftKey,
    composer: buildComposerConfig({
      serverId: selectedServerId,
      workspaceDirectory: workspace?.workspaceDirectory ?? null,
      sourceDirectory: selectedSourceDirectory,
      initialSetup: forkDraftSetup?.setup,
    }),
  });
  const composerState = chatDraft.composerState;
  const [pickerSelection, dispatchPickerSelection] = useReducer(
    reducePickerSelection,
    initialPickerSelectionState,
  );
  const selectedItem = pickerSelection.selectedItem;

  const handleForgeChangeRequestDetected = useCallback(() => {
    dispatchPickerSelection({ type: "pr-detected" });
  }, []);

  const handleForgeChangeRequestAutoAttach = useCallback((item: ForgeSearchItem) => {
    dispatchPickerSelection({
      type: "pr-added",
      item: { kind: "github-pr", item },
    });
  }, []);

  const withConnectedClient = useCallback(() => {
    const connectedClient = getHostRuntimeStore().getClient(selectedServerId);
    if (!connectedClient?.isConnected) {
      throw new Error(t("newWorkspace.errors.hostDisconnected"));
    }
    return connectedClient;
  }, [selectedServerId, t]);

  const clientReady = isConnected && Boolean(client);
  const hasSelectedSourceDirectory = selectedSourceDirectory !== null;
  const pickerQueryEnabled = pickerOpen && clientReady && hasSelectedSourceDirectory;

  // Opening this screen and selecting a project read the project's directory again: the
  // isolation levels below depend on what is there now, and the host pushes status only for
  // directories an open workspace uses.
  const { status: checkoutStatus, refresh: refreshCheckoutStatus } = useCheckoutStatusQuery({
    serverId: selectedServerId,
    cwd: selectedSourceDirectory ?? "",
    refreshOnWatch: true,
  });

  const worktreeSupport = selectedProject
    ? resolveWorktreeSupport(
        getWorktreeSupportForHostProject({ project: selectedProject, serverId: selectedServerId }),
        checkoutStatus,
      )
    : "unsupported";
  const copiesSelectedDirectory = copiesDirectory(checkoutStatus);
  const superWorkspace = useSuperWorkspaceProjects({
    projects,
    serverId: selectedServerId,
    selectedProject,
    selectedWorktreeSupport: worktreeSupport,
  });
  const isPending = pendingAction !== null || isDraftHandoffActive;
  // AIT Agent runs inside the daemon. The host cannot confine it as a child process.
  // A terminal launch is independent of the provider in the inactive chat draft.
  const embeddedAgent = !isTerminalLaunch && composerState?.selectedProvider === "ait-agent";
  const {
    needsSelection: needsIsolationSelection,
    effectiveIsolation,
    setIsolation,
    canCreateWorktree,
    canSandboxWorktree,
    canCreateSuperWorkspace,
    canReadOnly,
    showRefPicker,
  } = useWorkspaceIsolation({
    embeddedAgent,
    supportsMultiplicity: supportsWorkspaceMultiplicity,
    supportsSandbox: supportsWorkspaceSandbox,
    supportsReadOnly: supportsWorkspaceReadOnly,
    supportsSuperWorkspace,
    hasSuperWorkspaceProject: superWorkspace.options.length > 0,
    // The synthetic project cannot be a source, so a route to it asks for another super workspace.
    opensSuperWorkspace: routeProject !== null && isSuperWorkspaceProject(routeProject),
    worktreeSupport,
    copiesDirectory: copiesSelectedDirectory,
  });
  const isSuperWorkspace = !needsIsolationSelection && effectiveIsolation === "super-workspace";
  const isolationWarning = needsIsolationSelection
    ? t("newWorkspace.errors.chooseAitPlacement")
    : null;
  const projectsWarning =
    isSuperWorkspace && superWorkspace.members.length === 0
      ? t("newWorkspace.errors.chooseProjects")
      : null;
  const submitWarning = isolationWarning ?? projectsWarning;

  const branchSuggestionsQuery = useQuery({
    queryKey: [
      "branch-suggestions",
      selectedServerId,
      selectedSourceDirectory,
      debouncedPickerSearchQuery,
    ],
    queryFn: async () => {
      if (!selectedSourceDirectory) {
        throw new Error("Choose a project");
      }
      const connectedClient = withConnectedClient();
      return connectedClient.getBranchSuggestions({
        cwd: selectedSourceDirectory,
        query: debouncedPickerSearchQuery || undefined,
        limit: 20,
      });
    },
    enabled: pickerQueryEnabled,
    staleTime: 15_000,
  });

  const githubPrSearchQuery = useForgeSearchQuery({
    client,
    serverId: selectedServerId,
    cwd: selectedSourceDirectory ?? "",
    query: debouncedPickerSearchQuery,
    kinds: ["change_request"],
    supportsForgeSearch,
    enabled: pickerQueryEnabled,
  });

  const branchDetails = useMemo(
    () => normalizeBranchDetails(branchSuggestionsQuery.data),
    [branchSuggestionsQuery.data],
  );
  const forgeSearchAuthenticated =
    !githubPrSearchQuery.data || githubPrSearchQuery.data.authState === "authenticated";
  const prItems: ForgeSearchItem[] = useMemo(() => {
    if (!forgeSearchAuthenticated) return [];
    return githubPrSearchQuery.data?.items ?? [];
  }, [forgeSearchAuthenticated, githubPrSearchQuery.data?.items]);

  const baseItem = useMemo(
    () => selectedItem ?? (checkoutStatus ? defaultBasePickerItem(checkoutStatus) : null),
    [checkoutStatus, selectedItem],
  );
  const { options, itemById, selectedOptionId }: PickerOptionData = useMemo(
    () =>
      buildPickerOptionData({
        branchDetails,
        prItems,
        baseItem,
      }),
    [baseItem, branchDetails, prItems],
  );
  const triggerLabel = useMemo(() => {
    const displayItem = itemById.get(selectedOptionId);
    return displayItem ? pickerItemLabel(displayItem) : "main";
  }, [itemById, selectedOptionId]);
  const selectPickerItem = useCallback(
    (item: PickerItem) => {
      const nextAttachments = syncPickerPrAttachment({
        attachments: chatDraft.attachments,
        item,
      });

      dispatchPickerSelection({ type: "picker-selected", item });
      // The inline failure describes the last submitted base ref. Clear that stale message
      // only when the user changes the ref; submit failures are still shown below the composer.
      if (pickerOptionId(item) !== selectedOptionId) {
        setErrorMessage(null);
      }
      chatDraft.setAttachments(nextAttachments);
      setPickerOpen(false);
    },
    [chatDraft, selectedOptionId],
  );

  const handleSelectOption = useCallback(
    (id: string) => {
      const item = itemById.get(id);
      if (!item) return;
      selectPickerItem(item);
    },
    [itemById, selectPickerItem],
  );

  const clearPickerSelectionForTargetChange = useCallback(
    (currentTargetId: string, nextTargetId: string) => {
      const nextAttachments = clearPickerPrAttachmentForTargetChange({
        attachments: chatDraft.attachments,
        currentTargetId,
        nextTargetId,
      });
      if (nextAttachments === chatDraft.attachments) return;
      chatDraft.setAttachments(nextAttachments);
      dispatchPickerSelection({ type: "target-changed" });
    },
    [chatDraft],
  );

  const handleSelectProjectOption = useCallback(
    (id: string) => {
      // selectProjectOption enforces selectability (worktree-only when
      // multiplicity is off, any project when it's on); don't re-gate here on
      // canCreateWorktree or non-git projects become unselectable.
      selectProjectOption(id);
      if (id !== selectedProjectOptionId) {
        setErrorMessage(null);
      } else {
        // Another project is read because its directory differs; picking the same one again
        // asks for the same directory, so read it here.
        void refreshCheckoutStatus();
      }
      setProjectPickerOpen(false);
      clearPickerSelectionForTargetChange(selectedProjectOptionId, id);
    },
    [
      clearPickerSelectionForTargetChange,
      refreshCheckoutStatus,
      selectProjectOption,
      selectedProjectOptionId,
    ],
  );

  const handleToggleSuperWorkspaceProject = useCallback(
    (id: string) => {
      setErrorMessage(null);
      const members = superWorkspace.toggle(id);
      const firstMember = members[0];
      if (!firstMember || !selectedProject) return;
      if (members.some((member) => member.viewKey === selectedProject.viewKey)) return;
      // The composer reads files, commands and models from the selected project's directory,
      // so that project stays one of the members.
      const nextOptionId = projectOptionId(firstMember.viewKey);
      selectProjectOption(nextOptionId);
      clearPickerSelectionForTargetChange(selectedProjectOptionId, nextOptionId);
    },
    [
      clearPickerSelectionForTargetChange,
      selectProjectOption,
      selectedProject,
      selectedProjectOptionId,
      superWorkspace,
    ],
  );

  const handleSelectWorkspaceHost = useCallback(
    (id: string) => {
      const nextServerId = projectServerIds.includes(id) ? selectedServerId : id;
      handleSelectHost(nextServerId);
      if (nextServerId !== selectedServerId) {
        setErrorMessage(null);
      }
      clearPickerSelectionForTargetChange(selectedServerId, nextServerId);
    },
    [clearPickerSelectionForTargetChange, handleSelectHost, projectServerIds, selectedServerId],
  );

  const handleAddProject = useCallback(() => {
    setProjectPickerOpen(false);
    openAddProjectPicker(selectedServerId);
  }, [openAddProjectPicker, selectedServerId]);

  const openPicker = useCallback(() => {
    setPickerOpen(true);
  }, []);

  const openProjectPicker = useCallback(() => {
    setProjectPickerOpen(true);
  }, []);

  // Cmd/Ctrl+P opens the project picker with its search focused so the user can
  // switch projects from the keyboard. Registered only while this screen is
  // mounted, so the shortcut doesn't swallow the browser's native print
  // elsewhere; gated on having projects to pick.
  const handleProjectPick = useCallback(() => {
    openProjectPicker();
    return true;
  }, [openProjectPicker]);
  useKeyboardActionHandler({
    handlerId: "new-workspace-project-pick",
    actions: PROJECT_PICK_ACTIONS,
    enabled: projectPickerOptions.length > 0,
    priority: 0,
    handle: handleProjectPick,
  });

  const openIsolationPicker = useCallback(() => {
    setIsolationPickerOpen(true);
  }, []);

  // Worktree levels are omitted entirely (not disabled) when the project is neither a
  // git checkout nor a directory the host can copy, the sandboxed level when the host
  // cannot confine writes, the super workspace when the host cannot create one or has no
  // Git project, and read-only when the host cannot run a directory read-only.
  const isolationOptions = useMemo<ComboboxOptionType[]>(
    () =>
      availableIsolations({
        canCreateWorktree,
        canSandboxWorktree,
        canCreateSuperWorkspace,
        canReadOnly,
      }).map((id) => ({
        id,
        label: isolationLabel(t, id, copiesSelectedDirectory),
      })),
    [
      canCreateWorktree,
      canSandboxWorktree,
      canCreateSuperWorkspace,
      canReadOnly,
      copiesSelectedDirectory,
      t,
    ],
  );

  const handleSelectIsolationOption = useCallback(
    (id: string) => {
      const nextIsolation = parseIsolationOptionId(id);
      setIsolation(nextIsolation);
      if (needsIsolationSelection || nextIsolation !== effectiveIsolation) {
        setErrorMessage(null);
      }
      setIsolationPickerOpen(false);
    },
    [effectiveIsolation, needsIsolationSelection, setIsolation],
  );

  const renderIsolationOption = useCallback(
    ({
      option,
      selected,
      active,
      onPress,
    }: {
      option: ComboboxOptionType;
      selected: boolean;
      active: boolean;
      onPress: () => void;
    }) => {
      return (
        <IsolationOptionItem
          optionId={option.id}
          label={option.label}
          selected={selected}
          active={active}
          disabled={isPending}
          onPress={onPress}
          iconColor={theme.colors.foregroundMuted}
          iconSize={theme.iconSize.sm}
        />
      );
    },
    [isPending, theme.colors.foregroundMuted, theme.iconSize.sm],
  );

  const handlePickerOpenChange = useCallback((nextOpen: boolean) => {
    setPickerOpen(nextOpen);
    if (!nextOpen) {
      setPickerSearchQuery("");
    }
  }, []);

  const ensureWorkspace = useCallback(
    async (input: {
      cwd: string;
      prompt: string;
      attachments: AgentAttachment[];
      withInitialAgent: boolean;
      agent?: CreateWorkspaceRequestOptions["agent"];
      onEvent?: (snapshot: CreationSnapshot) => void;
    }) => {
      if (!selectedProject) {
        throw new Error(t("newWorkspace.errors.chooseProject"));
      }
      if (!selectedSourceDirectory) {
        throw new Error(t("newWorkspace.errors.chooseHost"));
      }
      if (projectsWarning) {
        throw new Error(projectsWarning);
      }
      const isolation = supportsWorkspaceMultiplicity ? effectiveIsolation : "worktree";
      const requestKey = buildWorkspaceCreationRequestKey({
        serverId: selectedServerId,
        projectId: getHostProjectId(selectedProject, selectedServerId),
        sourceDirectory: selectedSourceDirectory,
        isolation,
        selectedItem,
        superWorkspaceProjectIds: superWorkspaceProjectIds(
          superWorkspace.members,
          selectedServerId,
        ),
      });
      if (
        creationResult.workspace &&
        canReuseCreatedWorkspace({
          cachedRequestKey: creationResult.requestKey,
          requestKey,
          createsAgent: Boolean(input.agent),
        })
      ) {
        return creationResult;
      }
      const connectedClient = withConnectedClient();
      const checkoutStatusForCreate = createsWorktree(isolation)
        ? await ensureCheckoutStatus({
            queryClient,
            client: connectedClient,
            serverId: selectedServerId,
            cwd: selectedSourceDirectory,
          })
        : null;
      // A directory outside Git has no ref to start from, also not one picked before.
      const checkoutRequest =
        checkoutStatusForCreate && !copiesDirectory(checkoutStatusForCreate)
          ? pickerItemToCheckoutRequest(
              selectedItem ?? defaultBasePickerItem(checkoutStatusForCreate),
            )
          : undefined;
      const normalizedWorkspace = await createMultiplicityWorkspace({
        draftId: creationDraftId,
        client: connectedClient,
        isolation,
        project: selectedProject,
        sourceDirectory: selectedSourceDirectory,
        superWorkspaceProjects: superWorkspace.members,
        checkoutRequest,
        withInitialAgent: input.withInitialAgent,
        prompt: input.prompt,
        attachments: input.attachments,
        agent: input.agent,
        onEvent: input.onEvent,
        mergeWorkspaces,
        serverId: selectedServerId,
        createFailedMessage: t("newWorkspace.errors.createWorktreeFailed"),
      });
      setCreationResult({ ...normalizedWorkspace, requestKey });
      return normalizedWorkspace;
    },
    [
      creationDraftId,
      creationResult,
      effectiveIsolation,
      mergeWorkspaces,
      projectsWarning,
      queryClient,
      selectedItem,
      selectedProject,
      selectedServerId,
      selectedSourceDirectory,
      superWorkspace.members,
      supportsWorkspaceMultiplicity,
      t,
      withConnectedClient,
    ],
  );

  const handleCreateVoiceAgent = useCallback(async () => {
    if (isPending) return null;
    if (submitWarning) throw new Error(submitWarning);
    if (!composerState?.selectedProvider) {
      throw new Error(t("newWorkspace.errors.selectModel"));
    }
    setPendingAction("voice");
    setErrorMessage(null);
    const clearConsumedDraft = captureWorkspaceDraftCleanup({
      draftId,
      draftKey,
      draftContextScopeKey,
      clearDraft: chatDraft.clear,
    });
    try {
      await composerState.persistFormPreferences();
      await updateFormPreferences({ launchTarget });
      return await createWorkspaceVoiceAgent({
        modelPreset: composerState.modelPreset,
        config: {
          provider: composerState.selectedProvider,
          cwd: composerState.workingDir,
          modeId: composerState.selectedMode || undefined,
          model: composerState.effectiveModelId || undefined,
          thinkingOptionId: composerState.effectiveThinkingOptionId || undefined,
          featureValues: composerState.featureValues,
        },
        ensureWorkspace,
        clearConsumedDraft,
        isCurrent: isStillOnCreateScreen,
        onCreated: (workspace, agent) => {
          getHostRuntimeStore().acceptAgentSnapshot(
            selectedServerId,
            normalizeAgentSnapshot(agent, selectedServerId),
          );
          leaveFullscreen();
          navigateToWorkspace({
            serverId: selectedServerId,
            workspaceId: workspace.id,
            target: { kind: "agent", agentId: agent.id },
          });
        },
      });
    } finally {
      setPendingAction(null);
    }
  }, [
    isPending,
    submitWarning,
    composerState,
    t,
    draftId,
    draftKey,
    draftContextScopeKey,
    chatDraft.clear,
    updateFormPreferences,
    launchTarget,
    ensureWorkspace,
    isStillOnCreateScreen,
    selectedServerId,
    leaveFullscreen,
  ]);

  const handleSubmitNewWorkspace = useCallback(
    async (payload: MessagePayload) => {
      if (isolationWarning) {
        openIsolationPicker();
        return;
      }
      if (projectsWarning) {
        openProjectPicker();
        return;
      }
      try {
        setErrorMessage(null);
        await composerState?.persistFormPreferences();
        await updateFormPreferences({ launchTarget });
        if (isEmptyWorkspaceSubmission(payload)) {
          setPendingAction("empty");
          let outcome: SubmitOutcome = "background";
          await runCreateEmptyWorkspace({
            payload,
            ensureWorkspace: async (request) => (await ensureWorkspace(request)).workspace,
            serverId: selectedServerId,
            navigate: (targetServerId, workspaceId) => {
              if (!isStillOnCreateScreen()) {
                return;
              }
              outcome = "navigated";
              leaveFullscreen();
              navigateToWorkspace({ serverId: targetServerId, workspaceId });
            },
          });
          // Nothing navigated, so this screen may still be mounted under another route. Release
          // the pending lock it would otherwise keep forever.
          if (outcome === "background") {
            setPendingAction(null);
          }
          return;
        }

        setPendingAction("chat");
        const outcome = await runCreateChatAgent({
          payload,
          composerState,
          forkDraftSetup,
          ensureWorkspace,
          serverId: selectedServerId,
          clearDraft: chatDraft.clear,
          draftKey,
          draftId: creationDraftId,
          draftContextScopeKey,
          supportsForgeSearch,
          resolveClient: withConnectedClient,
          isStillOnCreateScreen,
          labels: {
            composerStateRequired: t("newWorkspace.errors.composerStateRequired"),
            selectModel: t("newWorkspace.errors.selectModel"),
          },
        });
        if (outcome === "background") {
          setPendingAction(null);
        }
      } catch (error) {
        const message = toErrorMessage(error);
        setPendingAction(null);
        setErrorMessage(message);
      }
    },
    [
      composerState,
      isolationWarning,
      openIsolationPicker,
      projectsWarning,
      openProjectPicker,
      draftContextScopeKey,
      creationDraftId,
      chatDraft.clear,
      draftKey,
      ensureWorkspace,
      forkDraftSetup,
      isStillOnCreateScreen,
      launchTarget,
      leaveFullscreen,
      selectedServerId,
      supportsForgeSearch,
      t,
      updateFormPreferences,
      withConnectedClient,
    ],
  );

  const handleSubmitTerminalLaunch = useCallback(async () => {
    if (projectsWarning) {
      openProjectPicker();
      return;
    }
    try {
      setErrorMessage(null);
      await updateFormPreferences({ launchTarget });
      setPendingAction("terminal");
      let outcome: SubmitOutcome = "background";
      await runCreateTerminalWorkspace({
        cwd: selectedSourceDirectory ?? "",
        prompt: terminalPromptText,
        profile: selectedTerminalProfile,
        profileName: selectedTerminalProfile?.name,
        ensureWorkspace: async (request) => (await ensureWorkspace(request)).workspace,
        createTerminal: async (input) => {
          const connectedClient = withConnectedClient();
          const createdTerminal = await connectedClient.createTerminal(
            input.workspaceDirectory,
            input.name,
            undefined,
            { command: input.command, args: input.args, workspaceId: input.workspaceId },
          );
          const terminal = createdTerminal.terminal;
          if (!terminal) {
            throw new Error(createdTerminal.error ?? t("newWorkspace.errors.createWorktreeFailed"));
          }
          queryClient.setQueryData<ListTerminalsPayload>(
            buildTerminalsQueryKey(selectedServerId, input.workspaceDirectory, input.workspaceId),
            (current) =>
              upsertCreatedTerminalPayload({
                current,
                terminal,
                workspaceDirectory: input.workspaceDirectory,
              }),
          );
          return { terminalId: terminal.id };
        },
        sendTerminalInput: (terminalId, data) => {
          withConnectedClient().sendTerminalInput(terminalId, { type: "input", data });
        },
        serverId: selectedServerId,
        // The terminal is spawned and fed its command before this runs, so skipping the
        // navigation costs nothing: it is standalone, and `reconcileTabs` auto-opens standalone
        // terminals when the workspace is next visited.
        navigate: (targetServerId, workspaceId, target) => {
          if (!isStillOnCreateScreen()) {
            return;
          }
          outcome = "navigated";
          leaveFullscreen();
          navigateToWorkspace({ serverId: targetServerId, workspaceId, target });
        },
      });
      if (outcome === "background") {
        setPendingAction(null);
      }
    } catch (error) {
      const message = toErrorMessage(error);
      setPendingAction(null);
      setErrorMessage(message);
    }
  }, [
    ensureWorkspace,
    isStillOnCreateScreen,
    launchTarget,
    openProjectPicker,
    projectsWarning,
    queryClient,
    selectedServerId,
    selectedSourceDirectory,
    selectedTerminalProfile,
    t,
    terminalPromptText,
    leaveFullscreen,
    updateFormPreferences,
    withConnectedClient,
  ]);

  const renderPickerOption = useCallback(
    (props: {
      option: ComboboxOptionType;
      selected: boolean;
      active: boolean;
      onPress: () => void;
    }) => <NewWorkspacePickerOption {...props} itemById={itemById} isPending={isPending} />,
    [isPending, itemById],
  );

  const renderProjectOption = useCallback(
    (props: {
      option: ComboboxOptionType;
      selected: boolean;
      active: boolean;
      onPress: () => void;
    }) => (
      <NewWorkspaceProjectPickerOption
        {...props}
        selected={isSuperWorkspace ? superWorkspace.isSelected(props.option.id) : props.selected}
        projectByOptionId={projectByOptionId}
        projectIconDataByProjectViewKey={projectIconDataByProjectViewKey}
        selectedServerId={selectedServerId}
        isPending={
          isPending ||
          (isSuperWorkspace && superWorkspace.isFull && !superWorkspace.isSelected(props.option.id))
        }
        supportsWorkspaceMultiplicity={supportsWorkspaceMultiplicity}
      />
    ),
    [
      isPending,
      projectByOptionId,
      projectIconDataByProjectViewKey,
      isSuperWorkspace,
      selectedServerId,
      superWorkspace,
      supportsWorkspaceMultiplicity,
    ],
  );

  const agentControlsWithDisabled = useMemo(
    () =>
      composerState
        ? {
            ...composerState.agentControls,
            disabled: isPending,
          }
        : undefined,
    [composerState, isPending],
  );

  const pickerEmptyText =
    branchSuggestionsQuery.isFetching || githubPrSearchQuery.isFetching
      ? t("newWorkspace.refPicker.searching")
      : t("newWorkspace.refPicker.noMatchingRefs");

  const formStack = useNewWorkspaceFormStack({
    isCompact,
    isPending,
    project: {
      anchorRef: projectPickerAnchorRef,
      open: openProjectPicker,
      ...(isSuperWorkspace
        ? {
            multiple: true,
            options: superWorkspace.options,
            triggerLabel:
              superWorkspace.members.map((member) => member.projectName).join(", ") ||
              t("newWorkspace.projectPicker.multipleTitle"),
            // One icon would stand for only one of several projects.
            selectedProject:
              superWorkspace.members.length === 1 ? (superWorkspace.members[0] ?? null) : null,
            selectedOptionId: "",
            onSelect: handleToggleSuperWorkspaceProject,
          }
        : {
            multiple: false,
            options: projectPickerOptions,
            triggerLabel: projectTriggerLabel,
            selectedProject,
            selectedOptionId: selectedProjectOptionId,
            onSelect: handleSelectProjectOption,
          }),
      iconDataByProjectViewKey: projectIconDataByProjectViewKey,
      onAddProject: handleAddProject,
      openState: projectPickerOpen,
      onOpenChange: setProjectPickerOpen,
      renderOption: renderProjectOption,
    },
    host: {
      allHosts,
      selectedServerId,
      onSelect: handleSelectWorkspaceHost,
      openState: hostPickerOpen,
      onOpenChange: handleHostPickerOpenChange,
      anchorRef: hostPickerAnchorRef,
      open: openHostPicker,
    },
    isolation: {
      anchorRef: isolationPickerAnchorRef,
      open: openIsolationPicker,
      effectiveIsolation,
      copiesDirectory: copiesSelectedDirectory,
      needsSelection: needsIsolationSelection,
      options: isolationOptions,
      onSelect: handleSelectIsolationOption,
      openState: isolationPickerOpen,
      onOpenChange: setIsolationPickerOpen,
      renderOption: renderIsolationOption,
      showPicker: needsIsolationSelection || isolationOptions.length > 1,
    },
    base: {
      anchorRef: pickerAnchorRef,
      open: openPicker,
      selectedSourceDirectory,
      selectedItem,
      triggerLabel,
      options,
      selectedOptionId,
      onSelect: handleSelectOption,
      openState: pickerOpen,
      onOpenChange: handlePickerOpenChange,
      setSearchQuery: setPickerSearchQuery,
      emptyText: pickerEmptyText,
      renderOption: renderPickerOption,
      showRefPicker,
    },
    launch: {
      serverId: selectedServerId,
      target: launchTarget,
      onChange: setManualLaunchTarget,
      profiles: terminalProfiles,
      disabled: isPending,
    },
  });

  const screenHeaderLeft = useMemo(() => <SidebarMenuToggle />, []);

  const isComposerFullscreen = composerEditing.isFullscreen(isTerminalLaunch);
  const composer = isTerminalLaunch ? (
    <Composer
      key="terminal"
      inputMode="terminal"
      editingSession={composerEditing.terminal}
      readOnly={!terminalTakesPrompt}
      placeholder={terminalPlaceholder}
      submitLabel={terminalSubmitLabel}
      agentId={draftKey}
      serverId={selectedServerId}
      isPaneFocused={true}
      onSubmitMessage={handleSubmitTerminalLaunch}
      allowEmptySubmit={true}
      submitButtonAccessibilityLabel={t("newWorkspace.launch.submit")}
      submitButtonTestID="new-workspace-launch-submit"
      isSubmitLoading={isPending}
      submitBehavior="preserve-and-lock"
      blurOnSubmit={true}
      textSource={terminalTextSource}
      onChangeText={setTerminalPromptText}
      textReplacement={terminalTextReplacement}
      attachments={NO_TERMINAL_ATTACHMENTS}
      onChangeAttachments={noopChangeAttachments}
      cwd={selectedSourceDirectory ?? ""}
      clearDraft={noopClearDraft}
      autoFocus={terminalTakesPrompt}
      autoFocusKey={launchFocusKey}
    />
  ) : (
    <Composer
      key="chat"
      editingSession={composerEditing.chat}
      agentId={draftKey}
      serverId={selectedServerId}
      isPaneFocused={true}
      onSubmitMessage={handleSubmitNewWorkspace}
      onCreateVoiceAgent={handleCreateVoiceAgent}
      allowEmptySubmit={true}
      submitButtonAccessibilityLabel={t("newWorkspace.create")}
      submitButtonTestID="workspace-create-submit"
      submitIcon="return"
      isSubmitLoading={isPending}
      waitForForgeAutoAttachOnSubmit
      submitBehavior="preserve-and-lock"
      blurOnSubmit={true}
      textSource={chatDraft.textSource}
      onChangeText={chatDraft.editText}
      textReplacement={chatDraft.textReplacement}
      attachments={chatDraft.attachments}
      attachmentScopeKeys={visibleDraftContextScopeKeys}
      onChangeAttachments={chatDraft.setAttachments}
      onForgeChangeRequestDetected={handleForgeChangeRequestDetected}
      onForgeChangeRequestAutoAttach={handleForgeChangeRequestAutoAttach}
      cwd={selectedSourceDirectory ?? ""}
      // The screen navigates away on success; text stays for a retry on error.
      clearDraft={noopClearDraft}
      autoFocus
      autoFocusKey={launchFocusKey}
      commandDraftConfig={composerState?.commandDraftConfig}
      agentControls={agentControlsWithDisabled}
    />
  );
  return (
    <FileDropZone style={styles.container}>
      {isComposerFullscreen ? null : <ScreenHeader left={screenHeaderLeft} borderless />}
      <View style={styles.content}>
        <TitlebarDragRegion />
        <NewWorkspaceLayout
          fullscreen={isComposerFullscreen}
          isCompact={isCompact}
          title={t("newWorkspace.title")}
          formStack={formStack}
        >
          {composer}
          {submitWarning || errorMessage ? (
            <Text accessibilityRole="alert" style={styles.errorText}>
              {submitWarning ?? errorMessage}
            </Text>
          ) : null}
        </NewWorkspaceLayout>
      </View>
    </FileDropZone>
  );
}

/** Terminal and chat launches edit in separate sessions; the screen follows the mounted one. */
function useNewWorkspaceComposerEditing() {
  const terminal = useComposerEditingSession("terminal");
  const chat = useComposerEditingSession("chat");
  const isTerminalFullscreen = useComposerFullscreen(terminal);
  const isChatFullscreen = useComposerFullscreen(chat);
  // The sessions outlive the screen (its draft keeps them), so a launch that leaves
  // the screen also leaves fullscreen; the next draft starts inline.
  const leaveFullscreen = useCallback(() => {
    terminal.setFullscreen(false);
    chat.setFullscreen(false);
  }, [chat, terminal]);
  return {
    terminal,
    chat,
    leaveFullscreen,
    isFullscreen: (isTerminalLaunch: boolean) =>
      isTerminalLaunch ? isTerminalFullscreen : isChatFullscreen,
  };
}

const RECENT_SESSION_LIMIT = 3;

function NewWorkspaceLayout({
  isCompact,
  fullscreen,
  title,
  formStack,
  children,
}: {
  isCompact: boolean;
  /** The composer covers the screen; the header leaves and the dock fills the content. */
  fullscreen: boolean;
  title: string;
  formStack: ReactNode;
  children: ReactNode;
}) {
  const titleBlock = (
    <View style={styles.composerTitleContainer} pointerEvents="none">
      <Text style={styles.composerTitle}>{title}</Text>
    </View>
  );
  // The controls sit above the composer on every screen. A wide screen centres the block and
  // lists the recent sessions under the composer; a compact one docks the composer at the
  // bottom edge.
  const setup = (
    <>
      {titleBlock}
      {formStack}
    </>
  );
  if (isCompact) {
    return (
      <ComposerDock centered={false} fullscreen={fullscreen}>
        {setup}
        {children}
      </ComposerDock>
    );
  }
  return (
    <ComposerDock centered fullscreen={fullscreen}>
      {setup}
      {children}
      <RecentSessions />
    </ComposerDock>
  );
}

/** The sessions most recently active, newest first, archived ones left out. */
export function selectRecentSessions(
  agents: readonly AggregatedAgent[],
  limit = RECENT_SESSION_LIMIT,
): AggregatedAgent[] {
  return agents
    .filter((agent) => !agent.archivedAt)
    .sort((left, right) => right.lastActivityAt.getTime() - left.lastActivityAt.getTime())
    .slice(0, limit);
}

function RecentSessions() {
  const { t } = useTranslation();
  const { agents } = useAggregatedAgents();
  const recent = useMemo(() => selectRecentSessions(agents), [agents]);
  if (recent.length === 0) return null;
  return (
    <View style={styles.recent} testID="new-workspace-recent">
      <Text style={styles.recentTitle}>{t("newWorkspace.recent")}</Text>
      {recent.map((agent) => (
        <RecentSessionRow key={`${agent.serverId}:${agent.id}`} agent={agent} />
      ))}
    </View>
  );
}

function RecentSessionRow({ agent }: { agent: AggregatedAgent }) {
  const { t } = useTranslation();
  const timeAgo = useTimeAgo(agent.lastActivityAt);
  const projectName = agent.projectPlacement?.projectName ?? "";
  const handlePress = useCallback(
    () =>
      navigateToAgent({
        serverId: agent.serverId,
        agentId: agent.id,
        workspaceId: agent.workspaceId,
        pin: true,
      }),
    [agent.id, agent.serverId, agent.workspaceId],
  );
  return (
    <Pressable
      accessibilityRole="button"
      onPress={handlePress}
      style={recentRowStyle}
      testID={`new-workspace-recent-${agent.serverId}-${agent.id}`}
    >
      <Text style={styles.recentRowTitle} numberOfLines={1}>
        {agent.title || t("agentList.fallbackTitle")}
      </Text>
      <Text style={styles.recentRowMeta} numberOfLines={1}>
        {projectName}
      </Text>
      <Text style={styles.recentRowTime} numberOfLines={1}>
        {timeAgo}
      </Text>
    </Pressable>
  );
}

function recentRowStyle({
  hovered = false,
  pressed,
}: PressableStateCallbackType & { hovered?: boolean }) {
  return [
    styles.recentRow,
    Boolean(hovered) && styles.recentRowHovered,
    pressed && styles.recentRowPressed,
  ];
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
    userSelect: "none",
  },
  content: {
    position: "relative",
    flex: 1,
  },
  composerTitleContainer: {
    marginBottom: theme.spacing[8],
    paddingLeft: theme.spacing[6],
    paddingRight: theme.spacing[4],
  },
  composerTitle: {
    fontSize: theme.fontSize["2xl"],
    fontWeight: theme.fontWeight.normal,
    color: theme.colors.foreground,
  },
  errorText: {
    fontSize: theme.fontSize.base,
    color: theme.colors.destructive,
    lineHeight: 20,
  },
  formStack: {
    marginBottom: theme.spacing[8],
    gap: theme.spacing[2],
  },
  formStackDesktop: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: theme.spacing[3],
    // The badge adds its own left padding; offset it so the project icon's left
    // edge lands exactly on the "New workspace" title's left edge. The trailing
    // inset mirrors it so the launch chip stops on the composer's inner content
    // rather than running out to the composer's border.
    paddingLeft: theme.spacing[4],
    paddingRight: theme.spacing[4],
    gap: theme.spacing[2],
  },
  recent: {
    marginTop: theme.spacing[8],
    paddingHorizontal: theme.spacing[4],
    gap: theme.spacing[1],
  },
  recentTitle: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundExtraMuted,
    paddingHorizontal: theme.spacing[2],
    marginBottom: theme.spacing[1],
  },
  recentRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
  },
  recentRowHovered: { backgroundColor: theme.colors.surface1 },
  recentRowPressed: { backgroundColor: theme.colors.surface2 },
  recentRowTitle: {
    flex: 1,
    minWidth: 0,
    fontSize: theme.fontSize.base,
    color: theme.colors.foreground,
  },
  recentRowMeta: {
    flexShrink: 1,
    maxWidth: 160,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  recentRowTime: {
    flexShrink: 0,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundExtraMuted,
    fontVariant: ["tabular-nums"],
  },
  desktopControl: {
    minWidth: 0,
    flexShrink: 1,
  },
  // The row's left inset matches the heading's text x (composerTitleContainer
  // paddingLeft) so the control aligns with the "New workspace" glyph. The badge
  // adds its own left padding, so the row inset is reduced by that amount.
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: theme.spacing[4],
    gap: theme.spacing[1],
  },
  baseSpacer: {
    height: BADGE_HEIGHT,
  },
  // Pushes the launch control to the trailing edge of the desktop meta row,
  // next to project/host/branch. The row's own right inset (formStackDesktop)
  // lands it on the composer's inner content, matching the left chips.
  launchSpacer: {
    flex: 1,
  },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    height: BADGE_HEIGHT,
    maxWidth: 240,
    overflow: "hidden",
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius["2xl"],
    gap: theme.spacing[1],
  },
  badgeHovered: {
    backgroundColor: theme.colors.surface2,
  },
  badgePressed: {
    backgroundColor: theme.colors.surface0,
  },
  badgeDisabled: {
    opacity: 0.6,
  },
  badgeText: {
    minWidth: 0,
    fontSize: theme.fontSize.base,
    color: theme.colors.foregroundMuted,
    flexShrink: 1,
  },
  tooltipText: {
    fontSize: theme.fontSize.base,
    color: theme.colors.popoverForeground,
  },
  refDivergenceLabel: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    fontVariant: ["tabular-nums"],
  },
  chevronContainer: {
    flexShrink: 0,
    transform: [{ translateY: 1 }],
  },
  badgeIconBox: {
    width: theme.iconSize.md,
    height: theme.iconSize.md,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  projectIconFallbackText: {
    // Single uppercase initial inside an iconSize.md (16px) square — below the
    // smallest font-size token, so it stays a literal sized to the box.
    fontSize: PROJECT_ICON_FALLBACK_FONT_SIZE,
    fontWeight: "600",
  },
  rowIconBox: {
    width: theme.iconSize.md,
    height: theme.iconSize.md,
    alignItems: "center",
    justifyContent: "center",
  },
}));
