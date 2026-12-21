import type { JobReading } from "./review-logs";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import {
  ExternalLink,
  RotateCw,
  MessageSquare,
  CheckSquare,
  Square,
  Ellipsis,
  CircleCheck,
  FileDiff,
  CircleDot,
  ChevronDown,
  ChevronRight,
} from "lucide-react-native";
import { CODE_SURFACE_DATASET } from "@/styles/code-surface";
import { Button } from "@/components/ui/button";
import { MarkdownRenderer } from "@/components/markdown/renderer";
import { PullRequestStateIcon } from "@/git/pull-request-state-icon";
import { formatTimeAgo } from "@/utils/time";
import type { PrPaneCheck, PrPaneData } from "./data";
import type { PrTimelineEntry } from "./timeline";
import { CheckDetails, CheckList, useChecks } from "./review-checks";
import { getCheckIdentity } from "./checks-section";
import {
  discussions,
  reviewData,
  type Discussion,
  type Handoff,
  type Summary,
} from "./review-model";
import { DispatchPreview } from "./review-dispatch";
import { ReviewFiles } from "./review-files";
import { Person, ui, followLink, useGithubText } from "./review-ui";

import { FollowOptions } from "./github-settings";
import {
  GithubWriter,
  GithubDialog,
  ReviewField,
  ReviewActions,
  ThreadActions,
  SubmitReview,
} from "./review-write";

interface PageProps {
  serverId: string;
  cwd: string;
  workspaceId?: string | null;
  prNumber?: number;
  navigation?: ReviewNavigation;
  data: PrPaneData;
  summary: Summary;
  entries: PrTimelineEntry[];
  onRefresh?: () => void;
  refreshing: boolean;
  actions: ReactNode;
  extraActions?: ReactNode;
  renderEntry: (entry: PrTimelineEntry) => ReactNode;
  addCheck?: (check: PrPaneCheck) => void;
  addAll?: () => void;
}
export type ReviewTab = "conversation" | "checks" | "files";
export type ReviewNavigation = { tab: ReviewTab; select: (tab: ReviewTab) => void };
const labels = "workspace.git.pr.reviewPage";

export function ReviewPage(props: PageProps) {
  const { t } = useTranslation();
  const { data, summary, serverId, cwd, onRefresh, workspaceId } = props;
  const { theme } = useUnistyles();
  const [more, setMore] = useState(false);
  const [width, setWidth] = useState(0);
  const [loadedFiles, setLoadedFiles] = useState(false);
  const wide = width >= 760;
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
  const [request, dispatch] = useState<Handoff>();
  const model = useChecks({
    serverId,
    cwd,
    data,
    summary,
    onRefresh,
    dispatch,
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
  const renderEntry = (entry: PrTimelineEntry) => (
    <View style={ui.card}>
      {props.renderEntry(entry)}
      <ThreadActions entry={entry} />
    </View>
  );
  const items = useMemo(() => discussions(props.entries, summary), [props.entries, summary]);
  const changes = Object.entries(summary.reviewers)
    .filter(([, state]) => state === "CHANGES_REQUESTED")
    .map(([login]) => login);
  const pending = model.checks.filter((c) => c.status === "pending").length;
  const failed = model.failed.length;

  const blocked =
    changes.length > 0 ||
    data.reviewDecision === "changes_requested" ||
    data.forgeSpecific?.mergeStateStatus === "BLOCKED";

  const tabIcons = { conversation: MessageSquare, checks: CircleCheck, files: FileDiff };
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
    <GithubWriter
      prNumber={props.prNumber}
      key={summary.url + summary.headSha + summary.baseSha}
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
            <Text
              testID="pr-pane-title"
              style={[styles.title, ui.fill, !wide && styles.smallTitle]}
              numberOfLines={wide && !short ? 2 : 1}
            >
              {data.title}
            </Text>
            {showActions ? props.actions : null}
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
              {!showActions ? props.actions : null}
              {refresh}
              {workspaceId ? <FollowOptions serverId={serverId} workspaceId={workspaceId} /> : null}
              {tab !== "files" ? <SubmitReview /> : null}
              {props.extraActions}
            </View>
          ) : null}
          {!short || more ? (
            <View style={wide || more ? ui.wrap : ui.row}>
              <View style={[ui.row, ui.pill, styles.state, data.state === "open" && ui.plus]}>
                <PullRequestStateIcon size={14} state={data.state} />
                <Text
                  testID="pr-pane-state"
                  style={[ui.strong, data.state === "open" && ui.success]}
                >
                  {t(`workspace.git.pr.states.${data.state}`)}
                </Text>
              </View>
              {wide || more ? (
                <>
                  <Text style={ui.text} numberOfLines={1}>
                    {data.repoOwner && data.repoName
                      ? data.repoOwner + "/" + data.repoName
                      : data.projectPath}
                  </Text>
                  <View style={[ui.row, styles.refs]}>
                    <Text
                      dataSet={CODE_SURFACE_DATASET}
                      style={[ui.mono, ui.pill]}
                      numberOfLines={1}
                    >
                      {data.baseRefName}
                    </Text>
                    <Text style={ui.muted}>←</Text>
                    <Text
                      dataSet={CODE_SURFACE_DATASET}
                      style={[ui.mono, ui.pill]}
                      numberOfLines={1}
                    >
                      {data.headRefName}
                    </Text>
                  </View>
                </>
              ) : null}
              <Text style={ui.success}>+{summary.additions}</Text>
              <Text style={ui.danger}>−{summary.deletions}</Text>
              <Text style={ui.muted} numberOfLines={1}>
                #{data.number} · {summary.author} · {summary.headSha.slice(0, 7)}
              </Text>
              {wide ? (
                <>
                  <View style={ui.fill} />
                  <Text style={ui.muted}>{formatTimeAgo(new Date(summary.updatedAt))}</Text>
                </>
              ) : null}
            </View>
          ) : null}
          <View style={ui.row}>
            {(["conversation", "checks", "files"] as const).map((name) => {
              const Icon = tabIcons[name];
              return (
                <Pressable
                  key={name}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: tab === name }}
                  aria-selected={tab === name}
                  testID={"pr-tab-" + name}
                  onPress={() => {
                    setFocus(undefined);
                    if (name === "conversation" && tab === "conversation")
                      conversation.current?.scrollTo({ y: discussionY.current });
                    setTab(name);
                    if (name === "files") setLoadedFiles(true);
                  }}
                  style={[styles.tab, !wide && styles.smallTab, tab === name && styles.current]}
                >
                  <Icon
                    size={13}
                    color={tab === name ? theme.colors.foreground : theme.colors.foregroundMuted}
                  />
                  <Text style={tab === name ? ui.strong : ui.muted}>
                    {name === "checks"
                      ? t("workspace.git.pr.sections.checks")
                      : t(`${labels}.${name}`)}
                  </Text>
                  {name !== "conversation" || items.length ? (
                    <Text style={[ui.muted, ui.pill]}>
                      {name === "files"
                        ? summary.changedFiles
                        : name === "checks"
                          ? model.checks.length
                          : items.length}
                    </Text>
                  ) : null}
                </Pressable>
              );
            })}
            {!wide && tab === "conversation" ? (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: info }}
                onPress={() => setInfo(!info)}
              >
                <Text style={ui.muted}>{tr("Details", "详情")}</Text>
              </Pressable>
            ) : null}
          </View>
        </View>
        {tab === "conversation" && (failed || pending || (blocked && data.state === "open")) ? (
          <View style={[ui.row, styles.attention]}>
            <Pressable
              accessibilityRole="button"
              style={ui.fill}
              onPress={() => {
                const issue = model.failed[0] ?? model.checks.find((c) => c.status === "pending");
                if (issue) choose(issue);
                else if (changes.length) conversation.current?.scrollTo({ y: discussionY.current });
                else followLink(data.url);
              }}
            >
              <Text numberOfLines={1} style={failed ? ui.danger : ui.warning}>
                {failed
                  ? failed + " " + t("workspace.git.pr.checksSummary.failedLabel")
                  : pending
                    ? pending + " " + t("workspace.git.pr.checksSummary.runningLabel")
                    : changes.length
                      ? changes.join(", ") + " " + t(`${labels}.changes`)
                      : t(`${labels}.blocked`)}{" "}
                ›
              </Text>
            </Pressable>
            {failed ? (
              <Button
                size="xs"
                variant="ghost"
                disabled={model.busy}
                onPress={() => void model.fix(model.failed)}
              >
                {t(`${labels}.fix`)}
              </Button>
            ) : null}
          </View>
        ) : null}
        <ScrollView
          ref={conversation}
          style={[ui.fill, tab !== "conversation" && styles.hidden]}
          contentContainerStyle={[ui.pad, wide && styles.content, wide && styles.columns]}
        >
          <View style={[ui.column, wide && ui.fill]}>
            <View style={ui.card}>
              <View style={ui.bar}>
                <Person name={summary.author ?? "—"} />
                <Text style={ui.muted}>{formatTimeAgo(new Date(summary.updatedAt))}</Text>
                <View style={ui.fill} />
                <ReviewActions edit />
              </View>
              <View style={ui.pad}>
                {summary.body ? (
                  <MarkdownRenderer compact text={summary.body} onLinkPress={followLink} />
                ) : (
                  <Text style={ui.muted}>{t(`${labels}.noBody`)}</Text>
                )}
              </View>
            </View>
            <View
              style={ui.column}
              onLayout={(e) => {
                discussionY.current = e.nativeEvent.layout.y;
              }}
            >
              <Comments
                items={items}
                renderEntry={props.renderEntry}
                dispatch={dispatch}
                openFile={openFile}
                addAll={props.addAll}
              />
              <ReviewActions />
            </View>

            {data.truncated ? <Text style={ui.muted}>{t(`${labels}.truncated`)}</Text> : null}
          </View>
          {wide ? (
            <View style={styles.aside}>
              <ReviewInfo summary={summary} />
            </View>
          ) : null}
        </ScrollView>
        {tab === "checks" ? (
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
            <Text style={[ui.muted, ui.pad]}>{t("workspace.git.pr.empty.noJobs")}</Text>
          )
        ) : null}
        {loadedFiles || tab === "files" ? (
          <View style={[ui.fill, tab !== "files" && styles.hidden]}>
            <ReviewFiles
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
            <ReviewInfo summary={summary} />
          </GithubDialog>
        ) : null}
        {request ? (
          <DispatchPreview
            serverId={serverId}
            cwd={cwd}
            workspaceId={workspaceId}
            summary={summary}
            request={request}
            close={() => dispatch(undefined)}
          />
        ) : null}
      </View>
    </GithubWriter>
  );
}

function ReviewInfo({ summary }: { summary: Summary }) {
  const { t } = useTranslation();
  const { theme } = useUnistyles();
  return (
    <View style={ui.column}>
      <ReviewField field="assignees" title={t(`${labels}.assignees`)} />
      {summary.assignees.length ? (
        summary.assignees.map((name) => <Person name={name} key={name} />)
      ) : (
        <Text style={ui.muted}>—</Text>
      )}
      <ReviewField field="reviewers" title={t(`${labels}.reviewers`)} />
      {!Object.keys(summary.reviewers).length ? <Text style={ui.muted}>—</Text> : null}
      {Object.entries(summary.reviewers).map(([name, state]) => (
        <View key={name} style={ui.row}>
          <Person name={name} />
          <View style={ui.fill} />
          <Text
            style={
              state === "APPROVED"
                ? ui.success
                : state === "CHANGES_REQUESTED"
                  ? ui.warning
                  : ui.muted
            }
          >
            {t(
              `${labels}.${state === "APPROVED" ? "approved" : state === "CHANGES_REQUESTED" ? "changes" : state === "PENDING" ? "pending" : "reviewed"}`,
            )}
          </Text>
        </View>
      ))}
      <ReviewField field="labels" title={t(`${labels}.labels`)} />
      {summary.labels.length ? (
        <>
          <View style={ui.wrap}>
            {summary.labels.map((label) => (
              <Text
                key={label.name}
                style={[ui.text, ui.pill, { borderWidth: 1, borderColor: "#" + label.color }]}
              >
                {label.name}
              </Text>
            ))}
          </View>
        </>
      ) : null}
      {summary.issues.length ? <Text style={ui.muted}>{t(`${labels}.issues`)}</Text> : null}
      {summary.issues.map((issue) => (
        <Pressable key={issue.url} accessibilityRole="link" onPress={() => followLink(issue.url)}>
          <View style={ui.row}>
            <CircleDot size={13} color={theme.colors.statusSuccess} />
            <Text style={ui.text}>
              #{issue.number} {issue.title}
            </Text>
          </View>
        </Pressable>
      ))}
    </View>
  );
}

function Comments({
  items,
  renderEntry,
  openFile,
  dispatch,
  addAll,
}: {
  items: Discussion[];
  renderEntry: PageProps["renderEntry"];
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
  const selected = visible.filter((item) => ids.includes(item.entry.id));
  const [expanded, setExpanded] = useState<string[]>([]);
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
      <View style={ui.wrap}>
        <MessageSquare size={14} color={theme.colors.foregroundMuted} />
        <Text style={ui.strong}>{t(`${labels}.comments`)}</Text>
        <Text style={[ui.muted, ui.pill]}>
          {items.reduce(
            (n, { entry }) => n + (entry.kind === "thread" ? entry.comments.length : 1),
            0,
          )}
        </Text>
        <View style={ui.fill} />
        {items.length > 1 ? (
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
      {!visible.length ? (
        <Text style={ui.muted}>{t("workspace.git.pr.empty.noActivity")}</Text>
      ) : null}
      {visible.map((item) => {
        const { entry, patch } = item;
        const location = entry.kind === "thread" ? entry.location : null;
        const open = expanded.includes(entry.id);
        const Check = ids.includes(entry.id) ? CheckSquare : Square;
        return (
          <View key={entry.id} style={ui.card}>
            {location || patch || item.bot || item.state === "changes_requested" ? (
              <View style={ui.bar}>
                {location ? (
                  <Text
                    dataSet={CODE_SURFACE_DATASET}
                    style={[ui.mono, ui.fill]}
                    numberOfLines={1}
                    ellipsizeMode="middle"
                  >
                    {location.path}
                    {location.line ? ":" + location.line : ""}
                  </Text>
                ) : null}
                {item.state === "changes_requested" ? (
                  <Text style={ui.warning}>{t(`${labels}.changes`)}</Text>
                ) : null}
                {item.bot ? <Text style={[ui.pill, ui.muted]}>{t(`${labels}.bots`)}</Text> : null}
                {patch ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    leftIcon={open ? ChevronDown : ChevronRight}
                    accessibilityLabel={t(
                      open
                        ? "workspace.git.pr.reviewPage.hideDiff"
                        : "workspace.git.pr.reviewPage.showDiff",
                    )}
                    testID={"pr-patch-" + entry.id}
                    onPress={() => setExpanded(toggle(expanded, entry.id))}
                  />
                ) : null}
                {location && !location.isOutdated ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    leftIcon={ExternalLink}
                    accessibilityLabel={t(`${labels}.inFiles`)}
                    onPress={() => openFile(location.path, location.line, item.side)}
                  />
                ) : null}
              </View>
            ) : null}
            {open && patch ? (
              <ScrollView nestedScrollEnabled style={styles.snippet}>
                {patch.split("\n").map((line, i) => (
                  <Text
                    key={i}
                    dataSet={CODE_SURFACE_DATASET}
                    selectable
                    style={[
                      ui.mono,
                      styles.code,
                      line.startsWith("+")
                        ? ui.plus
                        : line.startsWith("-")
                          ? ui.minus
                          : line.startsWith("@@")
                            ? ui.hunk
                            : null,
                    ]}
                  >
                    {line}
                  </Text>
                ))}
              </ScrollView>
            ) : null}
            {renderEntry(entry)}
            <ThreadActions entry={entry}>
              <View style={ui.fill} />
              {items.length > 1 ? (
                <Pressable
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: ids.includes(entry.id) }}
                  accessibilityLabel={
                    t("common.actions.select") + " " + (location?.path ?? entry.id)
                  }
                  onPress={() => setIds(toggle(ids, entry.id))}
                  style={styles.select}
                >
                  <Check
                    size={14}
                    color={
                      ids.includes(entry.id) ? theme.colors.link : theme.colors.foregroundMuted
                    }
                  />
                </Pressable>
              ) : null}
              <Button size="xs" variant="ghost" onPress={() => send([item])}>
                {t(`${labels}.delegate`)}
              </Button>
            </ThreadActions>
          </View>
        );
      })}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: { backgroundColor: theme.colors.surface0 },
  filters: { gap: 4 },
  filter: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6 },
  select: { padding: 6 },
  header: {
    gap: 6,
    paddingHorizontal: 20,
    paddingTop: 12,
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
  state: { gap: 4, paddingHorizontal: 8, paddingVertical: 3 },
  refs: { flexShrink: 1, gap: 5 },
  content: { paddingHorizontal: 20, paddingVertical: 16 },
  checkColumns: { flexDirection: "row" },
  checkNav: { width: 264, borderRightWidth: 1, borderColor: theme.colors.border, padding: 8 },
  title: { fontSize: 20, fontWeight: "600", color: theme.colors.foreground },
  tab: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 6,
    paddingVertical: 9,
    borderBottomWidth: 2,
    borderColor: "transparent",
    flexShrink: 1,
  },
  current: { borderColor: theme.colors.foreground },
  aside: { width: "26%", minWidth: 255, maxWidth: 360 },
  tight: { paddingHorizontal: 10, paddingTop: 5, gap: 3 },
  smallTitle: { fontSize: 16 },
  smallTab: { paddingVertical: 6, paddingHorizontal: 2, gap: 3 },
  attention: {
    paddingHorizontal: 14,
    minHeight: 32,
    borderBottomWidth: 1,
    borderColor: theme.colors.border,
  },
  columns: { flexDirection: "row", gap: 18 },
  hidden: { display: "none" },
  snippet: { maxHeight: 300 },
  code: { lineHeight: 18, paddingHorizontal: 10 },
}));
