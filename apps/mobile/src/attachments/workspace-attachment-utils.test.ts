import { describe, expect, it } from "vitest";
import type {
  ComposerAttachment,
  PullRequestContextAttachment,
  QuoteContextAttachment,
} from "./types";
import {
  isWorkspaceAttachment,
  userAttachmentsOnly,
  workspaceAttachmentToSubmitAttachment,
} from "./workspace-attachment-utils";

function contextAttachment(
  overrides: Partial<PullRequestContextAttachment> = {},
): PullRequestContextAttachment {
  return {
    kind: "github.pull_request_comment",
    id: "comment-1",
    title: "Comment · octocat",
    subtitle: "Fix flaky build",
    text: "GitHub pull request comment\n\nLooks good.",
    url: "https://github.com/getpaseo/paseo/pull/42#issuecomment-1",
    ...overrides,
  };
}

const quote: QuoteContextAttachment = {
  kind: "quote",
  scopeKey: "this-conversation",
  attachment: {
    type: "text",
    mimeType: "text/plain",
    title: "Use the cache here.",
    text: "<quoted-text>\nUse **the cache** here.\n</quoted-text>",
  },
};

describe("workspace attachment utilities", () => {
  it("treats pull request context as a workspace attachment", () => {
    expect(isWorkspaceAttachment(contextAttachment())).toBe(true);
  });

  it("strips context attachments from user draft attachments", () => {
    const normalAttachment: ComposerAttachment = {
      kind: "github_issue",
      item: {
        kind: "issue",
        number: 12,
        title: "Bug",
        url: "https://github.com/getpaseo/paseo/issues/12",
        state: "open",
        body: "Bug report",
        labels: [],
        baseRefName: null,
        headRefName: null,
      },
    };

    expect(userAttachmentsOnly([normalAttachment, contextAttachment()])).toEqual([
      normalAttachment,
    ]);
  });

  it("keeps a quoted passage out of the user's own draft attachments", () => {
    expect(isWorkspaceAttachment(quote)).toBe(true);
    expect(userAttachmentsOnly([quote])).toEqual([]);
  });

  it("sends a quoted passage as the text attachment it holds", () => {
    expect(workspaceAttachmentToSubmitAttachment(quote)).toBe(quote.attachment);
  });

  it("serializes context attachments as protocol text attachments", () => {
    expect(workspaceAttachmentToSubmitAttachment(contextAttachment())).toEqual({
      type: "text",
      mimeType: "text/plain",
      title: "Comment · octocat",
      text: "GitHub pull request comment\n\nLooks good.",
    });
  });
});
