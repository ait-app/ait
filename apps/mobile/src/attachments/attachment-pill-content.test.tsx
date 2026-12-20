import { describe, expect, it } from "vitest";
import { i18n } from "@/i18n/i18next";
import {
  getAgentAttachmentPillContent,
  getWorkspaceAttachmentPillContent,
} from "./attachment-pill-content";

const QUOTE = {
  type: "text",
  mimeType: "text/plain",
  title: "Use the cache here.",
  text: "<quoted-text>\nUse **the cache** here.\n</quoted-text>",
} as const;

describe("agent attachment pill content", () => {
  it("presents external resources with their provider identity", () => {
    const content = getAgentAttachmentPillContent(
      {
        type: "text",
        mimeType: "text/plain",
        title: "ENG-123 Plugin attachments",
        text: "Linear issue ENG-123: Plugin attachments",
        externalResource: {
          provider: "linear",
          providerLabel: "Linear issue",
          resourceType: "issue",
          id: "issue-uuid",
          identifier: "ENG-123",
          title: "Plugin attachments",
          url: "https://linear.app/acme/issue/ENG-123/plugin-attachments",
        },
      },
      i18n.t,
    );

    expect(content.title).toBe("Plugin attachments");
    expect(content.subtitle).toBe("Linear issue ENG-123");
  });

  it("presents a quoted passage in a sent message as a quote, by its first line", () => {
    const content = getAgentAttachmentPillContent(QUOTE, i18n.t);

    expect(content.title).toBe("Use the cache here.");
    expect(content.subtitle).toBe("Quote");
  });

  it("presents any other text as text", () => {
    const content = getAgentAttachmentPillContent(
      { type: "text", mimeType: "text/plain", title: "Comment", text: "Looks good." },
      i18n.t,
    );

    expect(content.title).toBe("Comment");
    expect(content.subtitle).toBe("Text");
  });
});

describe("workspace attachment pill content", () => {
  it("presents a quote waiting in the composer the way the sent message will", () => {
    const waiting = getWorkspaceAttachmentPillContent(
      { kind: "quote", scopeKey: "this-conversation", attachment: QUOTE },
      i18n.t,
    );
    const sent = getAgentAttachmentPillContent(QUOTE, i18n.t);

    expect(waiting.title).toBe(sent.title);
    expect(waiting.subtitle).toBe(sent.subtitle);
  });
});
