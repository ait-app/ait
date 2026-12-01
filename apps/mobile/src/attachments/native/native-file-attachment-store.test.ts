import { describe, expect, it, vi } from "vitest";
import type { AttachmentMetadata } from "@/attachments/types";
import { createNativeFileAttachmentStore } from "./native-file-attachment-store";

vi.mock("expo-file-system", () => ({ File: class {} }));
vi.mock("expo-file-system/legacy", () => ({ cacheDirectory: "file:///cache/" }));

function attachmentAt(storageKey: string): AttachmentMetadata {
  return {
    id: "a",
    mimeType: "image/png",
    storageType: "native-file",
    storageKey,
    fileName: null,
    byteSize: null,
    createdAt: 0,
  };
}

describe("native file attachment store", () => {
  it.each([
    ["file:///cache/a.png", "file:///cache/a.png"],
    ["/var/mobile/a.png", "file:///var/mobile/a.png"],
    ["\\\\server\\share\\a.png", "file://server/share/a.png"],
    ["C:\\Users\\a.png", "file:///C:/Users/a.png"],
    ["relative/a.png", "relative/a.png"],
  ])("previews %s as %s", async (storageKey, url) => {
    const store = createNativeFileAttachmentStore();

    expect(store.storageType).toBe("native-file");
    await expect(store.resolvePreviewUrl({ attachment: attachmentAt(storageKey) })).resolves.toBe(
      url,
    );
  });
});
