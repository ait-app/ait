import { describe, expect, it } from "vitest";
import type { QuoteContextAttachment, WorkspaceComposerAttachment } from "@/attachments/types";
import {
  buildDraftWorkspaceAttachmentScopeKey,
  resetWorkspaceAttachmentsStore,
  useWorkspaceAttachmentsStore,
} from "@/attachments/workspace-attachments-store";
import { removeSentContextAttachments, restoreSentContextAttachments } from "./workspace-cleanup";

function chatHistoryAttachment(): WorkspaceComposerAttachment {
  return {
    kind: "chat_history",
    id: "chat_history:draft-1",
    attachment: {
      type: "text",
      mimeType: "text/plain",
      contextKind: "chat_history",
      title: "Chat history",
      text: "Previous chat.",
    },
    source: {
      serverId: "local",
      agentId: "agent-1",
    },
  };
}

function pullRequestContextAttachment(): WorkspaceComposerAttachment {
  return {
    kind: "github.pull_request_comment",
    id: "comment-1",
    title: "Comment",
    text: "Please check this.",
  };
}

function quoteAttachment(scopeKey = "this-conversation"): QuoteContextAttachment {
  return {
    kind: "quote",
    scopeKey,
    attachment: {
      type: "text",
      mimeType: "text/plain",
      title: "Use the cache here.",
      text: "<quoted-text>\nUse the cache here.\n</quoted-text>",
    },
  };
}

function browserElementAttachment(): WorkspaceComposerAttachment {
  return {
    kind: "browser_element",
    attachment: {
      url: "https://example.com",
      selector: "button.primary",
      tag: "button",
      text: "Click me",
      outerHTML: '<button class="primary">Click me</button>',
      computedStyles: {},
      boundingRect: { x: 0, y: 0, width: 100, height: 40 },
      reactSource: null,
      parentChain: [],
      children: [],
      formatted: "button.primary\nClick me",
    },
  };
}

describe("workspace composer attachment cleanup", () => {
  it("clears sent scoped context attachments from their stores", () => {
    resetWorkspaceAttachmentsStore();
    const scopeKey = buildDraftWorkspaceAttachmentScopeKey("draft-1");
    const chatHistory = chatHistoryAttachment();
    const pullRequestContext = pullRequestContextAttachment();
    const browserElement = browserElementAttachment();
    const quote = quoteAttachment(scopeKey);
    useWorkspaceAttachmentsStore.getState().setWorkspaceAttachments({
      scopeKey,
      attachments: [chatHistory, pullRequestContext, browserElement, quote],
    });

    removeSentContextAttachments([chatHistory, pullRequestContext, browserElement, quote]);

    expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope[scopeKey]).toBeUndefined();
  });

  it("leaves the same passage quoted in another conversation where it is", () => {
    resetWorkspaceAttachmentsStore();
    const here = quoteAttachment("this-conversation");
    const there = quoteAttachment("another-conversation");
    const { setWorkspaceAttachments } = useWorkspaceAttachmentsStore.getState();
    setWorkspaceAttachments({ scopeKey: here.scopeKey, attachments: [here] });
    setWorkspaceAttachments({ scopeKey: there.scopeKey, attachments: [there] });

    removeSentContextAttachments([here]);

    expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope).toEqual({
      "another-conversation": [there],
    });
  });

  it("returns a quote to its own conversation and other context to the scope it is given", () => {
    resetWorkspaceAttachmentsStore();
    const quote = quoteAttachment("this-conversation");
    const pullRequestContext = pullRequestContextAttachment();

    restoreSentContextAttachments([quote, pullRequestContext], "the-workspace");

    expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope).toEqual({
      "this-conversation": [quote],
      "the-workspace": [pullRequestContext],
    });
  });

  it("returns a quote to its conversation even when the composer has no other scope", () => {
    resetWorkspaceAttachmentsStore();
    const quote = quoteAttachment("this-conversation");

    restoreSentContextAttachments([quote, pullRequestContextAttachment()], undefined);

    expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope).toEqual({
      "this-conversation": [quote],
    });
  });

  it("restores context attachments cleared by queueing when the message is edited", () => {
    resetWorkspaceAttachmentsStore();
    const scopeKey = buildDraftWorkspaceAttachmentScopeKey("edit-queued");
    const attachments = [
      chatHistoryAttachment(),
      pullRequestContextAttachment(),
      browserElementAttachment(),
      quoteAttachment(scopeKey),
    ];
    useWorkspaceAttachmentsStore.getState().setWorkspaceAttachments({ scopeKey, attachments });

    removeSentContextAttachments(attachments);
    expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope[scopeKey]).toBeUndefined();

    restoreSentContextAttachments(attachments, scopeKey);
    expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope[scopeKey]).toEqual(
      attachments,
    );
  });
});
