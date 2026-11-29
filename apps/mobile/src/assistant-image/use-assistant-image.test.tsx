/**
 * @vitest-environment jsdom
 */
import type { DaemonClient, FileReadResult } from "@ait/client/internal/daemon-client";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ImageLoadEvent } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AttachmentMetadata } from "@/attachments/types";
import {
  clearAssistantImageMetadataCache,
  getAssistantImageMetadata,
} from "./assistant-image-metadata";
import { useAssistantImage, type AssistantImageResult } from "./use-assistant-image";

const service = vi.hoisted(() => ({
  persistAttachmentFromBytes: vi.fn(),
  persistAttachmentFromDataUrl: vi.fn(),
  resolveAttachmentPreviewUrl: vi.fn(),
  releaseAttachmentPreviewUrl: vi.fn(),
}));

vi.mock("@/attachments/service", () => service);
vi.mock("react-i18next", () => {
  // react-i18next hands out a stable `t`; the hook memoizes its acquisition on it.
  const translation = { t: (key: string) => key };
  return { useTranslation: () => translation };
});

const UNAVAILABLE = "message.attachments.imageUnavailable";
const PREVIEW_UNAVAILABLE = "message.attachments.imagePreviewUnavailable";
const PREVIEW_LOAD_FAILED = "message.attachments.imagePreviewLoadFailed";

// The hook keeps module-level caches keyed by source, so every test uses its own.
let nextSourceId = 0;
function uniqueName(): string {
  nextSourceId += 1;
  return `image-${nextSourceId}`;
}

function attachment(id: string): AttachmentMetadata {
  return {
    id,
    mimeType: "image/png",
    storageType: "web-indexeddb",
    storageKey: `key-${id}`,
    createdAt: 1,
  };
}

function imageFile(path: string): FileReadResult {
  return {
    kind: "image",
    path,
    mime: "image/png",
    size: 3,
    modifiedAt: "2026-01-01T00:00:00.000Z",
    bytes: new Uint8Array([1, 2, 3]),
  };
}

function clientReading(readFile: (cwd: string, path: string) => Promise<FileReadResult>) {
  return { readFile: vi.fn(readFile) } as unknown as DaemonClient & {
    readFile: ReturnType<typeof vi.fn>;
  };
}

function loadEvent(nativeEvent: object): ImageLoadEvent {
  return { nativeEvent } as unknown as ImageLoadEvent;
}

function bindingOf(result: AssistantImageResult) {
  if (result.status === "failed" || !result.binding) {
    throw new Error(`Expected a render binding, got ${JSON.stringify(result)}`);
  }
  return result.binding;
}

beforeEach(() => {
  service.persistAttachmentFromBytes.mockImplementation(async (input: { id: string }) =>
    attachment(input.id),
  );
  service.persistAttachmentFromDataUrl.mockImplementation(async (input: { id: string }) =>
    attachment(input.id),
  );
  service.resolveAttachmentPreviewUrl.mockImplementation(
    async (input: AttachmentMetadata) => `blob:preview/${input.id}`,
  );
  service.releaseAttachmentPreviewUrl.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  clearAssistantImageMetadataCache();
});

describe("useAssistantImage with a directly loadable source", () => {
  it("binds the URL while loading and reports the measured aspect ratio once it loads", () => {
    const source = `https://example.test/${uniqueName()}.png`;
    const { result } = renderHook(() => useAssistantImage({ source, occurrenceKey: "agent:item" }));

    expect(result.current).toMatchObject({ status: "loading", aspectRatio: null });
    expect(bindingOf(result.current).uri).toBe(source);

    act(() => bindingOf(result.current).onLoad(loadEvent({ source: { width: 400, height: 200 } })));

    expect(result.current).toMatchObject({ status: "loaded", aspectRatio: 2 });
    expect(bindingOf(result.current).uri).toBe(source);
    expect(getAssistantImageMetadata({ source })?.aspectRatio).toBe(2);
    expect(service.resolveAttachmentPreviewUrl).not.toHaveBeenCalled();
  });

  it("starts loaded with the remembered ratio when the same image mounts again", () => {
    const source = `https://example.test/${uniqueName()}.png`;
    const first = renderHook(() => useAssistantImage({ source, occurrenceKey: "agent:item" }));
    act(() =>
      bindingOf(first.result.current).onLoad(loadEvent({ source: { width: 300, height: 100 } })),
    );
    first.unmount();

    const second = renderHook(() => useAssistantImage({ source, occurrenceKey: "agent:other" }));

    expect(second.result.current).toMatchObject({ status: "loaded", aspectRatio: 3 });
  });

  it("offers the cached aspect ratio while an image known from metadata reloads", () => {
    const name = uniqueName();
    const source = `https://example.test/${name}.png`;
    const first = renderHook(() => useAssistantImage({ source, occurrenceKey: "agent:item" }));
    act(() =>
      bindingOf(first.result.current).onLoad(loadEvent({ source: { width: 500, height: 250 } })),
    );
    // A load error forgets the loaded image but not its measured dimensions.
    act(() => bindingOf(first.result.current).onError());
    first.unmount();

    const second = renderHook(() => useAssistantImage({ source, occurrenceKey: "agent:item" }));

    expect(second.result.current).toMatchObject({ status: "loading", aspectRatio: 2 });
    // The reload reports no usable size, so the cached ratio stands in for it.
    act(() => bindingOf(second.result.current).onLoad(loadEvent({})));
    expect(second.result.current).toMatchObject({ status: "loaded", aspectRatio: 2 });
  });

  it("reads dimensions from the load target when the event carries no source size", () => {
    const source = `https://example.test/${uniqueName()}.png`;
    const { result } = renderHook(() => useAssistantImage({ source, occurrenceKey: "agent:item" }));

    act(() =>
      bindingOf(result.current).onLoad(
        loadEvent({
          source: { width: 0, height: 0 },
          target: { naturalWidth: 90, naturalHeight: 60 },
        }),
      ),
    );

    expect(result.current).toMatchObject({ status: "loaded", aspectRatio: 1.5 });
  });

  it("falls back to the rendered img element's natural size", () => {
    const source = `https://example.test/${uniqueName()}.png`;
    const { result } = renderHook(() => useAssistantImage({ source, occurrenceKey: "agent:item" }));
    const rendered = document.createElement("div");
    const img = document.createElement("img");
    Object.defineProperty(img, "naturalWidth", { value: 640 });
    Object.defineProperty(img, "naturalHeight", { value: 160 });
    rendered.append(img);

    act(() => {
      bindingOf(result.current).onRef(rendered);
      bindingOf(result.current).onLoad(loadEvent({}));
    });

    expect(result.current).toMatchObject({ status: "loaded", aspectRatio: 4 });
  });

  it.each([
    ["an element without an img", () => document.createElement("div")],
    [
      "an img that has not decoded",
      () => {
        const host = document.createElement("div");
        host.append(document.createElement("img"));
        return host;
      },
    ],
    ["a non-element instance", () => ({ naturalWidth: 10, naturalHeight: 10 })],
  ])("fails a load that reports no size and rendered %s", (_label, createRendered) => {
    const source = `https://example.test/${uniqueName()}.png`;
    const { result } = renderHook(() => useAssistantImage({ source, occurrenceKey: "agent:item" }));

    act(() => {
      bindingOf(result.current).onRef(createRendered());
      bindingOf(result.current).onLoad(loadEvent({}));
    });

    expect(result.current).toEqual({ status: "failed", message: UNAVAILABLE });
  });

  it("fails when the image element reports an error", () => {
    const source = `https://example.test/${uniqueName()}.png`;
    const { result } = renderHook(() => useAssistantImage({ source, occurrenceKey: "agent:item" }));

    act(() => bindingOf(result.current).onError());

    expect(result.current).toEqual({ status: "failed", message: UNAVAILABLE });
  });

  it("rebinds to the new URL when the source changes", () => {
    const first = `https://example.test/${uniqueName()}.png`;
    const second = `https://example.test/${uniqueName()}.png`;
    const { result, rerender } = renderHook(
      ({ source }) => useAssistantImage({ source, occurrenceKey: "agent:item" }),
      { initialProps: { source: first } },
    );
    act(() => bindingOf(result.current).onLoad(loadEvent({ source: { width: 10, height: 10 } })));
    expect(result.current.status).toBe("loaded");

    rerender({ source: second });

    expect(result.current).toMatchObject({ status: "loading", aspectRatio: null });
    expect(bindingOf(result.current).uri).toBe(second);
  });

  it("uses a non-raster data URL as it is, without persisting an attachment", () => {
    const source = `data:image/svg+xml;base64,${btoa(`<svg id="${uniqueName()}"/>`)}`;
    const { result } = renderHook(() => useAssistantImage({ source, occurrenceKey: "agent:item" }));

    expect(bindingOf(result.current).uri).toBe(source);
    expect(service.persistAttachmentFromDataUrl).not.toHaveBeenCalled();
  });
});

describe("useAssistantImage with a source it cannot resolve", () => {
  it("fails for an empty source", () => {
    const { result } = renderHook(() =>
      useAssistantImage({ source: "   ", occurrenceKey: "agent:item" }),
    );
    expect(result.current).toEqual({ status: "failed", message: PREVIEW_LOAD_FAILED });
  });
});

describe("useAssistantImage with a workspace file", () => {
  it("reads the file through the daemon, persists it and binds its preview URL", async () => {
    const name = uniqueName();
    const client = clientReading(async (_cwd, path) => imageFile(path));
    const { result, unmount } = renderHook(() =>
      useAssistantImage({
        source: `assets/${name}.png`,
        occurrenceKey: "agent:item",
        client,
        workspaceRoot: "/repo",
        serverId: "server-1",
      }),
    );

    expect(result.current).toEqual({ status: "loading", binding: null, aspectRatio: null });

    await waitFor(() =>
      expect(result.current.status === "loading" && result.current.binding).toBeTruthy(),
    );

    expect(client.readFile).toHaveBeenCalledTimes(1);
    expect(client.readFile).toHaveBeenCalledWith("/repo", `assets/${name}.png`);
    expect(service.persistAttachmentFromBytes).toHaveBeenCalledTimes(1);
    const persisted = service.persistAttachmentFromBytes.mock.calls[0]![0];
    expect(persisted).toMatchObject({
      bytes: new Uint8Array([1, 2, 3]),
      mimeType: "image/png",
      fileName: `${name}.png`,
    });
    expect(bindingOf(result.current).uri).toBe(`blob:preview/${persisted.id}`);

    act(() => bindingOf(result.current).onLoad(loadEvent({ source: { width: 80, height: 40 } })));
    expect(result.current).toMatchObject({ status: "loaded", aspectRatio: 2 });
    // File metadata is scoped to the daemon and workspace that own the path.
    expect(
      getAssistantImageMetadata({
        source: `assets/${name}.png`,
        workspaceRoot: "/repo",
        serverId: "server-1",
      })?.aspectRatio,
    ).toBe(2);
    expect(
      getAssistantImageMetadata({
        source: `assets/${name}.png`,
        workspaceRoot: "/repo",
        serverId: "server-2",
      }),
    ).toBeNull();
    unmount();
  });

  it("shares one read between two occurrences of the same file acquisition", async () => {
    const name = uniqueName();
    const client = clientReading(async (_cwd, path) => imageFile(path));
    const input = {
      source: `assets/${name}.png`,
      occurrenceKey: "agent:item",
      client,
      workspaceRoot: "/repo",
      serverId: "server-1",
    };
    const first = renderHook(() => useAssistantImage(input));
    await waitFor(() =>
      expect(
        first.result.current.status === "loading" && first.result.current.binding,
      ).toBeTruthy(),
    );

    const second = renderHook(() => useAssistantImage(input));

    // The cached attachment and preview are available to the second mount immediately.
    expect(bindingOf(second.result.current).uri).toBe(bindingOf(first.result.current).uri);
    expect(client.readFile).toHaveBeenCalledTimes(1);
    expect(service.resolveAttachmentPreviewUrl).toHaveBeenCalledTimes(1);
  });

  it("retries a failed read and recovers when a later attempt succeeds", async () => {
    vi.useFakeTimers();
    const name = uniqueName();
    let attempts = 0;
    const client = clientReading(async (_cwd, path) => {
      attempts += 1;
      if (attempts === 1) throw new Error("daemon busy");
      return imageFile(path);
    });
    const { result } = renderHook(() =>
      useAssistantImage({
        source: `assets/${name}.png`,
        occurrenceKey: "agent:item",
        client,
        workspaceRoot: "/repo",
        serverId: "server-1",
      }),
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100); // virtual time
    });

    expect(client.readFile).toHaveBeenCalledTimes(2);
    expect(bindingOf(result.current).uri).toMatch(/^blob:preview\//);
  });

  it("fails with the read error once the retries are used up", async () => {
    vi.useFakeTimers();
    const client = clientReading(async () => {
      throw new Error("file vanished");
    });
    const source = `assets/${uniqueName()}.png`;
    const { result } = renderHook(() =>
      useAssistantImage({
        source,
        occurrenceKey: "agent:item",
        client,
        workspaceRoot: "/repo",
        serverId: "server-1",
      }),
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_700); // virtual time
    });

    expect(client.readFile).toHaveBeenCalledTimes(4);
    expect(result.current).toEqual({ status: "failed", message: "file vanished" });
  });

  it("stops retrying once the image unmounts", async () => {
    vi.useFakeTimers();
    const client = clientReading(async () => {
      throw new Error("file vanished");
    });
    const source = `assets/${uniqueName()}.png`;
    const { unmount } = renderHook(() =>
      useAssistantImage({
        source,
        occurrenceKey: "agent:item",
        client,
        workspaceRoot: "/repo",
        serverId: "server-1",
      }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0); // virtual time
    });
    expect(client.readFile).toHaveBeenCalledTimes(1);

    unmount();
    await vi.advanceTimersByTimeAsync(5_000); // virtual time

    expect(client.readFile).toHaveBeenCalledTimes(1);
  });

  it("fails as unavailable when the path is not an image", async () => {
    vi.useFakeTimers();
    const source = `notes/${uniqueName()}.md`;
    const client = clientReading(async (_cwd, path) => ({
      ...imageFile(path),
      kind: "text",
      mime: "text/markdown",
    }));
    const { result } = renderHook(() =>
      useAssistantImage({
        source,
        occurrenceKey: "agent:item",
        client,
        workspaceRoot: "/repo",
        serverId: "server-1",
      }),
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_700); // virtual time
    });

    expect(result.current).toEqual({ status: "failed", message: PREVIEW_UNAVAILABLE });
    expect(service.persistAttachmentFromBytes).not.toHaveBeenCalled();
  });

  it("fails as unavailable when no daemon client is connected", async () => {
    vi.useFakeTimers();
    const source = `assets/${uniqueName()}.png`;
    const { result } = renderHook(() =>
      useAssistantImage({
        source,
        occurrenceKey: "agent:item",
        client: null,
        workspaceRoot: "/repo",
        serverId: "server-1",
      }),
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_700); // virtual time
    });

    expect(result.current).toEqual({ status: "failed", message: PREVIEW_UNAVAILABLE });
  });

  it("fails with a fallback message when the preview URL cannot be created", async () => {
    vi.useFakeTimers();
    service.resolveAttachmentPreviewUrl.mockRejectedValue("storage offline");
    const client = clientReading(async (_cwd, path) => imageFile(path));
    const source = `assets/${uniqueName()}.png`;
    const { result } = renderHook(() =>
      useAssistantImage({
        source,
        occurrenceKey: "agent:item",
        client,
        workspaceRoot: "/repo",
        serverId: "server-1",
      }),
    );

    // The attachment loads first; the preview starts on the render that follows.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0); // virtual time
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_700); // virtual time
    });

    expect(service.resolveAttachmentPreviewUrl).toHaveBeenCalledTimes(4);
    expect(result.current).toEqual({ status: "failed", message: PREVIEW_LOAD_FAILED });
  });
});

describe("useAssistantImage with an inline data image", () => {
  it("persists the data URL and renders it through a preview URL", async () => {
    const source = `data:image/png;base64,${btoa(uniqueName())}`;
    const { result } = renderHook(() => useAssistantImage({ source, occurrenceKey: "agent:item" }));

    expect(result.current).toEqual({ status: "loading", binding: null, aspectRatio: null });
    await waitFor(() =>
      expect(result.current.status === "loading" && result.current.binding).toBeTruthy(),
    );

    expect(service.persistAttachmentFromDataUrl).toHaveBeenCalledTimes(1);
    const persisted = service.persistAttachmentFromDataUrl.mock.calls[0]![0];
    expect(persisted).toMatchObject({ dataUrl: source, mimeType: "image/png" });
    expect(bindingOf(result.current).uri).toBe(`blob:preview/${persisted.id}`);
  });

  it("fails with the persistence error when the data image cannot be stored", async () => {
    vi.useFakeTimers();
    service.persistAttachmentFromDataUrl.mockRejectedValue(new Error("quota exceeded"));
    const source = `data:image/png;base64,${btoa(uniqueName())}`;
    const { result } = renderHook(() => useAssistantImage({ source, occurrenceKey: "agent:item" }));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_700); // virtual time
    });

    expect(result.current).toEqual({ status: "failed", message: "quota exceeded" });
  });
});
