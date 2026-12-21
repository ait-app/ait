import { useState } from "react";
import { RotateCw } from "lucide-react-native";
import { Pressable, ScrollView, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CODE_SURFACE_DATASET } from "@/styles/code-surface";
import { Button } from "@/components/ui/button";
import { useToast } from "@/contexts/toast-context";
import { useSessionStore } from "@/stores/session-store";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { classifyCheck } from "@/git/check-presentation";
import { CheckPresentationIcon } from "@/git/check-presentation.view";
import { getCheckIdentity } from "./checks-section";
import { summarizeChecks } from "./checks-summary";
import type { PrPaneCheck, PrPaneData } from "./data";
import { checkData, type Handoff, type Summary, type Detail } from "./review-model";
import { useGithubText } from "./review-write";
import { Choice, ui, followLink } from "./review-ui";

export function useChecks({
  prNumber,
  serverId,
  cwd,
  data,
  summary,
  onRefresh,
  dispatch,
}: {
  serverId: string;
  cwd: string;
  data: PrPaneData;
  summary: Summary;
  prNumber?: number;
  onRefresh?: () => void;
  dispatch: (request: Handoff) => void;
}) {
  const client = useHostRuntimeClient(serverId);
  const supported = useSessionStore(
    (s) => s.sessions[serverId]?.serverInfo?.features?.checkoutPrRerun,
  );
  const query = useQueryClient();
  const toast = useToast();
  const tr = useGithubText();
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const checks = summarizeChecks(data.checks).groups.flatMap((group) => group.checks);
  const failed = checks.filter((check) => check.status === "failure");
  const canRerun = supported && (data.state === "open" || data.state === "draft");
  const options = (check: PrPaneCheck) => ({
    queryKey: [
      "pr-check",
      serverId,
      cwd,
      data.url,
      summary.headSha,
      getCheckIdentity(check),
      check.status,
    ],
    staleTime: 60_000,
    retry: false,
    queryFn: async (): Promise<Detail | null> => {
      if (!check.detailRef?.checkRunId || !data.repoOwner || !data.repoName) return null;
      if (!client) throw new Error(t("common.errors.daemonClientUnavailable"));
      const result = await client.checkoutForgeGetCheckDetails({
        cwd,
        repoOwner: data.repoOwner,
        repoName: data.repoName,
        changeRequestNumber: data.number,
        ...check.detailRef,
      });
      if (!result.success)
        throw new Error(result.error?.message ?? t("workspace.git.pr.reviewPage.unavailable"));
      return result.details;
    },
  });
  const fix = async (items: PrPaneCheck[]) => {
    if (busy) return;
    setBusy(true);
    try {
      const material: ReturnType<typeof checkData>[] = [];
      for (const check of items) {
        const details = await query.fetchQuery(options(check)).catch(() => null);
        material.push(checkData(check, details));
      }
      dispatch({ kind: "ci", items: material });
    } finally {
      setBusy(false);
    }
  };
  const retry = async (check?: PrPaneCheck) => {
    if (!client || busy || !canRerun) return;
    const runs = new Set(
      (check ? [check] : failed).flatMap((item) =>
        item.detailRef?.workflowRunId ? [item.detailRef.workflowRunId] : [],
      ),
    );
    if (!runs.size || (check && !check.detailRef?.checkRunId)) return;
    setBusy(true);
    try {
      for (const runId of runs) {
        const response = await client.checkoutPrRerun({
          cwd,
          prNumber,
          expectedUrl: data.url,
          headSha: summary.headSha,
          runId,
          jobId: check?.detailRef?.checkRunId,
        });
        if (!response.success)
          throw new Error(response.error?.message ?? t("workspace.git.diff.failedRefresh"));
      }
      toast.show(tr("Rerun requested", "已向 GitHub 提交重试请求"), { variant: "success" });
      void query.invalidateQueries({
        queryKey: ["pr-check", serverId, cwd, data.url, summary.headSha],
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("workspace.git.diff.failedRefresh"));
    } finally {
      setBusy(false);
      onRefresh?.();
    }
  };
  return { checks, failed, options, busy, fix, retry, canRerun };
}
type Checks = ReturnType<typeof useChecks>;

function CheckRow({
  check,
  choose,
  active,
}: {
  check: PrPaneCheck;
  choose: (check: PrPaneCheck) => void;
  active?: boolean;
}) {
  const { t } = useTranslation();
  const tr = useGithubText();
  return (
    <Pressable
      accessibilityRole="button"
      style={({ hovered }) => [
        ui.row,
        styles.job,
        active !== undefined && styles.jobNav,
        (hovered || active) && ui.active,
      ]}
      onPress={() => choose(check)}
    >
      <CheckPresentationIcon presentation={classifyCheck(check)} size={14} />
      <Text numberOfLines={1} style={[ui.text, ui.fill]}>
        {active === undefined && check.workflow ? check.workflow + " / " : ""}
        {check.name}
      </Text>
      <Text
        style={
          check.status === "failure"
            ? ui.danger
            : check.status === "pending"
              ? ui.warning
              : ui.muted
        }
      >
        {active !== undefined
          ? check.timing
          : check.status === "failure"
            ? t("workspace.git.pr.reviewPage.failed")
            : check.status === "success"
              ? t("workspace.git.pr.checksSummary.passedLabel")
              : check.status === "pending"
                ? t("workspace.git.pr.checksSummary.runningLabel")
                : check.status === "cancelled"
                  ? tr("Cancelled", "已取消")
                  : tr("Skipped", "已跳过")}
      </Text>
      {active === undefined ? <Text style={ui.muted}>›</Text> : null}
    </Pressable>
  );
}

export function CheckList({
  model,
  choose,
  selected,
}: {
  model: Checks;
  choose: (check: PrPaneCheck) => void;
  selected?: PrPaneCheck;
}) {
  const { t } = useTranslation();
  const grouped = new Map<string, PrPaneCheck[]>();
  for (const check of model.checks) {
    const key = selected ? (check.workflow ?? "") : "";
    const items = grouped.get(key) ?? [];
    items.push(check);
    grouped.set(key, items);
  }
  return (
    <View style={selected ? ui.fill : ui.card}>
      {!selected ? (
        <View style={ui.bar}>
          <View style={ui.fill}>
            <Text style={ui.strong}>
              {t("workspace.git.pr.sections.checks")} {model.checks.length}
            </Text>
            {model.failed.length ? (
              <Text style={ui.muted}>
                {model.failed.length} {t("workspace.git.pr.checksSummary.failedLabel")}
              </Text>
            ) : null}
          </View>
          {model.canRerun && model.failed.some((c) => c.detailRef?.workflowRunId) ? (
            <Button
              size="xs"
              variant="outline"
              disabled={model.busy}
              onPress={() => void model.retry()}
            >
              {t("workspace.git.pr.reviewPage.rerun")}
            </Button>
          ) : null}
        </View>
      ) : null}
      <ScrollView nestedScrollEnabled style={selected ? ui.fill : styles.list}>
        {Array.from(grouped, ([workflow, checks]) => (
          <View key={workflow}>
            {workflow ? (
              <Text style={[ui.muted, styles.job]}>
                {workflow}{" "}
                {checks[0].detailRef?.workflowRunId ? "#" + checks[0].detailRef.workflowRunId : ""}
              </Text>
            ) : null}
            {checks.map((c) => (
              <CheckRow
                key={getCheckIdentity(c)}
                check={c}
                choose={choose}
                active={selected ? c === selected : undefined}
              />
            ))}
          </View>
        ))}
      </ScrollView>
      {model.failed.length && !selected ? (
        <View style={styles.job}>
          <Button
            size="xs"
            variant="default"
            loading={model.busy}
            disabled={model.busy}
            onPress={() => void model.fix(model.failed)}
          >
            {t("workspace.git.pr.reviewPage.fix")}
          </Button>
        </View>
      ) : null}
    </View>
  );
}

export function CheckDetails({
  model,
  check,
  openFile,
  addCheck,
}: {
  model: Checks;
  check: PrPaneCheck;
  openFile: (path: string, line?: number) => void;
  addCheck?: (check: PrPaneCheck) => void;
}) {
  const { t } = useTranslation();
  const query = useQuery(model.options(check));
  const details = query.data;
  const job = details?.failedJobs.find((j) => j.jobId === check.detailRef?.checkRunId);
  const tr = useGithubText();
  const log = details?.logTail ?? job?.logTail;
  const truncated = details?.logTruncated ?? job?.logTruncated;
  const lines = log?.split("\n") ?? [];
  const completed =
    check.status === "failure" || check.status === "success" || check.status === "cancelled";
  const action = !!check.detailRef?.workflowRunId && !!check.detailRef.checkRunId;
  const [view, setView] = useState<"log" | "steps">("log");
  const showSteps = !!details?.steps?.length && (view === "steps" || !log);
  const output = details?.output;
  return (
    <ScrollView style={ui.fill} contentContainerStyle={ui.pad} key={getCheckIdentity(check)}>
      <View style={ui.wrap}>
        <CheckPresentationIcon presentation={classifyCheck(check)} size={16} />
        <View style={ui.fill}>
          <Text style={[ui.strong, styles.jobHeading]}>
            {[check.workflow, check.name].filter(Boolean).join(" / ")}
          </Text>
          <Text style={ui.muted}>
            {[
              check.timing,
              check.detailRef?.workflowRunId ? "#" + check.detailRef.workflowRunId : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          </Text>
        </View>
        <Button variant="ghost" size="xs" onPress={() => followLink(check.url)}>
          {t("workspace.git.pr.actions.openOn", { brand: "GitHub" })}
        </Button>
        {model.canRerun && completed && action ? (
          <Button
            testID="pr-action-rerun"
            leftIcon={RotateCw}
            size="xs"
            variant="outline"
            disabled={model.busy}
            onPress={() => void model.retry(check)}
          >
            {t("workspace.git.pr.reviewPage.rerunJob")}
          </Button>
        ) : null}
        {check.status === "failure" && model.failed.length > 1 ? (
          <Button size="xs" disabled={model.busy} onPress={() => void model.fix([check])}>
            {t("workspace.git.pr.reviewPage.fix")}
          </Button>
        ) : null}
        {addCheck ? (
          <Button size="xs" variant="outline" onPress={() => addCheck(check)}>
            {t("workspace.fileActions.addToChat")}
          </Button>
        ) : null}
      </View>
      {query.isFetching ? <Text style={ui.muted}>{t("common.states.loading")}</Text> : null}
      {query.error || (!query.isFetching && completed && action && !log) ? (
        <View style={ui.wrap}>
          <Text style={[ui.muted, ui.fill]}>
            {query.error?.message ??
              tr(
                "No log available. It may have expired or require additional access.",
                "未能读取日志，可能已过期或缺少访问权限。",
              )}
          </Text>
          <Button
            size="xs"
            variant="outline"
            disabled={query.isFetching}
            onPress={() => void query.refetch()}
          >
            {tr("Reload log", "重新加载日志")}
          </Button>
        </View>
      ) : null}
      {log || details?.steps?.length ? (
        <View style={ui.wrap}>
          {log ? (
            <Choice
              testID="pr-action-log"
              label={tr("Actions log", "Actions 日志")}
              active={!showSteps}
              onPress={() => setView("log")}
            />
          ) : null}
          {details?.steps?.length ? (
            <Choice
              testID="pr-action-steps"
              label={tr("Steps", "步骤") + " " + details.steps.length}
              active={showSteps}
              onPress={() => setView("steps")}
            />
          ) : null}
          <View style={ui.fill} />
          {!showSteps && log ? (
            <Text style={ui.muted}>
              {truncated
                ? tr("Last " + lines.length + " lines", "末尾 " + lines.length + " 行")
                : t("workspace.git.pr.reviewPage.logLines", { count: lines.length })}
            </Text>
          ) : null}
        </View>
      ) : null}
      {showSteps && details?.steps ? (
        <View style={ui.card}>
          {details.steps.map((step, index) => (
            <View key={index} style={ui.bar}>
              <CheckPresentationIcon
                size={14}
                presentation={
                  step.status === "success"
                    ? "success"
                    : step.status === "failure"
                      ? "failure"
                      : step.status === "skipped"
                        ? "ignored"
                        : "pending"
                }
              />
              <Text dataSet={CODE_SURFACE_DATASET} style={[ui.mono, ui.fill]}>
                {step.name}
              </Text>
              <Text style={ui.muted}>{step.duration ?? step.status}</Text>
            </View>
          ))}
        </View>
      ) : null}
      {!showSteps && log ? (
        <View style={[ui.card, styles.logBody]} testID="pr-action-output">
          {lines.map((line, i) => (
            <View
              key={i}
              style={[ui.row, styles.log, /error|failed|panic/i.test(line) && ui.minus]}
            >
              <Text dataSet={CODE_SURFACE_DATASET} style={[ui.mono, ui.muted, styles.logNumber]}>
                {i + 1}
              </Text>
              <Text
                dataSet={CODE_SURFACE_DATASET}
                selectable
                style={[
                  ui.mono,
                  ui.fill,
                  styles.logText,
                  /error|failed|panic/i.test(line) && ui.danger,
                ]}
              >
                {line.replace(/^\d{4}-\d\d-\d\dT(\d\d:\d\d:\d\d)(?:\.\d+)?Z /, "$1  ")}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
      {details?.annotations.map((a, index) => (
        <View style={[ui.card, ui.pad, ui.minus]} key={index}>
          <Text dataSet={CODE_SURFACE_DATASET} selectable style={ui.mono}>
            {a.path}
            {a.startLine ? ":" + a.startLine : ""} {a.title} {a.message}
          </Text>
          {a.path ? (
            <Button
              size="xs"
              variant="ghost"
              onPress={() => a.path && openFile(a.path, a.startLine)}
            >
              {t("workspace.git.pr.reviewPage.inFiles")}
            </Button>
          ) : null}
        </View>
      ))}
      {output?.title ? <Text style={ui.strong}>{output.title}</Text> : null}
      {output?.summary || output?.text ? (
        <Text style={ui.text} selectable>
          {[output.summary, output.text].filter(Boolean).join("\n")}
        </Text>
      ) : null}
      {!query.isFetching &&
      !query.error &&
      !log &&
      !output?.summary &&
      !output?.text &&
      !details?.steps?.length &&
      !(completed && action) ? (
        <Text style={ui.muted}>
          {check.status === "pending"
            ? tr("Logs will be available after the job finishes.", "作业完成后可查看日志。")
            : check.status === "skipped"
              ? tr("Skipped jobs have no log.", "此作业已跳过，没有日志。")
              : t("workspace.git.pr.reviewPage.unavailable")}
        </Text>
      ) : null}
      {details?.truncated ? (
        <Text style={ui.muted}>{t("workspace.git.pr.reviewPage.truncated")}</Text>
      ) : null}
    </ScrollView>
  );
}
const styles = StyleSheet.create(() => ({
  jobHeading: { fontSize: 15, marginBottom: 3 },
  jobNav: { borderRadius: 6, paddingVertical: 7 },
  job: { paddingHorizontal: 12, paddingVertical: 8 },
  logBody: { paddingVertical: 8 },
  log: { paddingHorizontal: 10, minHeight: 19, alignItems: "flex-start" },
  logNumber: { width: 32, textAlign: "right", lineHeight: 19 },
  logText: { lineHeight: 19 },
  list: { maxHeight: 324 },
}));
