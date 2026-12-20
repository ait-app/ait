import type { ComposerAttachment, WorkspaceComposerAttachment } from "@/attachments/types";
import { useWorkspaceAttachmentsStore } from "@/attachments/workspace-attachments-store";
import { isPullRequestContextAttachment } from "@/attachments/workspace-attachment-utils";

export function getAttachmentKey(attachment: WorkspaceComposerAttachment): string {
  if (attachment.kind === "browser_element") {
    return JSON.stringify({
      type: "browser_element",
      url: attachment.attachment.url,
      selector: attachment.attachment.selector,
      tag: attachment.attachment.tag,
      text: attachment.attachment.text,
      html: attachment.attachment.outerHTML,
      comment: attachment.attachment.comment ?? null,
    });
  }
  if (isPullRequestContextAttachment(attachment)) {
    return JSON.stringify({
      kind: attachment.kind,
      id: attachment.id,
    });
  }
  if (attachment.kind === "chat_history") {
    return JSON.stringify({
      kind: attachment.kind,
      id: attachment.id,
    });
  }
  if (attachment.kind === "quote") {
    return JSON.stringify({
      kind: attachment.kind,
      scopeKey: attachment.scopeKey,
      text: attachment.attachment.text,
    });
  }
  return JSON.stringify({
    type: "review",
    cwd: attachment.attachment.cwd,
    mode: attachment.attachment.mode,
    baseRef: attachment.attachment.baseRef ?? null,
    reviewDraftKey: attachment.reviewDraftKey,
    comments: attachment.attachment.comments.map((comment) => ({
      filePath: comment.filePath,
      side: comment.side,
      lineNumber: comment.lineNumber,
      body: comment.body,
    })),
  });
}

export function removeWorkspaceAttachmentsMatching(selectedKey: string): void {
  const { attachmentsByScope, setWorkspaceAttachments } = useWorkspaceAttachmentsStore.getState();
  for (const [scopeKey, attachments] of Object.entries(attachmentsByScope)) {
    const nextAttachments = attachments.filter(
      (attachment) => getAttachmentKey(attachment) !== selectedKey,
    );
    if (nextAttachments.length !== attachments.length) {
      setWorkspaceAttachments({ scopeKey, attachments: nextAttachments });
    }
  }
}

function isSentContextAttachment(
  attachment: ComposerAttachment,
): attachment is WorkspaceComposerAttachment {
  return (
    attachment.kind === "browser_element" ||
    attachment.kind === "chat_history" ||
    attachment.kind === "quote" ||
    isPullRequestContextAttachment(attachment)
  );
}

/**
 * Returns context attachments that queueing cleared to the draft when the message is edited.
 * A quote goes back to the conversation it was quoted in; the rest go to `scopeKey`, and have
 * nowhere to go in a composer that has none.
 */
export function restoreSentContextAttachments(
  attachments: readonly ComposerAttachment[],
  scopeKey: string | undefined,
): void {
  const { addWorkspaceAttachment } = useWorkspaceAttachmentsStore.getState();
  for (const attachment of attachments.filter(isSentContextAttachment)) {
    const target = attachment.kind === "quote" ? attachment.scopeKey : scopeKey;
    if (target) addWorkspaceAttachment({ scopeKey: target, attachment });
  }
}

export function removeSentContextAttachments(attachments: readonly ComposerAttachment[]): void {
  const sentContextKeys = attachments.filter(isSentContextAttachment).map(getAttachmentKey);
  for (const key of sentContextKeys) {
    removeWorkspaceAttachmentsMatching(key);
  }
}
