import { ThreadPatch } from "./review-code";
import { badgeColor } from "./review-colors";
import { useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  FileDiff,
  Eye,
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

function CommentMenu({
  url,
  attach,
  delegate,
  description,
}: {
  url: string;
  attach?: () => void;
  delegate?: () => void;
  description?: boolean;
}) {
  const tr = useGithubText();
  const {
    theme: { colors },
  } = useUnistyles();
  const writer = useWriter();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        accessibilityRole="button"
        accessibilityLabel={tr("Comment actions", "评论操作")}
        style={() => s.menu}
      >
        <Ellipsis size={16} color={colors.foregroundMuted} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" width={190}>
        {description && writer?.metadata ? (
          <DropdownMenuItem onSelect={() => writer.edit("description")}>
            {tr("Edit description", "编辑描述")}
          </DropdownMenuItem>
        ) : null}
        {delegate ? (
          <DropdownMenuItem onSelect={delegate}>
            {tr("Send to Agent", "交给 Agent")}
          </DropdownMenuItem>
        ) : null}
        {attach ? (
          <DropdownMenuItem onSelect={attach}>{tr("Add to chat", "附加到对话")}</DropdownMenuItem>
        ) : null}
        <DropdownMenuItem onSelect={() => followLink(url)}>
          {tr("Open on GitHub", "在 GitHub 上打开")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
function Role({ association }: { association?: string | null }) {
  const tr = useGithubText();
  const roles: Record<string, string> = {
    MEMBER: tr("Member", "成员"),
    OWNER: tr("Owner", "所有者"),
    CONTRIBUTOR: tr("Contributor", "贡献者"),
    COLLABORATOR: tr("Collaborator", "协作者"),
  };
  return association && Object.hasOwn(roles, association) ? (
    <Text style={s.role}>{roles[association]}</Text>
  ) : null;
}
export function CommentCard({
  association,
  review,
  delegate,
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
  association?: string | null;
  review?: boolean;
  delegate?: () => void;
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
  return (
    <View style={s.event}>
      {!review ? <Avatar login={name} uri={uri} size={40} /> : null}
      <View style={[ui.fill, s.bubble]}>
        {!review ? <View style={s.pointer} /> : null}
        <View style={s.head}>
          <Text style={[ui.muted, ui.prose, ui.fill]} numberOfLines={2}>
            <Text style={[ui.strong, ui.prose]}>{name}</Text>
            {review
              ? tr(" left a comment", " 留下了评论")
              : age && !description
                ? tr(" commented", " 评论于")
                : null}{" "}
            {age}
          </Text>
          <Role association={association} />
          {name.toLowerCase() === author?.toLowerCase() ? (
            <Text style={s.role}>{tr("Author", "作者")}</Text>
          ) : null}
          <CommentMenu {...{ attach, description, url, delegate }} />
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
export function Description({ summary, createdAt }: { summary: Summary; createdAt?: string }) {
  return (
    <CommentCard
      description
      name={summary.author ?? "—"}
      association={summary.authorAssociation}
      author={summary.author}
      age={useTimeAgo(createdAt ? new Date(createdAt) : null)}
      body={summary.body ?? ""}
      url={summary.url}
    />
  );
}
function ActivityAge({ activity }: { activity: PrPaneActivity }) {
  return useTimeAgo(activity.createdAt ? new Date(activity.createdAt) : null) || activity.age;
}

export function TimelineItem({
  delegate,
  item,
  author,
  openFile,
  children,
  attach,
}: {
  item: Discussion;
  delegate: (a?: PrPaneActivity) => void;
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
            association={a.association}
            name={a.author}
            body={a.body}
            age={<ActivityAge activity={a} />}
            uri={a.avatarUrl}
            url={a.url}
            delegate={() => delegate()}
            attach={attach}
          >
            {footer}
          </CommentCard>
        </View>
      );
    const approved = a.reviewState === "approved";
    const changes = a.reviewState === "changes_requested";
    const Icon = approved ? Check : changes ? FileDiff : Eye;
    return (
      <View testID="gh-activity" style={s.event}>
        <Avatar size={40} login={a.author} uri={a.avatarUrl} />
        <View style={ui.fill}>
          <View style={[ui.row, s.reviewHead]}>
            <View
              style={[
                s.reviewIcon,
                {
                  backgroundColor: approved
                    ? badgeColor(colors, "open")
                    : changes
                      ? badgeColor(colors, "closed")
                      : colors.surface2,
                },
              ]}
            >
              <Icon size={16} color={approved || changes ? "#fff" : colors.foreground} />
            </View>
            <Text style={[ui.muted, ui.prose, ui.fill]}>
              <Text style={[ui.strong, ui.prose]}>{a.author}</Text>{" "}
              {approved
                ? tr("approved these changes", "批准了这些更改")
                : changes
                  ? tr("requested changes", "请求修改")
                  : tr("reviewed", "已评审")}{" "}
              · <ActivityAge activity={a} />
            </Text>
            {!a.body.trim() ? (
              <>
                <CommentMenu url={a.url} delegate={() => delegate()} attach={attach} />
                {children}
              </>
            ) : null}
          </View>
          {a.body.trim() ? (
            <View style={s.reviewBody}>
              <CommentCard
                review
                association={a.association}
                name={a.author}
                author={author}
                age={<ActivityAge activity={a} />}
                body={a.body}
                url={a.url}
                delegate={() => delegate()}
                attach={attach}
              >
                {footer}
              </CommentCard>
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
    <View testID="gh-thread" style={[item.state ? s.nested : s.indent, s.bubble]}>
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
            style={[ui.mono, { flexShrink: 1 }]}
            numberOfLines={1}
            ellipsizeMode="middle"
          >
            {location?.path ?? tr("Discussion", "讨论")}
          </Text>
          {location?.isOutdated ? (
            <Text style={[s.role, s.outdated]}>{tr("Outdated", "已过时")}</Text>
          ) : null}
          {entry.isResolved ? <Text style={s.role}>{tr("Resolved", "已解决")}</Text> : null}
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
          {patch ? <ThreadPatch path={location?.path} patch={patch} /> : null}
          <ThreadBody delegate={delegate} entry={entry} author={author} attach={attach}>
            {children}
          </ThreadBody>
        </>
      ) : null}
    </View>
  );
}

export function ThreadBody({
  delegate,
  entry,
  author,
  attach,
  children,
}: {
  delegate?: (a: PrPaneActivity) => void;
  entry: Extract<Discussion["entry"], { kind: "thread" }>;
  author?: string | null;
  attach?: () => void;
  children?: ReactNode;
}) {
  const tr = useGithubText();
  return (
    <>
      {entry.comments.map((a, index) => (
        <View key={a.id} style={s.reply}>
          {index < entry.comments.length - 1 ? <View style={s.connector} /> : null}
          <Avatar login={a.author} uri={a.avatarUrl} size={27} />
          <View style={[ui.fill, s.comment]}>
            <View style={ui.row}>
              <Text style={[ui.strong, ui.prose]}>{a.author}</Text>
              <Text style={ui.muted}>{<ActivityAge activity={a} />}</Text>
              <View style={ui.fill} />
              <Role association={a.association} />
              {a.author === author ? <Text style={s.role}>{tr("Author", "作者")}</Text> : null}
              <CommentMenu
                url={a.url}
                attach={attach}
                delegate={delegate ? () => delegate(a) : undefined}
              />
            </View>
            <GithubMarkdown text={a.body} />
          </View>
        </View>
      ))}
      <ThreadActions entry={entry}>{children}</ThreadActions>
    </>
  );
}
export const s = StyleSheet.create((theme) => ({
  track: {
    position: "absolute",
    left: 71,
    width: 2,
    top: 16,
    bottom: 20,
    backgroundColor: theme.colors.borderAccent,
  },
  event: { flexDirection: "row", gap: 16, alignItems: "flex-start", minWidth: 0 },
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
    paddingVertical: 4,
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

    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  reviewHead: { minHeight: 40 },
  reviewBody: { paddingTop: 8, gap: 8 },
  indent: { marginLeft: 56 },
  nested: { marginLeft: 94 },
  outdated: { borderColor: theme.colors.statusWarning, color: theme.colors.statusWarning },
  connector: {
    position: "absolute",
    left: 26,
    top: 36,
    bottom: -14,
    width: 1,
    backgroundColor: theme.colors.borderAccent,
  },
  folded: { borderBottomLeftRadius: 8, borderBottomRightRadius: 8, borderBottomWidth: 0 },
  reply: {
    padding: 13,
    gap: 10,
    flexDirection: "row",
  },
  comment: { gap: 7 },
}));
