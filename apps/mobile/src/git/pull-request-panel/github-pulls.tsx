import { CODE_SURFACE_DATASET } from "@/styles/code-surface";
import { Avatar, Label } from "./review-shared";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import {
  ArrowRight,
  MessageSquare,
  ChevronDown,
  X,
  Check,
  CircleSlash,
  Circle,
  FolderOpen,
  GitMerge,
  CircleDot,
} from "lucide-react-native";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuHint,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import { PullRequestStateIcon } from "@/git/pull-request-state-icon";
import { useTimeAgo } from "@/hooks/use-time-ago";
import { displayInitial } from "@/utils/display-initial";

import { deriveAvatarColor } from "./data";
import type { GithubItem } from "./github";
import { work } from "./github-work-styles";
import type { ReviewTab } from "./review-page";
import { ui, followLink } from "./review-ui";
import { useGithubText } from "./review-write";

type RowProps = {
  hover?: (item?: GithubItem) => void;
  row: GithubItem;
  active: boolean;
  linked: boolean;
  select: (tab?: ReviewTab) => void;
  open: () => void;
};
type Translate = ReturnType<typeof useGithubText>;

function mergeLabel(row: GithubItem, tr: Translate) {
  if (row.isDraft) return tr("Draft", "草稿");
  if (row.mergeable === "CONFLICTING" || row.mergeStateStatus === "DIRTY")
    return tr("Conflicts", "有冲突");
  if (row.reviewDecision === "CHANGES_REQUESTED") return tr("Changes", "需修改");
  if (row.mergeStateStatus === "BEHIND") return tr("Behind", "需更新");
  if (row.reviewDecision === "REVIEW_REQUIRED") return tr("Review", "待评审");
  if (row.mergeStateStatus === "BLOCKED") return tr("Blocked", "受阻");
  if (row.mergeStateStatus === "UNSTABLE") return tr("Unstable", "不稳定");
  if (row.mergeStateStatus === "CLEAN" && row.mergeable === "MERGEABLE")
    return tr("Mergeable", "可合并");
  return tr("Unknown", "待确认");
}

function Checks({
  row,
  select,
  compact = false,
}: Pick<RowProps, "row" | "select"> & { compact?: boolean }) {
  const tr = useGithubText();
  const {
    theme: { colors },
  } = useUnistyles();
  const checks = row.checkStatuses;
  if (!checks?.length) return compact ? null : <Text style={styles.meta}>—</Text>;
  const states = [
    ["failure", X, colors.statusDanger, tr("failed", "失败")],
    ["pending", Circle, colors.statusWarning, tr("pending", "待处理")],
    ["cancelled", CircleSlash, colors.foregroundMuted, tr("cancelled", "已取消")],
    ["success", Check, colors.statusSuccess, tr("passed", "通过")],
    ["skipped", CircleSlash, colors.foregroundMuted, tr("skipped", "跳过")],
  ] as const;
  const [state, Icon, color, text] = states.find(([key]) => checks.includes(key)) ?? states[4];
  const count = checks.filter((s) => s === state).length;
  const label = state === "success" ? text : count + " " + text;
  return (
    <Pressable
      testID={"github-checks-" + row.number}
      accessibilityRole="button"
      accessibilityLabel={"#" + row.number + " " + label}
      onPress={() => select("checks")}
      style={({ hovered }) => [styles.ci, !compact && styles.tableCi, hovered && work.hover]}
    >
      <Icon
        size={state === "pending" ? 9 : 15}
        color={color}
        fill={state === "pending" ? color : "none"}
        strokeWidth={2.5}
      />
      {state === "failure" || state === "pending" ? (
        <Text style={[styles.meta, { color }]}>{count}</Text>
      ) : null}
    </Pressable>
  );
}

function Title({
  hover,
  row,
  active,
  linked,
  select,
  table,
  issue = false,
}: Pick<RowProps, "row" | "active" | "linked" | "select" | "hover"> & {
  table: boolean;
  issue?: boolean;
}) {
  const {
    theme: { colors },
  } = useUnistyles();
  const tr = useGithubText();
  const date = row.createdAt ?? row.updatedAt;
  const time = useTimeAgo(date && !table ? new Date(date) : null);
  const decision = row.reviewDecision?.toUpperCase();
  const author = row.author?.login;
  const authorPart = author ? <MetadataPart text={author} /> : null;
  // Give short labels a chance to fit before a long handle wraps the rest of the line.
  const authorLast = !table && (author?.length ?? 0) > 20;
  const review =
    decision === "APPROVED"
      ? tr("Approved", "已批准")
      : decision === "CHANGES_REQUESTED"
        ? tr("Changes requested", "请求修改")
        : decision === "REVIEW_REQUIRED" || Object.values(row.reviewers ?? {}).includes("PENDING")
          ? tr("Review required", "需要评审")
          : "";
  const id = (
    <View
      pointerEvents="none"
      style={[styles.inline, table ? styles.id : { alignSelf: "flex-start", marginTop: 6 }]}
    >
      {issue ? (
        <CircleDot size={14} color={colors.statusSuccess} />
      ) : (
        <PullRequestStateIcon
          state={
            row.state === "MERGED"
              ? "merged"
              : row.state === "CLOSED"
                ? "closed"
                : row.isDraft
                  ? "draft"
                  : "open"
          }
          size={14}
        />
      )}
      {table ? (
        <Text dataSet={CODE_SURFACE_DATASET} style={styles.number}>
          #{row.number}
        </Text>
      ) : null}
    </View>
  );
  return (
    <View style={styles.target}>
      <Tooltip enabledOnDesktop enabledOnMobile={false} delayDuration={500}>
        <TooltipTrigger asChild>
          <Pressable
            onHoverIn={() => hover?.(row)}
            onHoverOut={() => hover?.()}
            testID={"github-row-" + row.number}
            accessibilityRole="button"
            accessibilityLabel={"#" + row.number + " " + row.title}
            accessibilityState={{ selected: active }}
            onPress={() => select()}
            style={StyleSheet.absoluteFillObject}
          />
        </TooltipTrigger>
        <TooltipContent side="bottom" align="start" maxWidth={460}>
          <Text style={ui.text}>{row.title}</Text>
          {linked ? <Text style={ui.muted}>{tr("Existing workspace", "已有工作区")}</Text> : null}
        </TooltipContent>
      </Tooltip>
      {id}
      <View style={styles.context} pointerEvents="box-none">
        <Text
          pointerEvents="none"
          testID={"github-title-" + row.number}
          style={styles.title}
          numberOfLines={table ? 1 : 2}
          ellipsizeMode="tail"
        >
          {row.title}
        </Text>
        <View
          style={[styles.inline, styles.metadata, !table && styles.partGap]}
          pointerEvents="box-none"
        >
          {table ? (
            <>
              {row.author ? (
                <Text pointerEvents="none" numberOfLines={1} style={[styles.meta, styles.author]}>
                  {row.author.login}
                </Text>
              ) : null}
              {linked ? (
                <FolderOpen
                  pointerEvents="none"
                  size={13}
                  accessibilityLabel={tr("Existing workspace", "已有工作区")}
                  color={colors.link}
                />
              ) : null}
            </>
          ) : (
            <>
              <Text pointerEvents="none" style={styles.meta}>
                #{row.number}
              </Text>
              {!issue && row.checkStatuses?.length ? (
                <View style={[styles.inline, styles.checkPart]} pointerEvents="box-none">
                  <Text pointerEvents="none" style={styles.meta}>
                    ·
                  </Text>
                  <Checks compact row={row} select={select} />
                </View>
              ) : null}
              <MetadataPart text={row.isDraft ? tr("Draft", "草稿") : review} />
              <MetadataPart text={time} />
              {!authorLast ? authorPart : null}
            </>
          )}
          {(row.labels ?? []).slice(0, table ? 3 : 2).map((tag) => (
            <View key={tag.name} pointerEvents="none" style={styles.wholeLabel}>
              <Label {...tag} />
            </View>
          ))}
          {authorLast ? authorPart : null}
        </View>
      </View>
    </View>
  );
}

function MetadataPart({ text }: { text: string }) {
  if (!text) return null;
  return (
    <View style={[styles.inline, styles.partGap]} pointerEvents="none">
      <Text style={styles.meta}>·</Text>
      <Text style={styles.meta} numberOfLines={1}>
        {text}
      </Text>
    </View>
  );
}

export function CompactRow(props: RowProps & { issue: boolean; commentCount?: number }) {
  const count = props.commentCount ?? props.row.comments?.length;
  const { active, linked, open } = props;
  const tr = useGithubText();
  const { theme } = useUnistyles();
  const [hover, setHover] = useState(false);
  return (
    <View
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
      style={[styles.row, styles.compactRow, hover && work.hover, active && work.selected]}
    >
      <Title {...props} table={false} />
      {props.row.assignees?.slice(0, 2).map(({ login }) => (
        <Avatar key={login} login={login} size={21} />
      ))}
      {count ? (
        <View style={styles.inline}>
          <MessageSquare size={13} color={theme.colors.foregroundMuted} />
          <Text testID={"github-comment-count-" + props.row.number} style={styles.meta}>
            {count}
          </Text>
        </View>
      ) : null}
      {linked ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={tr("Open workspace", "打开工作区")}
          style={styles.link}
          onPress={open}
        >
          <FolderOpen size={14} color={theme.colors.link} />
        </Pressable>
      ) : null}
    </View>
  );
}

export function PullColumns() {
  const tr = useGithubText();
  return (
    <View testID="github-table-header" style={[styles.row, styles.header]}>
      <View style={styles.target}>
        <Text style={[styles.id, styles.meta]}>ID</Text>
        <Text style={styles.meta}>{tr("Title / Context", "标题 / 上下文")}</Text>
      </View>
      <Text style={[styles.reviewer, styles.meta]}>{tr("Reviewers", "评审人")}</Text>
      <Text style={[styles.column, styles.meta]}>{tr("Checks", "检查项")}</Text>
      <Text style={[styles.column, styles.meta]}>{tr("Merge", "合并")}</Text>
      <Text style={[styles.time, styles.meta]}>{tr("Updated", "已更新")}</Text>
      <View style={styles.action} />
    </View>
  );
}

function Reviewers({ row }: Pick<RowProps, "row">) {
  const tr = useGithubText();
  const { theme } = useUnistyles();
  const reviewers = Object.entries(row.reviewers ?? {});
  if (!reviewers.length) return <Text style={styles.meta}>—</Text>;
  const first = reviewers[0][0];
  const states: Record<string, string> = {
    PENDING: tr("Requested", "待评审"),
    APPROVED: tr("Approved", "已批准"),
    CHANGES_REQUESTED: tr("Changes requested", "要求修改"),
    COMMENTED: tr("Commented", "已评论"),
    DISMISSED: tr("Dismissed", "已撤销"),
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        accessibilityRole="button"
        accessibilityLabel={reviewers.map(([name]) => name).join(", ")}
        style={({ hovered, open }) => [styles.badge, (hovered || open) && work.hover]}
      >
        <View style={[ui.dot, { backgroundColor: deriveAvatarColor(first) }]}>
          <Text style={ui.initial}>{displayInitial(first)}</Text>
        </View>
        {reviewers.length > 1 ? <Text style={styles.meta}>+{reviewers.length - 1}</Text> : null}
        <ChevronDown size={12} color={theme.colors.foregroundMuted} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" width={270}>
        <DropdownMenuLabel>{tr("Reviewers", "评审人")}</DropdownMenuLabel>
        {reviewers.map(([name, status]) => (
          <DropdownMenuHint
            key={name}
            trailing={<Text style={styles.meta}>{states[status] ?? status}</Text>}
          >
            {name}
          </DropdownMenuHint>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function PullRow(props: RowProps) {
  const { row, active, linked, open, select } = props;
  const tr = useGithubText();
  const {
    theme: { colors },
  } = useUnistyles();
  const [hover, setHover] = useState(false);
  const date = row.updatedAt ?? row.createdAt;
  const time = useTimeAgo(date ? new Date(date) : null);
  const label = mergeLabel(row, tr);
  return (
    <View
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
      style={[styles.row, styles.tableRow, hover && work.hover, active && work.selected]}
    >
      <Title {...props} table />
      <View style={styles.reviewer}>
        <Reviewers row={row} />
      </View>
      <View style={styles.column}>
        <Checks {...props} />
      </View>
      <View style={styles.column}>
        <DropdownMenu>
          <DropdownMenuTrigger
            accessibilityRole="button"
            accessibilityLabel={tr("Merge status", "合并状态") + " #" + row.number + " " + label}
            style={({ hovered, open }) => [styles.badge, (hovered || open) && work.hover]}
          >
            <GitMerge size={12} color={colors.foregroundMuted} />
            <Text numberOfLines={1} style={styles.meta}>
              {label}
            </Text>
            <ChevronDown size={11} color={colors.foregroundMuted} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" width={210}>
            <DropdownMenuLabel>{"#" + row.number + " · " + label}</DropdownMenuLabel>
            <DropdownMenuItem onSelect={() => select("checks")}>
              {tr("View checks", "查看检查项")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => followLink(row.url)}>
              {tr("Open on GitHub", "在 GitHub 上打开")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </View>
      <Text numberOfLines={1} style={[styles.time, styles.meta]}>
        {time || "—"}
      </Text>
      <View style={[styles.action, styles.split]}>
        <Pressable
          accessibilityRole="button"
          testID={"github-start-" + row.number}
          onPress={open}
          style={({ hovered }) => [styles.start, hovered && work.hover]}
        >
          <Text style={ui.muted}>
            {linked ? tr("Open", "打开") : tr("New workspace", "新建工作区")}
          </Text>
          <ArrowRight size={13} color={colors.foregroundMuted} />
        </Pressable>
        <DropdownMenu>
          <DropdownMenuTrigger
            accessibilityRole="button"
            accessibilityLabel={tr("More actions", "更多操作") + " #" + row.number}
            style={({ hovered, open }) => [styles.caret, (open || hovered) && work.hover]}
          >
            <ChevronDown size={12} color={colors.foreground} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" width={190}>
            <DropdownMenuItem onSelect={() => select("conversation")}>
              {tr("Conversation", "会话")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => select("checks")}>
              {tr("Checks", "检查")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => select("files")}>
              {tr("Files changed", "变更文件")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => followLink(row.url)}>
              {tr("Open on GitHub", "在 GitHub 上打开")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
    borderLeftWidth: 2,
    borderLeftColor: "transparent",
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    gap: 6,
  },
  compactRow: { minHeight: 60, paddingVertical: 7 },
  tableRow: { height: 68, paddingHorizontal: 16, gap: 12 },
  header: { height: 34, paddingHorizontal: 16, gap: 12, backgroundColor: theme.colors.surface1 },
  target: {
    flex: 1,
    minWidth: 0,
    alignSelf: "stretch",
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  context: { flex: 1, minWidth: 0, gap: 4 },
  ci: {
    height: 20,
    minWidth: 20,
    paddingHorizontal: 3,
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    borderRadius: 4,
  },
  tableCi: { marginLeft: -4, paddingHorizontal: 4 },
  partGap: { gap: 5 },
  // The check button already contributes 3px to each side of the 5px gap.
  checkPart: { gap: 2, marginRight: -3 },
  // Keep the first line of whole items. Lower-priority fields wrap out of view
  // instead of taking space from the title or shrinking each other to ellipses.
  metadata: { flexWrap: "wrap", alignContent: "flex-start" },
  wholeLabel: { flexShrink: 0 },
  title: { color: theme.colors.foreground, fontSize: 14, fontWeight: "600", lineHeight: 20 },
  inline: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
    overflow: "hidden",
    height: 21,
  },
  meta: { fontSize: 12, color: theme.colors.foregroundMuted, lineHeight: 17 },
  author: { flexShrink: 20, minWidth: 0 },
  link: { alignItems: "center", justifyContent: "center", height: 28, width: 20 },
  number: { color: theme.colors.foregroundMuted, fontFamily: theme.fontFamily.mono, fontSize: 12 },
  id: { width: 78 },
  tag: {
    flexShrink: 1,
    minWidth: 0,
    borderWidth: 0,
    fontSize: 11,
    lineHeight: 14,
    backgroundColor: theme.colors.surface1,
  },
  reviewer: {
    width: 86,
    alignItems: "flex-start",
    paddingLeft: 12,
    borderLeftWidth: 1,
    borderColor: theme.colors.border,
  },
  column: { width: 98, alignItems: "flex-start" },
  time: { width: 76 },
  action: { width: 152 },
  split: {
    flexDirection: "row",
    borderRadius: 7,
    borderWidth: 1,
    borderColor: theme.colors.borderAccent,
    backgroundColor: theme.colors.surface1,
    overflow: "hidden",
  },
  start: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    flex: 1,
    height: 27,
  },
  caret: {
    borderLeftWidth: 1,
    borderColor: theme.colors.borderAccent,
    alignItems: "center",
    justifyContent: "center",
    width: 26,
  },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    marginLeft: -7,
    paddingHorizontal: 7,
    height: 25,
    borderRadius: 7,
  },
  badgeLabel: { fontSize: 12, flexShrink: 1 },
  small: { paddingHorizontal: 5, gap: 3, height: 21 },
}));
