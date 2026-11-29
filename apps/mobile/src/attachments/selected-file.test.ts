import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readDesktopFileBytes } from "./selected-file";

const mocks = vi.hoisted(() => ({ copyFile: vi.fn(), readBase64: vi.fn() }));

vi.mock("@/desktop/attachments/desktop-file-commands", () => ({
  copyDesktopAttachmentFile: mocks.copyFile,
}));
vi.mock("@/desktop/attachments/desktop-preview-url", () => ({
  readDesktopFileBase64: mocks.readBase64,
}));

beforeEach(() => {
  mocks.copyFile.mockReset().mockResolvedValue({ path: "/managed/attachments/copy.pdf" });
  mocks.readBase64.mockReset().mockResolvedValue(btoa("\u0000PDFÿ"));
  vi.spyOn(crypto, "randomUUID").mockReturnValue("11111111-2222-4333-8444-555555555555");
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("readDesktopFileBytes", () => {
  it("copies the picked file into managed storage and reads the copy's bytes", async () => {
    const bytes = await readDesktopFileBytes("/Users/me/Documents/Report.PDF");

    expect(mocks.copyFile).toHaveBeenCalledWith({
      attachmentId: "11111111-2222-4333-8444-555555555555",
      sourcePath: "/Users/me/Documents/Report.PDF",
      extension: ".pdf",
    });
    // The managed copy is what gets read, never the user's original path.
    expect(mocks.readBase64).toHaveBeenCalledWith("/managed/attachments/copy.pdf");
    expect(Array.from(bytes)).toEqual([0, 80, 68, 70, 255]);
  });

  it("copies a file without an extension as extensionless", async () => {
    mocks.readBase64.mockResolvedValue("");

    const bytes = await readDesktopFileBytes("/Users/me/Makefile");

    expect(mocks.copyFile.mock.calls[0]?.[0].extension).toBeNull();
    expect(bytes).toEqual(new Uint8Array(0));
  });

  it("does not read anything when the copy fails", async () => {
    mocks.copyFile.mockRejectedValue(new Error("permission denied"));

    await expect(readDesktopFileBytes("/root/secret.txt")).rejects.toThrow("permission denied");
    expect(mocks.readBase64).not.toHaveBeenCalled();
  });
});
