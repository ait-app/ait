import { useCallback } from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  CircleDashed,
  GitBranch,
  GitPullRequest,
  X,
} from "lucide-react-native";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { formatDiffCount } from "@/git/file-header-presentation";
import { getForgePresentation } from "@/git/forge";
import { selectPrHintFromStatus } from "@/git/pr-hint";
import type { PrState } from "@/git/pr-status";
import { useSettings } from "@/hooks/use-settings";
import { useWorkspaceFields } from "@/stores/session-store-hooks";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import {
  openComposerChanges,
  openWorkspacePullRequest,
} from "@/workspace-tabs/open-supporting-view";
import { summarizePrChecks, type PrCheckSummary } from "./model";
import {
  ICON_SIZE,
  StatusBarCard,
  StatusBarItem,
  StatusBarSeparator,
  StatusBarValue,
  type CardLine,
} from "./parts";

interface WorkspaceGroupProps {
  serverId: string;
  workspaceId: string;
  showBranch: boolean;
  showSync: boolean;
  showDiff: boolean;
  showPr: boolean;
}

function normalizeBranch(branch: string | null | undefined): string | null {
  const trimmed = branch?.trim();
  return !trimmed || trimmed === "HEAD" ? null : trimmed;
}

/**
 * The active workspace's Git state: branch, ahead/behind, uncommitted lines and its change
 * request. Nothing at all for a workspace that is not a Git checkout. Draws its own leading
 * separator, so an absent group leaves no stray hairline.
 */
export function WorkspaceGroup({
  serverId,
  workspaceId,
  showBranch,
  showSync,
  showDiff,
  showPr,
}: WorkspaceGroupProps) {
  const { t } = useTranslation();
  const { theme } = useUnistyles();
  const fields = useWorkspaceFields(serverId, workspaceId, (workspace) => ({
    isGit: workspace.projectKind === "git",
    cwd: workspace.workspaceDirectory,
    branch: normalizeBranch(workspace.gitRuntime?.currentBranch),
    ahead: workspace.gitRuntime?.aheadOfOrigin ?? 0,
    behind: workspace.gitRuntime?.behindOfOrigin ?? 0,
    diffStat: workspace.diffStat,
    pullRequest: workspace.githubRuntime?.pullRequest ?? null,
    forge: workspace.forge ?? null,
  }));
  const openInSidePane = useSettings((settings) => settings.openInSidePane);
  const pullRequestOpenLocation = useSettings((settings) => settings.pullRequestOpenLocation);
  const workspaceKey = buildWorkspaceTabPersistenceKey({ serverId, workspaceId });
  const cwd = fields?.cwd ?? "";
  // The composer's diff pill does the same: reveal Changes, or open the diff once it shows.
  const openChanges = useCallback(() => {
    openComposerChanges({
      isCompact: false,
      workspaceKey,
      checkout: { serverId, cwd, isGit: true },
      preferences: openInSidePane,
    });
  }, [cwd, openInSidePane, serverId, workspaceKey]);
  const openPullRequest = useCallback(() => {
    openWorkspacePullRequest({
      isCompact: false,
      workspaceKey,
      checkout: { serverId, cwd, isGit: true },
      destination: pullRequestOpenLocation,
    });
  }, [cwd, pullRequestOpenLocation, serverId, workspaceKey]);

  if (!fields?.isGit) return null;
  const { branch, ahead, behind, diffStat } = fields;
  const hasDiff = Boolean(diffStat && (diffStat.additions > 0 || diffStat.deletions > 0));
  const pr = selectPrHintFromStatus(fields.pullRequest, fields.forge);
  const forge = getForgePresentation(pr?.forge ?? fields.forge ?? "");
  const changesAction = t("statusBar.changesAction");
  const muted = theme.colors.foregroundMuted;

  const items = [
    showBranch && branch ? (
      <StatusBarItem
        key="branch"
        id="branch"
        zone="left"
        shrink={branch.length > 5}
        onPress={openChanges}
        accessibilityLabel={t("statusBar.branch.headline", { name: branch })}
        content={
          <StatusBarCard
            headline={t("statusBar.branch.headline", { name: branch })}
            action={changesAction}
          />
        }
      >
        <GitBranch size={ICON_SIZE} color={muted} style={styles.icon} />
        <StatusBarValue>{branch}</StatusBarValue>
      </StatusBarItem>
    ) : null,
    showSync && (ahead > 0 || behind > 0) ? (
      <StatusBarItem
        key="sync"
        id="sync"
        zone="left"
        onPress={openChanges}
        accessibilityLabel={t("statusBar.sync.headline", { ahead, behind })}
        content={
          <StatusBarCard
            headline={t("statusBar.sync.headline", { ahead, behind })}
            action={changesAction}
          />
        }
      >
        {ahead > 0 ? (
          <>
            <ArrowUp size={ICON_SIZE} color={muted} />
            <StatusBarValue>{ahead}</StatusBarValue>
          </>
        ) : null}
        {behind > 0 ? (
          <>
            <ArrowDown size={ICON_SIZE} color={muted} />
            <StatusBarValue>{behind}</StatusBarValue>
          </>
        ) : null}
      </StatusBarItem>
    ) : null,
    showDiff && hasDiff && diffStat ? (
      <StatusBarItem
        key="diff"
        id="diff"
        zone="left"
        onPress={openChanges}
        accessibilityLabel={t("statusBar.diff.lines", {
          added: diffStat.additions,
          removed: diffStat.deletions,
        })}
        content={
          <StatusBarCard
            headline={t("branchSwitcher.uncommittedTitle")}
            lines={[
              {
                text: t("statusBar.diff.lines", {
                  added: diffStat.additions,
                  removed: diffStat.deletions,
                }),
              },
            ]}
            action={changesAction}
          />
        }
      >
        <Text style={styles.additions}>+{formatDiffCount(diffStat.additions)}</Text>
        <Text style={styles.deletions}>−{formatDiffCount(diffStat.deletions)}</Text>
      </StatusBarItem>
    ) : null,
    showPr && pr ? (
      <PrItem
        key="pr"
        number={pr.number}
        state={pr.state}
        prefix={forge.numberPrefix}
        context={forge.changeRequestContext}
        checks={summarizePrChecks(pr.checks, pr.checksStatus)}
        head={fields.pullRequest?.headRefName ?? null}
        base={fields.pullRequest?.baseRefName ?? null}
        onPress={openPullRequest}
      />
    ) : null,
  ].filter(Boolean);
  if (items.length === 0) return null;
  return (
    <>
      <StatusBarSeparator />
      {items}
    </>
  );
}

function PrItem({
  number,
  state,
  prefix,
  context,
  checks,
  head,
  base,
  onPress,
}: {
  number: number;
  state: PrState;
  prefix: string;
  context: "mr" | undefined;
  checks: PrCheckSummary;
  head: string | null;
  base: string | null;
  onPress: () => void;
}) {
  const { t } = useTranslation();
  const { theme } = useUnistyles();
  const muted = theme.colors.foregroundMuted;
  const title = t("workspace.git.pr.accessibility.pullRequest", { number, context });
  const headline = `${title} · ${t(`workspace.git.pr.states.${state}`)}`;
  return (
    <StatusBarItem
      id="pr"
      zone="left"
      onPress={onPress}
      accessibilityLabel={headline}
      content={
        <StatusBarCard
          headline={headline}
          lines={[...checkLines(checks, t), head && base ? { text: `${head} → ${base}` } : null]}
          action={t("statusBar.pr.action", { context })}
        />
      }
    >
      <GitPullRequest size={ICON_SIZE} color={muted} />
      <StatusBarValue>{`${prefix}${number}`}</StatusBarValue>
      {checks.kind === "passed" ? (
        <View testID="status-bar-pr-checks-passed">
          <Check size={ICON_SIZE} color={muted} />
        </View>
      ) : null}
      {checks.kind === "failed" ? (
        <>
          <X size={ICON_SIZE} color={theme.colors.statusDanger} />
          {checks.failed > 0 ? (
            <StatusBarValue tone="danger" testID="status-bar-pr-checks-failed">
              {checks.failed}
            </StatusBarValue>
          ) : null}
        </>
      ) : null}
      {checks.kind === "pending" ? (
        <View testID="status-bar-pr-checks-pending">
          <CircleDashed size={ICON_SIZE - 2} color={muted} />
        </View>
      ) : null}
    </StatusBarItem>
  );
}

function checkLines(
  checks: PrCheckSummary,
  t: ReturnType<typeof useTranslation>["t"],
): (CardLine | null)[] {
  switch (checks.kind) {
    case "none":
      return [];
    case "passed":
      return checks.total > 0 ? [{ text: t("statusBar.pr.passed", { count: checks.total }) }] : [];
    case "failed":
      return [
        {
          text:
            checks.failed > 0
              ? t("statusBar.pr.failed", { count: checks.failed, names: checks.names.join(", ") })
              : t("statusBar.pr.failedUnnamed"),
          tone: "danger",
        },
        checks.passed > 0
          ? { text: t("statusBar.pr.passedAlongside", { passed: checks.passed }) }
          : null,
      ];
    case "pending":
      return [
        {
          text:
            checks.pending > 0
              ? t("statusBar.pr.pending", { count: checks.pending })
              : t("statusBar.pr.pendingUnnamed"),
        },
        checks.passed > 0
          ? { text: t("statusBar.pr.passedAlongside", { passed: checks.passed }) }
          : null,
      ];
  }
}

const styles = StyleSheet.create((theme) => ({
  icon: { flexShrink: 0 },
  additions: {
    color: theme.colors.statusSuccess,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
  },
  deletions: {
    color: theme.colors.statusDanger,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
  },
}));
