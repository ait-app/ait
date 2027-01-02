import { GithubLinks } from "./review-markdown";
import { useGithubTarget } from "./github-target";
import { itemNumber, repositoryUrl } from "./github-references";
import { useStableEvent } from "@/hooks/use-stable-event";
import { useRef } from "react";
import { useGithubLocation } from "./github-navigation";
import { useGithubRefresh, useGithubVisible } from "./github-events";
import { useGithubPrefetch } from "./github-prefetch";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  githubKey,
  restoreGithubView,
  useGithubRead,
  detailRead,
  timelineRead,
  displayReview,
} from "./github-queries";

import { PullRequestPane } from "./pane";
import { router } from "expo-router";
import { CODE_SURFACE_DATASET } from "@/styles/code-surface";
import { Button } from "@/components/ui/button";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { ResizeHandle } from "@/components/resize-handle";
import { IssueConversation } from "./github-issue";
import { CompactRow, PullColumns, PullRow } from "./github-pulls";
import type { ReviewTab } from "./review-page";
import { useToast } from "@/contexts/toast-context";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useSessionStore } from "@/stores/session-store";
import { buildHostWorkspaceRoute, buildHostAgentDetailRoute } from "@/utils/host-routes";
import { useDraftStore } from "@/stores/draft-store";
import { buildDraftStoreKey } from "@/stores/draft-keys";
import { Choice, ui, followLink } from "./review-ui";
import { useGithubText } from "./review-write";
import { issueBranch, issueContext, type GithubItem, type GithubKind } from "./github";

import { useUnistyles } from "react-native-unistyles";
import {
  CircleDot,
  ExternalLink,
  Table2,
  ChevronDown,
  Search,
  X,
  RotateCw,
  ArrowLeft,
  PanelLeft,
  CheckSquare,
  Square,
} from "lucide-react-native";
import { SelectField } from "@/components/ui/select-field";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { useTimeAgo } from "@/hooks/use-time-ago";
import { work } from "./github-work-styles";
const TABLE_MIN_WIDTH = 840;
type Host = { serverId: string; label: string };
type Scope = { scope?: string; serverId: string; projectId: string; cwd: string };
type Filter = "all" | "assigned" | "authored" | "review";
type PickOption = { id: string; label: string };

function Picker({
  label,
  value,
  items,
  change,
  chip = false,
}: {
  label: string;
  value: string;
  items: PickOption[];
  change: (key: string) => void;
  chip?: boolean;
}) {
  const { theme } = useUnistyles();
  const current = items.find((item) => item.id === value);
  return (
    <SelectField
      field={false}
      label={label}
      value={value}
      selectedDisplay={current ?? null}
      placeholder={label}
      emptyText="—"
      options={items.map((item) => ({ ...item, value: item.id }))}
      onChange={change}
      searchable={items.length > 8}
      renderTrigger={({ hovered, active }) => (
        <View style={[work.select, chip && work.chip, (hovered || active) && work.hover]}>
          <Text numberOfLines={1} style={chip ? ui.muted : ui.text}>
            {current?.label ?? label}
          </Text>
          <ChevronDown size={12} color={theme.colors.foregroundMuted} />
        </View>
      )}
    />
  );
}

export function GithubWork({ hosts, initial }: { hosts: Host[]; initial?: string }) {
  const tr = useGithubText();
  const [id, setId] = useGithubLocation("github-host", initial);
  const requested = useGithubTarget((s) => s.target?.serverId);
  useEffect(() => {
    if (requested && requested !== id) setId(requested);
  }, [requested, id, setId]);
  const host = hosts.find((h) => h.serverId === id) ?? hosts[0];
  const picker =
    hosts.length > 1 && host ? (
      <Picker
        label={tr("Host", "主机")}
        items={hosts.map((h) => ({ id: h.serverId, label: h.label }))}
        value={host.serverId}
        change={setId}
      />
    ) : null;
  return (
    <View style={work.root} testID="github-work">
      {host ? (
        <HostWork key={host.serverId} host={host} picker={picker} />
      ) : (
        <>
          <Text style={[ui.muted, work.footer]}>
            {tr("Connect a host first.", "请先连接主机。")}
          </Text>
        </>
      )}
    </View>
  );
}

function Header({
  children,
  right,
  back,
}: {
  children?: ReactNode;
  right?: ReactNode;
  back?: GithubKind;
}) {
  return (
    <View style={[ui.bar, work.scope, back && { paddingLeft: back === "issue" ? 8 : 0 }]}>
      <View style={[ui.row, ui.fill]}>{children}</View>
      {right}
    </View>
  );
}

function HostWork({ host, picker }: { host: Host; picker: ReactNode }) {
  const serverId = host.serverId;
  const tr = useGithubText();
  const [chosen, select] = useGithubLocation("github-project:" + serverId, "");
  const requested = useGithubTarget((s) =>
    s.target?.serverId === serverId ? s.target.projectId : undefined,
  );
  useEffect(() => {
    if (requested && requested !== chosen) select(requested);
  }, [requested, chosen, select]);
  const projects = useSessionStore((s) => s.sessions[serverId]?.projects);
  const workspaces = useSessionStore((s) => s.sessions[serverId]?.workspaces);
  const supported = useSessionStore(
    (s) => s.sessions[serverId]?.serverInfo?.features?.checkoutGithubBrowse,
  );
  const available = new Map<string, { id: string; label: string; cwd: string }>();
  for (const project of [...(projects?.values() ?? []), ...(workspaces?.values() ?? [])]) {
    if (project.projectKind === "git")
      available.set(project.projectId, {
        id: project.projectId,
        label: project.projectCustomName || project.projectDisplayName,
        cwd: project.projectRootPath,
      });
  }
  const options = [...available.values()];
  const project = available.get(chosen) ?? options[0];
  if (!supported || !project)
    return (
      <>
        {picker ? <Header>{picker}</Header> : null}
        <Text style={[ui.muted, work.footer]}>
          {supported
            ? tr("Open a GitHub repository to get started.", "请先打开一个 GitHub 仓库。")
            : tr("This host does not offer GitHub browsing.", "当前主机不支持 GitHub 工作项。")}
        </Text>
      </>
    );
  return (
    <Repository
      key={project.id}
      projectId={project.id}
      cwd={project.cwd}
      serverId={serverId}
      projects={options}
      select={select}
      hosts={picker}
      hostLabel={host.label}
    />
  );
}

function useWorkList(source: Scope, kind: GithubKind, filter: Filter) {
  const client = useHostRuntimeClient(source.serverId);
  return useGithubRead(
    githubKey(source, kind, "list", filter),
    !!client,
    !!source.scope,
    async (snapshot) => {
      const result = await client?.checkoutGithubBrowse({
        cwd: source.cwd,
        kind,
        action: "list",
        filter,
        ...(snapshot ? { cacheOnly: true } : {}),
      });
      if (!result || result.error) throw new Error(result?.error?.message ?? "gh");
      if (!result.data) return null;
      return {
        value: result.data as { items: GithubItem[]; repository?: string },
        time: result.cachedAt ?? Date.now(),
      };
    },
  );
}

type RepositoryProps = Scope & {
  projects: PickOption[];
  select: (id: string) => void;
  hosts: ReactNode;
  hostLabel: string;
};
function Repository(props: RepositoryProps) {
  const { theme } = useUnistyles();
  const { serverId, cwd } = props;
  const client = useHostRuntimeClient(serverId);
  const enabled = useSessionStore(
    (s) => s.sessions[serverId]?.serverInfo?.features?.githubCache === true,
  );
  const cache = useQueryClient();
  const identity = useQuery({
    queryKey: ["github-identity", serverId, cwd],
    enabled: enabled && !!client,
    gcTime: 0,
    retry: false,
    refetchOnMount: "always",
    queryFn: async ({ queryKey }) => {
      const result = await client?.checkoutGithubBrowse({
        cwd,
        kind: "pr",
        action: "identity",
        cacheOnly: cache.getQueryData(queryKey) === undefined,
      });
      return restoreGithubView(cache, { serverId, cwd }, result?.data);
    },
  });
  const [instance] = useState(() => Date.now().toString());
  if (enabled && identity.isPending)
    return (
      <View style={ui.pad}>
        <LoadingSpinner color={theme.colors.foregroundMuted} />
      </View>
    );
  const scope = enabled ? (identity.data ?? instance) : undefined;
  return <RepositoryView key={scope} {...props} scope={scope} />;
}

function RepositoryView(props: RepositoryProps) {
  const { serverId, projectId, cwd, projects, select, hosts } = props;
  const client = useHostRuntimeClient(serverId);
  const tr = useGithubText();
  const { theme } = useUnistyles();
  const [width, setWidth] = useState(0);
  const narrow = width > 0 && width < 730;
  const location = JSON.stringify([serverId, cwd, props.scope]);
  const [kind, setKind] = useGithubLocation<GithubKind>(location + ":kind", "pr");
  const [listExpanded, setListExpanded] = useState(false);
  const [overview, setOverview] = useState(false);
  const [reviewPage, setReviewPage] = useGithubLocation<
    { url: string; tab: ReviewTab } | undefined
  >(location + ":tab", undefined);
  const [listWidth, setListWidth] = useState<number>();
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [label, setLabel] = useState("");
  const [selected, setSelected] = useState<GithubItem>();
  const [remembered, remember] = useGithubLocation<string | undefined>(
    location + ":item",
    undefined,
  );
  type Origin = { row: GithubItem; kind: GithubKind; tab: ReviewTab };
  const [history, setHistory] = useState<Origin[]>([]);
  const request = useRef(0);
  const choose = (item?: GithubItem) => {
    request.current++;
    setSelected(item);
    remember(item?.url);
  };
  const [focused, setFocused] = useState(false);
  const [matching, setMatching] = useState(false);
  function clearFilters() {
    setMatching(false);
    setSearch("");
    setLabel("");
    setFilter("all");
  }
  const [create, setCreate] = useState(false);
  const reset = () => {
    setHistory([]);
    choose(undefined);
    setOverview(false);
    clearFilters();
  };
  const issues = useWorkList(props, "issue", kind === "issue" ? filter : "all");
  const pulls = useWorkList(props, "pr", kind === "pr" ? filter : "all");
  const list = kind === "pr" ? pulls : issues;
  const tags = [
    ...new Set(list.data?.items.flatMap((item) => item.labels?.map((t) => t.name) ?? [])),
  ].sort();
  const items = (list.data?.items ?? []).filter(
    (item) =>
      (!label || item.labels?.some((tag) => tag.name === label)) &&
      (item.title + " #" + item.number).toLowerCase().includes(search.trim().toLowerCase()),
  );
  const cache = useQueryClient();
  const restored = remembered
    ? cache.getQueryData<{ value: GithubItem }>(githubKey(props, kind, "detail", remembered))?.value
    : undefined;
  const active =
    list.data?.items.find((item) => item.url === (selected?.url ?? remembered)) ??
    selected ??
    restored ??
    (!narrow ? list.data?.items[0] : undefined);
  // Keep the automatically opened discussion when a refresh reorders the list.
  useEffect(() => {
    if (!selected && active && width >= 730) {
      setSelected(active);
      remember(active.url);
    }
  }, [active, selected, width]);
  function beginFilter() {
    choose(active);
    setMatching(true);
  }
  function selectRow(row: GithubItem, tab?: ReviewTab, fromLink = false) {
    if (!fromLink) setHistory([]);
    if (tab || row.url !== active?.url) setReviewPage({ url: row.url, tab: tab ?? "conversation" });
    choose(row);
    setOverview(false);
    setMatching(false);
    if (!listExpanded && !narrow) clearFilters();
  }
  useEffect(
    () => () => {
      request.current++;
    },
    [],
  );
  const openReference = useStableEvent(
    async (url: string, number: number, fromWorkspace = false) => {
      const ticket = ++request.current;
      const repo = repositoryUrl(url);
      if (!repo || !client) return followLink(url);
      const matches = (item: GithubItem) =>
        item.number === number && repositoryUrl(item.url) === repo;
      let row = pulls.data?.items.find(matches) ?? issues.data?.items.find(matches);
      if (!row) {
        // gh issue view also resolves closed and merged PRs to their canonical pull URL.
        try {
          const result = await client.checkoutGithubBrowse({
            cwd,
            kind: "issue",
            action: "detail",
            number,
          });
          const item = result.data as GithubItem | undefined;
          if (
            item &&
            matches(item) &&
            typeof item.title === "string" &&
            typeof item.state === "string"
          )
            row = item;
        } catch {
          /* The external URL remains usable on an unavailable host. */
        }
      }
      if (ticket !== request.current) return;
      if (!row) return followLink(url);
      const next = row.url.startsWith(repo + "/pull/") ? "pr" : "issue";
      if (next === "issue" && row.body !== undefined) {
        cache.setQueryData(githubKey(props, next, "detail", row.url), {
          value: row,
          time: Date.now(),
        });
      }
      if (!fromWorkspace && active && active.url !== row.url) {
        const origin = {
          kind,
          row: active,
          tab: reviewPage?.url === active.url ? reviewPage.tab : ("conversation" as const),
        };
        setHistory((entries) => [...entries.slice(-19), origin]);
      }
      setKind(next);
      clearFilters();
      selectRow(row, "conversation", !fromWorkspace);
    },
  );
  const target = useGithubTarget((s) => s.target);
  useEffect(() => {
    if (!target || target.serverId !== serverId || target.projectId !== projectId) return;
    useGithubTarget.setState({ target: undefined });
    const repo = repositoryUrl(target.url);
    const number = repo && itemNumber(repo, target.url);
    if (number) void openReference(target.url, number, true);
  }, [target, serverId, projectId, openReference]);
  const detail = useGithubRead(
    githubKey(props, kind, "detail", active?.url),
    !!client && !!active,
    !!props.scope,
    (snapshot) =>
      client && active ? detailRead(client, props, kind, active, snapshot) : Promise.resolve(null),
  );
  const timeline = useGithubRead(
    githubKey(props, kind, "timeline", active?.url),
    !!client && !!active && kind === "pr",
    !!props.scope,
    (snapshot) =>
      client && active ? timelineRead(client, props, active, snapshot) : Promise.resolve(null),
  );
  const item = detail.data;
  const review = useMemo(
    () => (active && kind === "pr" ? displayReview(active, item, timeline.data) : null),
    [active, item, kind, timeline.data],
  );
  const mismatch = !!(
    item?.prStatus?.headSha &&
    timeline.data?.summary &&
    item.prStatus.headSha !== timeline.data.summary.headSha
  );
  const stale = detail.stale || (kind === "pr" && (timeline.stale || mismatch));
  const visible = useGithubVisible();
  const liveEvents = useSessionStore(
    (s) => s.sessions[serverId]?.serverInfo?.features?.githubEvents === true,
  );
  useGithubRefresh(
    client,
    props,
    kind,
    active,
    visible,
    liveEvents && !!item,
    !!item?.prStatus?.checks?.some((check) => check.status === "pending"),
  );
  const canReadCommits = useSessionStore(
    (s) => s.sessions[serverId]?.serverInfo?.features?.githubCommits === true,
  );
  const hover = useGithubPrefetch(
    client,
    props,
    visible ? pulls.data?.items : undefined,
    kind === "pr" ? active : undefined,
    stale ? undefined : timeline.data?.summary,
    canReadCommits,
  );
  const readError =
    detail.error ??
    timeline.error ??
    (mismatch
      ? new Error(tr("New commits. Refresh and review again.", "有新提交，请刷新后再看"))
      : null);
  const fetching = list.isFetching || detail.isFetching || timeline.isFetching;
  const workspaces = useSessionStore((s) => s.sessions[serverId]?.workspaces);
  const links = new Map<string, string>();
  for (const w of workspaces?.values() ?? []) {
    // The same upstream PR may already be open in another clone on this host.
    if (w.github?.linkedWork) links.set(w.github.linkedWork.url, w.id);
    if (w.githubRuntime?.pullRequest) links.set(w.githubRuntime.pullRequest.url, w.id);
  }
  const open = (item: GithubItem) => {
    const id = links.get(item.url);
    if (id) router.push(buildHostWorkspaceRoute(serverId, id));
    else {
      choose(item);
      setCreate(true);
    }
  };
  const labels = {
    all: tr("All", "全部"),
    assigned: tr("Assigned to me", "分配给我"),
    authored: tr("Created by me", "我创建的"),
    review: tr("Review requested", "待我审查"),
  };
  const sourceUrl =
    list.data?.items[0]?.url ?? issues.data?.items[0]?.url ?? pulls.data?.items[0]?.url;
  const repo = sourceUrl?.split("/").slice(3, 5).join("/") || list.data?.repository;
  const filterScroll = useRef<ScrollView>(null);
  const filterOffsets = useRef<Partial<Record<Filter, number>>>({});
  const revealFilter = useCallback(() => {
    if (label) filterScroll.current?.scrollToEnd({ animated: false });
    else filterScroll.current?.scrollTo({ x: filterOffsets.current[filter] ?? 0, animated: false });
  }, [filter, label]);
  useEffect(revealFilter, [revealFilter, width]);
  const filters = (
    <>
      {(["assigned", "review", "authored"] as const)
        .filter((key) => kind === "pr" || key !== "review")
        .map((key) => (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: filter === key }}
            key={key}
            onLayout={
              narrow
                ? (event) => {
                    filterOffsets.current[key] = event.nativeEvent.layout.x;
                    if (filter === key && !label) revealFilter();
                  }
                : undefined
            }
            onPress={() => {
              beginFilter();
              setFilter(filter === key ? "all" : key);
              setLabel("");
            }}
            style={({ hovered }) => [
              work.chip,
              hovered && work.hover,
              filter === key && work.chipOn,
            ]}
          >
            <Text style={filter === key ? work.accent : ui.muted}>{labels[key]}</Text>
          </Pressable>
        ))}
      <Picker
        chip
        label={tr("Label", "标签")}
        items={[
          { id: "", label: tr("Label", "标签") },
          ...tags.map((tag) => ({ id: tag, label: tag })),
        ]}
        value={label}
        change={(id) => {
          beginFilter();
          setLabel(id);
        }}
      />
    </>
  );
  const refresh = () => {
    if (active) choose(active);
    void list.refetch();
    if (active) void detail.refetch();
    if (active && kind === "pr") void timeline.refetch();
  };
  const time = useTimeAgo(list.dataUpdatedAt ? new Date(list.dataUpdatedAt) : null);
  const options = projects.map((p) => (p.id === projectId && repo ? { ...p, label: repo } : p));
  // List responses omit comment counts. Reuse only complete timelines we already loaded.
  function commentCount(row: GithubItem) {
    if (kind !== "pr") return;
    const known = cache.getQueryData<{ value: typeof timeline.data }>(
      githubKey(props, kind, "timeline", row.url),
    )?.value;
    if (!known || known.truncated || known.summary?.url !== row.url) return;
    return known.items.filter((a) => a.kind === "comment").length;
  }
  const canShowTable = kind === "pr" && width >= TABLE_MIN_WIDTH;
  const fullTable = canShowTable && overview;
  const filtering = !!search.trim() || !!label || filter !== "all";
  const results = filtering && matching;
  const showList = !active || fullTable || (!narrow && (listExpanded || results));
  if (create && active)
    return (
      <>
        {item ? (
          <Creation
            {...props}
            item={item}
            kind={kind}
            repository={repo ?? active.url.split("/").slice(3, 5).join("/")}
            cancel={() => setCreate(false)}
          />
        ) : (
          <View style={ui.pad}>
            <Button size="sm" variant="outline" onPress={() => setCreate(false)}>
              {tr("Back", "返回")}
            </Button>
            {detail.error ? (
              <Text style={ui.warning}>{detail.error.message}</Text>
            ) : (
              <LoadingSpinner color={theme.colors.foregroundMuted} />
            )}
          </View>
        )}
      </>
    );

  const back = (
    <Button
      variant="ghost"
      size="xs"
      testID="github-back"
      leftIcon={ArrowLeft}
      style={narrow ? work.narrowBack : undefined}
      onPress={() => {
        const origin = history.at(-1);
        if (!origin) return choose(undefined);
        setHistory(history.slice(0, -1));
        setKind(origin.kind);
        selectRow(origin.row, origin.tab, true);
      }}
    >
      {tr("Back", "返回")}
      {history.length ? " #" + history.at(-1)?.row.number : ""}
    </Button>
  );
  return (
    <View
      style={work.root}
      testID="github-repository"
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
    >
      <Header
        back={narrow && active ? kind : undefined}
        right={
          <View style={ui.row}>
            {(list.error && list.data) || (readError && item) ? (
              <Text style={ui.warning}>
                {tr("Refresh failed · showing saved data", "刷新失败 · 当前为旧数据")}
              </Text>
            ) : null}
            {time && width > 800 ? (
              <Text style={ui.muted}>{tr("Updated " + time, time + "刷新")}</Text>
            ) : null}
            <Button
              variant="outline"
              size="xs"
              leftIcon={RotateCw}
              accessibilityLabel={tr("Refresh", "刷新")}
              loading={fetching}
              onPress={refresh}
            />
          </View>
        }
      >
        {active && !narrow ? (
          <ToolbarButton
            selected={showList && !fullTable}
            aria-expanded={showList && !fullTable}
            label={
              showList && !fullTable ? tr("Hide list", "收起列表") : tr("Show list", "展开列表")
            }
            testID="github-toggle-list"
            onPress={() => {
              setOverview(false);
              setMatching(false);
              setListExpanded(fullTable || !showList);
            }}
          >
            <PanelLeft
              size={16}
              color={
                showList && !fullTable ? theme.colors.foreground : theme.colors.foregroundMuted
              }
            />
          </ToolbarButton>
        ) : null}
        {canShowTable && (active || fullTable) ? (
          <ToolbarButton
            selected={fullTable}
            label={fullTable ? tr("Back to review", "返回详情") : tr("Table view", "表格视图")}
            onPress={() => setOverview(!fullTable)}
            testID="github-toggle-table"
          >
            <Table2
              size={16}
              color={fullTable ? theme.colors.foreground : theme.colors.foregroundMuted}
            />
          </ToolbarButton>
        ) : null}
        {narrow && active ? (
          back
        ) : (
          <Picker
            label={tr("Repository", "仓库")}
            items={options}
            value={projectId}
            change={select}
          />
        )}
        {!narrow ? hosts : null}
      </Header>
      {!narrow || !active ? (
        <View style={[ui.bar, work.toolbar, narrow && work.narrowToolbar]}>
          <View style={work.tools}>
            {(["pr", "issue"] as const).map((k) => {
              const count = (k === "pr" ? pulls : issues).data?.items.length;
              return (
                <Pressable
                  key={k}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: k === kind }}
                  testID={"github-tab-" + k}
                  onPress={() => {
                    if (k !== kind) {
                      setKind(k);
                      reset();
                    }
                  }}
                  style={({ hovered }) => [work.tab, (hovered || k === kind) && work.hover]}
                >
                  <Text style={k === kind ? ui.strong : ui.muted}>
                    {k === "issue" ? tr("Issues", "Issue") : tr("Pull requests", "Pull request")}
                    {count === undefined ? "" : " " + count + (count === 100 ? "+" : "")}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          {narrow ? hosts : null}
          {narrow ? (
            <ScrollView
              ref={filterScroll}
              horizontal
              showsHorizontalScrollIndicator={false}
              style={work.filterScroll}
              contentContainerStyle={work.filterRow}
              onContentSizeChange={revealFilter}
            >
              {filters}
            </ScrollView>
          ) : (
            <View style={work.tools}>{filters}</View>
          )}
          <View style={[ui.row, work.search, focused && work.searchFocus]}>
            <Search size={14} color={theme.colors.foregroundMuted} />
            <TextInput
              value={search}
              onChangeText={(s) => {
                beginFilter();
                setSearch(s);
              }}
              onBlur={() => setFocused(false)}
              onFocus={() => {
                setFocused(true);
                if (filtering) setMatching(true);
              }}
              onSubmitEditing={() => {
                if (items.length === 1 && items[0]) selectRow(items[0]);
              }}
              onKeyPress={(e) => {
                if (e.nativeEvent.key === "Escape") clearFilters();
              }}
              style={[ui.fill, work.input]}
              placeholderTextColor={theme.colors.foregroundExtraMuted}
              placeholder={tr("Search by title or #number", "搜索标题或 #编号")}
              testID="github-search"
            />
            {search ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={tr("Clear search", "清除搜索")}
                onPress={() => setSearch("")}
              >
                <X size={14} color={theme.colors.foregroundMuted} />
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : null}
      <View style={[ui.fill, work.split]}>
        {showList ? (
          <WorkList
            containerWidth={width}
            split={!!active && !fullTable}
            pulls={kind === "pr"}
            preferredWidth={listWidth}
            onResize={setListWidth}
          >
            {(table) => (
              <>
                {filtering && list.data ? (
                  <View style={ui.bar}>
                    <Text testID="github-matches" style={[ui.muted, ui.fill]}>
                      {tr(items.length + " matches", items.length + " 个匹配")}
                      {list.data.items.length >= 100 ? tr(" · 100 loaded", " · 已加载 100 个") : ""}
                    </Text>
                    <Button size="xs" variant="ghost" onPress={clearFilters}>
                      {tr("Clear filters", "清空筛选")}
                    </Button>
                  </View>
                ) : null}
                {list.error ? (
                  <Text style={[ui.warning, work.footer]}>{list.error.message}</Text>
                ) : !list.data ? (
                  <View style={ui.pad}>
                    <LoadingSpinner color={theme.colors.foregroundMuted} />
                  </View>
                ) : null}
                {items.map((row) => {
                  const props = {
                    row,
                    active: row.url === active?.url,
                    linked: links.has(row.url),
                    open: () => open(row),
                    hover: kind === "pr" ? hover : undefined,
                    select: (tab?: ReviewTab) => selectRow(row, tab),
                  };
                  return table ? (
                    <PullRow key={row.url} {...props} />
                  ) : (
                    <CompactRow
                      key={row.url}
                      {...props}
                      issue={kind === "issue"}
                      commentCount={commentCount(row)}
                    />
                  );
                })}
                {list.data && (!filtering || !items.length) ? (
                  <Text style={[ui.muted, work.footer]}>
                    {items.length
                      ? tr(
                          labels[filter] + " · " + items.length + " open",
                          labels[filter] + " " + items.length + " 个 · 只列打开的",
                        )
                      : tr("No matching open items.", "没有匹配的开放工作项。")}
                  </Text>
                ) : null}
              </>
            )}
          </WorkList>
        ) : null}
        {active ? (
          <GithubLinks key={active.url} url={active.url} open={openReference}>
            <View testID="github-detail" style={[ui.fill, fullTable && work.hidden]}>
              {!narrow && history.length ? <View style={ui.row}>{back}</View> : null}
              {readError ? (
                <View style={ui.bar}>
                  <Text style={[ui.warning, ui.fill]}>{readError.message}</Text>
                  <Button size="xs" variant="outline" onPress={refresh}>
                    {tr("Retry", "重试")}
                  </Button>
                </View>
              ) : null}
              {review ? (
                <PullRequestPane
                  serverId={serverId}
                  cwd={cwd}
                  workspaceId={links.get(active.url)}
                  data={review}
                  activityLoading={false}
                  repositoryReview={{
                    scope: props.scope,
                    pending: timeline.data?.summary
                      ? undefined
                      : {
                          activity: timeline.error ? "failed" : "loading",
                          description:
                            item && item.body !== undefined
                              ? "ready"
                              : detail.error && timeline.error
                                ? "failed"
                                : "loading",
                          checks: !!item?.prStatus || !!active.checkStatuses,
                        },
                    stale,
                    createdAt: item?.createdAt ?? active.createdAt,
                    navigation: {
                      tab: reviewPage?.url === active.url ? reviewPage.tab : "conversation",
                      select: (tab) => setReviewPage({ url: active.url, tab }),
                    },
                    refresh,
                    refreshing: fetching,
                    actions: (
                      <WorkActions
                        {...props}
                        item={item ?? active}
                        kind={kind}
                        linked={links.has(active.url)}
                        open={() => open(active)}
                        loaded={!!item && !stale}
                        embedded
                      />
                    ),
                  }}
                />
              ) : kind === "pr" ? (
                <View style={ui.pad}>
                  <Text style={work.heading}>
                    {active.title} <Text style={work.number}>#{active.number}</Text>
                  </Text>
                  {detail.isFetching ? (
                    <LoadingSpinner color={theme.colors.foregroundMuted} />
                  ) : null}
                  {detail.error ? (
                    <WorkActions
                      {...props}
                      item={active}
                      kind={kind}
                      linked={links.has(active.url)}
                      open={() => open(active)}
                      loaded={false}
                    />
                  ) : null}
                </View>
              ) : (
                <IssueConversation
                  serverId={serverId}
                  cwd={cwd}
                  item={item ?? active}
                  stale={stale}
                  loaded={!!item}
                  refresh={refresh}
                  actions={
                    <WorkActions
                      {...props}
                      item={item ?? active}
                      kind={kind}
                      linked={links.has(active.url)}
                      open={() => open(active)}
                      loaded={!!item}
                    />
                  }
                />
              )}
            </View>
          </GithubLinks>
        ) : null}
      </View>
    </View>
  );
}

// Keep drag previews local so even a large diff stays mounted while the divider moves.
function WorkList({
  containerWidth,
  split,
  pulls,
  preferredWidth,
  onResize,
  children,
}: {
  containerWidth: number;
  split: boolean;
  pulls: boolean;
  preferredWidth?: number;
  onResize: (width: number) => void;
  children: (table: boolean) => ReactNode;
}) {
  const [preview, setPreview] = useState<number>();
  const available = containerWidth - 1;
  const maxWidth = Math.max(240, available - 420);
  const initial = preferredWidth ?? Math.min(410, Math.max(278, Math.round(available * 0.3)));
  const width = Math.min(initial, maxWidth);
  const sizes = useMemo(() => {
    const ratio = available > 0 ? width / available : 0.5;
    return [ratio, 1 - ratio];
  }, [available, width]);
  const pixels = useCallback(
    (next: number[]) => Math.min(maxWidth, Math.max(240, Math.round(next[0] * available))),
    [available, maxWidth],
  );
  const resize = useCallback(
    (_group: string, next: number[]) => setPreview(pixels(next)),
    [pixels],
  );
  const commit = useCallback(
    (_group: string, next: number[]) => {
      onResize(pixels(next));
      setPreview(undefined);
    },
    [onResize, pixels],
  );
  const displayedWidth = split ? Math.min(preview ?? width, maxWidth) : containerWidth;
  const table = pulls && displayedWidth >= TABLE_MIN_WIDTH;
  const rows = useMemo(() => children(table), [children, table]);
  return (
    <>
      <View style={split ? [work.list, { width: displayedWidth }] : ui.fill} testID="github-list">
        {table ? <PullColumns /> : null}
        <ScrollView style={ui.fill} testID="github-list-scroll">
          {rows}
        </ScrollView>
      </View>
      {split && available > 0 ? (
        <ResizeHandle
          testID="github-list-resize"
          hitAreaAlignment="end"
          direction="horizontal"
          groupId="github-list"
          index={0}
          sizes={sizes}
          containerSize={available}
          onPreviewResizeSplit={resize}
          onResizeSplit={commit}
        />
      ) : null}
    </>
  );
}

type DetailProps = Scope & { item: GithubItem; kind: GithubKind };
type WorkActionsProps = DetailProps & {
  linked: boolean;
  open: () => void;
  loaded: boolean;
  embedded?: boolean;
};
function WorkActions({
  embedded,
  item,
  kind,
  serverId,
  projectId,
  linked,
  open,
  loaded,
}: WorkActionsProps) {
  const tr = useGithubText();
  const { i18n } = useTranslation();
  const workspaces = useSessionStore((s) => s.sessions[serverId]?.workspaces);
  const agents = useSessionStore((s) => s.sessions[serverId]?.agents);
  const [attach, setAttach] = useState(false);
  const candidates = [...(agents?.values() ?? [])].filter(
    (a) =>
      !a.archivedAt &&
      a.management !== "observed" &&
      a.workspaceId &&
      workspaces?.get(a.workspaceId)?.projectId === projectId,
  );
  const append = (agentId: string, workspaceId?: string) => {
    const draftKey = buildDraftStoreKey({ serverId, agentId });
    const store = useDraftStore.getState();
    const existing = store.drafts[draftKey];
    const text = existing?.lifecycle === "active" ? existing.input.text : "";
    store.editDraftText({
      draftKey,
      text: [text, issueContext(item, kind, i18n.language.startsWith("zh"))]
        .filter(Boolean)
        .join("\n\n"),
    });

    router.push(buildHostAgentDetailRoute(serverId, agentId, workspaceId));
  };
  return (
    <>
      <View style={work.tools}>
        <Button variant="default" size={embedded ? "xs" : "sm"} onPress={open}>
          {linked ? tr("Open workspace", "打开工作区") : tr("New workspace", "新建工作区")}
        </Button>
        {!embedded || candidates.length ? (
          <Button
            size={embedded ? "xs" : "sm"}
            variant="outline"
            disabled={!loaded || !candidates.length}
            onPress={() => setAttach(!attach)}
          >
            {tr("Add to chat", "附加到对话")}
          </Button>
        ) : null}
        {!embedded ? (
          <Button
            variant="outline"
            size="xs"
            leftIcon={ExternalLink}
            onPress={() => followLink(item.url)}
          >
            {tr("Open on GitHub", "在 GitHub 上打开")}
          </Button>
        ) : null}
      </View>
      {attach ? (
        <View style={ui.wrap}>
          {candidates.map((a) => (
            <Choice
              key={a.id}
              label={a.title || a.id}
              active={false}
              onPress={() => append(a.id, a.workspaceId ?? undefined)}
            />
          ))}
        </View>
      ) : null}
    </>
  );
}

function Creation({
  serverId,
  cwd,
  projectId,
  item,
  kind,
  repository,
  hostLabel,
  cancel,
}: DetailProps & { repository: string; hostLabel: string; cancel: () => void }) {
  const { theme } = useUnistyles();
  const [preview, setPreview] = useState(false);
  const tr = useGithubText();
  const { i18n } = useTranslation();
  const { config } = useDaemonConfig(serverId);
  const client = useHostRuntimeClient(serverId);
  const toast = useToast();
  const { entries } = useProvidersSnapshot(serverId);
  const providers = entries?.filter((p) => p.enabled && p.status === "ready") ?? [];
  const [selected, setProvider] = useState("");
  const provider = providers.find((p) => p.provider === selected);
  const [model, setModel] = useState("");
  const [title, setTitle] = useState("#" + item.number + " " + item.title);
  const [branch, setBranch] = useState(issueBranch(item));
  const [base, setBase] = useState("");
  const [fixes, setFixes] = useState(true);
  const [assign, setAssign] = useState(false);
  const [comments, setComments] = useState(true);
  const [prompt, setPrompt] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const issue = kind === "issue";
  const instruction =
    prompt ??
    (issue ? config?.github?.templates?.issue : undefined) ??
    (issue
      ? tr(
          "Resolve the attached issue and run focused tests.",
          "处理附件里的 Issue 并运行相关测试。",
        )
      : tr("Review this pull request.", "评审这个 PR。"));
  const text = issueContext(item, kind, i18n.language.startsWith("zh"), comments, instruction);
  const run = async () => {
    if (busy || !client) return;
    setFailure(undefined);
    setBusy(true);
    try {
      const result = await client.createWorkspace({
        title: title.trim(),
        source: {
          kind: "worktree",
          projectId,
          cwd,
          linkedWork: {
            kind,
            number: item.number,
            title: item.title,
            url: item.url,
            fixes: issue && fixes,
          },
          ...(issue
            ? {
                action: "branch-off",
                branchName: branch.trim(),
                baseBranch: base.trim() || undefined,
                worktreeSlug: branch.trim(),
              }
            : {
                action: "checkout",
                checkoutSource: { kind: "change_request", forge: "github", number: item.number },
              }),
        },
        agent: provider
          ? { provider: provider.provider, cwd, model: model || undefined, initialPrompt: text }
          : undefined,
      });
      if (!result.workspace)
        throw new Error(result.error ?? tr("Workspace creation failed", "工作区创建失败"));
      if (result.error) toast.error(result.error);
      if (issue && assign) {
        try {
          const assigned = await client.checkoutGithubChange({
            action: "assignIssue",
            number: item.number,
            expectedUrl: item.url,
            cwd,
          });
          if (assigned.error) throw new Error(assigned.error.message);
        } catch (error) {
          toast.error(
            tr("Workspace created. Assignment failed. ", "已创建工作区，指派失败。") +
              String(error),
          );
        }
      }

      router.push(buildHostWorkspaceRoute(serverId, result.workspace.id));
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <ScrollView
      style={ui.fill}
      contentContainerStyle={work.form}
      keyboardShouldPersistTaps="handled"
    >
      <Text style={work.formTitle}>{tr("New workspace", "新建工作区")}</Text>
      <View style={ui.wrap}>
        <Text style={[ui.text, work.select]}>
          {tr("Project", "项目")} {repository}
        </Text>
        <Text style={[ui.text, work.select]}>
          {tr("Host", "主机")} {hostLabel}
        </Text>
        {issue ? (
          <TextInput
            placeholder={tr("Base · default branch", "基于 · 默认分支")}
            placeholderTextColor={theme.colors.foregroundMuted}
            value={base}
            onChangeText={setBase}
            style={ui.input}
          />
        ) : null}
        <Pressable style={[work.select, work.chipOn]} onPress={cancel}>
          <Text numberOfLines={1} style={work.accent}>
            {issue ? "Issue" : "PR"} #{item.number} {item.title}
          </Text>
          <X size={12} color={theme.colors.link} />
        </Pressable>
      </View>
      <View style={work.formLine}>
        <Text style={ui.muted}>{tr("Workspace title", "工作区名称")}</Text>
        <TextInput
          dataSet={CODE_SURFACE_DATASET}
          value={title}
          style={[ui.input, work.branch]}
          onChangeText={setTitle}
        />
      </View>
      {issue ? (
        <View style={work.formLine}>
          <Text style={ui.muted}>{tr("Branch name", "分支名")}</Text>
          <TextInput
            dataSet={CODE_SURFACE_DATASET}
            value={branch}
            style={[ui.input, work.branch]}
            onChangeText={setBranch}
          />
        </View>
      ) : null}
      <View style={[ui.card, ui.pad]}>
        <TextInput
          multiline
          value={instruction}
          onChangeText={setPrompt}
          style={work.prompt}
          accessibilityLabel={tr("Instructions", "指令")}
        />
        <View style={ui.wrap}>
          <Pressable style={work.select} onPress={() => setPreview(!preview)}>
            <CircleDot size={14} color={theme.colors.statusSuccess} />
            <Text style={ui.text}>
              {issue ? "Issue" : "PR"} #{item.number} · {tr("Body", "正文")}
              {comments
                ? " + " + Math.min(item.comments?.length ?? 0, 30) + tr(" comments", " 条评论")
                : ""}
            </Text>
            <ChevronDown size={12} color={theme.colors.foregroundMuted} />
          </Pressable>
          <Toggle
            value={comments}
            label={tr("Attach comments", "附带评论")}
            toggle={() => setComments(!comments)}
          />
        </View>
        {preview ? (
          <Text dataSet={CODE_SURFACE_DATASET} style={ui.mono} selectable>
            {text}
          </Text>
        ) : null}
        <View style={ui.wrap}>
          <Choice
            active={!provider}
            label={tr("Workspace only", "仅创建工作区")}
            onPress={() => setProvider("")}
          />
          {providers.map((p) => (
            <Choice
              active={provider === p}
              key={p.provider}
              label={p.label || p.provider}
              onPress={() => {
                setProvider(p.provider);
                setModel("");
              }}
            />
          ))}
        </View>
        {provider ? (
          <View style={ui.wrap}>
            <Choice
              active={!model}
              label={tr("Default model", "默认模型")}
              onPress={() => setModel("")}
            />
            {provider.models
              ?.filter((m) => m.isSelectable !== false)
              .map((m) => (
                <Choice
                  key={m.id}
                  active={model === m.id}
                  label={m.label}
                  onPress={() => setModel(m.id)}
                />
              ))}
          </View>
        ) : null}
      </View>
      {issue ? (
        <View style={ui.column}>
          <Toggle
            value={fixes}
            label={
              tr("Include in PR description", "建 PR 时在描述里写") + "  Fixes #" + item.number
            }
            toggle={() => setFixes(!fixes)}
          />
          <Toggle
            value={assign}
            label={tr("Assign to me", "把这个 Issue 分配给我")}
            toggle={() => setAssign(!assign)}
          />
        </View>
      ) : null}
      {failure ? (
        <Text style={ui.danger} accessibilityRole="alert" selectable>
          {failure}
        </Text>
      ) : null}
      <View style={work.createActions}>
        <Button disabled={busy} variant="ghost" onPress={cancel}>
          {tr("Cancel", "取消")}
        </Button>
        <Button
          size="sm"
          variant="default"
          loading={busy}
          disabled={
            busy ||
            !title.trim() ||
            (issue && !branch.trim()) ||
            (!!provider && !instruction.trim())
          }
          onPress={() => void run()}
        >
          {provider
            ? tr("Create and start agent", "创建并开始")
            : tr("Create workspace", "创建工作区")}
        </Button>
      </View>
    </ScrollView>
  );
}

function Toggle({ value, toggle, label }: { value: boolean; toggle: () => void; label: string }) {
  const { theme } = useUnistyles();
  const Icon = value ? CheckSquare : Square;
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked: value }}
      style={ui.row}
      onPress={toggle}
    >
      <Icon size={16} color={value ? theme.colors.link : theme.colors.foregroundMuted} />
      <Text style={ui.text}>{label}</Text>
    </Pressable>
  );
}
