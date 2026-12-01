import { beforeEach, describe, expect, it, vi } from "vitest";
import { createExpoAttachmentFileSystem } from "./attachment-file-system";

const expo = vi.hoisted(() => ({
  written: new Map<string, Uint8Array>(),
  getInfoAsync: vi.fn(),
  makeDirectoryAsync: vi.fn(async () => {}),
  copyAsync: vi.fn(async () => {}),
  readAsStringAsync: vi.fn(async () => "AQI="),
  deleteAsync: vi.fn(async () => {}),
  readDirectoryAsync: vi.fn(async () => ["a.png"]),
}));

vi.mock("expo-file-system", () => ({
  File: class {
    constructor(private readonly uri: string) {}
    write(bytes: Uint8Array) {
      expo.written.set(this.uri, bytes);
    }
  },
}));
vi.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  EncodingType: { Base64: "base64" },
  getInfoAsync: expo.getInfoAsync,
  makeDirectoryAsync: expo.makeDirectoryAsync,
  copyAsync: expo.copyAsync,
  readAsStringAsync: expo.readAsStringAsync,
  deleteAsync: expo.deleteAsync,
  readDirectoryAsync: expo.readDirectoryAsync,
}));

beforeEach(() => {
  vi.clearAllMocks();
  expo.written.clear();
});

describe("expo attachment file system", () => {
  it("describes missing files, directories, and files with and without a size", async () => {
    const fileSystem = createExpoAttachmentFileSystem();
    expo.getInfoAsync
      .mockResolvedValueOnce({ exists: false })
      .mockResolvedValueOnce({ exists: true, isDirectory: true })
      .mockResolvedValueOnce({ exists: true, isDirectory: false, size: 12 });

    await expect(fileSystem.getInfo("file:///missing")).resolves.toEqual({ exists: false });
    await expect(fileSystem.getInfo("file:///dir")).resolves.toEqual({
      exists: true,
      isDirectory: true,
      size: null,
    });
    await expect(fileSystem.getInfo("file:///file")).resolves.toEqual({
      exists: true,
      isDirectory: false,
      size: 12,
    });
    expect(fileSystem.cacheDirectory).toBe("file:///cache/");
  });

  it("delegates file operations to Expo", async () => {
    const fileSystem = createExpoAttachmentFileSystem();
    const bytes = new Uint8Array([1, 2]);

    await fileSystem.makeDirectory("file:///cache/a/", { intermediates: true });
    await fileSystem.writeBytes("file:///cache/a/x.png", bytes);
    await fileSystem.copy({ from: "file:///src.png", to: "file:///cache/a/y.png" });
    await expect(fileSystem.readAsBase64("file:///cache/a/x.png")).resolves.toBe("AQI=");
    await fileSystem.delete("file:///cache/a/x.png", { idempotent: true });
    await expect(fileSystem.listDirectory("file:///cache/a/")).resolves.toEqual(["a.png"]);

    expect(expo.makeDirectoryAsync).toHaveBeenCalledWith("file:///cache/a/", {
      intermediates: true,
    });
    expect(expo.written.get("file:///cache/a/x.png")).toBe(bytes);
    expect(expo.copyAsync).toHaveBeenCalledWith({
      from: "file:///src.png",
      to: "file:///cache/a/y.png",
    });
    expect(expo.readAsStringAsync).toHaveBeenCalledWith("file:///cache/a/x.png", {
      encoding: "base64",
    });
    expect(expo.deleteAsync).toHaveBeenCalledWith("file:///cache/a/x.png", { idempotent: true });
  });
});
