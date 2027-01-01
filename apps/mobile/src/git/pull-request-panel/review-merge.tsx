import { MergeActions, type MergeTarget } from "./review-merge-actions";
import { badgeColor } from "./review-colors";
import { useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import {
  CircleAlert,
  CircleCheck,
  CircleDashed,
  GitMerge,
  GitPullRequestDraft,
  ChevronDown,
  ChevronRight,
  ExternalLink,
} from "lucide-react-native";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { classifyCheck } from "@/git/check-presentation";
import { CheckPresentationIcon } from "@/git/check-presentation.view";
import { getCheckIdentity } from "./checks-section";
import type { PrPaneCheck, PrPaneData } from "./data";
import type { useChecks } from "./review-checks";
import { ui, useGithubText, followLink } from "./review-ui";

export function MergeBox({
  data,
  model,
  choose,
  actions,
  target,
}: {
  target?: MergeTarget;
  data: PrPaneData;
  model: ReturnType<typeof useChecks>;
  choose: (job: PrPaneCheck) => void;
  actions?: ReactNode;
}) {
  const tr = useGithubText();
  const { t } = useTranslation();
  const {
    theme: { colors },
  } = useUnistyles();
  const [open, setOpen] = useState(false);
  const { checks, failed } = model;
  const pending = checks.filter((c) => c.status === "pending").length;
  const success =
    checks.some((c) => c.status === "success") &&
    checks.every((c) => ["success", "skipped"].includes(c.status));
  const states = Object.values(data.summary?.reviewers ?? {});
  const changes =
    data.reviewDecision === "changes_requested" || states.includes("CHANGES_REQUESTED");
  const approved = !changes && (data.reviewDecision === "approved" || states.includes("APPROVED"));
  const required = data.awaitingReviewers.length > 0 || data.reviewRequired;
  const conflict =
    data.mergeable === "CONFLICTING" || data.forgeSpecific?.mergeStateStatus === "DIRTY";
  const clear = data.mergeable === "MERGEABLE" && !conflict;
  const draft = data.state === "draft";
  const danger = changes || failed.length > 0 || conflict;
  const closed = data.state === "merged" || data.state === "closed";
  const passed = checks.filter((c) => c.status === "success").length;
  const approvals = states.filter((v) => v === "APPROVED").length;
  const policy = target ? data.summary?.merge : undefined;
  const ready =
    (!policy || policy.state === "CLEAN") && clear && !danger && !draft && !required && !pending;
  const Main = draft ? GitPullRequestDraft : GitMerge;
  const Arrow = open ? ChevronDown : ChevronRight;
  function status(value: "ok" | "bad" | "pending" | "neutral", text: string, detail?: string) {
    const Icon = value === "ok" ? CircleCheck : value === "bad" ? CircleAlert : CircleDashed;
    return (
      <View style={[ui.row, ui.fill]}>
        <Icon
          size={17}
          color={
            value === "ok"
              ? colors.statusSuccess
              : value === "bad"
                ? colors.statusDanger
                : value === "pending"
                  ? colors.statusWarning
                  : colors.foregroundMuted
          }
        />
        <View style={ui.fill}>
          <Text style={ui.strong}>{text}</Text>
          {detail ? <Text style={ui.muted}>{detail}</Text> : null}
        </View>
      </View>
    );
  }

  if (closed && !policy) return null;
  return (
    <View testID="gh-merge-box" style={styles.row}>
      <View
        style={[
          styles.circle,
          {
            backgroundColor: badgeColor(
              colors,
              closed
                ? data.state
                : policy && ["CLEAN", "UNSTABLE"].includes(policy.state) && !draft
                  ? "open"
                  : danger
                    ? "closed"
                    : ready
                      ? "open"
                      : "draft",
            ),
          },
        ]}
      >
        <Main color="#fff" size={21} />
      </View>
      <View style={[ui.card, ui.fill]}>
        {!closed ? (
          <>
            <View style={styles.section}>
              {changes
                ? status("bad", tr("Changes requested", "请求修改"))
                : required
                  ? status("pending", tr("Review requested", "需要评审"))
                  : approved
                    ? status(
                        "ok",
                        tr("Changes approved", "已批准"),
                        approvals
                          ? tr(
                              approvals +
                                (approvals === 1 ? " reviewer approved" : " reviewers approved"),
                              approvals + " 位评审人已批准",
                            )
                          : undefined,
                      )
                    : status("neutral", tr("No approval yet", "暂无批准记录"))}
            </View>
            {checks.length ? (
              <View>
                <View style={styles.section}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ expanded: open }}
                    onPress={() => setOpen(!open)}
                    style={[ui.row, ui.fill]}
                  >
                    {failed.length
                      ? status(
                          "bad",
                          tr(
                            failed.length +
                              (failed.length === 1 ? " check failed" : " checks failed"),
                            failed.length + " 项检查失败",
                          ),
                        )
                      : pending
                        ? status(
                            "pending",
                            tr(
                              pending + (pending === 1 ? " check running" : " checks running"),
                              pending + " 项检查运行中",
                            ),
                          )
                        : success
                          ? status(
                              "ok",
                              tr("All checks have passed", "检查全部通过"),
                              tr(
                                passed + (passed === 1 ? " check passed" : " checks passed"),
                                passed + " 项检查通过",
                              ),
                            )
                          : status(
                              "neutral",
                              tr("Checks skipped or cancelled", "检查已跳过或取消"),
                            )}
                    <Arrow size={16} color={colors.foregroundMuted} />
                  </Pressable>
                  {failed.length ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={model.busy}
                      onPress={() => void model.fix(failed)}
                    >
                      {t("workspace.git.pr.reviewPage.fix")}
                    </Button>
                  ) : null}
                </View>
                {open
                  ? checks.map((c) => (
                      <Pressable
                        key={getCheckIdentity(c)}
                        onPress={() => choose(c)}
                        accessibilityRole="button"
                        style={({ hovered }) => [styles.check, hovered && ui.active]}
                      >
                        <CheckPresentationIcon presentation={classifyCheck(c)} size={13} />
                        <Text style={[ui.text, ui.fill]} numberOfLines={1}>
                          {[c.workflow, c.name].filter(Boolean).join(" / ")}
                        </Text>
                        <Text style={ui.muted}>{c.timing}</Text>
                        <ChevronRight size={13} color={colors.foregroundMuted} />
                      </Pressable>
                    ))
                  : null}
              </View>
            ) : null}
            <View style={styles.section}>
              {conflict
                ? status("bad", tr("Conflicts must be resolved", "需要解决合并冲突"))
                : clear
                  ? status(
                      "ok",
                      tr("No conflicts with the base branch", "与目标分支无冲突"),
                      ready
                        ? tr("Merging can be performed automatically.", "可以自动合并")
                        : undefined,
                    )
                  : status("neutral", tr("Conflict status unavailable", "暂无法确认是否有冲突"))}
            </View>
          </>
        ) : null}
        {policy && target ? (
          <MergeActions data={data} policy={policy} target={target} />
        ) : (
          <View style={[ui.wrap, styles.bottom]}>
            {actions ?? (
              <Button size="sm" leftIcon={ExternalLink} onPress={() => followLink(data.url)}>
                {draft
                  ? tr("Mark ready on GitHub", "在 GitHub 转为可评审")
                  : tr("Merge on GitHub", "在 GitHub 上合并")}
              </Button>
            )}
            {draft ? (
              <Text style={ui.muted}>{tr("This pull request is a draft", "此 PR 仍是草稿")}</Text>
            ) : data.forgeSpecific?.mergeStateStatus === "BLOCKED" ? (
              <Text style={ui.muted}>{tr("Merging is blocked", "合并受阻")}</Text>
            ) : null}
          </View>
        )}
      </View>
    </View>
  );
}
const styles = StyleSheet.create((theme) => ({
  row: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  circle: {
    height: 36,
    width: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  section: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 13,
    gap: 8,
    borderBottomWidth: 1,
    borderColor: theme.colors.border,
  },
  check: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 7,
    paddingHorizontal: 16,
    backgroundColor: theme.colors.surface0,
  },
  bottom: { paddingHorizontal: 14, paddingVertical: 12 },
}));
