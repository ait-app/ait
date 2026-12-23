import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Pressable,
  StyleSheet as RNStyleSheet,
  Text,
  View,
  type PressableStateCallbackType,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { CalendarCheck2, ChevronDown, Clock3, Pencil, TimerReset, X } from "lucide-react-native";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import {
  foregroundIconColorMapping,
  mutedIconColorMapping,
  statusSuccessIconColorMapping,
  statusWarningIconColorMapping,
} from "@/components/ui/icon-color";
import { StatusBadge } from "@/components/ui/status-badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { COMPACT_FORM_FACTOR_WIDTH, useIsCompactFormFactor } from "@/constants/layout";
import { isWeb } from "@/constants/platform";
import { useContainerWidthBelow } from "@/hooks/use-container-width";
import { useScheduleMutations } from "@/hooks/use-schedule-mutations";
import { canManageBackgroundTasks } from "@/hosts/background-task-access";
import { useHostRuntimeIsConnected, useHosts } from "@/runtime/host-runtime";
import { formatLocalDateTime, parseLocalDateTime } from "@/schedules/schedule-date-time";
import { useWorkspaceSchedules } from "@/schedules/use-workspace-schedules";
import { ICON_SIZE } from "@/styles/theme";
import { getDeviceTimeZone } from "@/utils/device-timezone";
import { toErrorMessage } from "@/utils/error-messages";
import { formatDuration } from "@/utils/time";
import { formatProviderLabel } from "./agent-panel-subtitle";

const ThemedCalendarCheck2 = withUnistyles(CalendarCheck2);
const ThemedChevronDown = withUnistyles(ChevronDown);
const ThemedPencil = withUnistyles(Pencil);
const ThemedTimerReset = withUnistyles(TimerReset);
const ThemedX = withUnistyles(X);

const CARD_ENTER_DURATION_MS = 220;
const CARD_ENTER_OFFSET_PX = 6;
const SECTION_REVEAL_DURATION_MS = 180;
const SECTION_REVEAL_OFFSET_PX = -4;
const COMPACT_REVEAL_DURATION_MS = 160;
const COMPACT_REVEAL_OFFSET_PX = -3;
const CHEVRON_ROTATE_DURATION_MS = 180;

const plainStyles = RNStyleSheet.create({
  cardHost: {
    width: "100%",
    alignItems: "center",
  },
});

// Providers may still reject requests just after their advertised reset.
const RESET_GRACE_MS = 2 * 60_000;

const failureSchema = z.object({
  id: z.guid(),
  resetsAt: z.iso.datetime({ offset: true }).nullish(),
  window: z.string().max(8).nullish(),
});

interface Props {
  serverId: string;
  agentId: string;
  workspaceId: string;
  provider: string;
  focused: boolean;
  failure?: unknown;
}

function localTimeLabel(iso: string, now: number) {
  const value = formatLocalDateTime(iso);
  const date = new Date(iso);
  const today = new Date(now);
  if (date.toDateString() === today.toDateString()) return value.slice(-5);
  if (date.getFullYear() === today.getFullYear()) return value.slice(5);
  return value;
}

function titleRowStyle({ pressed }: PressableStateCallbackType) {
  return [styles.titleRow, pressed && styles.titleRowPressed];
}

function iconActionStyle({
  hovered = false,
  pressed = false,
}: PressableStateCallbackType & { hovered?: boolean }) {
  return [styles.iconAction, (hovered || pressed) && styles.iconActionActive];
}

function compactIconActionStyle({
  hovered = false,
  pressed = false,
}: PressableStateCallbackType & { hovered?: boolean }) {
  return [
    styles.iconAction,
    styles.iconActionCompact,
    (hovered || pressed) && styles.iconActionActive,
  ];
}

function RevealSection({
  children,
  offset = CARD_ENTER_OFFSET_PX,
  duration = CARD_ENTER_DURATION_MS,
  style,
}: {
  children: ReactNode;
  offset?: number;
  duration?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const reduceMotion = useReducedMotion();
  const progress = useSharedValue(reduceMotion ? 1 : 0);

  useEffect(() => {
    if (reduceMotion) {
      progress.value = 1;
      return;
    }
    progress.value = withTiming(1, { duration, easing: Easing.out(Easing.cubic) });
    return () => cancelAnimation(progress);
  }, [duration, progress, reduceMotion]);

  const animatedStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ translateY: (1 - progress.value) * offset }],
  }));

  const containerStyle = useMemo(
    () => (style ? [style, animatedStyle] : animatedStyle),
    [animatedStyle, style],
  );

  return <Animated.View style={containerStyle}>{children}</Animated.View>;
}

function Disclosure({
  title,
  expanded,
  toggle,
}: {
  title: string;
  expanded: boolean;
  toggle: () => void;
}) {
  const reduceMotion = useReducedMotion();
  const rotation = useSharedValue(expanded ? 180 : 0);

  useEffect(() => {
    const target = expanded ? 180 : 0;
    if (reduceMotion || rotation.value === target) {
      rotation.value = target;
      return;
    }
    rotation.value = withTiming(target, {
      duration: CHEVRON_ROTATE_DURATION_MS,
      easing: Easing.out(Easing.cubic),
    });
    return () => cancelAnimation(rotation);
  }, [expanded, reduceMotion, rotation]);

  const chevronStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${rotation.value}deg` }],
  }));
  const webExpandedProps = isWeb ? ({ "aria-expanded": expanded } as const) : null;
  return (
    <Pressable
      {...webExpandedProps}
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      onPress={toggle}
      style={titleRowStyle}
      hitSlop={4}
    >
      {({ hovered }: PressableStateCallbackType & { hovered?: boolean }) => (
        <>
          <Text style={styles.caption}>{title}</Text>
          <Animated.View style={chevronStyle}>
            <ThemedChevronDown
              size={ICON_SIZE.sm}
              uniProps={hovered ? foregroundIconColorMapping : mutedIconColorMapping}
            />
          </Animated.View>
        </>
      )}
    </Pressable>
  );
}

// The original diagnosis stays with its turn. Actions stay next to the composer.
export function QuotaFailureNotice({ message }: { message: string }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  return (
    <View style={styles.history}>
      <Disclosure
        title={t("agentPanel.quotaResume.paused")}
        expanded={expanded}
        toggle={() => setExpanded(!expanded)}
      />
      {expanded ? (
        <RevealSection offset={COMPACT_REVEAL_OFFSET_PX} duration={COMPACT_REVEAL_DURATION_MS}>
          <Text style={styles.caption} selectable>
            {message}
          </Text>
        </RevealSection>
      ) : null}
    </View>
  );
}

export function QuotaResume(props: Props) {
  const { t } = useTranslation();
  const hosts = useHosts();
  const connected = useHostRuntimeIsConnected(props.serverId);
  const host = hosts.find((entry) => entry.serverId === props.serverId);
  const parsed = failureSchema.safeParse(props.failure);
  if (
    !props.focused ||
    !parsed.success ||
    !connected ||
    !props.workspaceId ||
    !canManageBackgroundTasks(host ?? props.serverId)
  ) {
    return null;
  }
  return (
    <View style={styles.rail}>
      <ResumeOffer
        key={parsed.data.id}
        {...props}
        title={t("agentPanel.quotaResume.title", { provider: formatProviderLabel(props.provider) })}
        failure={parsed.data}
      />
    </View>
  );
}

function ResumeOffer({
  serverId,
  workspaceId,
  agentId,
  failure,
  title,
}: Props & { failure: z.infer<typeof failureSchema>; title: string }) {
  const { t } = useTranslation();
  const isCompactFormFactor = useIsCompactFormFactor();
  const { onLayout: onCardLayout, isBelow: isCompact } = useContainerWidthBelow(
    COMPACT_FORM_FACTOR_WIDTH,
    { initialIsBelow: isCompactFormFactor },
  );
  const schedules = useWorkspaceSchedules(serverId, workspaceId);
  const { createSchedule, deleteSchedule } = useScheduleMutations({ serverId });
  const [now, setNow] = useState(Date.now);
  const [custom, setCustom] = useState(false);
  const reset = failure.resetsAt ? Date.parse(failure.resetsAt) : null;
  const autoResumeAt = reset === null ? null : reset + RESET_GRACE_MS;
  const canUseReset = autoResumeAt !== null && autoResumeAt > now;
  const [localTime, setLocalTime] = useState(() =>
    canUseReset
      ? formatLocalDateTime(new Date(Math.ceil(autoResumeAt / 60_000) * 60_000).toISOString())
      : "",
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scheduled = schedules.data?.find(
    (task) =>
      task.quotaFailureId === failure.id &&
      task.target.type === "agent" &&
      task.target.agentId === agentId &&
      task.status !== "completed",
  );
  const next = scheduled?.nextRunAt;
  const editing = !scheduled && (custom || !canUseReset);
  const planned =
    !editing && canUseReset ? new Date(autoResumeAt).toISOString() : parseLocalDateTime(localTime);
  const valid = Boolean(planned && Date.parse(planned) > now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  let cardTitle = title;
  let subtitle: string | null = null;
  if (scheduled) {
    if (!next) {
      cardTitle = t("agentPanel.quotaResume.scheduled");
      subtitle = t("schedules.status.paused");
    } else if (Date.parse(next) <= now) {
      cardTitle = t("schedules.timeline.due");
    } else {
      cardTitle = t("agentPanel.quotaResume.scheduledAt", { time: localTimeLabel(next, now) });
      subtitle = t("agentPanel.quotaResume.waiting", {
        remaining: formatDuration(Date.parse(next) - now),
      });
    }
  } else if (failure.resetsAt && reset !== null) {
    subtitle =
      reset <= now
        ? t("providerUsage.resetTimePassed")
        : t("agentPanel.quotaResume.reset", {
            time: localTimeLabel(failure.resetsAt, now),
            remaining: formatDuration(reset - now),
          });
  }

  const submit = async () => {
    if (busy || (!scheduled && (!planned || Date.parse(planned) <= Date.now()))) return;
    setBusy(true);
    setError(null);
    try {
      if (scheduled) {
        await deleteSchedule(scheduled.id);
      } else if (planned) {
        await createSchedule({
          workspaceId,
          name: t("agentPanel.quotaResume.name"),
          prompt: t("agentPanel.quotaResume.prompt"),
          quotaFailureId: failure.id,
          cadence: { type: "once", at: planned },
          target: { type: "agent", agentId },
          maxRuns: 1,
        });
      }
      setCustom(false);
    } catch (cause) {
      setError(toErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const StatusIcon = scheduled ? ThemedCalendarCheck2 : ThemedTimerReset;
  const statusIconColor = scheduled ? statusSuccessIconColorMapping : statusWarningIconColorMapping;
  const confirmLabel =
    valid && planned
      ? t("agentPanel.quotaResume.confirmAt", { time: localTimeLabel(planned, now) })
      : t("agentPanel.quotaResume.confirm");
  const toggleLabel = custom ? t("common.actions.back") : t("agentPanel.quotaResume.custom");
  const actions = !schedules.data ? (
    schedules.isError ? (
      <Button
        variant="outline"
        size="sm"
        style={isCompact ? styles.fullWidthAction : styles.wideAction}
        onPress={() => void schedules.refetch()}
      >
        {t("schedules.loadError")} · {t("common.actions.retry")}
      </Button>
    ) : null
  ) : scheduled ? (
    <Button
      variant="outline"
      size="sm"
      style={isCompact ? styles.fullWidthAction : styles.wideAction}
      loading={busy}
      onPress={submit}
    >
      {t("agentPanel.quotaResume.cancel")}
    </Button>
  ) : (
    <View style={[styles.actions, isCompact && styles.actionsCompact]}>
      {canUseReset ? (
        <Tooltip delayDuration={300} enabledOnDesktop enabledOnMobile={false}>
          <TooltipTrigger
            accessibilityRole="button"
            accessibilityLabel={toggleLabel}
            disabled={busy}
            hitSlop={4}
            onPress={() => {
              setCustom(!custom);
              setError(null);
            }}
            style={isCompact ? compactIconActionStyle : iconActionStyle}
          >
            {({ hovered }: PressableStateCallbackType & { hovered?: boolean }) => {
              const Icon = custom ? ThemedX : ThemedPencil;
              return (
                <Icon
                  size={ICON_SIZE.sm}
                  uniProps={hovered ? foregroundIconColorMapping : mutedIconColorMapping}
                />
              );
            }}
          </TooltipTrigger>
          <TooltipContent side="top">
            <Text style={styles.tooltipText}>{toggleLabel}</Text>
          </TooltipContent>
        </Tooltip>
      ) : null}
      <Button
        size="sm"
        variant="default"
        leftIcon={Clock3}
        style={isCompact ? styles.primaryActionCompact : undefined}
        textStyle={styles.confirmLabel}
        disabled={!valid || busy}
        loading={busy}
        onPress={submit}
      >
        {confirmLabel}
      </Button>
    </View>
  );
  return (
    <RevealSection
      offset={CARD_ENTER_OFFSET_PX}
      duration={CARD_ENTER_DURATION_MS}
      style={plainStyles.cardHost}
    >
      <View style={styles.card} testID="quota-resume-card" onLayout={onCardLayout}>
        <View style={[styles.row, isCompact && styles.rowCompact]} testID="quota-resume-header">
          <View style={[styles.summary, !isCompact && styles.summaryWide]}>
            <View style={styles.icon}>
              <StatusIcon size={ICON_SIZE.md} uniProps={statusIconColor} />
            </View>
            <View style={styles.copy}>
              <View style={styles.headerRow}>
                <Text style={styles.title}>{cardTitle}</Text>
                {!scheduled && failure.window ? <StatusBadge label={failure.window} /> : null}
              </View>
              {subtitle ? <Text style={styles.caption}>{subtitle}</Text> : null}
            </View>
          </View>
          {!editing ? actions : null}
        </View>
        {editing ? (
          <RevealSection offset={SECTION_REVEAL_OFFSET_PX} duration={SECTION_REVEAL_DURATION_MS}>
            <View style={[styles.edit, isCompact && styles.editCompact]} testID="quota-resume-edit">
              <View style={[styles.field, !isCompact && styles.fieldWide]}>
                <Field
                  label={t("schedules.cadence.localTime", { timezone: getDeviceTimeZone() })}
                  error={
                    localTime && !valid
                      ? t(planned ? "schedules.form.futureTime" : "schedules.form.invalidDateTime")
                      : null
                  }
                >
                  <FormTextInput
                    size="sm"
                    accessibilityLabel={t("agentPanel.quotaResume.custom")}
                    initialValue={localTime}
                    placeholder="YYYY-MM-DD HH:mm"
                    autoCapitalize="none"
                    autoCorrect={false}
                    onChangeText={setLocalTime}
                  />
                </Field>
              </View>
              {actions}
            </View>
          </RevealSection>
        ) : null}
        {error ? (
          <RevealSection offset={COMPACT_REVEAL_OFFSET_PX} duration={COMPACT_REVEAL_DURATION_MS}>
            <Text style={styles.error}>{error}</Text>
          </RevealSection>
        ) : null}
      </View>
    </RevealSection>
  );
}

const styles = StyleSheet.create((theme) => ({
  rail: {
    width: "100%",
    alignItems: "center",
    paddingHorizontal: theme.spacing[4],
    paddingBottom: theme.spacing[2],
  },
  card: {
    width: "100%",
    maxWidth: theme.contentMaxWidth,
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[3],
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.borderAccent,
    backgroundColor: theme.colors.surface1,
    borderRadius: theme.borderRadius["2xl"],
    gap: theme.spacing[3],
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[3],
  },
  rowCompact: {
    flexDirection: "column",
    alignItems: "stretch",
  },
  summary: {
    flexDirection: "row",
    alignItems: "center",
    minWidth: 0,
    gap: theme.spacing[3],
  },
  summaryWide: {
    flex: 1,
  },
  copy: {
    flex: 1,
    minWidth: 0,
    gap: theme.spacing[1],
  },
  headerRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: theme.spacing[2],
    rowGap: theme.spacing[1],
  },
  icon: {
    width: 36,
    height: 36,
    flexShrink: 0,
    borderRadius: theme.borderRadius.full,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.surface2,
  },
  history: { gap: theme.spacing[2] },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: theme.spacing[2],
    borderRadius: theme.borderRadius.base,
    outlineWidth: 0,
    outlineColor: "transparent",
  },
  titleRowPressed: {
    opacity: 0.8,
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
    flexShrink: 1,
    fontVariant: ["tabular-nums"],
  },
  caption: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 18,
    flexShrink: 1,
    fontVariant: ["tabular-nums"],
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: theme.spacing[2],
    flexShrink: 0,
  },
  actionsCompact: {
    width: "100%",
  },
  wideAction: {
    flexShrink: 0,
  },
  fullWidthAction: {
    width: "100%",
  },
  primaryActionCompact: {
    flex: 1,
  },
  confirmLabel: {
    fontVariant: ["tabular-nums"],
  },
  iconAction: {
    width: 32,
    height: 32,
    flexShrink: 0,
    borderRadius: theme.borderRadius.md,
    alignItems: "center",
    justifyContent: "center",
    outlineWidth: 0,
    outlineColor: "transparent",
  },
  iconActionCompact: {
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface2,
  },
  iconActionActive: {
    backgroundColor: theme.colors.interactionHighlight,
  },
  tooltipText: {
    color: theme.colors.popoverForeground,
    fontSize: theme.fontSize.sm,
  },
  edit: {
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "space-between",
    gap: theme.spacing[3],
  },
  editCompact: {
    flexDirection: "column",
    alignItems: "stretch",
  },
  field: {
    minWidth: 0,
  },
  fieldWide: {
    flex: 1,
  },
  error: { color: theme.colors.statusDanger, fontSize: theme.fontSize.sm },
}));
