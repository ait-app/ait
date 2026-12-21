import type { ReactElement } from "react";
import { CircleDot, GitPullRequest } from "lucide-react-native";
import { withUnistyles } from "react-native-unistyles";
import { mutedIconColorMapping } from "@/components/ui/icon-color";
import type { ForgeRef } from "@/git/forge-refs";
import { PullRequestStateIcon } from "@/git/pull-request-state-icon";
import { ForgeIssueStateIcon } from "./card";
import type { ForgeLinkDetails } from "./model";

const ThemedGitPullRequest = withUnistyles(GitPullRequest);
const ThemedCircleDot = withUnistyles(CircleDot);

/**
 * The state glyph a link to an issue or change request carries in front of its text. Until the
 * state is known, and when it cannot be, the glyph is a muted one of the right shape, so the
 * text does not shift when the answer arrives.
 */
export function ForgeLinkStateIcon({
  kind,
  details,
  size,
}: {
  kind: ForgeRef["kind"];
  details: ForgeLinkDetails | null;
  size: number;
}): ReactElement {
  if (!details) {
    const Unknown = kind === "issue" ? ThemedCircleDot : ThemedGitPullRequest;
    return <Unknown size={size} uniProps={mutedIconColorMapping} />;
  }
  if (details.kind === "issue") {
    return <ForgeIssueStateIcon open={details.state === "open"} size={size} />;
  }
  return <PullRequestStateIcon state={details.state} size={size} />;
}
