import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { CalendarCheck2, ChevronDown, ChevronUp, Clock3, TimerReset } from "lucide-react-native";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { useScheduleMutations } from "@/hooks/use-schedule-mutations";
import { canManageBackgroundTasks } from "@/hosts/background-task-access";
import { useHostRuntimeIsConnected, useHosts } from "@/runtime/host-runtime";
import { formatLocalDateTime, parseLocalDateTime } from "@/schedules/schedule-date-time";
import { useWorkspaceSchedules } from "@/schedules/use-workspace-schedules";
import { getDeviceTimeZone } from "@/utils/device-timezone";
import { toErrorMessage } from "@/utils/error-messages";
import { formatDuration } from "@/utils/time";
import { formatProviderLabel } from "./agent-panel-subtitle";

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
  return new Date(iso).toDateString() === new Date(now).toDateString() ? value.slice(-5) : value;
}

function Disclosure({
  title,
  expanded,
  toggle,
  badge,
  quiet,
}: {
  title: string;
  expanded: boolean;
  toggle: () => void;
  badge?: string | null;
  quiet?: boolean;
}) {
  const { theme } = useUnistyles();
  const Chevron = expanded ? ChevronUp : ChevronDown;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      onPress={toggle}
      style={styles.titleRow}
      hitSlop={4}
    >
      <Text style={quiet ? styles.caption : styles.title}>{title}</Text>
      {badge ? <Text style={styles.badge}>{badge}</Text> : null}
      <Chevron
        size={14}
        color={quiet ? theme.colors.foregroundMuted : theme.colors.quotaResume.accent}
      />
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
        quiet
        title={t("agentPanel.quotaResume.paused")}
        expanded={expanded}
        toggle={() => setExpanded(!expanded)}
      />
      {expanded ? (
        <Text style={styles.caption} selectable>
          {message}
        </Text>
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
  const { theme } = useUnistyles();
  const palette = theme.colors.quotaResume;
  const schedules = useWorkspaceSchedules(serverId, workspaceId);
  const { createSchedule, deleteSchedule } = useScheduleMutations({ serverId });
  const [now, setNow] = useState(Date.now);
  const [expanded, setExpanded] = useState(false);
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
  const valid = planned && Date.parse(planned) > now;
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const remaining = (at: number) =>
    at <= now ? t("schedules.timeline.due") : formatDuration(at - now);

  function statusLine() {
    if (scheduled) {
      return next
        ? t("agentPanel.quotaResume.waiting", {
            time: localTimeLabel(next, now),
            remaining: remaining(Date.parse(next)),
          })
        : t("schedules.status.paused");
    }
    if (!failure.resetsAt || reset === null) return t("agentPanel.quotaResume.unknown");
    if (reset <= now) return t("providerUsage.resetTimePassed");
    return t("agentPanel.quotaResume.reset", {
      time: localTimeLabel(failure.resetsAt, now),
      remaining: remaining(reset),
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

  const StatusIcon = scheduled ? CalendarCheck2 : TimerReset;
  const actions = !schedules.data ? (
    schedules.isError ? (
      <Button variant="outline" size="sm" onPress={() => void schedules.refetch()}>
        {t("schedules.loadError")} · {t("common.actions.retry")}
      </Button>
    ) : null
  ) : scheduled ? (
    <Button
      variant="outline"
      size="sm"
      style={styles.cancel}
      textStyle={styles.actionLabel}
      loading={busy}
      onPress={submit}
    >
      {t("agentPanel.quotaResume.cancel")}
    </Button>
  ) : (
    <View style={styles.actions}>
      {canUseReset ? (
        <Button
          variant="ghost"
          textStyle={styles.actionLabel}
          size="sm"
          disabled={busy}
          onPress={() => {
            setCustom(!custom);
            setError(null);
          }}
        >
          {custom ? t("common.actions.back") : t("agentPanel.quotaResume.custom")}
        </Button>
      ) : null}
      <Button
        size="sm"
        variant="default"
        style={styles.confirm}
        textStyle={styles.confirmLabel}
        leftIcon={<Clock3 size={theme.iconSize.sm} color={palette.buttonText} />}
        accessibilityHint={t("agentPanel.quotaResume.description")}
        disabled={!valid || busy}
        loading={busy}
        onPress={submit}
      >
        {t("agentPanel.quotaResume.confirm")}
      </Button>
    </View>
  );
  return (
    <View style={styles.card} testID="quota-resume-card">
      <View style={styles.row}>
        <View style={styles.summary}>
          <View style={styles.icon}>
            <StatusIcon size={20} color={palette.accent} />
          </View>
          <View style={styles.copy}>
            <Disclosure
              title={scheduled ? t("agentPanel.quotaResume.scheduled") : title}
              badge={scheduled ? null : failure.window}
              expanded={expanded}
              toggle={() => setExpanded(!expanded)}
            />
            <Text style={[styles.caption, styles.hint]}>{statusLine()}</Text>
          </View>
        </View>
        {!editing ? actions : null}
      </View>
      {editing ? (
        <View style={styles.edit}>
          <View style={styles.field}>
            <Field
              label={t("schedules.cadence.localTime", { timezone: getDeviceTimeZone() })}
              error={
                localTime && !valid
                  ? t(planned ? "schedules.form.futureTime" : "schedules.form.invalidDateTime")
                  : null
              }
            >
              <FormTextInput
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
      ) : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {expanded ? (
        <View style={styles.details}>
          <Text style={[styles.caption, styles.hint]}>
            {t("agentPanel.quotaResume.description")}
          </Text>
        </View>
      ) : null}
    </View>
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
    borderWidth: 1,
    borderColor: theme.colors.quotaResume.border,
    backgroundColor: theme.colors.quotaResume.background,
    borderRadius: theme.borderRadius["2xl"],
    gap: theme.spacing[3],
  },
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: theme.spacing[3],
  },
  summary: {
    flexDirection: "row",
    alignItems: "center",
    flexBasis: 238,
    flexGrow: 1,
    flexShrink: 1,
    gap: theme.spacing[3],
  },
  copy: { flex: 1, gap: theme.spacing[1] },
  icon: {
    width: 40,
    height: 40,
    borderRadius: theme.borderRadius.full,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.quotaResume.chip,
  },
  confirm: {
    backgroundColor: theme.colors.quotaResume.button,
    borderColor: theme.colors.quotaResume.button,
  },
  confirmLabel: { color: theme.colors.quotaResume.buttonText },
  cancel: { borderColor: theme.colors.quotaResume.border },
  actionLabel: { color: theme.colors.quotaResume.accent },
  hint: { color: theme.colors.quotaResume.caption },
  history: { gap: theme.spacing[2] },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: theme.spacing[1.5],
  },
  title: {
    color: theme.colors.quotaResume.title,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
    flexShrink: 1,
  },
  badge: {
    color: theme.colors.quotaResume.accent,
    backgroundColor: theme.colors.quotaResume.chip,
    paddingHorizontal: theme.spacing[1.5],
    paddingVertical: 1,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    borderRadius: theme.borderRadius.base,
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
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: theme.spacing[2],
    flexShrink: 1,
  },
  details: {
    borderTopWidth: 1,
    borderColor: theme.colors.quotaResume.border,
    paddingTop: theme.spacing[3],
    gap: theme.spacing[1],
  },
  edit: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "flex-end",
    justifyContent: "flex-end",
    gap: theme.spacing[3],
  },
  field: { flexBasis: 224, flexGrow: 1, flexShrink: 1 },
  error: { color: theme.colors.destructive, fontSize: theme.fontSize.sm },
}));
