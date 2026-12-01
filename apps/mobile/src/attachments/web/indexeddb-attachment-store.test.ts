import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AttachmentMetadata } from "@/attachments/types";
import { createIndexedDbAttachmentStore } from "./indexeddb-attachment-store";

type Listener = () => void;

class FakeRequest {
  result!: unknown;
  error: Error | null = null;
  private listeners = new Map<string, Listener[]>();

  addEventListener(event: string, listener: Listener): void {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
  }

  emit(event: string): void {
    for (const listener of this.listeners.get(event) ?? []) {
      listener();
    }
  }
}

class FakeObjectStore {
  constructor(private readonly onPut: (record: unknown) => void) {}

  put(record: unknown): FakeRequest {
    this.onPut(record);
    const request = new FakeRequest();
    queueMicrotask(() => request.emit("success"));
    return request;
  }
}

class FakeTransaction {
  error: Error | null = null;

  constructor(private readonly store: FakeObjectStore) {}

  objectStore(): FakeObjectStore {
    return this.store;
  }

  addEventListener(): void {}
}

class FakeDatabase {
  readonly objectStoreNames = {
    contains: () => true,
  };

  constructor(private readonly store: FakeObjectStore) {}

  createObjectStore(): void {}

  transaction(): FakeTransaction {
    return new FakeTransaction(this.store);
  }

  close(): void {}
}

describe("indexeddb attachment store", () => {
  let storedRecord: unknown;

  beforeEach(() => {
    storedRecord = null;
    Object.defineProperty(globalThis, "indexedDB", {
      configurable: true,
      value: {
        open: () => {
          const store = new FakeObjectStore((record) => {
            storedRecord = record;
          });
          const request = new FakeRequest();
          request.result = new FakeDatabase(store);
          queueMicrotask(() => request.emit("success"));
          return request;
        },
      } as unknown as IDBFactory,
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(globalThis, "indexedDB");
  });

  it("stores raw byte sources as a Blob", async () => {
    const store = createIndexedDbAttachmentStore();
    const bytes = new Uint8Array([0, 1, 2, 3]);

    const attachment = await store.save({
      id: "att_bytes",
      mimeType: "image/png",
      fileName: "image.png",
      source: { kind: "bytes", bytes },
    });

    expect(storedRecord).toEqual({
      id: "att_bytes",
      blob: new Blob([bytes], { type: "image/png" }),
      createdAt: expect.any(Number),
      fileName: "image.png",
    });
    expect(attachment).toMatchObject({
      id: "att_bytes",
      mimeType: "image/png",
      storageType: "web-indexeddb",
      storageKey: "att_bytes",
      fileName: "image.png",
      byteSize: 4,
    });
  });

  describe("against a real IndexedDB", () => {
    beforeEach(() => {
      Object.defineProperty(globalThis, "indexedDB", {
        configurable: true,
        value: new IDBFactory(),
      });
      // Node has no FileReader; encode the way the browser's data URL reader does.
      vi.stubGlobal(
        "FileReader",
        class {
          result: string | null = null;
          private readonly listeners = new Map<string, () => void>();
          addEventListener(event: string, listener: () => void) {
            this.listeners.set(event, listener);
          }
          readAsDataURL(blob: Blob) {
            void blob.arrayBuffer().then((buffer) => {
              this.result = `data:${blob.type};base64,${Buffer.from(buffer).toString("base64")}`;
              this.listeners.get("load")?.();
            });
          }
        },
      );
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    async function saveText(id: string, text: string, mimeType = "text/plain") {
      return await createIndexedDbAttachmentStore().save({
        id,
        mimeType,
        source: { kind: "blob", blob: new Blob([text], { type: "application/octet-stream" }) },
      });
    }

    it("round-trips saved bytes as base64 and a preview URL", async () => {
      const store = createIndexedDbAttachmentStore();
      const attachment = await saveText("att_text", "hello");

      expect(attachment).toMatchObject({ mimeType: "text/plain", byteSize: 5, fileName: null });
      await expect(store.encodeBase64({ attachment })).resolves.toBe(
        Buffer.from("hello").toString("base64"),
      );

      const url = await store.resolvePreviewUrl({ attachment });
      expect(url).toMatch(/^blob:/);
      await store.releasePreviewUrl?.({ attachment, url });
    });

    it("keeps a blob whose type already matches and defaults a missing MIME type", async () => {
      const store = createIndexedDbAttachmentStore();
      const blob = new Blob(["png"], { type: "image/png" });

      const typed = await store.save({ id: "typed", source: { kind: "blob", blob } });
      const untyped = await store.save({
        id: "untyped",
        source: { kind: "bytes", bytes: new Uint8Array([1]) },
      });

      expect(typed.mimeType).toBe("image/png");
      expect(untyped.mimeType).toBe("image/jpeg");
      expect(untyped.id).toBe("untyped");
    });

    it("saves data URL and URI sources with their declared or fetched type", async () => {
      const store = createIndexedDbAttachmentStore();
      const dataUrl = `data:image/gif;base64,${Buffer.from("gif").toString("base64")}`;

      const fromDataUrl = await store.save({ source: { kind: "data_url", dataUrl } });
      const overridden = await store.save({
        mimeType: "image/webp",
        source: { kind: "data_url", dataUrl },
      });
      const fromUri = await store.save({ source: { kind: "file_uri", uri: dataUrl } });
      const fromUriOverride = await store.save({
        mimeType: "image/avif",
        source: { kind: "file_uri", uri: dataUrl },
      });

      expect(fromDataUrl).toMatchObject({ mimeType: "image/gif", byteSize: 3 });
      expect(fromDataUrl.id).toMatch(/\S/);
      expect(overridden.mimeType).toBe("image/webp");
      expect(fromUri.mimeType).toBe("image/gif");
      expect(fromUriOverride.mimeType).toBe("image/avif");
      await expect(store.encodeBase64({ attachment: fromUri })).resolves.toBe(
        Buffer.from("gif").toString("base64"),
      );
    });

    it("deletes an attachment so it can no longer be read", async () => {
      const store = createIndexedDbAttachmentStore();
      const attachment = await saveText("att_gone", "bye");

      await store.delete({ attachment });

      await expect(store.encodeBase64({ attachment })).rejects.toThrow(
        "Attachment att_gone was not found in IndexedDB.",
      );
      await expect(store.resolvePreviewUrl({ attachment })).rejects.toThrow("was not found");
    });

    it("garbage collects only attachments that are no longer referenced", async () => {
      const store = createIndexedDbAttachmentStore();
      const kept = await saveText("kept", "a");
      const dropped = await saveText("dropped", "b");

      await store.garbageCollect({ referencedIds: new Set(["kept"]) });

      await expect(store.encodeBase64({ attachment: kept })).resolves.toBe(
        Buffer.from("a").toString("base64"),
      );
      await expect(store.encodeBase64({ attachment: dropped })).rejects.toThrow("was not found");
      await store.garbageCollect({ referencedIds: new Set() });
      await expect(store.encodeBase64({ attachment: kept })).rejects.toThrow("was not found");
    });
  });

  it("fails when IndexedDB is missing or cannot be opened", async () => {
    const store = createIndexedDbAttachmentStore();
    const attachment = { storageKey: "missing" } as AttachmentMetadata;
    Reflect.deleteProperty(globalThis, "indexedDB");

    await expect(store.encodeBase64({ attachment })).rejects.toThrow(
      "IndexedDB is unavailable in this runtime.",
    );

    Object.defineProperty(globalThis, "indexedDB", {
      configurable: true,
      value: {
        open: () => {
          const request = new FakeRequest();
          queueMicrotask(() => request.emit("error"));
          return request;
        },
      } as unknown as IDBFactory,
    });
    await expect(store.delete({ attachment })).rejects.toThrow(
      "Failed to open attachment IndexedDB.",
    );
  });
});
