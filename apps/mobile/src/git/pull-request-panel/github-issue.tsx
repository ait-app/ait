import { draftScope } from "./review-drafts";
import { useRef, type ReactNode } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { ExternalLink, MessageSquare } from "lucide-react-native";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { MarkdownRenderer } from "@/components/markdown/renderer";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { formatTimeAgo } from "@/utils/time";
import type { GithubItem } from "./github";
import { Person, ui, followLink } from "./review-ui";
import { useGithubText } from "./review-ui";
import { GithubComposer } from "./github-composer";
import { work } from "./github-work-styles";

interface IssueProps {
  serverId: string;
  cwd: string;
  item: GithubItem;
  loaded: boolean;
  refresh: () => void;
  actions: ReactNode;
  tags: ReactNode;
}

function Message({
  author,
  createdAt,
  body,
  url,
}: Pick<GithubItem, "author" | "createdAt" | "body"> & { url?: string }) {
  const tr = useGithubText();
  return (
    <View style={ui.card}>
      <View style={ui.bar}>
        <Person name={author?.login || tr("Deleted user", "已注销用户")} />
        {createdAt ? <Text style={ui.muted}>{formatTimeAgo(new Date(createdAt))}</Text> : null}
        <View style={ui.fill} />
        {url ? (
          <Button
            size="xs"
            variant="ghost"
            leftIcon={ExternalLink}
            accessibilityLabel={tr("Open comment on GitHub", "在 GitHub 上查看评论")}
            onPress={() => followLink(url)}
          />
        ) : null}
      </View>
      <View style={ui.pad}>
        {body ? (
          <MarkdownRenderer compact text={body} onLinkPress={followLink} />
        ) : (
          <Text style={ui.muted}>{tr("No description provided.", "暂无描述")}</Text>
        )}
      </View>
    </View>
  );
}

export function IssueConversation({
  serverId,
  cwd,
  item,
  loaded,
  refresh,
  actions,
  tags,
}: IssueProps) {
  const tr = useGithubText();
  const { theme } = useUnistyles();
  const client = useHostRuntimeClient(serverId);
  const writable = useSessionStore(
    (s) => s.sessions[serverId]?.serverInfo?.features?.checkoutGithubChange,
  );
  const scroll = useRef<ScrollView>(null);
  const offset = useRef(0);
  const comments = item.comments ?? [];
  const send = async (body: string) => {
    if (!client || !writable) return false;
    const result = await client.checkoutGithubChange({
      cwd,
      action: "comment",
      number: item.number,
      expectedUrl: item.url,
      body,
    });
    if (result.error) throw new Error(result.error.message);
    refresh();
    return true;
  };
  return (
    <View style={ui.fill} testID="github-issue-detail">
      <View style={styles.header}>
        <Text style={work.heading}>
          {item.title} <Text style={work.number}>#{item.number}</Text>
        </Text>
        <View style={ui.wrap}>
          <Text style={work.state}>{tr("Open", "开启")}</Text>
          {item.assignees?.map((person) => (
            <Text key={person.login} style={ui.muted}>
              @{person.login}
            </Text>
          ))}
          {tags}
          {loaded ? (
            <Pressable
              accessibilityRole="button"
              style={styles.jump}
              onPress={() => scroll.current?.scrollTo({ y: offset.current })}
            >
              <MessageSquare size={14} color={theme.colors.foregroundMuted} />
              <Text style={ui.text}>
                {tr("Comments", "评论")} {comments.length}
              </Text>
            </Pressable>
          ) : null}
          <View style={ui.fill} />
          {actions}
        </View>
      </View>
      {!loaded ? (
        <View style={ui.pad}>
          <LoadingSpinner color={theme.colors.foregroundMuted} />
        </View>
      ) : (
        <ScrollView ref={scroll} style={ui.fill} contentContainerStyle={work.body}>
          <Message author={item.author} createdAt={item.createdAt} body={item.body} />
          <View
            style={ui.column}
            onLayout={(event) => {
              offset.current = event.nativeEvent.layout.y;
            }}
            testID="github-issue-comments"
          >
            <View style={ui.row}>
              <Text style={ui.strong}>{tr("Comments", "评论")}</Text>
              <Text style={[ui.muted, ui.pill]}>{comments.length}</Text>
              {comments.length === 0 ? (
                <Text style={ui.muted}>{tr("No comments yet", "暂无评论")}</Text>
              ) : null}
            </View>
            {comments.map((comment, i) => (
              <Message key={comment.url ?? i} {...comment} />
            ))}
            {writable && client && item.state === "OPEN" ? (
              <GithubComposer
                id="github-issue"
                scope={draftScope(serverId, item.url)}
                submit={send}
              />
            ) : (
              <Button size="sm" variant="outline" onPress={() => followLink(item.url)}>
                {tr("Comment on GitHub", "在 GitHub 上评论")}
              </Button>
            )}
          </View>
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  header: {
    paddingHorizontal: 18,
    paddingVertical: 14,
    gap: 10,
    borderBottomWidth: 1,
    borderColor: theme.colors.border,
  },
  jump: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 28 },
}));
