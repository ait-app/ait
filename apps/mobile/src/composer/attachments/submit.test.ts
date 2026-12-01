import { describe, expect, it } from "vitest";
import type { AttachmentMetadata, BrowserElementAttachment } from "@/attachments/types";
import { resolveComposerAttachmentSubmitFormat, splitComposerAttachmentsForSubmit } from "./submit";

const screenshot: AttachmentMetadata = {
  id: "shot-1",
  mimeType: "image/png",
  storageType: "web-indexeddb",
  storageKey: "shot-1",
  createdAt: 0,
};

function browserElement(
  overrides: Partial<BrowserElementAttachment> = {},
): BrowserElementAttachment {
  return {
    url: "http://localhost:3000",
    selector: "#submit",
    tag: "button",
    text: "Submit",
    outerHTML: "<button id='submit'>Submit</button>",
    computedStyles: {},
    boundingRect: { x: 0, y: 0, width: 80, height: 24 },
    reactSource: null,
    parentChain: [],
    children: [],
    formatted: "<button> Submit",
    ...overrides,
  };
}

describe("splitComposerAttachmentsForSubmit", () => {
  it("sends uploaded files as attachments", () => {
    const uploaded = {
      type: "uploaded_file" as const,
      id: "file-1",
      fileName: "notes.txt",
      mimeType: "text/plain",
      size: 5,
      path: "/uploads/notes.txt",
    };

    expect(splitComposerAttachmentsForSubmit([{ kind: "file", attachment: uploaded }])).toEqual({
      images: [],
      attachments: [uploaded],
    });
  });

  it("sends a browser element as text and its screenshot as an image", () => {
    const result = splitComposerAttachmentsForSubmit([
      { kind: "browser_element", attachment: browserElement({ screenshot }) },
      { kind: "browser_element", attachment: browserElement({ tag: "a" }) },
    ]);

    expect(result.images).toEqual([screenshot]);
    expect(result.attachments).toEqual([
      {
        type: "text",
        mimeType: "text/plain",
        title: "Browser element · button",
        text: "<button> Submit",
      },
      {
        type: "text",
        mimeType: "text/plain",
        title: "Browser element · a",
        text: "<button> Submit",
      },
    ]);
  });
});

describe("resolveComposerAttachmentSubmitFormat", () => {
  it("uses legacy GitHub attachments only for hosts that lack forge attachments", () => {
    expect(resolveComposerAttachmentSubmitFormat({ supportsForgeAttachments: false })).toBe(
      "legacy-github",
    );
    expect(resolveComposerAttachmentSubmitFormat({ supportsForgeAttachments: true })).toBe("forge");
    expect(resolveComposerAttachmentSubmitFormat({})).toBe("forge");
  });
});
