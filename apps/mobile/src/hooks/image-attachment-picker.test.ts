import { describe, expect, it, vi } from "vitest";
import type { DesktopDialogBridge, DesktopDialogOpenOptions } from "@/desktop/host";
import { normalizePickedImageAssets, pickImagesWithDesktopDialog } from "./image-attachment-picker";

function fakeDialogReturning(selection: string | string[] | null): {
  dialog: DesktopDialogBridge;
  recordedOptions: DesktopDialogOpenOptions[];
} {
  const recordedOptions: DesktopDialogOpenOptions[] = [];
  return {
    dialog: {
      open: async (options?: DesktopDialogOpenOptions) => {
        if (options) {
          recordedOptions.push(options);
        }
        return selection;
      },
    },
    recordedOptions,
  };
}

describe("image-attachment-picker", () => {
  it("normalizes a picked File into a blob source", async () => {
    const file = new File(["hello"], "picked.png", { type: "image/png" });

    const result = await normalizePickedImageAssets([
      {
        uri: "blob:test",
        mimeType: "image/png",
        fileName: null,
        file,
      },
    ]);

    expect(result).toHaveLength(1);
    expect(result[0]?.source.kind).toBe("blob");
    expect(result[0]?.fileName).toBe("picked.png");
    expect(result[0]?.mimeType).toBe("image/png");
  });

  it("derives the type of a type-less picked File from its name", async () => {
    const file = new File(["image"], "picked.png");

    const result = await normalizePickedImageAssets([
      {
        uri: "blob:test",
        mimeType: null,
        fileName: null,
        file,
      },
    ]);

    expect(result).toEqual([
      {
        source: { kind: "blob", blob: file },
        mimeType: "image/png",
        fileName: "picked.png",
      },
    ]);
  });

  it("keeps filesystem picker results as file uris", async () => {
    const result = await normalizePickedImageAssets([
      {
        uri: "file:///tmp/picked.png",
        mimeType: "image/png",
        fileName: "picked.png",
      },
    ]);

    expect(result).toEqual([
      {
        source: { kind: "file_uri", uri: "file:///tmp/picked.png" },
        mimeType: "image/png",
        fileName: "picked.png",
      },
    ]);
  });

  it("converts data urls into blob sources when no file path exists", async () => {
    const result = await normalizePickedImageAssets([
      {
        uri: "data:image/png;base64,AAEC",
        mimeType: "image/png",
        fileName: "inline.png",
      },
    ]);

    expect(result).toHaveLength(1);
    expect(result[0]?.source.kind).toBe("blob");
    expect(result[0]?.fileName).toBe("inline.png");
    expect(result[0]?.mimeType).toBe("image/png");
  });

  it("uses the desktop dialog api when available", async () => {
    const { dialog, recordedOptions } = fakeDialogReturning(["/tmp/one.png", "/tmp/two.jpg"]);

    const result = await pickImagesWithDesktopDialog(dialog);

    expect(recordedOptions).toHaveLength(1);
    expect(recordedOptions[0]).toMatchObject({
      multiple: true,
      directory: false,
      title: "Attach images",
    });
    expect(result).toEqual([
      {
        source: { kind: "file_uri", uri: "/tmp/one.png" },
        mimeType: "image/png",
        fileName: "one.png",
      },
      {
        source: { kind: "file_uri", uri: "/tmp/two.jpg" },
        mimeType: "image/jpeg",
        fileName: "two.jpg",
      },
    ]);
  });

  it("throws when desktop dialog API is not available", async () => {
    await expect(pickImagesWithDesktopDialog(null)).rejects.toThrow(
      "Desktop dialog API is not available.",
    );
    await expect(pickImagesWithDesktopDialog({})).rejects.toThrow(
      "Desktop dialog API is not available.",
    );
  });
});

describe("image-attachment-picker failures", () => {
  it("fails when a picked URI cannot be read", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 404 }));
    try {
      await expect(
        normalizePickedImageAssets([
          { uri: "https://example.test/missing.png", mimeType: "image/png" },
        ]),
      ).rejects.toThrow("Failed to read picked image from 'https://example.test/missing.png'.");
    } finally {
      fetchMock.mockRestore();
    }
  });

  it("rejects a picked file whose type is not a raster image", async () => {
    await expect(
      normalizePickedImageAssets([{ uri: "file:///tmp/notes.txt", fileName: "notes.txt" }]),
    ).rejects.toThrow("Unsupported image type for 'notes.txt'.");
  });

  it("returns nothing when the desktop dialog is cancelled", async () => {
    const { dialog } = fakeDialogReturning(null);
    await expect(pickImagesWithDesktopDialog(dialog)).resolves.toEqual([]);
  });

  it("accepts a single desktop selection", async () => {
    const { dialog } = fakeDialogReturning("/tmp/photo.jpg");
    await expect(pickImagesWithDesktopDialog(dialog)).resolves.toEqual([
      {
        source: { kind: "file_uri", uri: "/tmp/photo.jpg" },
        mimeType: "image/jpeg",
        fileName: "photo.jpg",
      },
    ]);
  });

  it("rejects a desktop selection that is not an image", async () => {
    const { dialog } = fakeDialogReturning(["/tmp/archive.zip"]);
    await expect(pickImagesWithDesktopDialog(dialog)).rejects.toThrow(
      "Unsupported image type for '/tmp/archive.zip'.",
    );
  });
});
