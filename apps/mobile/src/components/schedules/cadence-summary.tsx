import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { upcomingCronRuns } from "@/schedules/cron-upcoming";
import { describeCron, formatCadence, formatNextRun } from "@/utils/schedule-format";

const UPCOMING_RUN_COUNT = 5;

interface UpcomingRun {
  key: string;
  label: string;
  relative: string;
  local: string | null;
}

function computeUpcomingRuns(
  expression: string,
  timeZone: string,
  deviceTimeZone: string,
  t: TFunction,
  locale: string | undefined,
): UpcomingRun[] | null {
  const runs = upcomingCronRuns(expression, timeZone, new Date(), UPCOMING_RUN_COUNT);
  if (!runs) return null;
  try {
    const options: Intl.DateTimeFormatOptions = {
      month: "short",
      day: "numeric",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    };
    const zoned = new Intl.DateTimeFormat(locale, { ...options, timeZone });
    const local =
      deviceTimeZone && deviceTimeZone !== timeZone
        ? new Intl.DateTimeFormat(locale, { ...options, timeZone: deviceTimeZone })
        : null;
    return runs.map((run) => ({
      key: String(run.getTime()),
      label: zoned.format(run),
      relative: formatNextRun(run.toISOString(), t),
      local: local ? t("schedules.cadence.preview.local", { time: local.format(run) }) : null,
    }));
  } catch {
    return null;
  }
}

function SummaryCard({
  headline,
  headlineMono = false,
  subline,
  children,
}: {
  headline: string | null;
  headlineMono?: boolean;
  subline?: string | null;
  children?: React.ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.card} testID="cadence-cron-preview">
      <View style={styles.section}>
        <Text style={styles.eyebrow}>{t("schedules.cadence.preview.title")}</Text>
        {headline ? (
          <Text
            style={[styles.headline, headlineMono && styles.mono]}
            testID="cadence-cron-summary"
          >
            {headline}
          </Text>
        ) : null}
        {subline ? <Text style={styles.subline}>{subline}</Text> : null}
      </View>
      {children}
    </View>
  );
}

export interface CronSummaryProps {
  expression: string;
  timeZone: string;
  deviceTimeZone: string;
  /** Shown in place of the schedule when the settings below cannot produce one yet. */
  error: string | null;
  hints: string[];
}

/** The answer to "when will this run?", kept at the top so it updates while the user edits. */
export function CronSummary({
  expression,
  timeZone,
  deviceTimeZone,
  error,
  hints,
}: CronSummaryProps) {
  const { t, i18n } = useTranslation();
  if (error || !expression) {
    return (
      <View style={[styles.card, styles.cardInvalid]} testID="cadence-cron-invalid">
        <Text style={styles.eyebrow}>{t("schedules.cadence.preview.title")}</Text>
        {error ? <Text style={styles.error}>{error}</Text> : null}
      </View>
    );
  }
  const locale = i18n.resolvedLanguage;
  const described = describeCron({ type: "cron", expression, timezone: timeZone }, t, locale, {
    withTimezone: false,
  });
  const runs = computeUpcomingRuns(expression, timeZone, deviceTimeZone, t, locale);
  const next = runs?.[0];
  const subline = next
    ? `${timeZone} · ${t("schedules.cadence.preview.next", { time: next.label, relative: next.relative })}`
    : timeZone;

  return (
    <SummaryCard headline={described ?? expression} headlineMono={!described} subline={subline}>
      {runs ? (
        <View style={styles.section}>
          <Text style={styles.eyebrow}>{t("schedules.cadence.preview.upcoming")}</Text>
          {runs.length === 0 ? (
            <Text style={styles.warning} testID="cadence-cron-never">
              {t("schedules.cadence.preview.none")}
            </Text>
          ) : (
            <View style={styles.timeline}>
              {runs.map((run, index) => (
                <View key={run.key} style={styles.runRow} testID="cadence-cron-upcoming-run">
                  <View style={styles.rail}>
                    <View style={[styles.dot, index === 0 && styles.dotNext]} />
                    {index < runs.length - 1 ? <View style={styles.railLine} /> : null}
                  </View>
                  <View style={styles.runText}>
                    <Text style={[styles.runLabel, index === 0 && styles.runLabelNext]}>
                      {run.label}
                    </Text>
                    <Text style={styles.runMeta}>
                      {run.local ? `${run.relative} · ${run.local}` : run.relative}
                    </Text>
                  </View>
                </View>
              ))}
            </View>
          )}
        </View>
      ) : null}
      {hints.map((hint) => (
        <Text key={hint} style={styles.hint}>
          {hint}
        </Text>
      ))}
    </SummaryCard>
  );
}

export function IntervalSummary({ everyMs, error }: { everyMs: number; error: string | null }) {
  const { t } = useTranslation();
  if (error) {
    return (
      <View style={[styles.card, styles.cardInvalid]} testID="cadence-cron-invalid">
        <Text style={styles.eyebrow}>{t("schedules.cadence.preview.title")}</Text>
        <Text style={styles.error}>{error}</Text>
      </View>
    );
  }
  return (
    <SummaryCard
      headline={formatCadence({ type: "every", everyMs }, t)}
      subline={t("schedules.cadence.preview.intervalHint")}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  card: {
    gap: theme.spacing[4],
    padding: theme.spacing[4],
    borderRadius: theme.borderRadius.xl,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  cardInvalid: {
    gap: theme.spacing[1],
    borderColor: theme.colors.statusDanger,
  },
  section: {
    gap: theme.spacing[1],
  },
  eyebrow: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  headline: {
    fontSize: theme.fontSize.lg,
    fontWeight: theme.fontWeight.semibold,
    color: theme.colors.foreground,
  },
  mono: {
    fontFamily: theme.fontFamily.mono,
  },
  subline: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  timeline: {
    paddingTop: theme.spacing[1],
  },
  runRow: {
    flexDirection: "row",
    gap: theme.spacing[3],
  },
  rail: {
    width: 10,
    alignItems: "center",
    paddingTop: 5,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.foregroundMuted,
  },
  dotNext: {
    backgroundColor: theme.colors.accent,
  },
  railLine: {
    flex: 1,
    width: 2,
    marginTop: 2,
    backgroundColor: theme.colors.border,
  },
  runText: {
    flex: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: theme.spacing[2],
    paddingBottom: theme.spacing[2],
  },
  runLabel: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
    fontVariant: ["tabular-nums"],
  },
  runLabelNext: {
    fontWeight: theme.fontWeight.semibold,
  },
  runMeta: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  hint: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  warning: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.statusWarning,
  },
  error: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.statusDanger,
  },
}));
