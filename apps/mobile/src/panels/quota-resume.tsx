import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { Clock3 } from "lucide-react-native";
import { z } from "zod";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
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
}

export function QuotaResume({ failure, ...props }: Props & { failure: unknown }) {
  const hosts = useHosts();
  const connected = useHostRuntimeIsConnected(props.serverId);
  const host = hosts.find((entry) => entry.serverId === props.serverId);
  const parsed = failureSchema.safeParse(failure);
  if (!parsed.success || !props.workspaceId || !canManageBackgroundTasks(host ?? props.serverId)) {
    return null;
  }
  return (
    <ResumeOffer
      key={parsed.data.id}
      {...props}
      focused={connected && props.focused}
      failure={parsed.data}
    />
  );
}

function ResumeOffer({
  serverId,
  workspaceId,
  agentId,
  provider,
  failure,
  focused,
}: Props & { failure: z.infer<typeof failureSchema> }) {
  const { t } = useTranslation();
  const schedules = useWorkspaceSchedules(serverId, workspaceId, focused);
  const { createSchedule, deleteSchedule } = useScheduleMutations({ serverId });
  const [now, setNow] = useState(Date.now);
  const reset = failure.resetsAt ? Date.parse(failure.resetsAt) : null;
  const [open, setOpen] = useState<boolean>();
  const [custom, setCustom] = useState(reset === null || reset <= now);
  const [localTime, setLocalTime] = useState(() =>
    reset && reset > now
      ? formatLocalDateTime(new Date(Math.ceil(reset / 60000) * 60000).toISOString())
      : "",
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const matching = schedules.data?.filter(
    (task) =>
      task.quotaFailureId === failure.id &&
      task.target.type === "agent" &&
      task.target.agentId === agentId,
  );
  const scheduled = matching?.find((task) => task.status !== "completed");
  const visible =
    focused && !scheduled && (open ?? (matching?.length === 0 && (reset === null || reset > now)));
  const next = scheduled?.nextRunAt;
  const showCountdown = focused && (visible || Boolean(next));
  useEffect(() => {
    if (!showCountdown) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [showCountdown]);

  if (!focused) return null;
  if (!matching) {
    return schedules.isError ? (
      <Button variant="ghost" size="sm" onPress={() => void schedules.refetch()}>
        {t("schedules.loadError")} · {t("common.actions.retry")}
      </Button>
    ) : null;
  }
  const title = t("agentPanel.quotaResume.title", { provider: formatProviderLabel(provider) });
  const planned = custom ? parseLocalDateTime(localTime) : failure.resetsAt;
  const valid = planned && Date.parse(planned) > now;
  const remaining = (at: number) =>
    at <= now ? t("schedules.timeline.due") : formatDuration(at - now);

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
      setOpen(false);
    } catch (cause) {
      setError(toErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.container}>
      {scheduled ? (
        <View style={styles.row}>
          <Text style={styles.summary}>
            {next
              ? t("agentPanel.quotaResume.waiting", {
                  time: formatLocalDateTime(next),
                  remaining: remaining(Date.parse(next)),
                })
              : t("schedules.status.paused")}
          </Text>
          <Button size="sm" variant="outline" loading={busy} onPress={submit}>
            {t("agentPanel.quotaResume.cancel")}
          </Button>
        </View>
      ) : (
        <View style={styles.row}>
          <Text style={styles.summary}>{title}</Text>
          <Button
            size="sm"
            leftIcon={Clock3}
            onPress={() => {
              setError(null);
              setOpen(true);
            }}
          >
            {t("agentPanel.quotaResume.name")}
          </Button>
        </View>
      )}
      {!visible && error ? <Text style={styles.error}>{error}</Text> : null}
      <AdaptiveModalSheet
        visible={visible}
        header={{ title }}
        onClose={() => {
          if (!busy) {
            setOpen(false);
            setError(null);
          }
        }}
        desktopMaxWidth={460}
        testID="quota-resume-dialog"
      >
        <View style={styles.body}>
          {reset !== null && reset > now ? (
            <View style={styles.timeBox}>
              <Text style={styles.muted}>
                {[failure.window, t("agentPanel.quotaResume.reset")].filter(Boolean).join(" · ")}
              </Text>
              <Text style={styles.clock}>
                {formatLocalDateTime(failure.resetsAt)} · {remaining(reset)}
              </Text>
            </View>
          ) : (
            <Text style={styles.muted}>
              {reset ? t("providerUsage.resetTimePassed") : t("agentPanel.quotaResume.unknown")}
            </Text>
          )}
          <Text style={styles.description}>{t("agentPanel.quotaResume.description")}</Text>
          {custom || !reset || reset <= now ? (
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
                onChangeText={(value) => {
                  setCustom(true);
                  setLocalTime(value);
                }}
              />
            </Field>
          ) : null}
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <Button
            variant="default"
            leftIcon={Clock3}
            disabled={!valid || busy}
            loading={busy}
            onPress={submit}
          >
            {t("agentPanel.quotaResume.confirm")}
          </Button>
          <View style={styles.actions}>
            <Button size="sm" variant="ghost" disabled={busy} onPress={() => setOpen(false)}>
              {t("agentPanel.quotaResume.dismiss")}
            </Button>
            {reset && reset > now ? (
              <Button size="sm" variant="ghost" disabled={busy} onPress={() => setCustom(!custom)}>
                {custom ? t("common.actions.back") : t("agentPanel.quotaResume.custom")}
              </Button>
            ) : null}
          </View>
        </View>
      </AdaptiveModalSheet>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: { paddingHorizontal: theme.spacing[4], paddingVertical: theme.spacing[2] },
  row: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  actions: { flexDirection: "row", justifyContent: "space-between", flexWrap: "wrap" },
  body: { gap: theme.spacing[3] },
  summary: { flex: 1, color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  timeBox: {
    padding: theme.spacing[4],
    gap: theme.spacing[1],
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.lg,
  },
  clock: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.lg,
    fontVariant: ["tabular-nums"],
  },
  description: { color: theme.colors.foreground, fontSize: theme.fontSize.base },
  muted: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  error: { color: theme.colors.destructive, fontSize: theme.fontSize.sm },
}));
