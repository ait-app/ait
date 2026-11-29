import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  normalizePickedImageAssets,
  pickImagesWithDesktopDialog,
} from "./image-attachment-picker.native";

const manipulator = vi.hoisted(() => ({
  manipulate: vi.fn(),
  render: vi.fn(),
  save: vi.fn(),
  releaseImage: vi.fn(),
  releaseContext: vi.fn(),
}));

vi.mock("expo-image-manipulator", () => ({
  SaveFormat: { PNG: "png", JPEG: "jpeg" },
  ImageManipulator: {
    manipulate: (uri: string) => {
      manipulator.manipulate(uri);
      return { renderAsync: manipulator.render, release: manipulator.releaseContext };
    },
  },
}));

beforeEach(() => {
  for (const mock of Object.values(manipulator)) mock.mockReset();
  manipulator.render.mockResolvedValue({
    saveAsync: manipulator.save,
    release: manipulator.releaseImage,
  });
  manipulator.save.mockResolvedValue({ uri: "file:///cache/converted.png" });
});

describe("native image attachment picker", () => {
  it("passes JPEG and PNG picks through untouched", async () => {
    await expect(
      normalizePickedImageAssets([
        { uri: "file:///photos/a.jpg", mimeType: "image/jpeg", fileName: "a.jpg" },
      ]),
    ).resolves.toEqual([
      {
        source: { kind: "file_uri", uri: "file:///photos/a.jpg" },
        mimeType: "image/jpeg",
        fileName: "a.jpg",
      },
    ]);
    expect(manipulator.manipulate).not.toHaveBeenCalled();
  });

  it("re-encodes any other format as PNG and frees the native image", async () => {
    await expect(
      normalizePickedImageAssets([
        { uri: "file:///photos/live.heic", mimeType: "image/heic", fileName: "live.heic" },
      ]),
    ).resolves.toEqual([
      {
        source: { kind: "file_uri", uri: "file:///cache/converted.png" },
        mimeType: "image/png",
        fileName: "live.png",
      },
    ]);
    expect(manipulator.manipulate).toHaveBeenCalledExactlyOnceWith("file:///photos/live.heic");
    expect(manipulator.save).toHaveBeenCalledExactlyOnceWith({ format: "png" });
    expect(manipulator.releaseImage).toHaveBeenCalledOnce();
    expect(manipulator.releaseContext).toHaveBeenCalledOnce();
  });

  it("frees the native context when the image cannot be decoded", async () => {
    manipulator.render.mockRejectedValue(new Error("unsupported image"));

    await expect(
      normalizePickedImageAssets([{ uri: "file:///photos/broken.heic", mimeType: "image/heic" }]),
    ).rejects.toThrow("unsupported image");

    expect(manipulator.releaseImage).not.toHaveBeenCalled();
    expect(manipulator.releaseContext).toHaveBeenCalledOnce();
  });

  it("frees the rendered image when saving fails", async () => {
    manipulator.save.mockRejectedValue(new Error("disk full"));

    await expect(
      normalizePickedImageAssets([{ uri: "file:///photos/live.heic", mimeType: "image/heic" }]),
    ).rejects.toThrow("disk full");

    expect(manipulator.releaseImage).toHaveBeenCalledOnce();
    expect(manipulator.releaseContext).toHaveBeenCalledOnce();
  });

  it("has no desktop dialog", async () => {
    await expect(pickImagesWithDesktopDialog()).rejects.toThrow(
      "Desktop dialog API is not available on native.",
    );
  });
});
