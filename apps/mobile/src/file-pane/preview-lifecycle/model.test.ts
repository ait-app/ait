import type { FileReadResult } from "@ait/client/internal/daemon-client";
import type { LiveFileSnapshot } from "../live-file/model";
import { describe, expect, it, vi } from "vitest";
import {
  createFilePanePreview,
  FilePreviewLifecycleModel,
  type FilePanePreview,
  type FilePreviewLifecycleSnapshot,
} from "./model";

function previewFile(content: string) {
  return {
    kind: "text" as const,
    path: "file.ts",
    size: 7,
    encoding: "utf-8" as const,
    hasBom: false,
    modifiedAt: "2026-08-20T00:00:00.000Z",
    content,
  };
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: Error): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

function file(revision = "revision-1", path = "file.ts"): FileReadResult {
  return {
    bytes: new TextEncoder().encode("preview"),
    mime: "text/plain",
    size: 7,
    path,
    kind: "text",
    modifiedAt: "2026-08-20T00:00:00.000Z",
    revision,
  };
}

function pending(): LiveFileSnapshot {
  return { observation: null, read: { status: "pending", requested: false } };
}

function completed(rawFile: FileReadResult): LiveFileSnapshot {
  return {
    observation: {
      status: "ready",
      file: rawFile,
      version: {
        status: "ready",
        cwd: "/workspace",
        path: rawFile.path,
        size: rawFile.size,
        modifiedAt: rawFile.modifiedAt,
        revision: rawFile.revision,
      },
    },
    read: { status: "idle" },
  };
}

function source(
  targetKey: string,
  snapshot: LiveFileSnapshot,
): {
  targetKey: string;
  liveFileSnapshot: LiveFileSnapshot;
} {
  return { targetKey, liveFileSnapshot: snapshot };
}

describe("FilePreviewLifecycleModel", () => {
  it("represents pending raw reads, preparation, ready previews, unsupported files, and conversion failures", async () => {
    const first = deferred<FilePanePreview | null>();
    const second = deferred<FilePanePreview | null>();
    const third = deferred<FilePanePreview | null>();
    const preparations = [first, second, third];
    const model = new FilePreviewLifecycleModel(() => preparations.shift()!.promise);
    const preview: FilePanePreview = {
      file: previewFile("preview"),
      imageAttachment: null,
    };

    model.setSource(source("/workspace:file.ts", pending()));
    expect(model.getSnapshot()).toEqual({ status: "read_pending" });

    model.setSource(source("/workspace:file.ts", completed(file("one"))));
    expect(model.getSnapshot()).toEqual({ status: "preparing" });
    first.resolve(preview);
    await expectSnapshot(model, { status: "ready", preview });

    model.setSource(source("/workspace:file.ts", pending()));
    expect(model.getSnapshot()).toEqual({ status: "read_pending", preview });

    model.setSource(
      source("/workspace:file.ts", {
        observation: {
          status: "error",
          cwd: "/workspace",
          path: "file.ts",
          error: "Requested path is not a file",
        },
        read: { status: "pending", requested: true },
      }),
    );
    expect(model.getSnapshot()).toEqual({ status: "read_pending", preview });

    model.setSource(source("/workspace:file.ts", completed(file("two"))));
    expect(model.getSnapshot()).toEqual({ status: "preparing", preview });
    second.resolve(null);
    await expectSnapshot(model, { status: "unsupported" });

    model.setSource(source("/workspace:file.ts", completed(file("three"))));
    expect(model.getSnapshot()).toEqual({ status: "preparing" });
    third.reject(new Error("attachment failed"));
    await expectSnapshot(model, { status: "error", message: "attachment failed" });
  });

  it("does not publish a stale conversion after retargeting", async () => {
    const first = deferred<FilePanePreview | null>();
    const second = deferred<FilePanePreview | null>();
    const model = new FilePreviewLifecycleModel((rawFile) =>
      rawFile.revision === "one" ? first.promise : second.promise,
    );
    const nextPreview: FilePanePreview = {
      file: previewFile("two"),
      imageAttachment: null,
    };

    model.setSource(source("/workspace:file.ts", completed(file("one"))));
    model.setSource(source("/workspace:second.ts", completed(file("two", "second.ts"))));
    first.resolve({ file: previewFile("one"), imageAttachment: null });
    await Promise.resolve();
    expect(model.getSnapshot()).toEqual({ status: "preparing" });

    second.resolve(nextPreview);
    await expectSnapshot(model, { status: "ready", preview: nextPreview });
  });
});

describe("FilePreviewLifecycleModel failures", () => {
  it("reports a file that cannot be checked or no longer exists", () => {
    const model = new FilePreviewLifecycleModel(async () => null);

    model.setSource(
      source("/workspace:file.ts", {
        observation: { status: "error", cwd: "/workspace", path: "file.ts", error: "EACCES" },
        read: { status: "idle" },
      }),
    );
    expect(model.getSnapshot()).toEqual({ status: "error", message: "EACCES" });

    model.setSource(
      source("/workspace:file.ts", {
        observation: { status: "missing", cwd: "/workspace", path: "file.ts" },
        read: { status: "idle" },
      }),
    );
    expect(model.getSnapshot()).toEqual({ status: "error", message: "File not found" });
  });

  it("drops a conversion failure for a file it has moved away from", async () => {
    const first = deferred<FilePanePreview | null>();
    const model = new FilePreviewLifecycleModel((rawFile) =>
      rawFile.revision === "one" ? first.promise : new Promise(() => undefined),
    );

    model.setSource(source("/workspace:file.ts", completed(file("one"))));
    model.setSource(source("/workspace:second.ts", completed(file("two", "second.ts"))));
    first.reject(new Error("stale failure"));

    await expectSnapshot(model, { status: "preparing" });
  });
});

async function expectSnapshot(
  model: FilePreviewLifecycleModel,
  expected: FilePreviewLifecycleSnapshot,
): Promise<void> {
  await new Promise<void>((resolve) => queueMicrotask(resolve));
  expect(model.getSnapshot()).toEqual(expected);
}

vi.mock("@/attachments/service", () => ({
  persistAttachmentFromBytes: vi.fn(async (input) => ({
    id: input.id,
    mimeType: input.mimeType,
    fileName: input.fileName,
    storageType: "desktop-file",
    storageKey: "/preview/file",
    createdAt: 0,
  })),
}));

describe("binary preview preparation", () => {
  it.each(["text", "binary"] as const)(
    "recognizes PDFs reported as %s by older Hosts",
    async (kind) => {
      const bytes = new TextEncoder().encode("%PDF-1.4\ncontent");
      const preview = await createFilePanePreview({
        ...file(),
        path: "report.pdf",
        bytes,
        kind,
        mime: "application/octet-stream",
      });
      expect(preview?.file.kind).toBe("binary");
      expect(preview?.imageAttachment?.mimeType).toBe("application/pdf");
    },
  );
  it("prepares unknown binary files for the system opener", async () => {
    const preview = await createFilePanePreview({
      ...file(),
      kind: "binary",
      mime: "application/zip",
      path: "archive.zip",
    });
    expect(preview?.imageAttachment?.fileName).toBe("archive.zip");
  });
});
