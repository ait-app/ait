import { describe, expect, it } from "vitest";
import {
  classifyAssistantFileLink,
  isFileLookingAssistantToken,
  normalizeInlinePathTarget,
  parseAssistantFileLink,
  parseFileProtocolUrl,
  parseInlinePathToken,
} from "./parse";

describe("parseInlinePathToken", () => {
  it("returns null for plain paths without a line number", () => {
    expect(parseInlinePathToken("src/app.ts")).toBeNull();
    expect(parseInlinePathToken("README.md")).toBeNull();
  });

  it("parses filename:line", () => {
    expect(parseInlinePathToken("src/app.ts:12")).toEqual({
      raw: "src/app.ts:12",
      path: "src/app.ts",
      lineStart: 12,
      lineEnd: undefined,
    });
  });

  it("parses filename:lineStart-lineEnd", () => {
    expect(parseInlinePathToken("src/app.ts:12-20")).toEqual({
      raw: "src/app.ts:12-20",
      path: "src/app.ts",
      lineStart: 12,
      lineEnd: 20,
    });
  });

  it("parses filename:line:column as a line target", () => {
    expect(parseInlinePathToken("src/app.ts:12:4")).toEqual({
      raw: "src/app.ts:12:4",
      path: "src/app.ts",
      lineStart: 12,
      lineEnd: undefined,
    });
  });

  it("parses filename(line,column) as a line target", () => {
    expect(parseInlinePathToken("src/app.ts(12,4)")).toEqual({
      raw: "src/app.ts(12,4)",
      path: "src/app.ts",
      lineStart: 12,
      lineEnd: undefined,
    });
  });

  it("parses filename lines lineStart-lineEnd", () => {
    expect(parseInlinePathToken("src/app.ts lines 12-20")).toEqual({
      raw: "src/app.ts lines 12-20",
      path: "src/app.ts",
      lineStart: 12,
      lineEnd: 20,
    });
  });

  it("rejects range-only :line tokens", () => {
    expect(parseInlinePathToken(":12")).toBeNull();
    expect(parseInlinePathToken(":12-20")).toBeNull();
  });
});

describe("parseFileProtocolUrl", () => {
  it("parses file URLs with line fragments", () => {
    expect(parseFileProtocolUrl("file:///Users/test/project/src/app.tsx#L81")).toEqual({
      raw: "file:///Users/test/project/src/app.tsx#L81",
      path: "/Users/test/project/src/app.tsx",
      lineStart: 81,
      lineEnd: undefined,
    });
  });

  it("parses file URLs with line-column fragments", () => {
    expect(parseFileProtocolUrl("file:///Users/test/project/src/app.tsx#L81C5-L83C2")).toEqual({
      raw: "file:///Users/test/project/src/app.tsx#L81C5-L83C2",
      path: "/Users/test/project/src/app.tsx",
      lineStart: 81,
      lineEnd: 83,
    });
  });

  it("parses file URLs without line fragments", () => {
    expect(parseFileProtocolUrl("file:///Users/test/project/src/app.tsx")).toEqual({
      raw: "file:///Users/test/project/src/app.tsx",
      path: "/Users/test/project/src/app.tsx",
      lineStart: undefined,
      lineEnd: undefined,
    });
  });

  it("parses windows file URLs and line ranges", () => {
    expect(parseFileProtocolUrl("file:///C:/Users/test/project/src/app.tsx#L12-L20")).toEqual({
      raw: "file:///C:/Users/test/project/src/app.tsx#L12-L20",
      path: "C:/Users/test/project/src/app.tsx",
      lineStart: 12,
      lineEnd: 20,
    });
  });

  it("rejects non-file URLs and invalid ranges", () => {
    expect(parseFileProtocolUrl("https://example.com/test.ts#L10")).toBeNull();
    expect(parseFileProtocolUrl("file:///Users/test/project/src/app.tsx#L20-L12")).toBeNull();
  });
});

describe("classifyAssistantFileLink", () => {
  it("keeps explicit external URLs out of file parsing", () => {
    expect(
      classifyAssistantFileLink("http://dumm.md", {
        workspaceRoot: "/Users/test/project",
      }),
    ).toEqual({
      kind: "external",
      raw: "http://dumm.md",
    });
    expect(classifyAssistantFileLink("mailto:test@example.com")).toEqual({
      kind: "external",
      raw: "mailto:test@example.com",
    });
  });

  it("classifies bare workspace candidates separately from direct relative files", () => {
    expect(
      classifyAssistantFileLink("dumm.md", {
        workspaceRoot: "/Users/test/project",
      }),
    ).toEqual({
      kind: "ambiguousFileCandidate",
      target: {
        raw: "dumm.md",
        path: "/Users/test/project/dumm.md",
        lineStart: undefined,
        lineEnd: undefined,
      },
    });

    expect(
      classifyAssistantFileLink("message-renderer.tsx", {
        workspaceRoot: "/Users/test/project",
      }),
    ).toEqual({
      kind: "ambiguousFileCandidate",
      target: {
        raw: "message-renderer.tsx",
        path: "/Users/test/project/message-renderer.tsx",
        lineStart: undefined,
        lineEnd: undefined,
      },
    });

    expect(
      classifyAssistantFileLink("src/components/message.tsx#L33", {
        workspaceRoot: "/Users/test/project",
      }),
    ).toEqual({
      kind: "directFile",
      target: {
        raw: "src/components/message.tsx#L33",
        path: "/Users/test/project/src/components/message.tsx",
        lineStart: 33,
        lineEnd: undefined,
      },
    });
  });

  it("does not classify normal bare domains as file candidates", () => {
    expect(
      classifyAssistantFileLink("google.com", {
        workspaceRoot: "/Users/test/project",
      }),
    ).toBeNull();
    expect(
      classifyAssistantFileLink("example.com", {
        workspaceRoot: "/Users/test/project",
      }),
    ).toBeNull();
    expect(
      classifyAssistantFileLink("openai.com/path", {
        workspaceRoot: "/Users/test/project",
      }),
    ).toBeNull();
  });

  it("does not classify plain inline code words or identifiers as file candidates", () => {
    for (const value of [
      "main",
      "origin/main",
      "1f7fc232b",
      "25994904967",
      "babysit main 1f7fc232b",
    ]) {
      expect(
        classifyAssistantFileLink(value, {
          workspaceRoot: "/Users/test/project",
        }),
      ).toBeNull();
    }
  });

  it("does not classify shell commands containing path arguments as file candidates", () => {
    expect(
      classifyAssistantFileLink(
        "npm run lint -- packages/app/src/stores/workspace-layout-actions.ts packages/app/src/stores/workspace-layout-store.ts packages/app/src/screens/workspace/workspace-screen.tsx",
        {
          workspaceRoot: "/Users/test/project",
        },
      ),
    ).toBeNull();
  });
});

describe("parseAssistantFileLink", () => {
  it.each([
    ["docs/%E9%87%87%E8%B4%AD.md", "/Users/test/project/docs/采购.md"],
    ["docs/%E9%87%87%E8%B4%AD%20%E6%96%B9%E6%A1%88.md", "/Users/test/project/docs/采购 方案.md"],
    ["~/docs/%E9%87%87%E8%B4%AD.md", "~/docs/采购.md"],
    ["/tmp/%E9%87%87%E8%B4%AD.md", "/tmp/采购.md"],
    ["C:/docs/%E9%87%87%E8%B4%AD.md", "C:/docs/采购.md"],
    ["file:///tmp/%E9%87%87%E8%B4%AD.md", "/tmp/采购.md"],
    ["docs/100%2520.md", "/Users/test/project/docs/100%20.md"],
    ["docs/plan%23draft%3F%3A12.md", "/Users/test/project/docs/plan#draft?:12.md"],
    ["docs/100%.md", "/Users/test/project/docs/100%.md"],
  ])("decodes the href path once: %s", (href, path) => {
    expect(parseAssistantFileLink(href, { workspaceRoot: "/Users/test/project" })).toEqual({
      raw: href,
      path,
      lineStart: undefined,
      lineEnd: undefined,
    });
  });

  it.each(["docs/", "/tmp/", "C:/docs/", "~/docs/"])(
    "decodes the filename separately from line markers under %s",
    (prefix) => {
      for (const suffix of [":12-20", "#L12-L20"]) {
        const href = `${prefix}%E9%87%87%E8%B4%AD%23draft.md${suffix}`;
        expect(parseAssistantFileLink(href, { workspaceRoot: "/Users/test/project" })).toEqual({
          raw: href,
          path: `${prefix === "docs/" ? "/Users/test/project/docs/" : prefix}采购#draft.md`,
          lineStart: 12,
          lineEnd: 20,
        });
      }
    },
  );

  it.each(["%2e%2e/outside.md", "docs/%2e%2e/%2e%2e/outside.md", "%2Ftmp/outside.md"])(
    "validates decoded relative paths before resolving them under the workspace: %s",
    (href) => {
      expect(parseAssistantFileLink(href, { workspaceRoot: "/Users/test/project" })).toBeNull();
    },
  );

  it("resolves bare markdown filenames against the active workspace", () => {
    expect(
      parseAssistantFileLink("dumm.md", {
        workspaceRoot: "/Users/test/project",
      }),
    ).toEqual({
      raw: "dumm.md",
      path: "/Users/test/project/dumm.md",
      lineStart: undefined,
      lineEnd: undefined,
    });
  });

  it("resolves bare source filenames with line suffixes against the active workspace", () => {
    expect(
      parseAssistantFileLink("file.ts:12", {
        workspaceRoot: "/Users/test/project",
      }),
    ).toEqual({
      raw: "file.ts:12",
      path: "/Users/test/project/file.ts",
      lineStart: 12,
      lineEnd: undefined,
    });
  });

  it("rejects bare domains and domain-like paths", () => {
    expect(
      parseAssistantFileLink("google.com", {
        workspaceRoot: "/Users/test/project",
      }),
    ).toBeNull();
    expect(
      parseAssistantFileLink("google.com:80", {
        workspaceRoot: "/Users/test/project",
      }),
    ).toBeNull();
    expect(
      parseAssistantFileLink("openai.com/path", {
        workspaceRoot: "/Users/test/project",
      }),
    ).toBeNull();
  });

  it("resolves relative paths against the active workspace", () => {
    expect(
      parseAssistantFileLink("src/components/message.tsx#L33", {
        workspaceRoot: "/Users/test/project",
      }),
    ).toEqual({
      raw: "src/components/message.tsx#L33",
      path: "/Users/test/project/src/components/message.tsx",
      lineStart: 33,
      lineEnd: undefined,
    });
  });

  it("parses absolute POSIX hrefs inside the active workspace", () => {
    expect(
      parseAssistantFileLink("/Users/test/project/src/app.tsx#L33", {
        workspaceRoot: "/Users/test/project",
      }),
    ).toEqual({
      raw: "/Users/test/project/src/app.tsx#L33",
      path: "/Users/test/project/src/app.tsx",
      lineStart: 33,
      lineEnd: undefined,
    });
  });

  it("parses absolute POSIX hrefs with VS Code-style line suffixes inside the active workspace", () => {
    expect(
      parseAssistantFileLink("/Users/test/project/src/app.tsx:33", {
        workspaceRoot: "/Users/test/project",
      }),
    ).toEqual({
      raw: "/Users/test/project/src/app.tsx:33",
      path: "/Users/test/project/src/app.tsx",
      lineStart: 33,
      lineEnd: undefined,
    });
  });

  it("parses absolute Windows hrefs inside the active workspace", () => {
    expect(
      parseAssistantFileLink("C:/repo/src/app.tsx#L12-L20", {
        workspaceRoot: "C:/repo",
      }),
    ).toEqual({
      raw: "C:/repo/src/app.tsx#L12-L20",
      path: "C:/repo/src/app.tsx",
      lineStart: 12,
      lineEnd: 20,
    });
  });

  it("parses absolute Windows hrefs with VS Code-style line suffixes inside the active workspace", () => {
    expect(
      parseAssistantFileLink("C:/repo/src/app.tsx:12-20", {
        workspaceRoot: "C:/repo",
      }),
    ).toEqual({
      raw: "C:/repo/src/app.tsx:12-20",
      path: "C:/repo/src/app.tsx",
      lineStart: 12,
      lineEnd: 20,
    });
  });

  it("allows file URLs even when they are outside the workspace root", () => {
    expect(
      parseAssistantFileLink("file:///tmp/outside.txt", {
        workspaceRoot: "/Users/test/project",
      }),
    ).toEqual({
      raw: "file:///tmp/outside.txt",
      path: "/tmp/outside.txt",
      lineStart: undefined,
      lineEnd: undefined,
    });
  });

  it("allows absolute hrefs outside the workspace root", () => {
    expect(
      parseAssistantFileLink("/tmp/outside.txt", {
        workspaceRoot: "/Users/test/project",
      }),
    ).toEqual({
      raw: "/tmp/outside.txt",
      path: "/tmp/outside.txt",
      lineStart: undefined,
      lineEnd: undefined,
    });
  });

  it("keeps tilde hrefs as direct home-relative file targets", () => {
    expect(
      parseAssistantFileLink("~/.ait-server/plans/file-preview.md", {
        workspaceRoot: "/Users/test/project",
      }),
    ).toEqual({
      raw: "~/.ait-server/plans/file-preview.md",
      path: "~/.ait-server/plans/file-preview.md",
      lineStart: undefined,
      lineEnd: undefined,
    });
    expect(
      parseAssistantFileLink("~/.ait-server/plans/file-preview.md:12", {
        workspaceRoot: "/Users/test/project",
      }),
    ).toEqual({
      raw: "~/.ait-server/plans/file-preview.md:12",
      path: "~/.ait-server/plans/file-preview.md",
      lineStart: 12,
      lineEnd: undefined,
    });
    expect(
      parseAssistantFileLink("~\\.ait-server\\plans\\file-preview.md", {
        workspaceRoot: "/Users/test/project",
      }),
    ).toEqual({
      raw: "~\\.ait-server\\plans\\file-preview.md",
      path: "~/.ait-server/plans/file-preview.md",
      lineStart: undefined,
      lineEnd: undefined,
    });
  });

  it("rejects external URLs", () => {
    expect(parseAssistantFileLink("https://example.com/Users/test/project/src/app.tsx")).toBeNull();
    expect(
      parseAssistantFileLink("http://dumm.md", {
        workspaceRoot: "/Users/test/project",
      }),
    ).toBeNull();
  });

  it("rejects invalid line fragments", () => {
    expect(
      parseAssistantFileLink("/Users/test/project/src/app.tsx#L20-L12", {
        workspaceRoot: "/Users/test/project",
      }),
    ).toBeNull();
  });

  it("does not throw when the input contains a literal '%' that is not a valid percent-escape", () => {
    // Regressions for tool output strings like ping's "100% packet loss",
    // Windows "%PATH%" references, and percentages such as "0% off".
    // decodeURIComponent throws URIError on these; the parser must swallow
    // it and return null rather than crash the renderer.
    const cases = [
      "/tmp/100% packet loss",
      "/Users/test/project/0% off",
      "/var/log/%PATH%/x.log",
      "file:///tmp/100% packet loss",
    ];
    for (const value of cases) {
      expect(() =>
        parseAssistantFileLink(value, { workspaceRoot: "/Users/test/project" }),
      ).not.toThrow();
    }
    expect(() => parseFileProtocolUrl("file:///tmp/100% packet loss")).not.toThrow();
  });

  it("decodes percent-encoded relative markdown hrefs", () => {
    // markdown-it percent-encodes non-ASCII characters in hrefs, so a link
    // written as [x](docs/reports/开户赠金.md) arrives here percent-encoded.
    expect(
      parseAssistantFileLink("docs/reports/%E5%BC%80%E6%88%B7%E8%B5%A0%E9%87%91.md", {
        workspaceRoot: "/Users/test/project",
        decodeHref: true,
      }),
    ).toEqual({
      raw: "docs/reports/%E5%BC%80%E6%88%B7%E8%B5%A0%E9%87%91.md",
      path: "/Users/test/project/docs/reports/开户赠金.md",
      lineStart: undefined,
      lineEnd: undefined,
    });
  });

  it("decodes percent-encoded spaces in relative markdown hrefs", () => {
    expect(
      parseAssistantFileLink("docs/my%20file.md#L5", {
        workspaceRoot: "/Users/test/project",
        decodeHref: true,
      }),
    ).toEqual({
      raw: "docs/my%20file.md#L5",
      path: "/Users/test/project/docs/my file.md",
      lineStart: 5,
      lineEnd: undefined,
    });
  });

  it("decodes percent-encoded absolute hrefs with line suffixes", () => {
    expect(
      parseAssistantFileLink("/tmp/%E5%BC%80%E6%88%B7.md:3", {
        workspaceRoot: "/Users/test/project",
        decodeHref: true,
      }),
    ).toEqual({
      raw: "/tmp/%E5%BC%80%E6%88%B7.md:3",
      path: "/tmp/开户.md",
      lineStart: 3,
      lineEnd: undefined,
    });
  });

  it("decodes percent-encoded home-relative hrefs", () => {
    expect(
      parseAssistantFileLink("~/notes/%E5%BC%80%E6%88%B7.md", {
        workspaceRoot: "/Users/test/project",
        decodeHref: true,
      }),
    ).toEqual({
      raw: "~/notes/%E5%BC%80%E6%88%B7.md",
      path: "~/notes/开户.md",
      lineStart: undefined,
      lineEnd: undefined,
    });
  });

  it("decodes percent-encoded Windows hrefs", () => {
    expect(
      parseAssistantFileLink("C:/repo/my%20dir/app.tsx#L8", {
        workspaceRoot: "C:/repo",
        decodeHref: true,
      }),
    ).toEqual({
      raw: "C:/repo/my%20dir/app.tsx#L8",
      path: "C:/repo/my dir/app.tsx",
      lineStart: 8,
      lineEnd: undefined,
    });
  });

  it("keeps literal percent signs in raw paths that are not hrefs", () => {
    // Inline-code and linkified tokens are raw file paths: a real file named
    // "my%20file.md" must not be decoded into "my file.md".
    expect(
      parseAssistantFileLink("docs/my%20file.md", {
        workspaceRoot: "/Users/test/project",
        decodeHref: false,
      }),
    ).toEqual({
      raw: "docs/my%20file.md",
      path: "/Users/test/project/docs/my%20file.md",
      lineStart: undefined,
      lineEnd: undefined,
    });
    expect(
      parseAssistantFileLink("/tmp/my%20file.md:3", {
        workspaceRoot: "/Users/test/project",
        decodeHref: false,
      }),
    ).toEqual({
      raw: "/tmp/my%20file.md:3",
      path: "/tmp/my%20file.md",
      lineStart: 3,
      lineEnd: undefined,
    });
  });

  it("keeps non-ASCII characters in raw absolute paths", () => {
    // `new URL` percent-encodes non-ASCII, so raw paths must not be routed
    // through URL parsing — `/tmp/开户.md` must round-trip unchanged.
    expect(
      parseAssistantFileLink("/tmp/开户.md", {
        workspaceRoot: "/Users/test/project",
      }),
    ).toEqual({
      raw: "/tmp/开户.md",
      path: "/tmp/开户.md",
      lineStart: undefined,
      lineEnd: undefined,
    });
    expect(
      parseAssistantFileLink("/tmp/开户.md#L4", {
        workspaceRoot: "/Users/test/project",
      }),
    ).toEqual({
      raw: "/tmp/开户.md#L4",
      path: "/tmp/开户.md",
      lineStart: 4,
      lineEnd: undefined,
    });
  });
});

describe("normalizeInlinePathTarget", () => {
  it("keeps relative file paths as file targets", () => {
    expect(normalizeInlinePathTarget("packages/app/src/components/message.tsx")).toEqual({
      directory: "packages/app/src/components",
      file: "packages/app/src/components/message.tsx",
    });
  });

  it("resolves absolute paths under cwd back to workspace-relative paths", () => {
    expect(
      normalizeInlinePathTarget(
        "/Users/test/project/packages/app/src/components/message.tsx",
        "/Users/test/project",
      ),
    ).toEqual({
      directory: "packages/app/src/components",
      file: "packages/app/src/components/message.tsx",
    });
  });

  it("keeps absolute paths outside cwd as absolute file targets", () => {
    expect(normalizeInlinePathTarget("/tmp/message.tsx", "/Users/test/project")).toEqual({
      directory: "/tmp",
      file: "/tmp/message.tsx",
    });
  });

  it("keeps tilde paths as home-relative file targets", () => {
    expect(
      normalizeInlinePathTarget("~/.ait-server/plans/file-preview.md", "/Users/test/project"),
    ).toEqual({
      directory: "~/.ait-server/plans",
      file: "~/.ait-server/plans/file-preview.md",
    });
  });

  it("treats cwd itself as the workspace root directory", () => {
    expect(normalizeInlinePathTarget("/Users/test/project", "/Users/test/project")).toEqual({
      directory: ".",
    });
  });

  it("keeps trailing-slash paths as directories", () => {
    expect(
      normalizeInlinePathTarget("/Users/test/project/packages/app/", "/Users/test/project"),
    ).toEqual({
      directory: "packages/app",
    });
  });
});

describe("encoded filename line markers", () => {
  it.each(["docs/report.md%3A12", "docs/report.md%2812%2C4%29"])(
    "keeps encoded line syntax in the filename %s",
    (href) => {
      expect(
        parseAssistantFileLink(href, {
          workspaceRoot: "/workspace",
          decodeHref: true,
        }),
      ).toMatchObject({ path: `/workspace/${decodeURIComponent(href)}` });
      expect(
        parseAssistantFileLink(href, {
          workspaceRoot: "/workspace",
          decodeHref: true,
        })?.lineStart,
      ).toBeUndefined();
    },
  );
});

describe("malformed and blank inputs", () => {
  it("rejects line markers that cannot address a line", () => {
    expect(parseInlinePathToken("   ")).toBeNull();
    expect(parseInlinePathToken("http://example.com:8080")).toBeNull();
    expect(parseInlinePathToken('"":12')).toBeNull();
    expect(parseInlinePathToken("src/app.ts:0")).toBeNull();
    expect(parseInlinePathToken("src/app.ts:3-0")).toBeNull();
    expect(parseInlinePathToken("src/app.ts:5-3")).toBeNull();
  });

  it("returns nothing for blank links", () => {
    expect(parseFileProtocolUrl("  ")).toBeNull();
    expect(parseAssistantFileLink("  ")).toBeNull();
    expect(classifyAssistantFileLink("  ")).toBeNull();
  });

  it("needs a workspace to resolve a relative path", () => {
    expect(parseAssistantFileLink("src/app.ts", { explicitLink: true })).toBeNull();
  });

  it("resolves a link to the workspace directory itself to the workspace root", () => {
    expect(
      parseAssistantFileLink("./", { workspaceRoot: "/repo", explicitLink: true }),
    ).toMatchObject({ path: "/repo" });
  });

  it("rejects a Windows path with an inverted line range", () => {
    expect(parseAssistantFileLink("C:/repo/app.ts#L5-L2")).toBeNull();
  });

  it("normalizes blank and dot-slash inline targets", () => {
    expect(normalizeInlinePathTarget("")).toBeNull();
    expect(normalizeInlinePathTarget("  ")).toBeNull();
    expect(normalizeInlinePathTarget("./")).toEqual({ directory: "." });
  });
});

describe("isFileLookingAssistantToken", () => {
  it("accepts paths and dotfiles", () => {
    expect(isFileLookingAssistantToken("src/app.ts:12")).toBe(true);
    expect(isFileLookingAssistantToken(".env")).toBe(true);
    expect(isFileLookingAssistantToken("/etc/hosts")).toBe(true);
  });

  it("rejects text that is not a local path", () => {
    expect(isFileLookingAssistantToken("  ")).toBe(false);
    expect(isFileLookingAssistantToken("two words.ts")).toBe(false);
    expect(isFileLookingAssistantToken("app.ts?raw")).toBe(false);
    expect(isFileLookingAssistantToken("https://example.com/app.ts")).toBe(false);
    expect(isFileLookingAssistantToken("app.ts#L0")).toBe(false);
    expect(isFileLookingAssistantToken("scheme:app.ts")).toBe(false);
    expect(isFileLookingAssistantToken("README")).toBe(false);
  });
});
