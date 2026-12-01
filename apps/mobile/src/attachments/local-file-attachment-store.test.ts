import { describe, expect, it, vi } from "vitest";
import { createLocalFileAttachmentStore } from "./local-file-attachment-store";
import { createTestAttachmentFileSystem } from "./test-attachment-file-system";

function createStore() {
  const fileSystem = createTestAttachmentFileSystem();
  const store = createLocalFileAttachmentStore({
    storageType: "native-file",
    baseDirectoryName: "preview-assets",
    fileSystem,
    resolvePreviewUrl: async (attachment) => `file://${attachment.storageKey}`,
  });
  return { fileSystem, store };
}

describe("local file attachment store", () => {
  it.each([
    "data:image/png;base64,AAECAwQF+/8=",
    "data:image/png;charset=utf-8;base64,AAEC\nAwQF+/8=",
  ])("preserves binary image bytes from %s", async (dataUrl) => {
    const { fileSystem, store } = createStore();
    const attachment = await store.save({
      id: "clipboard",
      fileName: "clipboard.png",
      source: { kind: "data_url", dataUrl },
    });

    expect(attachment).toMatchObject({
      mimeType: "image/png",
      fileName: "clipboard.png",
      byteSize: 8,
      storageType: "native-file",
      storageKey: "/cache/preview-assets/clipboard.png",
    });
    expect(fileSystem.files.get("file:///cache/preview-assets/clipboard.png")).toEqual(
      new Uint8Array([0, 1, 2, 3, 4, 5, 251, 255]),
    );
    await expect(store.encodeBase64({ attachment })).resolves.toBe("AAECAwQF+/8=");
    await expect(store.resolvePreviewUrl({ attachment })).resolves.toBe(
      "file:///cache/preview-assets/clipboard.png",
    );
  });

  it.each([
    "not-a-data-url",
    "data:image/png,hello",
    "data:image/png;base64,",
    "data:image/png;base64,%%%%",
    "data:image/png;base64,A",
  ])("rejects malformed image data without writing a file: %s", async (dataUrl) => {
    const { fileSystem, store } = createStore();
    await expect(store.save({ source: { kind: "data_url", dataUrl } })).rejects.toThrow();
    expect(fileSystem.files.size).toBe(0);
  });

  it("copies file URI images without altering the source", async () => {
    const { fileSystem, store } = createStore();
    const bytes = new Uint8Array([0, 1, 254, 255]);
    fileSystem.setFile("file:///keyboard/image.png", bytes);
    const attachment = await store.save({
      id: "keyboard",
      mimeType: "image/png",
      source: { kind: "file_uri", uri: "file:///keyboard/image.png" },
    });

    expect(fileSystem.files.get("file:///cache/preview-assets/keyboard.png")).toEqual(bytes);
    expect(fileSystem.files.get("file:///keyboard/image.png")).toEqual(bytes);
    expect(attachment.byteSize).toBe(bytes.length);
  });

  it("writes raw byte sources directly to the managed file path", async () => {
    const { fileSystem, store } = createStore();

    const attachment = await store.save({
      id: "preview_8_test",
      mimeType: "image/png",
      fileName: "result.png",
      source: { kind: "bytes", bytes: new Uint8Array([0, 1, 2, 3]) },
    });

    expect(attachment).toMatchObject({
      id: "preview_8_test",
      mimeType: "image/png",
      storageType: "native-file",
      storageKey: "/cache/preview-assets/preview_8_test.png",
      fileName: "result.png",
      byteSize: 4,
    });
    expect(fileSystem.files.get("file:///cache/preview-assets/preview_8_test.png")).toEqual(
      new Uint8Array([0, 1, 2, 3]),
    );
    expect(fileSystem.directories.has("file:///cache/preview-assets")).toBe(true);
  });

  it("writes blob sources with the blob type and reuses an existing directory", async () => {
    const { fileSystem, store } = createStore();
    fileSystem.setDirectory("file:///cache/preview-assets/");

    const attachment = await store.save({
      id: "dropped",
      source: { kind: "blob", blob: new Blob([new Uint8Array([9, 8])], { type: "image/webp" }) },
    });

    expect(attachment).toMatchObject({ mimeType: "image/webp", byteSize: 2 });
    expect(fileSystem.files.get("file:///cache/preview-assets/dropped.webp")).toEqual(
      new Uint8Array([9, 8]),
    );
  });

  it("names unknown image types with a generic extension", async () => {
    const { fileSystem, store } = createStore();
    await store.save({
      id: "raw",
      mimeType: "application/x-raw",
      source: { kind: "bytes", bytes: new Uint8Array([1]) },
    });
    expect(fileSystem.files.has("file:///cache/preview-assets/raw.img")).toBe(true);
  });

  it("does not copy a file that already lives at the managed path", async () => {
    const { fileSystem, store } = createStore();
    const bytes = new Uint8Array([7]);
    fileSystem.setFile("file:///cache/preview-assets/same.png", bytes);

    const attachment = await store.save({
      id: "same",
      mimeType: "image/png",
      source: { kind: "file_uri", uri: "/cache/preview-assets/same.png" },
    });

    expect(attachment.byteSize).toBe(1);
    expect([...fileSystem.files.keys()]).toEqual(["file:///cache/preview-assets/same.png"]);
  });

  it("deletes an attachment and garbage collects unreferenced files", async () => {
    const { fileSystem, store } = createStore();
    const save = (id: string) =>
      store.save({
        id,
        mimeType: "image/png",
        source: { kind: "bytes", bytes: new Uint8Array([1]) },
      });
    const deleted = await save("deleted");
    await save("kept");
    await save("orphan");
    fileSystem.setFile("file:///cache/preview-assets/.hidden", new Uint8Array([1]));

    await store.delete({ attachment: deleted });
    await store.delete({ attachment: deleted });
    await store.garbageCollect({ referencedIds: new Set(["kept"]) });

    expect([...fileSystem.files.keys()].sort()).toEqual([
      "file:///cache/preview-assets/.hidden",
      "file:///cache/preview-assets/kept.png",
    ]);
  });

  it("forwards preview release only when the platform provides it", async () => {
    const fileSystem = createTestAttachmentFileSystem();
    const releasePreviewUrl = vi.fn(async () => {});
    const store = createLocalFileAttachmentStore({
      storageType: "desktop-file",
      baseDirectoryName: "desktop",
      fileSystem,
      resolvePreviewUrl: async () => "preview",
      releasePreviewUrl,
    });
    const attachment = await store.save({
      id: "a",
      mimeType: "image/png",
      source: { kind: "bytes", bytes: new Uint8Array([1]) },
    });

    await store.releasePreviewUrl?.({ attachment, url: "preview" });

    expect(releasePreviewUrl).toHaveBeenCalledWith({ attachment, url: "preview" });
    expect(createStore().store.releasePreviewUrl).toBeUndefined();
  });

  it("refuses to save without a cache directory and skips garbage collection", async () => {
    const fileSystem = createTestAttachmentFileSystem({ cacheDirectory: null });
    const store = createLocalFileAttachmentStore({
      storageType: "native-file",
      baseDirectoryName: "preview-assets",
      fileSystem,
      resolvePreviewUrl: async () => "",
    });

    await expect(
      store.save({ source: { kind: "bytes", bytes: new Uint8Array([1]) } }),
    ).rejects.toThrow("Attachment file-system cacheDirectory is unavailable.");
    await store.garbageCollect({ referencedIds: new Set() });
    expect(fileSystem.directories.size).toBe(0);
  });
});

describe("test attachment file system", () => {
  it("reports missing files the way the device file system does", async () => {
    const fileSystem = createTestAttachmentFileSystem();

    await expect(fileSystem.copy({ from: "file:///a", to: "file:///b" })).rejects.toThrow(
      "copy: source does not exist: file:///a",
    );
    await expect(fileSystem.readAsBase64("file:///a")).rejects.toThrow(
      "readAsBase64: file does not exist: file:///a",
    );
    await expect(fileSystem.delete("file:///a", { idempotent: false })).rejects.toThrow(
      "delete: file does not exist: file:///a",
    );
    await expect(fileSystem.getInfo("file:///a")).resolves.toEqual({ exists: false });
  });

  it("lists only the direct entries of a directory", async () => {
    const fileSystem = createTestAttachmentFileSystem();
    fileSystem.setFile("file:///dir/a.png", new Uint8Array([1]));
    fileSystem.setFile("file:///other/b.png", new Uint8Array([1]));
    await fileSystem.makeDirectory("file:///dir/", { intermediates: true });

    await expect(fileSystem.listDirectory("file:///dir")).resolves.toEqual(["a.png"]);
    await expect(fileSystem.listDirectory("file:///dir/")).resolves.toEqual(["a.png"]);
    await expect(fileSystem.getInfo("file:///dir/")).resolves.toEqual({
      exists: true,
      isDirectory: true,
      size: null,
    });
  });
});
