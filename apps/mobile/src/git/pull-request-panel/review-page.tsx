import { GithubLinks, useGithubLink } from "./review-markdown";
import { activityRows, ActivityEvent } from "./review-events";
import { useWorkspaceCommitPrefetch } from "./review-browse";
import { ReviewCommits } from "./review-commits";
import { useSessionStore } from "@/stores/session-store";
import { Avatar, Label, StateBadge, CopyValue, DiffStat } from "./review-shared";
import { MergeBox } from "./review-merge";
import type { JobReading } from "./review-logs";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import {
  GitCommitHorizontal,
  ExternalLink,
  RotateCw,
  MessageSquare,
  CheckSquare,
  Square,
  Ellipsis,
  CircleCheck,
  FileDiff,
  CircleDot,
  Check,
} from "lucide-react-native";
import { Description, ThreadBody, TimelineItem, s as timelineStyles } from "./review-timeline";
import { Button } from "@/components/ui/button";

import type { PrPaneCheck, PrPaneData } from "./data";
import type { PrTimelineEntry } from "./timeline";
import { CheckDetails, CheckList, useChecks } from "./review-checks";
import { getCheckIdentity } from "./checks-section";
import {
  discussions,
  reviewData,
  reviewRevision,
  type Discussion,
  type Handoff,
  type Summary,
} from "./review-model";
import { DispatchPreview } from "./review-dispatch";
import { ReviewFiles } from "./review-files";
import { ui, followLink, useGithubText } from "./review-ui";

import { FollowOptions } from "./github-settings";
import {
  GithubWriter,
  GithubDialog,
  ReviewField,
  ReviewActions,
  SubmitReview,
} from "./review-write";

export interface PendingReview {
  description: "loading" | "failed" | "ready";
  activity: "loading" | "failed";
  checks: boolean;
}

function PendingSection({ state, id }: { state: "loading" | "failed"; id: string }) {
  const tr = useGithubText();
  const { theme } = useUnistyles();
  return (
    <View
      testID={"pr-pending-" + id}
      style={[ui.column, ui.pad, { backgroundColor: theme.colors.surface1, borderRadius: 8 }]}
    >
      {state === "failed" ? (
        <Text style={ui.muted}>{tr("Could not load this section.", "此部分加载失败。")}</Text>
      ) : (
        <View
          style={ui.column}
          accessibilityLabel={tr("Loading…", "加载中…")}
          accessibilityState={{ busy: true }}
        >
          {["32%", "91%", "69%"].map((width) => (
            <View
              key={width}
              style={{
                height: 12,
                width: width as `${number}%`,
                backgroundColor: theme.colors.border,
                borderRadius: 4,
              }}
            />
          ))}
        </View>
      )}
    </View>
  );
}

interface PageProps {
  pending?: PendingReview;
  serverId: string;
  cwd: string;
  workspaceId?: string | null;
  scope?: string;
  stale?: boolean;
  prNumber?: number;
  createdAt?: string;
  navigation?: ReviewNavigation;
  data: PrPaneData;
  summary: Summary;
  entries: PrTimelineEntry[];
  onRefresh?: () => void;
  refreshing: boolean;
  actions: ReactNode;
  extraActions?: ReactNode;
  attach?: (entry: Discussion["entry"]) => void;

  addCheck?: (check: PrPaneCheck) => void;
  addAll?: () => void;
}
export type ReviewTab = "conversation" | "commits" | "checks" | "files";
export type ReviewNavigation = { tab: ReviewTab; select: (tab: ReviewTab) => void };
const labels = "workspace.git.pr.reviewPage";

export function ReviewPage(props: PageProps) {
  const { t } = useTranslation();
  const { data, summary, serverId, cwd, onRefresh, workspaceId, pending } = props;
  const workspace = useSessionStore((s) =>
    workspaceId ? s.sessions[serverId]?.workspaces?.get(workspaceId) : undefined,
  );
  const projectId = workspace?.projectId;
  const commits = useSessionStore(
    (s) => s.sessions[serverId]?.serverInfo?.features?.githubCommits === true,
  );
  useWorkspaceCommitPrefetch(
    { cwd, serverId, scope: props.scope },
    summary,
    !!workspaceId && commits && !props.stale && !pending,
  );
  const mergeEnabled = useSessionStore(
    (s) => s.sessions[serverId]?.serverInfo?.features?.githubMerge === true,
  );
  const { theme } = useUnistyles();
  const [selecting, setSelecting] = useState(false);
  const [more, setMore] = useState(false);
  const [width, setWidth] = useState(0);
  const [loadedFiles, setLoadedFiles] = useState(false);
  const wide = width >= 760;
  const compact = width > 0 && width < 540;
  const showActions = wide || (width >= 540 && !!props.navigation);
  const [short, setShort] = useState(false);
  const tr = useGithubText();
  const conversation = useRef<ScrollView>(null);
  const discussionY = useRef(0);
  const [info, setInfo] = useState(false);
  const readings = useRef(new Map<string, JobReading>());
  const [localTab, setLocalTab] = useState<ReviewTab>("conversation");
  const tab = props.navigation?.tab ?? localTab;
  const setTab = props.navigation?.select ?? setLocalTab;
  const [job, setJob] = useState("");
  const [focus, setFocus] = useState<{ path: string; line?: number; side?: string }>();
  const [request, setRequest] = useState<{ revision: string; material: Handoff }>();
  const revision = reviewRevision(summary);
  // An asynchronous job read retains the revision from the selection, not the latest render.
  const dispatch = (material: Handoff) => setRequest({ revision, material });
  const model = useChecks({
    serverId,
    cwd,
    data,
    summary,
    onRefresh,
    dispatch,
    stale: props.stale,
    scope: props.scope,
    prNumber: props.prNumber,
  });
  const selected = model.checks.find((item) => getCheckIdentity(item) === job) ?? model.checks[0];
  const jobKey = selected ? getCheckIdentity(selected) : "";
  const reading = useMemo(() => {
    const saved = readings.current.get(jobKey) ?? {};
    readings.current.set(jobKey, saved);
    return saved;
  }, [jobKey]);
  const choose = (check: PrPaneCheck) => {
    setJob(getCheckIdentity(check));
    setTab("checks");
  };
  const openFile = (path: string, line?: number, side?: string) => {
    setLoadedFiles(true);
    setFocus({ path, line, side });
    setTab("files");
  };
  const renderEntry = (entry: PrTimelineEntry) =>
    entry.kind === "thread" ? (
      <ThreadBody
        entry={entry}
        author={summary.author}
        delegate={(a) =>
          dispatch({
            kind: "review",
            items: reviewData([{ entry: { ...entry, comments: [a] }, bot: false }]),
          })
        }
        attach={props.attach ? () => props.attach?.(entry) : undefined}
      />
    ) : null;
  const items = useMemo(() => discussions(props.entries, summary), [props.entries, summary]);
  const workspaceAction = props.navigation ? props.actions : null;
  const owners =
    summary.baseOwner &&
    summary.headOwner &&
    summary.baseOwner.toLowerCase() !== summary.headOwner.toLowerCase();
  const count = summary.commitCount;
  const base = data.baseRefName;
  const head = data.headRefName;
  const details =
    !wide && tab === "conversation" ? (
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: info }}
        onPress={() => setInfo(!info)}
      >
        <Text style={ui.muted}>{tr("Details", "详情")}</Text>
      </Pressable>
    ) : null;
  const tabIcons = {
    commits: GitCommitHorizontal,
    conversation: MessageSquare,
    checks: CircleCheck,
    files: FileDiff,
  };
  const tabLabels = {
    commits: tr("Commits", "提交"),
    conversation: t(`${labels}.conversation`),
    checks: t("workspace.git.pr.sections.checks"),
    files: tr("Files changed", "文件变更"),
  };
  const tabCounts = {
    conversation: pending || !items.length ? null : items.length,
    commits: pending ? null : count,
    checks: pending && !pending.checks ? null : model.checks.length,
    files: pending ? null : summary.changedFiles,
  };
  const refresh = onRefresh ? (
    <Button
      size="xs"
      variant="ghost"
      accessibilityLabel={t("workspace.git.diff.refresh")}
      testID="pr-pane-refresh"
      loading={props.refreshing}
      disabled={props.refreshing}
      leftIcon={RotateCw}
      onPress={onRefresh}
    />
  ) : null;
  return (
    <GithubLinks url={data.url} workspace={projectId ? { serverId, projectId } : undefined}>
      <GithubWriter
        accountScope={props.scope}
        prNumber={props.prNumber}
        stale={props.stale}
        serverId={serverId}
        cwd={cwd}
        summary={summary}
        open={data.state === "open" || data.state === "draft"}
        refresh={onRefresh}
      >
        <View
          testID="pr-pane"
          style={[ui.fill, styles.root]}
          onLayout={({ nativeEvent: { layout } }) => {
            setWidth(layout.width);
            setShort(layout.height > 0 && layout.height < 460);
          }}
        >
          <View style={[styles.header, !wide && styles.tight]}>
            <View style={ui.row}>
              <ReviewTitle title={data.title} number={data.number} wide={wide} short={short} />
              {showActions ? workspaceAction : null}
              <Button
                size="xs"
                variant="outline"
                leftIcon={ExternalLink}
                testID="pr-pane-view-pr"
                accessibilityLabel={t("workspace.git.pr.actions.openOn", { brand: "GitHub" })}
                onPress={() => followLink(data.url)}
              >
                {wide ? t("workspace.git.pr.actions.openOn", { brand: "GitHub" }) : null}
              </Button>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: more }}
                accessibilityLabel={t("workspace.git.actions.moreActions")}
                testID="pr-more"
                onPress={() => setMore(!more)}
                style={({ hovered }) => [styles.more, (hovered || more) && ui.active]}
              >
                <Ellipsis size={15} color={theme.colors.foregroundMuted} />
              </Pressable>
            </View>
            {more ? (
              <View style={ui.wrap}>
                {!showActions ? workspaceAction : null}
                {refresh}
                {workspaceId ? (
                  <FollowOptions serverId={serverId} workspaceId={workspaceId} />
                ) : null}
                {!pending && tab !== "files" ? <SubmitReview /> : null}
                {items.length ? (
                  <Button
                    testID="pr-bulk"
                    size="xs"
                    variant="ghost"
                    onPress={() => {
                      setSelecting(!selecting);
                      setMore(false);
                      setTab("conversation");
                    }}
                  >
                    {selecting
                      ? tr("Exit selection", "退出选择")
                      : tr("Select comments", "批量选择评论")}
                  </Button>
                ) : null}
                {props.extraActions}
              </View>
            ) : null}
            {!short || more ? (
              <View style={[ui.wrap, styles.meta]}>
                <StateBadge state={data.state} label={t(`workspace.git.pr.states.${data.state}`)} />
                {compact ? (
                  <>
                    <Text style={[ui.strong, ui.fill]} numberOfLines={1}>
                      {summary.author}
                    </Text>
                    {details}
                  </>
                ) : (
                  <Text style={[ui.muted, ui.prose]}>
                    <Text style={[ui.strong, ui.prose]}>{summary.author}</Text>{" "}
                    {!base
                      ? null
                      : data.state === "merged"
                        ? tr("merged into", "已合并到")
                        : data.state === "closed"
                          ? tr("proposed merging into", "曾提议合并到")
                          : count == null
                            ? tr("wants to merge into", "想合并到")
                            : tr(
                                "wants to merge " +
                                  count +
                                  (count === 1 ? " commit" : " commits") +
                                  " into",
                                "想将 " + count + " 个提交合并到",
                              )}
                  </Text>
                )}
                <View style={[ui.row, styles.branches, compact && styles.compactBranches]}>
                  {base ? (
                    <View style={head ? styles.baseBranch : undefined}>
                      <CopyValue
                        label={tr("Copy base branch", "复制目标分支")}
                        branch={owners ? summary.baseOwner + ":" + base : base}
                        value={base}
                      />
                    </View>
                  ) : null}
                  {head ? (
                    <>
                      <Text style={[ui.muted, ui.prose]}>{compact ? "←" : tr("from", "来自")}</Text>
                      <CopyValue
                        label={tr("Copy head branch", "复制源分支")}
                        value={head}
                        branch={owners ? summary.headOwner + ":" + head : head}
                      />
                    </>
                  ) : null}
                </View>
              </View>
            ) : null}
            <View style={[ui.wrap, compact && styles.compactTabs]}>
              {(["conversation", "commits", "checks", "files"] as const)
                .filter((name) => name !== "commits" || commits)
                .map((name) => {
                  const Icon = tabIcons[name];
                  const label = tabLabels[name];
                  const total = tabCounts[name];
                  const badge =
                    total != null ? <Text style={[ui.text, styles.counter]}>{total}</Text> : null;
                  const icon = (
                    <Icon
                      size={15}
                      color={tab === name ? theme.colors.foreground : theme.colors.foregroundMuted}
                    />
                  );
                  const caption =
                    compact && name === "conversation"
                      ? tr("Discuss", "会话")
                      : compact && name === "files"
                        ? tr("Files", "文件")
                        : label;
                  return (
                    <Pressable
                      key={name}
                      accessibilityRole="tab"
                      accessibilityLabel={total == null ? label : label + " " + total}
                      accessibilityState={{ selected: tab === name }}
                      aria-selected={tab === name}
                      testID={"pr-tab-" + name}
                      onPress={() => {
                        setFocus(undefined);
                        if (name === "conversation" && tab === "conversation")
                          conversation.current?.scrollTo({ y: discussionY.current });
                        if (name === "checks" && selected) model.prepare(selected);
                        setTab(name);
                        if (name === "files") setLoadedFiles(true);
                      }}
                      style={[
                        styles.tab,
                        !wide && styles.smallTab,
                        compact && styles.compactTab,
                        tab === name && styles.current,
                      ]}
                    >
                      {compact ? (
                        <View style={styles.tabSummary}>
                          {icon}
                          {badge}
                        </View>
                      ) : (
                        icon
                      )}
                      <Text numberOfLines={1} style={tab === name ? ui.strong : ui.muted}>
                        {caption}
                      </Text>
                      {!compact ? badge : null}
                    </Pressable>
                  );
                })}
              {!compact || (short && !more) ? details : null}
              {!pending && width >= (commits ? 690 : 520) ? (
                <>
                  <View style={ui.fill} />
                  <DiffStat added={summary.additions} removed={summary.deletions} />
                </>
              ) : null}
            </View>
          </View>
          <ScrollView
            testID="gh-conversation"
            ref={conversation}
            style={[ui.fill, tab !== "conversation" && styles.hidden]}
            contentContainerStyle={[ui.pad, wide && styles.content, wide && styles.columns]}
          >
            <View style={[ui.column, wide && ui.fill]}>
              <View pointerEvents="none" style={timelineStyles.track} />
              {pending && pending.description !== "ready" ? (
                <PendingSection id="description" state={pending.description} />
              ) : (
                <Description createdAt={summary.createdAt ?? props.createdAt} summary={summary} />
              )}
              <View
                style={ui.column}
                onLayout={(e) => {
                  discussionY.current = e.nativeEvent.layout.y;
                }}
              >
                {pending ? (
                  <>
                    <PendingSection id="timeline" state={pending.activity} />
                    <PendingSection id="merge" state={pending.activity} />
                  </>
                ) : (
                  <>
                    <Comments
                      events={summary.events}
                      earlier={summary.earlierEvents}
                      selecting={selecting}
                      items={items}
                      author={summary.author}
                      attach={props.attach}
                      dispatch={dispatch}
                      openFile={openFile}
                      addAll={props.addAll}
                    />
                    <MergeBox
                      target={
                        mergeEnabled
                          ? {
                              serverId,
                              cwd,
                              refresh: onRefresh,
                              disabled: props.stale,
                              local: !!workspaceId,
                              workspace: workspaceAction,
                            }
                          : undefined
                      }
                      data={data}
                      model={model}
                      choose={choose}
                      actions={props.navigation ? null : props.actions}
                    />
                    <ReviewActions serverId={serverId} />
                  </>
                )}
              </View>

              {data.truncated ? <Text style={ui.muted}>{t(`${labels}.truncated`)}</Text> : null}
            </View>
            {wide ? (
              <View style={styles.aside}>
                <ReviewInfo summary={summary} partial={!!pending} />
              </View>
            ) : null}
          </ScrollView>
          {pending &&
          (tab === "files" ||
            tab === "commits" ||
            (tab === "checks" && !data.checks.some((check) => check.detailRef))) ? (
            <PendingSection id={tab} state={pending.activity} />
          ) : null}
          {tab === "commits" && commits && summary.headSha ? (
            <ReviewCommits
              key={summary.headSha}
              source={{ serverId, cwd, scope: props.scope }}
              summary={summary}
            />
          ) : null}
          {tab === "checks" && (!pending || data.checks.some((check) => check.detailRef)) ? (
            selected ? (
              <View style={[ui.fill, wide && styles.checkColumns]}>
                {wide ? (
                  <View style={styles.checkNav}>
                    <CheckList model={model} choose={choose} selected={selected} />
                  </View>
                ) : null}
                <CheckDetails
                  key={jobKey}
                  reading={reading}
                  wide={wide}
                  choose={choose}
                  model={model}
                  check={selected}
                  openFile={openFile}
                  addCheck={props.addCheck}
                />
              </View>
            ) : (
              <View style={[ui.fill, styles.empty]} testID="pr-empty-checks">
                <CircleCheck size={36} color={theme.colors.foregroundMuted} />
                <Text style={[ui.strong, { fontSize: 16 }]}>{tr("No checks", "暂无检查")}</Text>
                <Text style={ui.muted}>
                  {tr(
                    "No checks have been reported for this pull request.",
                    "此拉取请求还没有检查记录。",
                  )}
                </Text>
              </View>
            )
          ) : null}
          {summary.baseSha && (loadedFiles || tab === "files") ? (
            <View style={[ui.fill, tab !== "files" && styles.hidden]}>
              <ReviewFiles
                key={summary.baseSha + summary.headSha}
                scope={props.scope}
                prNumber={props.prNumber}
                serverId={serverId}
                cwd={cwd}
                summary={summary}
                wide={wide}
                items={items}
                renderEntry={renderEntry}
                focus={focus}
                checks={model}
                choose={choose}
                dispatch={dispatch}
              />
            </View>
          ) : null}
          {!wide && info ? (
            <GithubDialog title={tr("Details", "详情")} close={() => setInfo(false)}>
              <ReviewInfo summary={summary} partial={!!pending} />
            </GithubDialog>
          ) : null}
          {request && (request.revision !== revision || props.stale) ? (
            <GithubDialog
              title={tr("Pull request changed", "拉取请求已更新")}
              close={() => setRequest(undefined)}
            >
              <Text style={ui.warning}>
                {tr(
                  "Refresh and select the checks or comments again before sending.",
                  "请刷新并重新选择检查或评论，再交给 Agent。",
                )}
              </Text>
            </GithubDialog>
          ) : request ? (
            <DispatchPreview
              serverId={serverId}
              cwd={workspace?.workspaceDirectory ?? cwd}
              workspaceId={workspaceId}
              summary={summary}
              request={request.material}
              close={() => setRequest(undefined)}
            />
          ) : null}
        </View>
      </GithubWriter>
    </GithubLinks>
  );
}

function ReviewInfo({ summary, partial }: { summary: Summary; partial?: boolean }) {
  const { t } = useTranslation();
  const { theme } = useUnistyles();
  const tr = useGithubText();
  const openLink = useGithubLink();
  const reviewers = Object.entries(summary.reviewers);
  const { colors } = theme;
  return (
    <View>
      {!partial || reviewers.length > 0 ? (
        <View style={styles.section}>
          <ReviewField field="reviewers" title={t(`${labels}.reviewers`)} />
          {reviewers.length ? (
            reviewers.map(([name, state]) => {
              const [Icon, color, verb] =
                state === "APPROVED"
                  ? ([Check, colors.statusSuccess, "approved"] as const)
                  : state === "CHANGES_REQUESTED"
                    ? ([FileDiff, colors.statusDanger, "changes"] as const)
                    : state === "PENDING"
                      ? ([CircleDot, colors.statusWarning, "pending"] as const)
                      : ([MessageSquare, colors.foregroundMuted, "reviewed"] as const);
              return (
                <View key={name} style={ui.row}>
                  <Avatar login={name} size={22} />
                  <Text numberOfLines={1} style={[ui.strong, ui.fill]}>
                    {name}
                  </Text>
                  <Icon accessibilityLabel={t(`${labels}.${verb}`)} size={16} color={color} />
                </View>
              );
            })
          ) : (
            <Text style={ui.muted}>{tr("No reviews", "暂无评审")}</Text>
          )}
        </View>
      ) : null}
      <PeopleLabels summary={summary} partial={partial} />
      {!partial ? (
        <View style={styles.section}>
          <Text style={[ui.muted, styles.caption]}>{tr("Development", "关联 Issue")}</Text>
          {summary.issues.length ? (
            summary.issues.map((issue) => (
              <Pressable
                key={issue.url}
                style={[ui.row, { alignItems: "flex-start" }]}
                accessibilityRole="link"
                onPress={() => openLink(issue.url)}
              >
                <View style={{ flexShrink: 0, marginTop: 2 }}>
                  <CircleDot size={14} color={colors.statusSuccess} />
                </View>
                <Text style={ui.text}>
                  #{issue.number} {issue.title}
                </Text>
              </Pressable>
            ))
          ) : (
            <Text style={ui.muted}>{tr("None", "暂无")}</Text>
          )}
        </View>
      ) : null}
    </View>
  );
}

function Comments({
  events,
  earlier,
  selecting,
  items,
  author,
  attach,
  openFile,
  dispatch,
  addAll,
}: {
  events?: Summary["events"];
  earlier?: boolean;
  selecting: boolean;
  items: Discussion[];
  author?: string | null;
  attach?: PageProps["attach"];
  openFile: (path: string, line?: number, side?: string) => void;
  dispatch: (input: Handoff) => void;
  addAll?: () => void;
}) {
  const { t } = useTranslation();
  const [filter, setFilter] = useState<"all" | "people" | "bots">("all");
  const { theme } = useUnistyles();
  const [ids, setIds] = useState<string[]>([]);
  const filtered = {
    all: items,
    people: items.filter((item) => !item.bot),
    bots: items.filter((item) => item.bot),
  };
  const mixed = filtered.people.length > 0 && filtered.bots.length > 0;
  const visible = mixed ? filtered[filter] : items;
  const showEvents = !mixed || filter === "all";
  const rows = activityRows(visible, showEvents ? events : undefined);
  const tr = useGithubText();
  const selected = visible.filter((item) => ids.includes(item.entry.id));

  const send = (list: Discussion[]) => dispatch({ kind: "review", items: reviewData(list) });
  const toggle = (values: string[], id: string) =>
    values.includes(id) ? values.filter((value) => value !== id) : [...values, id];
  const unresolved = visible.filter(({ entry }) =>
    entry.kind === "thread"
      ? !entry.isResolved && !entry.location?.isOutdated
      : !!entry.activity.body.trim(),
  );
  return (
    <>
      {selecting ? (
        <View style={[ui.wrap, { marginLeft: 56 }]}>
          <View style={ui.fill} />
          {items.length > 0 ? (
            <View style={ui.row}>
              <Button
                size="xs"
                variant="ghost"
                onPress={() => setIds(ids.length ? [] : unresolved.map((item) => item.entry.id))}
              >
                {ids.length ? t("common.actions.cancel") : t("common.actions.selectAll")}
              </Button>
              {selected.length ? (
                <Button size="xs" onPress={() => send(selected)}>
                  {t(`${labels}.delegate`)} ({selected.length})
                </Button>
              ) : null}
            </View>
          ) : null}
          {items.length && addAll ? (
            <Button size="xs" variant="ghost" onPress={addAll}>
              {t("workspace.git.pr.actions.addAllToChat")}
            </Button>
          ) : null}
        </View>
      ) : null}
      {mixed ? (
        <View style={[ui.row, styles.filters]}>
          {(["all", "people", "bots"] as const).map((key) => (
            <Pressable
              key={key}
              testID={"pr-filter-" + key}
              accessibilityRole="button"
              aria-pressed={filter === key}
              style={({ hovered }) => [styles.filter, (filter === key || hovered) && ui.active]}
              onPress={() => {
                setFilter(key);
                setIds([]);
              }}
            >
              <Text style={filter === key ? ui.strong : ui.muted}>
                {t(`${labels}.${key}`)} {filtered[key].length}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {showEvents && earlier ? (
        <Text style={[ui.muted, timelineStyles.nested]}>
          {tr("Showing the latest 100 events", "仅显示最近 100 个事件")}
        </Text>
      ) : null}
      {!rows.length ? (
        <Text style={[ui.muted, timelineStyles.nested]}>
          {t("workspace.git.pr.empty.noActivity")}
        </Text>
      ) : null}
      {rows.map((row) => {
        if ("events" in row) return <ActivityEvent key={row.events[0].id} events={row.events} />;
        const item = row.discussion;
        const { entry } = item;
        const location = entry.kind === "thread" ? entry.location : null;
        const Check = ids.includes(entry.id) ? CheckSquare : Square;
        return (
          <TimelineItem
            delegate={(a) =>
              send([
                a && entry.kind === "thread"
                  ? { ...item, entry: { ...entry, comments: [a] } }
                  : item,
              ])
            }
            key={entry.id}
            item={item}
            author={author}
            openFile={openFile}
            attach={attach ? () => attach(entry) : undefined}
          >
            {selecting ? (
              <Pressable
                accessibilityRole="checkbox"
                accessibilityState={{ checked: ids.includes(entry.id) }}
                accessibilityLabel={t("common.actions.select") + " " + (location?.path ?? entry.id)}
                onPress={() => setIds(toggle(ids, entry.id))}
                style={styles.select}
              >
                <Check
                  size={14}
                  color={ids.includes(entry.id) ? theme.colors.link : theme.colors.foregroundMuted}
                />
              </Pressable>
            ) : null}
          </TimelineItem>
        );
      })}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  empty: { alignItems: "center", justifyContent: "center", gap: 10 },
  root: { backgroundColor: theme.colors.surface0 },
  filters: { gap: 4, marginLeft: 56 },
  filter: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6 },
  select: { padding: 6 },
  header: {
    gap: 10,
    paddingHorizontal: 20,
    paddingTop: 16,
    borderBottomWidth: 1,
    borderColor: theme.colors.border,
  },
  more: {
    width: 29,
    height: 29,
    borderRadius: 7,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: theme.colors.border,
  },

  content: { paddingHorizontal: 20, paddingVertical: 16 },
  checkColumns: { flexDirection: "row" },
  checkNav: { width: 264, borderRightWidth: 1, borderColor: theme.colors.border, padding: 8 },
  number: { color: theme.colors.foregroundMuted, fontWeight: "400" },
  section: { paddingVertical: 12, borderBottomWidth: 1, borderColor: theme.colors.border, gap: 8 },
  caption: { fontWeight: "600", fontSize: 12 },
  counter: {
    fontSize: 12,
    lineHeight: 19,
    paddingHorizontal: 6,
    minWidth: 19,
    textAlign: "center",
    backgroundColor: theme.colors.surface2,
    borderRadius: 99,
    overflow: "hidden",
  },
  meta: { gap: 6, paddingBottom: 6 },
  branches: { maxWidth: "100%", gap: 6 },
  compactBranches: { width: "100%" },
  baseBranch: { maxWidth: "45%", flexShrink: 0 },
  title: { fontSize: 27, fontWeight: "400", color: theme.colors.foreground },
  tab: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 6,
    paddingVertical: 11,
    borderWidth: 1,
    borderTopLeftRadius: 7,
    borderTopRightRadius: 7,
    marginBottom: -1,
    borderColor: "transparent",
    flexShrink: 0,
  },
  current: {
    borderColor: theme.colors.border,
    borderBottomColor: theme.colors.surface0,
    backgroundColor: theme.colors.surface0,
    zIndex: 1,
  },
  aside: { width: "26%", minWidth: 194, maxWidth: 360 },
  tight: { paddingHorizontal: 10, paddingTop: 5, gap: 3 },
  smallTitle: { fontSize: 18, lineHeight: 24 },
  compactTabs: { gap: 2 },
  compactTab: { flexDirection: "column", flex: 1, minWidth: 58, gap: 2 },
  tabSummary: { height: 19, flexDirection: "row", alignItems: "center", gap: 4 },
  smallTab: { paddingVertical: 6, paddingHorizontal: 2, gap: 3 },
  columns: { flexDirection: "row", gap: 18 },
  hidden: { display: "none" },
}));

export function PeopleLabels({
  summary,
  partial,
}: {
  partial?: boolean;
  summary: { labels: { name: string; color?: string }[]; assignees: string[] };
}) {
  const { t } = useTranslation();
  const tr = useGithubText();
  return (
    <>
      {!partial || summary.assignees.length > 0 ? (
        <View style={styles.section}>
          <ReviewField field="assignees" title={t(`${labels}.assignees`)} />
          {summary.assignees.length ? (
            summary.assignees.map((name) => (
              <View key={name} style={ui.row}>
                <Avatar login={name} size={22} />
                <Text style={ui.strong}>{name}</Text>
              </View>
            ))
          ) : (
            <Text style={ui.muted}>{tr("No one assigned", "无人负责")}</Text>
          )}
        </View>
      ) : null}
      {!partial || summary.labels.length > 0 ? (
        <View style={styles.section}>
          <ReviewField field="labels" title={t(`${labels}.labels`)} />
          {summary.labels.length ? (
            <View style={ui.wrap}>
              {summary.labels.map((label) => (
                <Label key={label.name} {...label} />
              ))}
            </View>
          ) : (
            <Text style={ui.muted}>{tr("None", "暂无")}</Text>
          )}
        </View>
      ) : null}
    </>
  );
}
export function ReviewTitle({
  title,
  number,
  wide,
  short,
}: {
  title: string;
  number: number;
  wide: boolean;
  short?: boolean;
}) {
  return (
    <Text
      testID="pr-pane-title"
      style={[styles.title, ui.fill, !wide && styles.smallTitle]}
      numberOfLines={short ? 1 : 3}
    >
      {title}
      {"\u00a0"}
      <Text style={styles.number}>#{number}</Text>
    </Text>
  );
}
