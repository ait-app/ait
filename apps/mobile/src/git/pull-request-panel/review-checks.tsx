import { useRef, useState } from "react";
import { ActionLog, type JobReading } from "./review-logs";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuItem,
  DropdownMenuContent,
} from "@/components/ui/dropdown-menu";
import { useUnistyles } from "react-native-unistyles";
import { RotateCw, ChevronDown, Ellipsis } from "lucide-react-native";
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

type JobProps = {
  model: Checks;
  choose: (check: PrPaneCheck) => void;
};
export function CheckList({ model, choose, selected }: JobProps & { selected: PrPaneCheck }) {
  const grouped = new Map<string, PrPaneCheck[]>();
  for (const check of model.checks) {
    const key = check.workflow ?? "";
    const items = grouped.get(key) ?? [];
    items.push(check);
    grouped.set(key, items);
  }
  return (
    <ScrollView style={ui.fill}>
      {Array.from(grouped, ([name, items]) => (
        <View key={name}>
          {name ? <Text style={[ui.muted, styles.job]}>{name}</Text> : null}
          {items.map((check) => (
            <Pressable
              key={getCheckIdentity(check)}
              accessibilityRole="button"
              onPress={() => choose(check)}
              style={({ hovered }) => [
                ui.row,
                styles.job,
                styles.jobNav,
                (hovered || selected === check) && ui.active,
              ]}
            >
              <CheckPresentationIcon presentation={classifyCheck(check)} size={14} />
              <Text numberOfLines={1} style={[ui.text, ui.fill]}>
                {check.name}
              </Text>
              <Text style={ui.muted}>{check.timing}</Text>
            </Pressable>
          ))}
        </View>
      ))}
    </ScrollView>
  );
}

export function CheckDetails({
  model,
  check,
  openFile,
  addCheck,
  wide,
  choose,
  reading,
}: JobProps & {
  wide: boolean;
  reading: JobReading;
  check: PrPaneCheck;
  openFile: (path: string, line?: number) => void;
  addCheck?: (check: PrPaneCheck) => void;
}) {
  const { t } = useTranslation();
  const stepsScroll = useRef<ScrollView>(null);
  const query = useQuery(model.options(check));
  const details = query.data;
  const job = details?.failedJobs.find((j) => j.jobId === check.detailRef?.checkRunId);
  const tr = useGithubText();
  const log = details?.logTail ?? job?.logTail;
  const truncated = details?.logTruncated ?? job?.logTruncated;
  const { theme } = useUnistyles();
  const completed =
    check.status === "failure" || check.status === "success" || check.status === "cancelled";
  const action = !!check.detailRef?.workflowRunId && !!check.detailRef.checkRunId;
  const [view, selectView] = useState(reading.view ?? "log");
  const setView = (next: "log" | "steps") => {
    reading.view = next;
    selectView(next);
  };
  const showSteps = !!details?.steps?.length && (view === "steps" || !log);
  const output = details?.output;
  const name = [check.workflow, check.name].filter(Boolean).join(" / ");
  const detailsBelow = (
    <>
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
    </>
  );
  const jobTitle = (
    <>
      <CheckPresentationIcon presentation={classifyCheck(check)} size={15} />
      <Text numberOfLines={1} style={[ui.strong, ui.fill]}>
        {name}
      </Text>
    </>
  );
  return (
    <View style={ui.fill}>
      <View style={[ui.row, styles.heading]}>
        {wide ? (
          jobTitle
        ) : (
          <DropdownMenu>
            <DropdownMenuTrigger
              testID="pr-select-job"
              accessibilityRole="button"
              accessibilityLabel={tr("Choose job", "选择作业") + " · " + name}
              style={() => [ui.row, ui.fill, styles.selector]}
            >
              {jobTitle}
              <ChevronDown size={14} color={theme.colors.foregroundMuted} />
            </DropdownMenuTrigger>
            <DropdownMenuContent width={290} align="start">
              {model.checks.map((item) => (
                <DropdownMenuItem key={getCheckIdentity(item)} onSelect={() => choose(item)}>
                  <View style={ui.row}>
                    <CheckPresentationIcon presentation={classifyCheck(item)} size={14} />
                    <Text numberOfLines={1} style={ui.text}>
                      {[item.workflow, item.name].filter(Boolean).join(" / ")}
                    </Text>
                  </View>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {wide && check.detailRef?.workflowRunId ? (
          <Text style={ui.muted}>#{check.detailRef.workflowRunId}</Text>
        ) : null}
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
        <DropdownMenu>
          <DropdownMenuTrigger
            accessibilityRole="button"
            accessibilityLabel={tr("Job actions", "作业操作")}
            style={() => styles.menu}
          >
            <Ellipsis size={16} color={theme.colors.foregroundMuted} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" width={232}>
            <DropdownMenuItem onSelect={() => followLink(check.url)}>
              {t("workspace.git.pr.actions.openOn", { brand: "GitHub" })}
            </DropdownMenuItem>
            {addCheck ? (
              <DropdownMenuItem onSelect={() => addCheck(check)}>
                {t("workspace.fileActions.addToChat")}
              </DropdownMenuItem>
            ) : null}
            {check.status === "failure" && model.failed.length > 1 ? (
              <DropdownMenuItem disabled={model.busy} onSelect={() => void model.fix([check])}>
                {tr("Fix this job with Agent", "交给 Agent 修复此作业")}
              </DropdownMenuItem>
            ) : null}
            {model.failed.length ? (
              <DropdownMenuItem disabled={model.busy} onSelect={() => void model.fix(model.failed)}>
                {t("workspace.git.pr.reviewPage.fix")}
              </DropdownMenuItem>
            ) : null}
            {model.canRerun && model.failed.some((c) => c.detailRef?.workflowRunId) ? (
              <DropdownMenuItem disabled={model.busy} onSelect={() => void model.retry()}>
                {t("workspace.git.pr.reviewPage.rerun")}
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </View>
      {log && details?.steps?.length ? (
        <View style={[ui.row, styles.tabs]}>
          <Choice
            testID="pr-action-log"
            label={tr("Actions log", "Actions 日志")}
            active={!showSteps}
            onPress={() => setView("log")}
          />
          <Choice
            testID="pr-action-steps"
            label={tr("Steps", "步骤") + " " + details.steps.length}
            active={showSteps}
            onPress={() => setView("steps")}
          />
        </View>
      ) : null}
      {!showSteps && log ? (
        <ActionLog
          log={log}
          reading={reading}
          failed={check.status === "failure"}
          truncated={truncated}
          url={check.url}
        >
          {detailsBelow}
        </ActionLog>
      ) : (
        <ScrollView
          key={showSteps ? "steps" : "info"}
          style={ui.fill}
          contentContainerStyle={ui.pad}
          ref={stepsScroll}
          testID="pr-step-list"
          onContentSizeChange={() => {
            if (showSteps && reading.stepsOffset)
              stepsScroll.current?.scrollTo({ y: reading.stepsOffset, animated: false });
          }}
          scrollEventThrottle={1}
          onScroll={(e) => {
            if (stepsScroll.current && showSteps)
              reading.stepsOffset = e.nativeEvent.contentOffset.y;
          }}
        >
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
          {detailsBelow}
        </ScrollView>
      )}
    </View>
  );
}
const styles = StyleSheet.create((theme) => ({
  heading: {
    height: 42,
    paddingHorizontal: 10,
    borderBottomWidth: 1,
    borderColor: theme.colors.border,
  },
  selector: {
    paddingHorizontal: 6,
    paddingVertical: 5,
    borderRadius: 6,
    backgroundColor: theme.colors.surface1,
  },
  menu: { padding: 6 },
  tabs: { paddingHorizontal: 8, paddingVertical: 3, alignSelf: "flex-start" },
  jobNav: { borderRadius: 6, paddingVertical: 7 },
  job: { paddingHorizontal: 10, paddingVertical: 8 },
}));
