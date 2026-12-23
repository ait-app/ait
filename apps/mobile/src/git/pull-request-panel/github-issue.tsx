import { MessageSquare } from "lucide-react-native";
import { useRef, useState, type ReactNode } from "react";
import { ScrollView, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { ReviewTitle, PeopleLabels } from "./review-page";
import { CommentCard, s as timeline } from "./review-timeline";
import { Avatar, StateBadge } from "./review-shared";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { formatTimeAgo } from "@/utils/time";
import type { GithubItem } from "./github";
import { draftScope } from "./review-drafts";
import { ui, followLink, useGithubText } from "./review-ui";
import { GithubComposer } from "./github-composer";
import { work } from "./github-work-styles";

const cardGap = 16;

interface IssueProps {
  stale?: boolean;
  serverId: string;
  cwd: string;
  item: GithubItem;
  loaded: boolean;
  refresh: () => void;
  actions: ReactNode;
}

export function IssueConversation({
  stale,
  serverId,
  cwd,
  item,
  loaded,
  refresh,
  actions,
}: IssueProps) {
  const tr = useGithubText();
  const { theme } = useUnistyles();
  const client = useHostRuntimeClient(serverId);
  const writable = useSessionStore(
    (s) => s.sessions[serverId]?.serverInfo?.features?.checkoutGithubChange,
  );
  const [wide, setWide] = useState(false);
  const conversation = useRef<ScrollView>(null);
  const discussionY = useRef(0);
  const comments = item.comments ?? [];
  const renderCard = (message: GithubItem | (typeof comments)[number], index: number) => (
    <CommentCard
      key={message.url ?? index}
      association={message.authorAssociation}
      name={message.author?.login || tr("Deleted user", "已注销用户")}
      author={item.author?.login}
      url={message.url}
      age={message.createdAt ? formatTimeAgo(new Date(message.createdAt)) : null}
      body={message.body ?? ""}
    />
  );
  const send = async (body: string) => {
    if (stale || !client || !writable) return false;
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
    <View
      style={ui.fill}
      testID="github-issue-detail"
      onLayout={(e) => setWide(e.nativeEvent.layout.width >= 850)}
    >
      <View style={styles.header}>
        <ReviewTitle wide={wide} title={item.title} number={item.number} />
        <View style={ui.wrap}>
          <StateBadge
            issue
            state={item.state === "OPEN" ? "open" : "closed"}
            label={item.state === "OPEN" ? tr("Open", "开启") : tr("Closed", "已关闭")}
          />
          {loaded && item.comments ? (
            <Button
              size="xs"
              variant="ghost"
              testID="github-issue-jump"
              leftIcon={MessageSquare}
              onPress={() => conversation.current?.scrollTo({ y: discussionY.current })}
            >
              {tr(
                comments.length === 1 ? "1 comment" : `${comments.length} comments`,
                `${comments.length} 条评论`,
              )}
            </Button>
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
        <ScrollView
          ref={conversation}
          testID="github-issue-scroll"
          style={ui.fill}
          contentContainerStyle={work.body}
        >
          <View style={{ flexDirection: wide ? "row" : "column", gap: 24 }}>
            <View
              style={[wide && ui.fill, { minWidth: 0, gap: cardGap }]}
              testID="github-issue-comments"
            >
              <View style={timeline.track} />
              <View
                testID="github-issue-description"
                onLayout={({ nativeEvent }) => {
                  discussionY.current = nativeEvent.layout.height + cardGap;
                }}
              >
                {renderCard(item, 0)}
              </View>
              {comments.map(renderCard)}
              {!comments.length ? (
                <Text style={[ui.muted, timeline.nested]}>{tr("No comments yet", "暂无评论")}</Text>
              ) : null}
              {writable && client && item.state === "OPEN" ? (
                <View style={timeline.event}>
                  <Avatar size={40} />
                  <View style={ui.fill}>
                    <GithubComposer
                      id="github-issue"
                      disabled={stale}
                      scope={draftScope(serverId, item.url)}
                      submit={send}
                    />
                  </View>
                </View>
              ) : (
                <Button size="sm" variant="outline" onPress={() => followLink(item.url)}>
                  {tr("Comment on GitHub", "在 GitHub 上评论")}
                </Button>
              )}
            </View>
            <View style={wide ? { width: 220 } : undefined}>
              <PeopleLabels
                summary={{
                  assignees: item.assignees?.map((a) => a.login) ?? [],
                  labels: item.labels ?? [],
                }}
              />
            </View>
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
}));
