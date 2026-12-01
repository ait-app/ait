import { describe, expect, it } from "vitest";
import { resolveFilePreviewReadTarget } from "./preview-target";

describe("resolveFilePreviewReadTarget", () => {
  it("uses the workspace cwd for relative paths", () => {
    expect(
      resolveFilePreviewReadTarget({
        path: "packages/app/src/message.tsx",
        workspaceRoot: "/Users/test/project",
      }),
    ).toEqual({
      cwd: "/Users/test/project",
      path: "packages/app/src/message.tsx",
    });
  });

  it("uses the workspace cwd for absolute paths inside the workspace", () => {
    expect(
      resolveFilePreviewReadTarget({
        path: "/Users/test/project/packages/app/src/message.tsx",
        workspaceRoot: "/Users/test/project",
      }),
    ).toEqual({
      cwd: "/Users/test/project",
      path: "/Users/test/project/packages/app/src/message.tsx",
    });
  });

  it("uses the filesystem root for absolute paths outside the workspace", () => {
    expect(
      resolveFilePreviewReadTarget({
        path: "/tmp/paseo-preview.txt",
        workspaceRoot: "/Users/test/project",
      }),
    ).toEqual({
      cwd: "/",
      path: "/tmp/paseo-preview.txt",
    });
  });

  it("uses the home root for tilde paths", () => {
    expect(
      resolveFilePreviewReadTarget({
        path: "~/.ait-server/plans/file-preview.md",
        workspaceRoot: "/Users/test/project",
      }),
    ).toEqual({
      cwd: "~",
      path: "~/.ait-server/plans/file-preview.md",
    });
  });

  it("uses the drive root for Windows absolute paths outside the workspace", () => {
    expect(
      resolveFilePreviewReadTarget({
        path: "C:/Users/test/Desktop/file.txt",
        workspaceRoot: "D:/repo",
      }),
    ).toEqual({
      cwd: "C:/",
      path: "C:/Users/test/Desktop/file.txt",
    });
  });

  it("rejects relative paths without an absolute workspace root", () => {
    expect(resolveFilePreviewReadTarget({ path: "src/app.ts" })).toBeNull();
    expect(
      resolveFilePreviewReadTarget({
        path: "src/app.ts",
        workspaceRoot: "relative/root",
      }),
    ).toBeNull();
  });
});

describe("resolveFilePreviewReadTarget edge paths", () => {
  it("has nothing to read for a blank path", () => {
    expect(resolveFilePreviewReadTarget({ path: "   ", workspaceRoot: "/repo" })).toBeNull();
  });

  it("treats the workspace directory itself as inside the workspace", () => {
    expect(resolveFilePreviewReadTarget({ path: "/repo/", workspaceRoot: "/repo" })).toEqual({
      cwd: "/repo",
      path: "/repo/",
    });
  });

  it("keeps every POSIX path under a filesystem-root workspace", () => {
    expect(resolveFilePreviewReadTarget({ path: "/etc/hosts", workspaceRoot: "/" })).toEqual({
      cwd: "/",
      path: "/etc/hosts",
    });
  });

  it("compares Windows drive letters without regard to case", () => {
    expect(
      resolveFilePreviewReadTarget({ path: "c:\\repo\\src\\app.ts", workspaceRoot: "C:/repo" }),
    ).toEqual({ cwd: "C:/repo", path: "c:\\repo\\src\\app.ts" });
  });

  it("uses the share as the root of a UNC path outside the workspace", () => {
    expect(
      resolveFilePreviewReadTarget({
        path: "\\\\server\\share\\notes.md",
        workspaceRoot: "/repo",
      }),
    ).toEqual({ cwd: "\\\\server\\share", path: "\\\\server\\share\\notes.md" });
  });

  it("cannot root a UNC path without a share", () => {
    expect(resolveFilePreviewReadTarget({ path: "\\\\server", workspaceRoot: "/repo" })).toBeNull();
  });
});
