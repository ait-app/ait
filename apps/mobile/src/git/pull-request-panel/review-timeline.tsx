import { useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  FileDiff,
  MessageSquare,
  ExternalLink,
} from "lucide-react-native";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { useTimeAgo } from "@/hooks/use-time-ago";
import { CODE_SURFACE_DATASET } from "@/styles/code-surface";
import { Avatar } from "./review-shared";
import type { PrPaneActivity } from "./data";
import type { Discussion, Summary } from "./review-model";
import { GithubMarkdown } from "./review-markdown";
import { ui, useGithubText, followLink } from "./review-ui";
import { ThreadActions, useWriter } from "./review-write";

function CommentCard({
  name,
  author,
  body,
  url,
  uri,
  age,
  description,
  children,
  attach,
}: {
  name: string;
  author?: string | null;
  body: string;
  url: string;
  uri?: string | null;
  age: ReactNode;
  description?: boolean;
  children?: ReactNode;
  attach?: () => void;
}) {
  const tr = useGithubText();
  const {
    theme: { colors },
  } = useUnistyles();
  const writer = useWriter();
  return (
    <View style={s.event}>
      <Avatar login={name} uri={uri} size={38} />
      <View style={[ui.fill, s.bubble]}>
        <View style={s.pointer} />
        <View style={s.head}>
          <Text style={[ui.muted, ui.fill]} numberOfLines={1}>
            <Text style={ui.strong}>{name}</Text>{" "}
            {description ? tr("updated", "更新于") : tr("commented", "评论于")} {age}
          </Text>
          {name.toLowerCase() === author?.toLowerCase() ? (
            <Text style={s.role}>{tr("Author", "作者")}</Text>
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger
              accessibilityRole="button"
              accessibilityLabel={tr("Comment actions", "评论操作")}
              style={() => s.menu}
            >
              <Ellipsis size={16} color={colors.foregroundMuted} />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" width={190}>
              {description && writer ? (
                <DropdownMenuItem onSelect={() => writer.edit("description")}>
                  {tr("Edit description", "编辑描述")}
                </DropdownMenuItem>
              ) : null}
              {attach ? (
                <DropdownMenuItem onSelect={attach}>
                  {tr("Add to chat", "附加到对话")}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem onSelect={() => followLink(url)}>
                {tr("Open on GitHub", "在 GitHub 上打开")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </View>
        <View style={s.body}>
          {body ? (
            <GithubMarkdown text={body} />
          ) : (
            <Text style={ui.muted}>{tr("No description provided.", "暂无描述。")}</Text>
          )}
        </View>
        {children}
      </View>
    </View>
  );
}
export function Description({ summary }: { summary: Summary }) {
  return (
    <CommentCard
      description
      name={summary.author ?? "—"}
      author={summary.author}
      age={useTimeAgo(new Date(summary.updatedAt))}
      body={summary.body ?? ""}
      url={summary.url}
    />
  );
}
function ActivityAge({ activity }: { activity: PrPaneActivity }) {
  return useTimeAgo(activity.createdAt ? new Date(activity.createdAt) : null) || activity.age;
}

// A review hunk ends at the commented line. Never infer absolute numbers without its header.
export function patchLines(source: string) {
  let left: number | undefined, right: number | undefined;
  return source
    .split("\n")
    .flatMap((line, i) => {
      const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
      if (header) {
        left = Number(header[1]);
        right = Number(header[2]);
        return [];
      }
      if (!line || line.startsWith("\\")) return [];
      const row = {
        key: i,
        line,
        left: line.startsWith("+") ? undefined : left,
        right: line.startsWith("-") ? undefined : right,
      };
      if (row.left !== undefined) left = row.left + 1;
      if (row.right !== undefined) right = row.right + 1;
      return [row];
    })
    .slice(-5);
}

export function TimelineItem({
  item,
  author,
  openFile,
  children,
  attach,
}: {
  item: Discussion;
  author?: string | null;
  openFile: (path: string, line?: number, side?: string) => void;
  children: ReactNode;
  attach?: () => void;
}) {
  const { entry, patch, side } = item;
  const tr = useGithubText();
  const {
    theme: { colors },
  } = useUnistyles();
  const [expanded, setExpanded] = useState<boolean>();
  const footer = <ThreadActions entry={entry}>{children}</ThreadActions>;
  if (entry.kind === "single") {
    const a = entry.activity;
    if (a.kind === "comment")
      return (
        <View testID="gh-activity">
          <CommentCard
            author={author}
            name={a.author}
            body={a.body}
            age={<ActivityAge activity={a} />}
            uri={a.avatarUrl}
            url={a.url}
            attach={attach}
          >
            {footer}
          </CommentCard>
        </View>
      );
    const approved = a.reviewState === "approved";
    const changes = a.reviewState === "changes_requested";
    const Icon = approved ? Check : changes ? FileDiff : MessageSquare;
    return (
      <View testID="gh-activity" style={s.event}>
        <View
          style={[
            s.reviewIcon,
            {
              backgroundColor: approved
                ? colors.statusSuccess
                : changes
                  ? colors.statusDanger
                  : colors.surface2,
            },
          ]}
        >
          <Icon size={17} color={approved || changes ? "#fff" : colors.foreground} />
        </View>
        <View style={ui.fill}>
          <View style={[ui.row, s.reviewHead]}>
            <Avatar size={22} login={a.author} uri={a.avatarUrl} />
            <Text style={[ui.muted, ui.fill]}>
              <Text style={ui.strong}>{a.author}</Text>{" "}
              {approved
                ? tr("approved these changes", "批准了这些更改")
                : changes
                  ? tr("requested changes", "请求修改")
                  : tr("reviewed", "已评审")}{" "}
              · {<ActivityAge activity={a} />}
            </Text>
            {attach ? (
              <Button variant="ghost" size="xs" onPress={attach}>
                {tr("Add to chat", "附加到对话")}
              </Button>
            ) : null}
            <Pressable
              accessibilityRole="link"
              accessibilityLabel={tr("View review", "查看评审")}
              onPress={() => followLink(a.url)}
            >
              <ExternalLink size={14} color={colors.foregroundMuted} />
            </Pressable>
          </View>
          {a.body.trim() ? (
            <View style={s.reviewBody}>
              <GithubMarkdown text={a.body} />
              {footer}
            </View>
          ) : null}
        </View>
      </View>
    );
  }
  const location = entry.location;
  const open = expanded ?? !(entry.isResolved || location?.isOutdated);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <View testID="gh-thread" style={[s.indent, s.bubble]}>
      <View style={[s.head, !open && s.folded]}>
        <Pressable
          testID={"pr-patch-" + entry.id}
          style={[ui.row, ui.fill]}
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          onPress={() => setExpanded(!open)}
        >
          <Chevron size={15} color={colors.foregroundMuted} />
          <Text
            dataSet={CODE_SURFACE_DATASET}
            style={[ui.mono, ui.fill]}
            numberOfLines={1}
            ellipsizeMode="middle"
          >
            {location?.path ?? tr("Discussion", "讨论")}
          </Text>
          {location?.isOutdated ? <Text style={s.role}>{tr("Outdated", "已过时")}</Text> : null}
          {entry.isResolved ? <Text style={s.role}>{tr("Resolved", "已解决")}</Text> : null}
          <MessageSquare size={13} color={colors.foregroundMuted} />
          <Text style={ui.muted}>{entry.comments.length}</Text>
        </Pressable>
        {location && !location.isOutdated ? (
          <Button
            accessibilityLabel={tr("View in files", "在文件中查看")}
            leftIcon={ExternalLink}
            variant="ghost"
            size="xs"
            onPress={() => openFile(location.path, location.line, side)}
          />
        ) : null}
      </View>
      {open ? (
        <>
          {patch ? (
            <View style={s.snippet}>
              {patchLines(patch).map((row) => (
                <View
                  key={row.key}
                  style={[
                    s.code,
                    row.line.startsWith("+") ? ui.plus : row.line.startsWith("-") ? ui.minus : null,
                  ]}
                >
                  <Text style={[ui.mono, s.line]}>{row.left}</Text>
                  <Text style={[ui.mono, s.line]}>{row.right}</Text>
                  <Text
                    dataSet={CODE_SURFACE_DATASET}
                    style={[ui.mono, ui.fill, s.source]}
                    selectable
                  >
                    {row.line}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
          {entry.comments.map((a) => (
            <View key={a.id} style={s.reply}>
              <Avatar login={a.author} uri={a.avatarUrl} size={27} />
              <View style={[ui.fill, s.comment]}>
                <View style={ui.row}>
                  <Text style={ui.strong}>{a.author}</Text>
                  <Text style={ui.muted}>{<ActivityAge activity={a} />}</Text>
                  {a.author === author ? <Text style={s.role}>{tr("Author", "作者")}</Text> : null}
                </View>
                <GithubMarkdown text={a.body} />
              </View>
            </View>
          ))}
          {attach ? (
            <Button size="xs" variant="ghost" onPress={attach}>
              {tr("Add thread to chat", "附加讨论到对话")}
            </Button>
          ) : null}
          {footer}
        </>
      ) : null}
    </View>
  );
}
export const s = StyleSheet.create((theme) => ({
  track: {
    position: "absolute",
    left: 18,
    width: 2,
    top: 16,
    bottom: 20,
    backgroundColor: theme.colors.borderAccent,
  },
  event: { flexDirection: "row", gap: 13, alignItems: "flex-start", minWidth: 0 },
  bubble: {
    borderRadius: 8,
    backgroundColor: theme.colors.surface0,
    borderWidth: 1,
    borderColor: theme.colors.borderAccent,
    minWidth: 0,
  },
  pointer: {
    position: "absolute",
    top: 14,
    left: -6,
    width: 11,
    height: 11,
    backgroundColor: theme.colors.surface1,
    borderLeftWidth: 1,
    borderBottomWidth: 1,
    borderColor: theme.colors.borderAccent,
    transform: [{ rotate: "45deg" }],
    zIndex: 2,
  },
  head: {
    minHeight: 41,
    borderTopLeftRadius: 8,
    borderTopRightRadius: 8,
    backgroundColor: theme.colors.surface1,
    paddingHorizontal: 13,
    borderBottomWidth: 1,
    borderColor: theme.colors.border,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  menu: { padding: 5 },
  role: {
    fontSize: 11,
    fontWeight: "600",
    color: theme.colors.foregroundMuted,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: theme.colors.borderAccent,
    lineHeight: 18,
    paddingHorizontal: 7,
  },
  body: { padding: 16, minWidth: 0 },
  reviewIcon: {
    width: 32,
    height: 32,
    marginHorizontal: 3,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  reviewHead: { minHeight: 32 },
  reviewBody: { paddingTop: 8, gap: 8 },
  indent: { marginLeft: 51 },
  folded: { borderBottomLeftRadius: 8, borderBottomRightRadius: 8, borderBottomWidth: 0 },
  snippet: { paddingVertical: 6, borderBottomWidth: 1, borderColor: theme.colors.border },
  code: { flexDirection: "row", gap: 8, paddingHorizontal: 8 },
  line: { width: 30, textAlign: "right", lineHeight: 20, color: theme.colors.foregroundMuted },
  source: { lineHeight: 20 },
  reply: {
    padding: 13,
    gap: 10,
    flexDirection: "row",
    borderBottomWidth: 1,
    borderColor: theme.colors.border,
  },
  comment: { gap: 7 },
}));
