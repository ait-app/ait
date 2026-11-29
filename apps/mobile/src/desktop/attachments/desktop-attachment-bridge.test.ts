import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AttachmentMetadata } from "@/attachments/types";
import { createDesktopAttachmentBridge } from "./desktop-attachment-bridge";

type Invocation = [command: string, args: Record<string, unknown> | undefined];

const IMAGE: AttachmentMetadata = {
  id: "att-1",
  mimeType: "image/png",
  storageType: "desktop-file",
  storageKey: "file:///Users/dev/attachments/att-1.png",
  createdAt: 1,
};

let invocations: Invocation[];
let results: Record<string, unknown>;

beforeEach(() => {
  invocations = [];
  results = {};
  vi.stubGlobal("window", {
    paseoDesktop: {
      invoke: async (command: string, args?: Record<string, unknown>) => {
        invocations.push([command, args]);
        return results[command];
      },
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("desktop attachment bridge", () => {
  it("writes, copies, deletes and garbage-collects attachment files through IPC", async () => {
    const bridge = createDesktopAttachmentBridge();
    const bytes = new Uint8Array([1, 2, 3]);
    results.write_attachment_base64 = { path: "/store/a.png", byteSize: 3 };
    results.write_attachment_bytes = { path: "/store/b.bin", byteSize: 3 };
    results.copy_attachment_file = { path: "/store/c.txt", byteSize: 9 };
    results.delete_attachment_file = true;
    results.garbage_collect_attachment_files = 2;

    await expect(
      bridge.writeBase64({ attachmentId: "a", base64: "AQID", extension: "png" }),
    ).resolves.toEqual({ path: "/store/a.png", byteSize: 3 });
    await expect(bridge.writeBytes({ attachmentId: "b", bytes })).resolves.toEqual({
      path: "/store/b.bin",
      byteSize: 3,
    });
    await expect(
      bridge.copyFile({ attachmentId: "c", sourcePath: "/tmp/notes.txt", extension: undefined }),
    ).resolves.toEqual({ path: "/store/c.txt", byteSize: 9 });
    await expect(bridge.deleteFile({ path: "/store/a.png" })).resolves.toBe(true);
    const referencedIds = Object.freeze(["a", "b"]);
    await expect(bridge.garbageCollect({ referencedIds })).resolves.toBe(2);

    expect(invocations).toEqual([
      ["write_attachment_base64", { attachmentId: "a", base64: "AQID", extension: "png" }],
      ["write_attachment_bytes", { attachmentId: "b", bytes, extension: null }],
      [
        "copy_attachment_file",
        { attachmentId: "c", sourcePath: "/tmp/notes.txt", extension: null },
      ],
      ["delete_attachment_file", { path: "/store/a.png" }],
      ["garbage_collect_attachment_files", { referencedIds: ["a", "b"] }],
    ]);
    expect(invocations[4]?.[1]?.referencedIds).not.toBe(referencedIds);
  });

  it("reads file contents by filesystem path even when given a file URI", async () => {
    results.read_file_base64 = "aGVsbG8=";

    await expect(
      createDesktopAttachmentBridge().readFileBase64("file:///Users/dev/a%20b.txt"),
    ).resolves.toBe("aGVsbG8=");

    expect(invocations).toEqual([["read_file_base64", { path: "/Users/dev/a b.txt" }]]);
  });

  it("previews an attachment through an object URL and revokes it on release", async () => {
    results.read_file_base64 = "AQID";
    const blobs: Blob[] = [];
    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      blobs.push(blob as Blob);
      return "blob:preview-1";
    });
    const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const bridge = createDesktopAttachmentBridge();

    const url = await bridge.resolvePreviewUrl(IMAGE);

    expect(url).toBe("blob:preview-1");
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(blobs[0]?.type).toBe("image/png");
    expect(new Uint8Array(await blobs[0]!.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect(invocations).toEqual([
      ["read_file_base64", { path: "/Users/dev/attachments/att-1.png" }],
    ]);

    await bridge.releasePreviewUrl({ url: "blob:someone-elses" });
    expect(revokeObjectURL).not.toHaveBeenCalled();
    await bridge.releasePreviewUrl({ url });
    await bridge.releasePreviewUrl({ url });
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:preview-1");
  });

  it("falls back to a data URL where object URLs are unavailable", async () => {
    results.read_file_base64 = "AQID";
    vi.stubGlobal("URL", undefined);
    const bridge = createDesktopAttachmentBridge();

    const url = await bridge.resolvePreviewUrl(IMAGE);
    await bridge.releasePreviewUrl({ url });

    expect(url).toBe("data:image/png;base64,AQID");
  });
});
