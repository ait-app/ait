import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  CalendarClock,
  MessageSquare,
  MoreVertical,
  Pause,
  Pencil,
  Play,
  RotateCw,
  Trash2,
} from "lucide-react-native";
import { useCallback, useState, type ReactElement, type ReactNode } from "react";
import {
  Pressable,
  Text,
  View,
  type PressableStateCallbackType,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { StatusBadge } from "@/components/ui/status-badge";
import { Switch } from "@/components/ui/switch";
import {
  destructiveIconColorMapping,
  foregroundIconColorMapping,
  mutedIconColorMapping,
} from "@/components/ui/icon-color";
import { getProviderIcon } from "@/components/provider-icons";
import { isNative } from "@/constants/platform";
import { useIsCompactFormFactor } from "@/constants/layout";
import { settingsStyles } from "@/styles/settings";
import type { ScheduleDerivedState } from "@/schedules/schedule-derivation";
import {
  formatCadence,
  formatNextRun,
  formatScheduleTimeAgo,
  resolveScheduleTitle,
  scheduleProductName,
} from "@/utils/schedule-format";
import type { ScheduleSummary } from "@ait/protocol/schedule/types";
import { navigateToAgent } from "@/navigation/navigate-to-agent";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import { OpenWorkspaceMenuItems } from "@/workspace/open-workspace/menu-items";
import type { ScheduleRowWorkspaceLink } from "@/schedules/schedule-workspace-link";

export type { ScheduleRowWorkspaceLink };

// Themed lucide wrappers — module-scope so only the icon re-renders on theme
// change (never call useUnistyles in render).
const ThemedPencil = withUnistyles(Pencil);
const ThemedPause = withUnistyles(Pause);
const ThemedPlay = withUnistyles(Play);
const ThemedRotateCw = withUnistyles(RotateCw);
const ThemedTrash2 = withUnistyles(Trash2);
const ThemedKebab = withUnistyles(MoreVertical);
const ThemedCalendarClock = withUnistyles(CalendarClock);
const ThemedMessageSquare = withUnistyles(MessageSquare);

const MENU_ICON_SIZE = 14;
const PROVIDER_ICON_SIZE = 16;

// Pending flags for each action so the parent table can wire a mutation hook
// and the row reflects in-flight state without owning the mutation itself.
export interface ScheduleRowPending {
  pause?: boolean;
  resume?: boolean;
  runNow?: boolean;
  delete?: boolean;
}

export interface ScheduleRowActions {
  onEdit: () => void;
  onPause: () => void;
  onResume: () => void;
  onRunNow: () => void;
  onDelete: () => void;
}

interface ScheduleRowProps extends ScheduleRowActions {
  serverId: string;
  schedule: ScheduleSummary;
  /** Client-derived target line (agent title / project / shortened path). */
  targetLabel: string;
  /** Provider glyph, resolved from the schedule config or the target agent. */
  provider: string | null;
  /** Client-derived state — the single source for the badge and next-run copy. */
  state: ScheduleDerivedState;
  /** Host name, rendered when the list spans more than one host. */
  serverName?: string;
  /** True when a sole configured host or a specific filter already identifies the host. */
  singleHost?: boolean;
  pending?: ScheduleRowPending;
  readOnly?: boolean;
  isFirst: boolean;
  workspaceLink?: ScheduleRowWorkspaceLink;
}

function stateBadge(
  state: ScheduleDerivedState,
  t: TFunction,
): {
  label: string;
  variant: "success" | "error" | "muted";
} {
  switch (state) {
    case "active":
      return { label: t("schedules.status.active"), variant: "success" };
    case "paused":
      return { label: t("schedules.status.paused"), variant: "muted" };
    case "expired":
      return { label: t("schedules.status.expired"), variant: "muted" };
    case "finished":
      return { label: t("schedules.status.finished"), variant: "muted" };
    case "targetGone":
      return { label: t("schedules.status.targetGone"), variant: "error" };
  }
}

// Meta reads left-to-right as identity → history → future: how often, when it
// was created, when it last ran, and (only while it can still run) when it runs
// next. Status lives on the badge, never repeated here.
function buildMeta(
  schedule: ScheduleSummary,
  state: ScheduleDerivedState,
  serverName: string | undefined,
  singleHost: boolean,
  t: TFunction,
  locale: string,
): string {
  const parts = [
    formatCadence(schedule.cadence, t),
    t("schedules.meta.created", {
      time: formatScheduleTimeAgo(new Date(schedule.createdAt), t, locale),
    }),
    schedule.lastRunAt
      ? t("schedules.meta.lastRun", {
          time: formatScheduleTimeAgo(new Date(schedule.lastRunAt), t, locale),
        })
      : t("schedules.meta.neverRun"),
  ];
  if (state === "active") {
    const next = formatNextRun(schedule.nextRunAt, t);
    if (next) {
      parts.push(t("schedules.meta.nextRun", { time: next }));
    }
  }
  if (serverName && !singleHost) {
    parts.unshift(serverName);
  }
  return parts.join(" · ");
}

/** Small provider glyph. Reads the icon color off a StyleSheet object so the
 * dynamic component (getProviderIcon) stays compliant without useUnistyles. */
function ProviderGlyph({
  provider,
  serverId,
}: {
  provider: string | null;
  serverId: string;
}): ReactElement | null {
  if (!provider) {
    return null;
  }
  const Icon = getProviderIcon(provider, serverId);
  return <Icon size={PROVIDER_ICON_SIZE} color={styles.providerIcon.color} />;
}

/**
 * One schedule, rendered as a settings-style card row: provider glyph + title,
 * a muted secondary line (model · cadence · next run), a StatusBadge, a direct
 * active switch, and the kebab menu. Tapping the task opens the editor.
 *
 * Hover lives on the outer plain View: the inner Pressable owns
 * press, the sibling actions never open the editor, and the row background
 * highlights without reflow.
 */
export function ScheduleRow({
  serverId,
  schedule,
  targetLabel,
  provider,
  state,
  serverName,
  singleHost,
  pending,
  readOnly = false,
  isFirst,
  workspaceLink,
  onEdit,
  onPause,
  onResume,
  onRunNow,
  onDelete,
}: ScheduleRowProps): ReactElement {
  const { t, i18n } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const [isHovered, setIsHovered] = useState(false);
  const handlePointerEnter = useCallback(() => setIsHovered(true), []);
  const handlePointerLeave = useCallback(() => setIsHovered(false), []);

  const title = resolveScheduleTitle(schedule, t);
  const productName = scheduleProductName(t);
  const badge = stateBadge(state, t);
  const meta = buildMeta(
    schedule,
    state,
    serverName,
    singleHost ?? false,
    t,
    i18n.resolvedLanguage ?? i18n.language,
  );
  const canChangeStatus = state === "active" || state === "paused";
  const canRun = schedule.target.type === "new-agent" && canChangeStatus;
  const isPaused = schedule.status === "paused";
  const statusPending = Boolean(pending?.pause || pending?.resume);
  // The switch says active or paused, so the badge only speaks for states it cannot show.
  const hasSwitch = canChangeStatus && !readOnly;
  const handleToggle = (next: boolean) => (next ? onResume() : onPause());

  const rowStyle = useCallback(
    ({ pressed }: { pressed: boolean }): StyleProp<ViewStyle> => [
      styles.main,
      pressed && styles.rowPressed,
    ],
    [],
  );

  return (
    <View
      style={[
        settingsStyles.row,
        styles.row,
        isCompact && styles.rowCompact,
        !isFirst && settingsStyles.rowBorder,
        isHovered && !isCompact && styles.rowHovered,
      ]}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
    >
      <ScheduleRowMain
        schedule={schedule}
        workspaceLink={workspaceLink}
        style={rowStyle}
        readOnly={readOnly}
        accessibilityLabel={
          readOnly ? title : t("schedules.editNamed", { product: productName.toLowerCase(), title })
        }
        menuItems={
          <ScheduleMenuItems
            serverId={serverId}
            schedule={schedule}
            workspaceLink={workspaceLink}
            readOnly={readOnly}
            canChangeStatus={canChangeStatus}
            canRun={canRun}
            pending={pending}
            onEdit={onEdit}
            onPause={onPause}
            onResume={onResume}
            onRunNow={onRunNow}
            onDelete={onDelete}
          />
        }
        onEdit={onEdit}
      >
        <View style={styles.leading}>
          <ProviderGlyph provider={provider} serverId={serverId} />
        </View>
        <View style={styles.textGroup}>
          <Text style={settingsStyles.rowTitle} numberOfLines={1}>
            {title}
          </Text>
          <Text style={styles.target} numberOfLines={1}>
            {targetLabel}
          </Text>
          <Text style={settingsStyles.rowHint} numberOfLines={1}>
            {meta}
          </Text>
        </View>
      </ScheduleRowMain>
      <View style={styles.trailing}>
        {hasSwitch ? (
          <Switch
            value={!isPaused}
            onValueChange={handleToggle}
            disabled={Boolean(pending?.delete) || statusPending}
            accessibilityLabel={t("schedules.activeToggle", { title })}
            testID={`schedule-toggle-status-${schedule.id}`}
          />
        ) : (
          <StatusBadge label={badge.label} variant={badge.variant} />
        )}
        {!readOnly ? (
          <ScheduleKebabMenu
            schedule={schedule}
            serverId={serverId}
            workspaceLink={workspaceLink}
            canChangeStatus={canChangeStatus}
            canRun={canRun}
            pending={pending}
            onEdit={onEdit}
            onPause={onPause}
            onResume={onResume}
            onRunNow={onRunNow}
            onDelete={onDelete}
          />
        ) : null}
      </View>
    </View>
  );
}

const editLeading = <ThemedPencil size={MENU_ICON_SIZE} uniProps={mutedIconColorMapping} />;
const pauseLeading = <ThemedPause size={MENU_ICON_SIZE} uniProps={mutedIconColorMapping} />;
const resumeLeading = <ThemedPlay size={MENU_ICON_SIZE} uniProps={mutedIconColorMapping} />;
const runLeading = <ThemedRotateCw size={MENU_ICON_SIZE} uniProps={mutedIconColorMapping} />;
const deleteLeading = <ThemedTrash2 size={MENU_ICON_SIZE} uniProps={destructiveIconColorMapping} />;

function ScheduleExecutionMenuItems({
  schedule,
  canChangeStatus,
  canRun,
  pending,
  onPause,
  onResume,
  onRunNow,
}: Pick<ScheduleRowProps, "schedule" | "pending" | "onPause" | "onResume" | "onRunNow"> & {
  canChangeStatus: boolean;
  canRun: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const statusDisabled =
    !canChangeStatus || Boolean(pending?.pause || pending?.resume || pending?.delete);

  let cadenceAction: ReactElement;
  if (schedule.status === "paused") {
    cadenceAction = (
      <DropdownMenuItem
        leading={resumeLeading}
        disabled={statusDisabled}
        status={pending?.resume ? "pending" : "idle"}
        pendingLabel={t("schedules.resuming")}
        onSelect={onResume}
        testID={`schedule-menu-resume-${schedule.id}`}
      >
        {t("schedules.resume")}
      </DropdownMenuItem>
    );
  } else {
    cadenceAction = (
      <DropdownMenuItem
        leading={pauseLeading}
        disabled={statusDisabled}
        status={pending?.pause ? "pending" : "idle"}
        pendingLabel={t("schedules.pausing")}
        onSelect={onPause}
        testID={`schedule-menu-pause-${schedule.id}`}
      >
        {t("schedules.pause")}
      </DropdownMenuItem>
    );
  }

  return (
    <>
      {cadenceAction}
      {schedule.target.type === "new-agent" ? (
        <DropdownMenuItem
          leading={runLeading}
          disabled={!canRun || Boolean(pending?.pause || pending?.resume || pending?.delete)}
          status={pending?.runNow ? "pending" : "idle"}
          pendingLabel={t("common.states.starting")}
          onSelect={onRunNow}
          testID={`schedule-menu-run-${schedule.id}`}
        >
          {t("schedules.runNow")}
        </DropdownMenuItem>
      ) : null}
    </>
  );
}

function renderKebabTriggerIcon({ hovered }: { hovered?: boolean }): ReactElement {
  return (
    <ThemedKebab
      size={MENU_ICON_SIZE}
      uniProps={hovered ? foregroundIconColorMapping : mutedIconColorMapping}
    />
  );
}

type ScheduleMenuProps = Pick<
  ScheduleRowProps,
  | "serverId"
  | "schedule"
  | "workspaceLink"
  | "pending"
  | "onEdit"
  | "onPause"
  | "onResume"
  | "onRunNow"
  | "onDelete"
> & {
  canChangeStatus: boolean;
  canRun: boolean;
};

/**
 * The row's whole menu, shared by the kebab and the right click / long press menu: the
 * workspace jumps first, then the schedule's own actions, which a read-only row leaves out.
 */
function ScheduleMenuItems({
  readOnly = false,
  ...props
}: ScheduleMenuProps & { readOnly?: boolean }): ReactElement {
  const { t } = useTranslation();
  const { schedule, pending, onEdit, onDelete } = props;
  const productNameLower = scheduleProductName(t).toLowerCase();
  return (
    <>
      {props.workspaceLink ? (
        <ScheduleWorkspaceMenuItems
          serverId={props.serverId}
          scheduleId={schedule.id}
          link={props.workspaceLink}
        />
      ) : null}
      {props.workspaceLink && !readOnly ? <DropdownMenuSeparator /> : null}
      {readOnly ? null : (
        <>
          <DropdownMenuItem
            leading={editLeading}
            onSelect={onEdit}
            testID={`schedule-menu-edit-${schedule.id}`}
          >
            {t("schedules.edit", { product: productNameLower })}
          </DropdownMenuItem>
          <ScheduleExecutionMenuItems
            schedule={schedule}
            canChangeStatus={props.canChangeStatus}
            canRun={props.canRun}
            pending={pending}
            onPause={props.onPause}
            onResume={props.onResume}
            onRunNow={props.onRunNow}
          />
          <DropdownMenuSeparator />
          <DropdownMenuItem
            leading={deleteLeading}
            destructive
            status={pending?.delete ? "pending" : "idle"}
            pendingLabel={t("schedules.deleting")}
            onSelect={onDelete}
            testID={`schedule-menu-delete-${schedule.id}`}
          >
            {t("schedules.delete", { product: productNameLower })}
          </DropdownMenuItem>
        </>
      )}
    </>
  );
}

const showInWorkspaceLeading = (
  <ThemedCalendarClock size={MENU_ICON_SIZE} uniProps={mutedIconColorMapping} />
);
const openSessionLeading = (
  <ThemedMessageSquare size={MENU_ICON_SIZE} uniProps={mutedIconColorMapping} />
);

function ScheduleWorkspaceMenuItems({
  serverId,
  scheduleId,
  link,
}: {
  serverId: string;
  scheduleId: string;
  link: ScheduleRowWorkspaceLink;
}): ReactElement {
  const { t } = useTranslation();
  const { workspaceId, targetAgentId } = link;
  const showInWorkspace = useCallback(() => {
    if (!workspaceId) return;
    navigateToWorkspace({ serverId, workspaceId, target: { kind: "schedule", scheduleId } });
  }, [serverId, workspaceId, scheduleId]);
  const openTargetSession = useCallback(() => {
    if (!targetAgentId) return;
    navigateToAgent({ serverId, agentId: targetAgentId, workspaceId: workspaceId ?? undefined });
  }, [serverId, targetAgentId, workspaceId]);
  return (
    <>
      <OpenWorkspaceMenuItems
        surface="dropdown"
        serverId={serverId}
        workspaceId={workspaceId}
        testIDPrefix={`schedule-menu-${scheduleId}`}
      />
      {workspaceId ? (
        <DropdownMenuItem
          leading={showInWorkspaceLeading}
          onSelect={showInWorkspace}
          testID={`schedule-menu-show-in-workspace-${scheduleId}`}
        >
          {t("schedules.openInWorkspace")}
        </DropdownMenuItem>
      ) : null}
      {targetAgentId ? (
        <DropdownMenuItem
          leading={openSessionLeading}
          onSelect={openTargetSession}
          testID={`schedule-menu-open-target-${scheduleId}`}
        >
          {t("schedules.openTargetSession")}
        </DropdownMenuItem>
      ) : null}
    </>
  );
}

/**
 * The row's pressable body. With a workspace link it also opens the row menu on right click
 * (wide layouts) or long press (phones); without one it stays a plain press target.
 */
function ScheduleRowMain({
  schedule,
  workspaceLink,
  style,
  readOnly,
  accessibilityLabel,
  menuItems,
  onEdit,
  children,
}: {
  schedule: ScheduleSummary;
  workspaceLink?: ScheduleRowWorkspaceLink;
  style: (state: { pressed: boolean }) => StyleProp<ViewStyle>;
  readOnly: boolean;
  accessibilityLabel: string;
  menuItems: ReactElement;
  onEdit: () => void;
  children: ReactNode;
}): ReactElement {
  const testID = `schedule-row-${schedule.id}`;
  if (!workspaceLink) {
    return (
      <Pressable
        style={style}
        onPress={onEdit}
        disabled={readOnly}
        accessibilityRole={readOnly ? undefined : "button"}
        accessibilityLabel={accessibilityLabel}
        testID={testID}
      >
        {children}
      </Pressable>
    );
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger
        style={style}
        // Read-only rows cannot be edited, but they still open their workspace menu.
        onPress={readOnly ? undefined : onEdit}
        accessibilityRole={readOnly ? undefined : "button"}
        accessibilityLabel={accessibilityLabel}
        testID={testID}
      >
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent align="start" width={240} testID={`schedule-context-menu-${schedule.id}`}>
        {menuItems}
      </ContextMenuContent>
    </ContextMenu>
  );
}

function ScheduleKebabMenu(props: ScheduleMenuProps): ReactElement {
  const { t } = useTranslation();
  const productName = scheduleProductName(t);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        hitSlop={8}
        style={kebabTriggerStyle}
        accessibilityRole={isNative ? "button" : undefined}
        accessibilityLabel={t("schedules.actions", { product: productName })}
        testID={`schedule-kebab-${props.schedule.id}`}
      >
        {renderKebabTriggerIcon}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" width={220}>
        <ScheduleMenuItems {...props} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function kebabTriggerStyle({
  hovered = false,
}: PressableStateCallbackType & { hovered?: boolean }) {
  return [styles.kebabTrigger, hovered && styles.kebabTriggerHovered];
}

const styles = StyleSheet.create((theme) => ({
  // Static color holder for the dynamic provider icon (compliant idiom).
  providerIcon: {
    color: theme.colors.foregroundMuted,
  },
  row: {
    gap: theme.spacing[3],
  },
  rowCompact: {
    flexDirection: "column",
    alignItems: "stretch",
  },
  rowHovered: {
    backgroundColor: theme.colors.surface2,
  },
  rowPressed: {
    backgroundColor: theme.colors.surface3,
  },
  main: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[3],
  },
  leading: {
    width: PROVIDER_ICON_SIZE,
    height: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  textGroup: {
    flex: 1,
    minWidth: 0,
  },
  target: {
    marginTop: theme.spacing[1],
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  trailing: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: theme.spacing[2],
  },
  kebabTrigger: {
    padding: theme.spacing[1],
    borderRadius: theme.borderRadius.base,
  },
  kebabTriggerHovered: {
    backgroundColor: theme.colors.surface2,
  },
}));
