/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FileReadResult } from "@ait/client/internal/daemon-client";
import { useMarkdownSource } from "./images";
import { PENDING_MARKDOWN_IMAGE } from "./source";

const mocks = vi.hoisted(() => ({
  persist: vi.fn(async (input: { id: string }) => ({ id: input.id })),
  resolveUrl: vi.fn(async (attachment: { id: string }) => `blob:${attachment.id}`),
  releaseUrl: vi.fn(async () => {}),
  retain: vi.fn(() => () => {}),
  decode: vi.fn(async (_uri: string): Promise<true> => true),
}));

vi.mock("@/constants/platform", () => ({ isWeb: true, isNative: false }));
vi.mock("@/attachments/service", () => ({
  persistAttachmentFromBytes: mocks.persist,
  resolveAttachmentPreviewUrl: mocks.resolveUrl,
  releaseAttachmentPreviewUrl: mocks.releaseUrl,
}));
vi.mock("@/attachments/gc-retention", () => ({
  retainAttachmentForGarbageCollection: mocks.retain,
}));
// Decoding asks the platform image loader for dimensions; stand in for its answer.
vi.mock("./image-decoding", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./image-decoding")>()),
  decodeMarkdownImage: (uri: string) => mocks.decode(uri),
}));

let queryClient: QueryClient;

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

function imageFile(path: string): FileReadResult {
  return {
    kind: "image",
    mime: "image/png",
    path,
    size: 3,
    modifiedAt: "2026-01-01T00:00:00.000Z",
    bytes: new Uint8Array([1, 2, 3]),
  };
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mocks.decode.mockImplementation(async () => true);
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("useMarkdownSource with real queries", () => {
  it("reads a workspace image through the client and renders its preview URL", async () => {
    const readFile = vi.fn(async (_cwd: string, path: string) => imageFile(path));
    const { result } = renderHook(
      () =>
        useMarkdownSource("![chart](docs/chart.png)", {
          client: { readFile },
          workspaceRoot: "/repo",
          serverId: "host-a",
          filePath: "README.md",
        }),
      { wrapper },
    );

    expect(result.current.markdown).toContain(PENDING_MARKDOWN_IMAGE);

    await waitFor(() => expect(result.current.markdown).toMatch(/!\[chart\]\(<blob:[^>]+>\)/));
    expect(readFile).toHaveBeenCalledOnce();
    expect(readFile.mock.calls[0]?.join("/")).toMatch(/^\/repo\/.*docs\/chart\.png$/);
    expect(mocks.persist).toHaveBeenCalledOnce();
    const url = Object.keys(result.current.imageSources)[0]!;
    expect(result.current.imageSources).toEqual({ [url]: "docs/chart.png" });
    expect(mocks.decode).toHaveBeenCalledWith(url);
    expect(mocks.retain).toHaveBeenCalled();
  });

  it("shows the alt text for a workspace image when there is no client to read it", async () => {
    const { result } = renderHook(
      () => useMarkdownSource("![chart](docs/chart.png)", { workspaceRoot: "/repo" }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.markdown).toBe("chart"));
    expect(mocks.persist).not.toHaveBeenCalled();
  });

  it("shows the alt text when the file is not an image", async () => {
    const readFile = vi.fn(async (_cwd: string, path: string) => ({
      ...imageFile(path),
      kind: "text" as const,
    }));
    const { result } = renderHook(
      () =>
        useMarkdownSource("![notes](notes.txt)", { client: { readFile }, workspaceRoot: "/repo" }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.markdown).toBe("notes"));
    expect(readFile).toHaveBeenCalledOnce();
  });

  it("keeps a remote image that decodes, and drops one that does not", async () => {
    mocks.decode.mockImplementation(async (uri: string) => {
      if (uri.includes("broken")) throw new Error("Image has no decodable dimensions");
      return true;
    });
    const { result } = renderHook(
      () =>
        useMarkdownSource(
          "![ok](https://example.com/ok.png)\n\n![bad](https://example.com/broken.png)",
          {},
        ),
      { wrapper },
    );

    await waitFor(() =>
      expect(result.current.markdown).toBe("![ok](https://example.com/ok.png)\n\nbad"),
    );
    expect(result.current.imageSources).toEqual({});
  });
});
