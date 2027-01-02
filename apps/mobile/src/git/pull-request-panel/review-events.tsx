import { Text, View } from "react-native";
import { useUnistyles } from "react-native-unistyles";
import {
  Eye,
  GitCommitHorizontal,
  GitBranch,
  GitPullRequestDraft,
  GitPullRequest,
  GitMerge,
  GitPullRequestClosed,
  Link2,
  UserRound,
  Pencil,
  Plus,
  X,
} from "lucide-react-native";
import { useTimeAgo } from "@/hooks/use-time-ago";
import { followLink, ui, useGithubText } from "./review-ui";
import { s } from "./review-timeline";
import type { Discussion, Summary } from "./review-model";
type Event = NonNullable<Summary["events"]>[number];
const verbs = {
  PullRequestCommit: [GitCommitHorizontal, "committed", "提交了"],
  HeadRefForcePushedEvent: [GitBranch, "force-pushed", "强制推送了"],
  ReviewRequestedEvent: [Eye, "requested a review from", "邀请评审"],
  ReviewRequestRemovedEvent: [Eye, "removed the review request for", "取消评审邀请"],
  LabeledEvent: [Plus, "added", "添加标签"],
  UnlabeledEvent: [X, "removed", "移除标签"],
  AssignedEvent: [UserRound, "assigned", "指派给"],
  UnassignedEvent: [UserRound, "unassigned", "取消指派"],
  RenamedTitleEvent: [Pencil, "changed the title", "修改标题"],
  ConvertToDraftEvent: [GitPullRequestDraft, "converted this to a draft", "转为草稿"],
  ReadyForReviewEvent: [GitPullRequest, "marked this ready for review", "标记为可评审"],
  ConnectedEvent: [Link2, "linked", "关联了"],
  DisconnectedEvent: [Link2, "unlinked", "取消关联"],
  CrossReferencedEvent: [Link2, "referenced this in", "提及于"],
  MergedEvent: [GitMerge, "merged", "合并了"],
  ClosedEvent: [GitPullRequestClosed, "closed this", "关闭了此请求"],
  ReopenedEvent: [GitPullRequest, "reopened this", "重新打开了此请求"],
} as const;

type Row = { time: number; events: Event[] } | { time: number; discussion: Discussion };
export function activityRows(items: Discussion[], events: Summary["events"]) {
  const rows: Row[] = [];
  let anchor = 0;
  for (const discussion of items) {
    const { entry } = discussion;
    const at = entry.kind === "thread" ? entry.comments[0]?.createdAt : entry.activity.createdAt;
    if (!discussion.state || !anchor) anchor = at ?? 0;
    rows.push({ time: anchor, discussion });
  }
  const seen = new Set<string>();
  for (const event of events ?? []) {
    const time = Date.parse(event.at);
    if (!Object.hasOwn(verbs, event.kind) || seen.has(event.id) || !Number.isFinite(time)) continue;
    seen.add(event.id);
    rows.push({ time, events: [event] });
  }
  const grouped: Row[] = [];
  for (const row of rows.sort((a, b) => a.time - b.time)) {
    const last = grouped.at(-1);
    if (
      last &&
      "events" in last &&
      "events" in row &&
      last.events[0].kind === row.events[0].kind &&
      last.events[0].actor === row.events[0].actor
    )
      last.events.push(...row.events);
    else grouped.push(row);
  }
  return grouped;
}

export function ActivityEvent({ events }: { events: Event[] }) {
  const tr = useGithubText();
  const {
    theme: { colors },
  } = useUnistyles();
  const first = events[0];
  const [Icon, en, zh] = verbs[first.kind as keyof typeof verbs];
  const age = useTimeAgo(new Date(first.at));
  const label = events
    .map((event) => event.text)
    .filter(Boolean)
    .join(", ");
  const target = first.url;
  return (
    <View style={[s.indent, ui.row]} testID={"gh-event-" + first.kind}>
      <View style={[s.reviewIcon, { backgroundColor: colors.surface2 }]}>
        <Icon size={16} color={colors.foregroundMuted} />
      </View>
      <Text
        style={[ui.fill, ui.muted, ui.prose]}
        numberOfLines={1}
        accessibilityLabel={[first.actor, tr(en, zh), label].join(" ")}
      >
        <Text style={ui.strong}>{first.actor}</Text> {tr(en, zh)}{" "}
        {target ? (
          <Text
            accessibilityRole="link"
            onPress={() => followLink(target)}
            style={{ color: colors.link }}
          >
            {first.text}
          </Text>
        ) : events.length === 1 ? (
          label
        ) : (
          first.text
        )}
        {events.length > 1 ? " +" + (events.length - 1) : ""}
      </Text>
      <Text style={ui.muted}>{age}</Text>
    </View>
  );
}
