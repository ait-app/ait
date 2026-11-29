/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AttachmentMetadata } from "@/attachments/types";
import { useAttachmentPreviewUrl } from "./use-attachment-preview-url";

const mocks = vi.hoisted(() => ({ resolve: vi.fn(), release: vi.fn() }));

vi.mock("@/attachments/service", () => ({
  resolveAttachmentPreviewUrl: mocks.resolve,
  releaseAttachmentPreviewUrl: mocks.release,
}));

function attachment(overrides: Partial<AttachmentMetadata> = {}): AttachmentMetadata {
  return {
    id: "att-1",
    mimeType: "image/png",
    storageType: "web-indexeddb",
    storageKey: "key-1",
    createdAt: 1,
    ...overrides,
  } as AttachmentMetadata;
}

function renderPreview(initial: AttachmentMetadata | null | undefined) {
  return renderHook(({ current }) => useAttachmentPreviewUrl(current), {
    initialProps: { current: initial },
  });
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

beforeEach(() => {
  mocks.resolve
    .mockReset()
    .mockImplementation(async (current: AttachmentMetadata) => `blob:${current.storageKey}`);
  mocks.release.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("useAttachmentPreviewUrl", () => {
  it("resolves the attachment's preview URL and releases it on unmount", async () => {
    const image = attachment();
    const { result, unmount } = renderPreview(image);
    expect(result.current).toBeNull();

    await flush();
    expect(result.current).toBe("blob:key-1");
    expect(mocks.resolve).toHaveBeenCalledWith(image);
    expect(mocks.release).not.toHaveBeenCalled();

    unmount();
    expect(mocks.release).toHaveBeenCalledWith({ attachment: image, url: "blob:key-1" });
  });

  it("keeps the URL across re-renders that describe the same stored file", async () => {
    const { result, rerender } = renderPreview(attachment());
    await flush();

    rerender({ current: attachment({ fileName: "renamed.png" } as Partial<AttachmentMetadata>) });
    await flush();

    expect(result.current).toBe("blob:key-1");
    expect(mocks.resolve).toHaveBeenCalledTimes(1);
    expect(mocks.release).not.toHaveBeenCalled();
  });

  it("switches to the next attachment's URL", async () => {
    const { result, rerender } = renderPreview(attachment());
    await flush();
    const second = attachment({ id: "att-2", storageKey: "key-2" });

    rerender({ current: second });
    await flush();

    expect(result.current).toBe("blob:key-2");
    expect(mocks.resolve).toHaveBeenLastCalledWith(second);
    expect(mocks.release).toHaveBeenCalledTimes(1);
    expect(mocks.release.mock.calls[0]?.[0].url).toBe("blob:key-1");
  });

  it("clears the URL when the attachment goes away", async () => {
    const { result, rerender } = renderPreview(attachment());
    await flush();

    rerender({ current: null });
    await flush();

    expect(result.current).toBeNull();
    expect(mocks.resolve).toHaveBeenCalledTimes(1);
  });

  it("resolves nothing without an attachment", async () => {
    const { result } = renderPreview(undefined);
    await flush();

    expect(result.current).toBeNull();
    expect(mocks.resolve).not.toHaveBeenCalled();
    expect(mocks.release).not.toHaveBeenCalled();
  });

  it("releases a URL that resolves after the component is gone instead of leaking it", async () => {
    let finish: (url: string) => void = () => undefined;
    mocks.resolve.mockReturnValue(
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
    );
    const image = attachment();
    const { result, unmount } = renderPreview(image);
    unmount();
    expect(mocks.release).not.toHaveBeenCalled();

    finish("blob:late");
    await flush();

    expect(mocks.release).toHaveBeenCalledWith({ attachment: image, url: "blob:late" });
    expect(result.current).toBeNull();
  });

  it("shows no preview and logs when the file cannot be resolved", async () => {
    const failure = new Error("blob is gone");
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.resolve.mockRejectedValue(failure);
    const { result } = renderPreview(attachment());

    await flush();

    expect(result.current).toBeNull();
    expect(logged).toHaveBeenCalledWith("[attachments] Failed to resolve preview URL", {
      attachmentId: "att-1",
      error: failure,
    });
    expect(mocks.release).not.toHaveBeenCalled();
  });
});
