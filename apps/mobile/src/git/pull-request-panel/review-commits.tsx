import { CODE_SURFACE_DATASET } from "@/styles/code-surface";
import { useState } from "react";
import { View, Pressable, Text, ScrollView } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { GitCommitHorizontal, Check, X, Circle } from "lucide-react-native";
import { Button } from "@/components/ui/button";
import { useTimeAgo } from "@/hooks/use-time-ago";
import { useReviewPageData } from "./review-browse";
import { Avatar, CopyValue } from "./review-shared";
import { followLink, useGithubText, ui } from "./review-ui";
import type { Source } from "./github-queries";
import type { Summary } from "./review-model";

type Commit = {
  oid: string;
  url: string;
  messageHeadline: string;
  committedDate: string;
  author?: { name: string; avatarUrl?: string; user?: { login: string } } | null;
  statusCheckRollup?: { state: string } | null;
};
function CommitRow({ item }: { item: Commit }) {
  const tr = useGithubText();
  const {
    theme: { colors },
  } = useUnistyles();
  const name = item.author?.user?.login ?? item.author?.name ?? tr("Unknown", "未知");
  const state = item.statusCheckRollup?.state;
  const good = state === "SUCCESS";
  const pending = state === "PENDING" || state === "EXPECTED";
  const Icon = good ? Check : pending ? Circle : X;
  const age = useTimeAgo(new Date(item.committedDate));
  return (
    <View style={[ui.row, styles.line]}>
      <Pressable
        accessibilityRole="link"
        onPress={() => followLink(item.url)}
        style={[ui.fill, { gap: 6 }]}
      >
        <View style={ui.row}>
          <Text style={[ui.strong, ui.prose, { flexShrink: 1 }]} numberOfLines={1}>
            {item.messageHeadline}
          </Text>
          {state ? (
            <Icon
              accessibilityLabel={state}
              size={14}
              color={
                good ? colors.statusSuccess : pending ? colors.statusWarning : colors.statusDanger
              }
            />
          ) : null}
        </View>
        <View style={ui.row}>
          <Avatar size={19} login={name} uri={item.author?.avatarUrl} />
          <Text style={ui.muted} numberOfLines={1}>
            {name} {tr("committed", "提交于")} {age}
          </Text>
        </View>
      </Pressable>
      <CopyValue label={tr("Copy full SHA", "复制完整 SHA")} value={item.oid} />
      <Pressable onPress={() => followLink(item.url)} accessibilityRole="link">
        <Text dataSet={CODE_SURFACE_DATASET} style={[ui.mono, styles.sha]}>
          {item.oid.slice(0, 7)}
        </Text>
      </Pressable>
    </View>
  );
}
export function ReviewCommits({ summary, source }: { summary: Summary; source: Source }) {
  const tr = useGithubText();
  const { i18n } = useTranslation();
  const {
    theme: { colors },
  } = useUnistyles();
  const [pages, setPages] = useState<string[]>([]);
  const { data, error, isFetching, refetch } = useReviewPageData<Commit>(source, {
    action: "commits",
    url: summary.url,
    headSha: summary.headSha,
    cursor: pages.at(-1),
  });
  const groups = new Map<string, Commit[]>();
  for (const item of data?.items ?? []) {
    const date = new Date(item.committedDate).toLocaleDateString(i18n.language, {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
    const list = groups.get(date) ?? [];
    list.push(item);
    groups.set(date, list);
  }
  const next = data?.next;
  return (
    <ScrollView
      testID="gh-commits"
      key={pages.length}
      style={ui.fill}
      contentContainerStyle={[ui.pad, { gap: 16 }]}
    >
      {error ? (
        <Button size="xs" variant="outline" onPress={() => void refetch()}>
          {tr("Could not load commits · retry", "提交加载失败 · 重试")}
        </Button>
      ) : null}
      {!data && !error ? (
        <View
          testID="gh-commits-pending"
          accessibilityState={{ busy: true }}
          accessibilityLabel={tr("Loading commits…", "正在加载提交…")}
          style={{ gap: 12 }}
        >
          <View style={[styles.skeleton, { width: 150 }]} />
          <View style={[ui.card, { marginLeft: 24 }]}>
            {[75, 56, 68].map((width) => (
              <View key={width} style={[ui.row, styles.line]}>
                <View style={[ui.fill, { gap: 12 }]}>
                  <View style={[styles.skeleton, { width: (width + "%") as `${number}%` }]} />
                  <View style={[styles.skeleton, { width: "36%", height: 10 }]} />
                </View>
                <View style={[styles.skeleton, { width: 62, height: 22 }]} />
              </View>
            ))}
          </View>
        </View>
      ) : null}
      {data && !groups.size ? <Text style={ui.muted}>{tr("No commits", "暂无提交")}</Text> : null}
      {[...groups].map(([date, items]) => (
        <View key={date} style={{ gap: 10 }}>
          <View style={ui.row}>
            <GitCommitHorizontal size={18} color={colors.foregroundMuted} />
            <Text style={[ui.muted, ui.prose]}>{tr("Commits on " + date, date + " 的提交")}</Text>
          </View>
          <View style={[ui.card, { marginLeft: 24 }]}>
            {items.map((item) => (
              <CommitRow key={item.oid} item={item} />
            ))}
          </View>
        </View>
      ))}
      <View style={[ui.row, { justifyContent: "center" }]}>
        {pages.length ? (
          <Button size="sm" variant="outline" onPress={() => setPages(pages.slice(0, -1))}>
            {tr("Previous", "上一页")}
          </Button>
        ) : null}
        {next ? (
          <Button
            disabled={isFetching}
            size="sm"
            variant="outline"
            onPress={() => setPages([...pages, next])}
          >
            {tr("Next", "下一页")}
          </Button>
        ) : null}
      </View>
    </ScrollView>
  );
}
const styles = StyleSheet.create((theme) => ({
  line: { gap: 10, padding: 13, borderBottomWidth: 1, borderBottomColor: theme.colors.border },
  skeleton: { height: 14, borderRadius: 4, backgroundColor: theme.colors.border },
  sha: {
    color: theme.colors.link,
    padding: 5,
    borderWidth: 1,
    borderRadius: 6,
    borderColor: theme.colors.border,
  },
}));
