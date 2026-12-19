import {
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
} from "lucide-react-native";
import { withUnistyles } from "react-native-unistyles";
import {
  mutedIconColorMapping,
  statusDangerIconColorMapping,
  statusSuccessIconColorMapping,
} from "@/components/ui/icon-color";
import type { Theme } from "@/styles/theme";
import type { PrState } from "@/git/pr-status";

const ThemedGitPullRequest = withUnistyles(GitPullRequest);
const ThemedGitPullRequestDraft = withUnistyles(GitPullRequestDraft);
const ThemedGitMerge = withUnistyles(GitMerge);
const ThemedGitPullRequestClosed = withUnistyles(GitPullRequestClosed);

const mergedMapping = (theme: Theme) => ({ color: theme.colors.statusMerged });

const PRESENTATION = {
  open: { Icon: ThemedGitPullRequest, color: statusSuccessIconColorMapping },
  draft: { Icon: ThemedGitPullRequestDraft, color: mutedIconColorMapping },
  merged: { Icon: ThemedGitMerge, color: mergedMapping },
  closed: { Icon: ThemedGitPullRequestClosed, color: statusDangerIconColorMapping },
} as const;

/** The canonical state glyph and color shared by every pull-request badge. */
export function PullRequestStateIcon({
  state,
  size,
  strokeWidth,
}: {
  state: PrState;
  size: number;
  strokeWidth?: number;
}) {
  const { Icon, color } = PRESENTATION[state];
  return <Icon size={size} strokeWidth={strokeWidth} uniProps={color} />;
}
