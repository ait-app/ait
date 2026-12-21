/** @vitest-environment jsdom */
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MarkdownRenderer } from "./renderer";
import { PENDING_MARKDOWN_IMAGE } from "./source";

interface EngineProps {
  markdown: string;
  onLinkPress: (event: { url: string; sourceType?: string }) => void;
  onImagePress: (event: { url: string }) => void;
  renderers?: unknown;
  linkRecognition?: unknown;
}

const env = vi.hoisted(() => ({
  web: false,
  engines: [] as EngineProps[],
  environment: {} as {
    onOpenWorkspaceFile?: () => void;
    client?: { readFile?: (cwd: string, path: string) => Promise<unknown> };
    workspaceRoot?: string;
    serverId?: string;
  },
  canResolveFile: vi.fn((_source: unknown) => false),
  open: vi.fn(),
  sourceContext: null as null | Record<string, unknown>,
}));

vi.mock("@/constants/platform", () => ({
  get isWeb() {
    return env.web;
  },
  get isNative() {
    return !env.web;
  },
}));
// The native engine renders through a platform view; stand in with one that shows its source.
vi.mock("react-native-enriched-markdown", () => ({
  EnrichedMarkdownText: (props: EngineProps) => {
    env.engines.push(props);
    return <div data-testid="engine">{props.markdown}</div>;
  },
}));
vi.mock("./renderers", () => ({ WEB_RENDERERS: { web: true } }));
vi.mock("./images", () => ({
  useMarkdownSource: (text: string, context: Record<string, unknown>) => {
    env.sourceContext = context;
    return {
      markdown: text,
      imageSources: {},
      linkRecognition: "recognition",
      linkSource: (url: string, sourceType?: string) => ({ url, sourceType }),
    };
  },
}));
vi.mock("./fence/mermaid", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./fence/mermaid")>()),
  MermaidFence: ({ code }: { code: string }) => <div data-testid="mermaid">{code}</div>,
}));
vi.mock("@/assistant-file-links", () => ({
  useAssistantFileLinkEnvironment: () => env.environment,
  useAssistantFileLinkActions: () => ({ canResolveFile: env.canResolveFile, open: env.open }),
}));
vi.mock("@/components/attachment-lightbox", () => ({
  AttachmentLightbox: ({ source, onClose }: { source: { uri: string }; onClose: () => void }) => (
    <button type="button" data-testid="lightbox" onClick={onClose}>
      {source.uri}
    </button>
  ),
}));

function engines(): string[] {
  return screen.queryAllByTestId("engine").map((node) => node.textContent ?? "");
}

function lastEngine(): EngineProps {
  const engine = env.engines.at(-1);
  if (!engine) throw new Error("The markdown engine never rendered");
  return engine;
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  env.web = false;
  env.engines = [];
  env.environment = {};
  env.sourceContext = null;
  env.canResolveFile.mockReturnValue(false);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("MarkdownRenderer", () => {
  it("leaves Codex references literal outside assistant messages", () => {
    const text = '\uE200visualize\uE202{"path":"/repo/example.html"}\uE201';
    const readFile = vi.fn();
    render(<MarkdownRenderer text={text} client={{ readFile }} workspaceRoot="/repo" />);
    expect(engines()).toEqual([text]);
    expect(readFile).not.toHaveBeenCalled();
  });

  it("shows the full path when no file opener is available", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MarkdownRenderer
          allowVisualizations
          text={'\uE200visualize\uE202{"path":"/repo/scene.html","title":"Scene"}\uE201'}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByText("/repo/scene.html")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("uses file links for missing, non-text, oversized and unrelated HTML files", async () => {
    const onOpenWorkspaceFile = vi.fn();
    env.environment = { onOpenWorkspaceFile };
    const readFile = vi
      .fn()
      .mockRejectedValueOnce(new Error("File unavailable"))
      .mockResolvedValueOnce({ kind: "binary", bytes: new Uint8Array(4) })
      .mockResolvedValueOnce({ kind: "text", size: 1024 * 1024 + 1, bytes: new Uint8Array(4) });
    const files = [
      "/repo/missing.html",
      "/repo/binary.html",
      "/repo/large.html",
      "/other/link.html",
    ];
    const text = files
      .map((path) => "\uE200visualize\uE202" + JSON.stringify({ path }) + "\uE201")
      .join("\n");
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MarkdownRenderer
          allowVisualizations
          text={text}
          client={{ readFile }}
          workspaceRoot="/repo"
        />
      </QueryClientProvider>,
    );
    const link = await screen.findByText("missing.html");
    expect(await screen.findByText("binary.html")).toBeTruthy();
    expect(await screen.findByText("large.html")).toBeTruthy();
    expect(screen.getByText("link.html")).toBeTruthy();
    expect(screen.queryByTestId("assistant-visualization")).toBeNull();
    expect(readFile).toHaveBeenCalledTimes(3);
    expect(readFile).toHaveBeenCalledWith("/repo", "/repo/missing.html", undefined, 1024 * 1024);
    act(() => link.click());
    expect(onOpenWorkspaceFile).toHaveBeenCalledWith(
      { raw: "/repo/missing.html", path: "/repo/missing.html" },
      "preferred",
    );
  });

  it("renders settled text as one engine pass with recognised links", () => {
    render(<MarkdownRenderer text={"# Title\n\nBody"} />);

    expect(engines()).toEqual(["# Title\n\nBody"]);
    expect(lastEngine().linkRecognition).toBe("recognition");
    expect(lastEngine().renderers).toBeUndefined();
  });

  it("splits streaming text on native so completed blocks are not re-parsed", () => {
    render(<MarkdownRenderer streaming text={"First.\n\nSecond.\n\nThird, still arriv"} />);

    expect(engines()).toEqual(["First.\n\n", "Second.\n\nThird, still arriv"]);
  });

  it("keeps streaming text whole when no block has closed yet", () => {
    render(<MarkdownRenderer streaming text="Only one line so far" />);

    expect(engines()).toEqual(["Only one line so far"]);
  });

  it("keeps streaming text whole on web, which renders with its own renderers", () => {
    env.web = true;
    render(
      <MarkdownRenderer
        streaming
        text={"First paragraph.\n\nSecond\n\n```mermaid\ngraph TD\n```\n"}
      />,
    );

    expect(engines()).toEqual(["First paragraph.\n\nSecond\n\n```mermaid\ngraph TD\n```\n"]);
    expect(screen.queryByTestId("mermaid")).toBeNull();
    expect(lastEngine().renderers).toEqual({ web: true });
  });

  it("hands mermaid fences to the diagram renderer on native", () => {
    render(<MarkdownRenderer text={"Before\n\n```mermaid\ngraph TD; A-->B\n```\n\nAfter"} />);

    expect(screen.getByTestId("mermaid").textContent).toBe("graph TD; A-->B");
    expect(engines().map((text) => text.trim())).toEqual(["Before", "After"]);
  });

  it("opens a link through the caller when it does not name a workspace file", () => {
    const onLinkPress = vi.fn();
    render(<MarkdownRenderer text="[site](https://example.com)" onLinkPress={onLinkPress} />);

    act(() => lastEngine().onLinkPress({ url: "https://example.com", sourceType: "link" }));

    expect(onLinkPress).toHaveBeenCalledExactlyOnceWith("https://example.com");
    expect(env.open).not.toHaveBeenCalled();
  });

  it("opens a workspace file link itself, even when the caller handles links", () => {
    env.canResolveFile.mockReturnValue(true);
    const onLinkPress = vi.fn();
    render(<MarkdownRenderer text="[file](src/a.ts)" onLinkPress={onLinkPress} />);

    act(() => lastEngine().onLinkPress({ url: "src/a.ts", sourceType: "link" }));

    expect(env.open).toHaveBeenCalledExactlyOnceWith(
      { url: "src/a.ts", sourceType: "link" },
      "preferred",
    );
    expect(onLinkPress).not.toHaveBeenCalled();
  });

  it("opens every link itself when the caller has no link handler", () => {
    render(<MarkdownRenderer text="[site](https://example.com)" />);

    act(() => lastEngine().onLinkPress({ url: "https://example.com" }));

    expect(env.open).toHaveBeenCalledOnce();
  });

  it("shows a pressed image in the lightbox, but not one still loading", () => {
    render(<MarkdownRenderer text="![a](a.png)" />);

    act(() => lastEngine().onImagePress({ url: PENDING_MARKDOWN_IMAGE }));
    expect(screen.queryByTestId("lightbox")).toBeNull();

    act(() => lastEngine().onImagePress({ url: "blob:image" }));
    expect(screen.getByTestId("lightbox").textContent).toBe("blob:image");

    act(() => screen.getByTestId("lightbox").click());
    expect(screen.queryByTestId("lightbox")).toBeNull();
  });

  it("reads images through the file link environment's client unless one is given", async () => {
    const readFile = vi.fn(async () => "bytes");
    env.environment = { client: { readFile }, workspaceRoot: "/repo", serverId: "host" };
    const { rerender } = render(<MarkdownRenderer text="text" filePath="docs/a.md" />);

    const context = env.sourceContext as {
      client: { readFile: (cwd: string, path: string) => Promise<unknown> };
    };
    expect(env.sourceContext).toMatchObject({
      workspaceRoot: "/repo",
      serverId: "host",
      filePath: "docs/a.md",
    });
    await expect(context.client.readFile("/repo", "a.png")).resolves.toBe("bytes");
    expect(readFile).toHaveBeenCalledWith("/repo", "a.png");

    const own = { readFile: vi.fn() };
    rerender(<MarkdownRenderer text="text" client={own} />);
    expect(env.sourceContext?.client).toBe(own);

    env.environment = {};
    rerender(<MarkdownRenderer text="other" />);
    expect(env.sourceContext?.client).toBeUndefined();
  });
});
