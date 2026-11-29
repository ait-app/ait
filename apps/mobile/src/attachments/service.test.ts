import { afterEach, describe, expect, it, vi } from "vitest";
import type { AttachmentMetadata, AttachmentStore, SaveAttachmentInput } from "@/attachments/types";
import { MAX_ORIGINAL_IMAGE_BASE64, MAX_IMAGE_PROMPT_BYTES, imagePromptBytes } from "./image-send";
import { openSendImage } from "./image-send-codec";
import { __setAttachmentStoreForTests } from "./store";
import {
  deleteAttachments,
  encodeAttachmentsForSend,
  garbageCollectAttachments,
  persistAttachmentFromBlob,
  persistAttachmentFromBytes,
  persistAttachmentFromDataUrl,
  persistAttachmentFromFileUri,
  releaseAttachmentPreviewUrl,
  resolveAttachmentPreviewUrl,
} from "./service";

vi.mock("./image-send-codec", () => ({
  openSendImage: vi.fn(async (uri: string) => ({
    width: 800,
    height: uri.includes("att_long") ? 6000 : 500,
    encode: async () => ({ data: "part", mimeType: "image/png" }),
    release() {},
  })),
}));

function createAttachment(input: Partial<AttachmentMetadata> = {}): AttachmentMetadata {
  return {
    id: input.id ?? "att_1",
    mimeType: input.mimeType ?? "image/png",
    storageType: input.storageType ?? "web-indexeddb",
    storageKey: input.storageKey ?? "att_1",
    fileName: input.fileName,
    byteSize: input.byteSize,
    createdAt: input.createdAt ?? 1700000000000,
  };
}

function createRecordingStore(): AttachmentStore & {
  savedSources: SaveAttachmentInput[];
  releasedUrls: string[];
} {
  const savedSources: SaveAttachmentInput[] = [];
  const releasedUrls: string[] = [];

  return {
    storageType: "web-indexeddb",
    savedSources,
    releasedUrls,
    async save(input) {
      savedSources.push(input);
      return createAttachment({
        id: input.id,
        mimeType: input.mimeType,
        fileName: input.fileName,
        byteSize: 4,
      });
    },
    async encodeBase64({ attachment }) {
      return `${attachment.id}:base64`;
    },
    async resolvePreviewUrl({ attachment }) {
      return `blob:${attachment.id}`;
    },
    async releasePreviewUrl({ url }) {
      releasedUrls.push(url);
    },
    async delete() {},
    async garbageCollect() {},
  };
}

describe("attachment service", () => {
  afterEach(() => {
    __setAttachmentStoreForTests(null);
    vi.clearAllMocks();
  });

  it("persists raw bytes without requiring a base64 wrapper", async () => {
    const store = createRecordingStore();
    __setAttachmentStoreForTests(store);
    const bytes = new Uint8Array([0, 1, 2, 3]);

    const attachment = await persistAttachmentFromBytes({
      id: "att_bytes",
      bytes,
      mimeType: "image/png",
      fileName: "image.png",
    });

    expect(attachment).toEqual({
      id: "att_bytes",
      mimeType: "image/png",
      storageType: "web-indexeddb",
      storageKey: "att_1",
      fileName: "image.png",
      byteSize: 4,
      createdAt: 1700000000000,
    });
    expect(store.savedSources).toEqual([
      {
        id: "att_bytes",
        mimeType: "image/png",
        fileName: "image.png",
        source: { kind: "bytes", bytes },
      },
    ]);
  });

  it("keeps provider send output byte-compatible", async () => {
    const store = createRecordingStore();
    __setAttachmentStoreForTests(store);
    const attachment = createAttachment({ id: "att_send", mimeType: "image/jpeg" });

    await expect(encodeAttachmentsForSend([attachment])).resolves.toEqual([
      { data: "att_send:base64", mimeType: "image/jpeg" },
    ]);
  });

  it("compresses a long screenshot into one image while preserving original storage metadata", async () => {
    const store = createRecordingStore();
    __setAttachmentStoreForTests(store);
    vi.spyOn(store, "encodeBase64").mockResolvedValue(
      "att_long" + "A".repeat(MAX_ORIGINAL_IMAGE_BASE64),
    );
    const original = createAttachment({ id: "att_long", byteSize: 30000000 });
    const before = { ...original };
    const result = await encodeAttachmentsForSend([original]);
    expect(result).toEqual([{ data: "part", mimeType: "image/png" }]);
    expect(original).toEqual(before);
    expect(store.savedSources).toEqual([]);
  });

  it("fails the whole send if an attachment cannot be read instead of silently omitting it", async () => {
    const store = createRecordingStore();
    __setAttachmentStoreForTests(store);
    vi.spyOn(store, "encodeBase64").mockImplementation(async ({ attachment }) => {
      if (attachment.id === "missing") throw new Error("missing attachment");
      return "base64";
    });
    await expect(
      encodeAttachmentsForSend([createAttachment(), createAttachment({ id: "missing" })]),
    ).rejects.toThrow("missing attachment");
  });

  it("keeps fifty originals as fifty images even when the first needs compression", async () => {
    const store = createRecordingStore();
    __setAttachmentStoreForTests(store);
    const read = store.encodeBase64.bind(store);
    vi.spyOn(store, "encodeBase64").mockImplementation(async (input) =>
      input.attachment.id === "att_long"
        ? "att_long" + "A".repeat(MAX_ORIGINAL_IMAGE_BASE64)
        : read(input),
    );
    const attachments = Array.from({ length: 50 }, (_, index) =>
      createAttachment({ id: index === 0 ? "att_long" : `att_${index}` }),
    );
    const result = await encodeAttachmentsForSend(attachments);
    expect(result).toHaveLength(50);
    expect(result?.[0]).toEqual({ data: "part", mimeType: "image/png" });
    expect(result?.[49].data).toBe("att_49:base64");
  });

  it("rejects more than fifty images before reading any bytes", async () => {
    const store = createRecordingStore();
    __setAttachmentStoreForTests(store);
    const read = vi.spyOn(store, "encodeBase64");
    await expect(
      encodeAttachmentsForSend(Array.from({ length: 51 }, () => createAttachment())),
    ).rejects.toThrow("at most 50 images");
    expect(read).not.toHaveBeenCalled();
  });

  it("keeps all fifty under-budget images without geometry processing", async () => {
    const store = createRecordingStore();
    __setAttachmentStoreForTests(store);
    const originals = Array.from({ length: 50 }, (_, index) =>
      createAttachment({ id: `att_long_${index}`, byteSize: 4000000 }),
    );
    const result = await encodeAttachmentsForSend(originals);
    expect(result).toHaveLength(50);
    expect(result?.[0].data).toBe("att_long_0:base64");
    expect(openSendImage).not.toHaveBeenCalled();
  });

  it("compresses only enough originals to fit an oversized aggregate and preserves order", async () => {
    const store = createRecordingStore();
    __setAttachmentStoreForTests(store);
    vi.spyOn(store, "encodeBase64").mockImplementation(
      async ({ attachment }) => attachment.id + "A".repeat(16 * 1024 * 1024),
    );
    const originals = Array.from({ length: 4 }, (_, index) =>
      createAttachment({ id: `image${index}` }),
    );
    const result = await encodeAttachmentsForSend(originals);
    expect(result).toHaveLength(4);
    expect(result?.[0].data).toBe("part");
    expect(result?.[1].data.startsWith("image1")).toBe(true);
    expect(result?.[3].data.startsWith("image3")).toBe(true);
    expect(openSendImage).toHaveBeenCalledOnce();
    expect(imagePromptBytes(result!, {})).toBeLessThanOrEqual(MAX_IMAGE_PROMPT_BYTES);
  });

  it("uses serialized request bytes including text rather than a lower image-only threshold", async () => {
    const store = createRecordingStore();
    __setAttachmentStoreForTests(store);
    const images = [
      { data: "", mimeType: "image/png" },
      { data: "", mimeType: "image/png" },
    ];
    const overhead = imagePromptBytes(images, { text: "中文" });
    images[0].data = "A".repeat(MAX_ORIGINAL_IMAGE_BASE64);
    images[1].data = "A".repeat(
      Math.floor((MAX_IMAGE_PROMPT_BYTES - overhead - MAX_ORIGINAL_IMAGE_BASE64) / 4) * 4,
    );
    vi.spyOn(store, "encodeBase64").mockImplementation(
      async ({ attachment }) => images[Number(attachment.id)].data,
    );
    const originals = [createAttachment({ id: "0" }), createAttachment({ id: "1" })];
    const gap = MAX_IMAGE_PROMPT_BYTES - imagePromptBytes(images, { text: "中文" });
    const context = { text: "中文" + "x".repeat(gap) };
    expect(imagePromptBytes(images, context)).toBe(MAX_IMAGE_PROMPT_BYTES);
    const unchanged = await encodeAttachmentsForSend(originals, context);
    expect(unchanged?.[0].data.length).toBe(MAX_ORIGINAL_IMAGE_BASE64);
    expect(openSendImage).not.toHaveBeenCalled();
    const overBudget = { text: context.text + "x" };
    const result = await encodeAttachmentsForSend(originals, overBudget);
    expect(result?.[0].data).toBe("part");
    expect(result?.[1].data.length).toBe(images[1].data.length);
    expect(openSendImage).toHaveBeenCalledOnce();
    expect(imagePromptBytes(result!, overBudget)).toBeLessThanOrEqual(MAX_IMAGE_PROMPT_BYTES);
  });

  it("rejects an oversized animated aggregate before loading the remaining files", async () => {
    const store = createRecordingStore();
    __setAttachmentStoreForTests(store);
    vi.spyOn(store, "encodeBase64").mockResolvedValue("A".repeat(16 * 1024 * 1024));
    const originals = Array.from({ length: 5 }, (_, index) =>
      createAttachment({ id: `animated_${index}`, mimeType: "image/gif" }),
    );
    await expect(encodeAttachmentsForSend(originals)).rejects.toThrow("too large to send together");
    expect(store.encodeBase64).toHaveBeenCalledTimes(4);
    expect(store.savedSources).toEqual([]);
  });

  it("does not collect an attachment persisted while garbage collection is starting", async () => {
    let releaseSave: () => void = () => undefined;
    let reportSaveStarted: () => void = () => undefined;
    const saveStarted = new Promise<void>((resolve) => {
      reportSaveStarted = resolve;
    });
    const saveGate = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    const garbageCollections: string[][] = [];
    const store: AttachmentStore = {
      ...createRecordingStore(),
      async save(input) {
        reportSaveStarted();
        await saveGate;
        return createAttachment({ id: input.id });
      },
      async garbageCollect({ referencedIds }) {
        garbageCollections.push([...referencedIds]);
      },
    };
    __setAttachmentStoreForTests(store);

    const persist = persistAttachmentFromBytes({
      id: "assistant-preview",
      bytes: new Uint8Array([1, 2, 3]),
      mimeType: "image/png",
    });
    await saveStarted;
    const collect = garbageCollectAttachments({ referencedIds: new Set() });

    try {
      await Promise.resolve();
      expect(garbageCollections).toEqual([]);
    } finally {
      releaseSave();
      await Promise.all([persist, collect]);
    }

    expect(garbageCollections).toEqual([["assistant-preview"]]);
  });

  it("hands each kind of source to the store with its id, type and file name", async () => {
    const store = createRecordingStore();
    __setAttachmentStoreForTests(store);
    const blob = new Blob(["hello"], { type: "text/plain" });

    await persistAttachmentFromBlob({ id: "a", blob, mimeType: "text/plain", fileName: "a.txt" });
    await persistAttachmentFromDataUrl({ id: "b", dataUrl: "data:image/png;base64,AAAA" });
    const fromFile = await persistAttachmentFromFileUri({
      id: "c",
      uri: "file:///tmp/c.pdf",
      mimeType: "application/pdf",
      fileName: "c.pdf",
    });

    expect(store.savedSources).toEqual([
      { id: "a", mimeType: "text/plain", fileName: "a.txt", source: { kind: "blob", blob } },
      {
        id: "b",
        mimeType: undefined,
        fileName: undefined,
        source: { kind: "data_url", dataUrl: "data:image/png;base64,AAAA" },
      },
      {
        id: "c",
        mimeType: "application/pdf",
        fileName: "c.pdf",
        source: { kind: "file_uri", uri: "file:///tmp/c.pdf" },
      },
    ]);
    expect(fromFile).toMatchObject({ id: "c", mimeType: "application/pdf", fileName: "c.pdf" });
  });

  it("resolves and releases preview URLs through the store", async () => {
    const store = createRecordingStore();
    __setAttachmentStoreForTests(store);
    const attachment = createAttachment({ id: "att_preview" });

    const url = await resolveAttachmentPreviewUrl(attachment);
    await releaseAttachmentPreviewUrl({ attachment, url });

    expect(url).toBe("blob:att_preview");
    expect(store.releasedUrls).toEqual(["blob:att_preview"]);
  });

  it("treats releasing as a no-op for a store whose URLs need no cleanup", async () => {
    const { releasePreviewUrl: _unused, ...store } = createRecordingStore();
    __setAttachmentStoreForTests(store);

    await expect(
      releaseAttachmentPreviewUrl({ attachment: createAttachment(), url: "file:///tmp/a.png" }),
    ).resolves.toBeUndefined();
    expect(store.releasedUrls).toEqual([]);
  });

  it("deletes every attachment it can and only warns about the ones it cannot", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const failure = new Error("file is locked");
    const deleted: string[] = [];
    __setAttachmentStoreForTests({
      ...createRecordingStore(),
      async delete({ attachment }) {
        if (attachment.id === "locked") throw failure;
        deleted.push(attachment.id);
      },
    });

    await deleteAttachments([
      createAttachment({ id: "first" }),
      createAttachment({ id: "locked" }),
      createAttachment({ id: "last" }),
    ]);

    expect(deleted).toEqual(["first", "last"]);
    expect(warn).toHaveBeenCalledWith("[attachments] Failed to delete attachment", {
      id: "locked",
      error: failure,
    });
    warn.mockRestore();
  });

  it("does not touch the store when there is nothing to delete", async () => {
    const remove = vi.fn();
    __setAttachmentStoreForTests({ ...createRecordingStore(), delete: remove });

    await deleteAttachments(undefined);
    await deleteAttachments([]);

    expect(remove).not.toHaveBeenCalled();
  });

  it("holds a save that starts during garbage collection until collection ends, and keeps it", async () => {
    let finishCollection: () => void = () => undefined;
    let reportCollectionStarted: () => void = () => undefined;
    const collectionStarted = new Promise<void>((resolve) => {
      reportCollectionStarted = resolve;
    });
    const events: string[] = [];
    __setAttachmentStoreForTests({
      ...createRecordingStore(),
      async save(input) {
        events.push(`save:${input.id}`);
        return createAttachment({ id: input.id });
      },
      async garbageCollect({ referencedIds }) {
        events.push(`collect:${[...referencedIds].join(",")}`);
        reportCollectionStarted();
        await new Promise<void>((resolve) => {
          finishCollection = resolve;
        });
        events.push("collected");
      },
    });

    const collect = garbageCollectAttachments({ referencedIds: new Set(["kept"]) });
    await collectionStarted;
    const persist = persistAttachmentFromBytes({ id: "late", bytes: new Uint8Array([1]) });
    await Promise.resolve();
    expect(events).toEqual(["collect:kept"]);

    finishCollection();
    await Promise.all([collect, persist]);

    expect(events).toEqual(["collect:kept", "collected", "save:late"]);
  });
});
