// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { View } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ForgeSearchItem } from "@ait/protocol/messages";
import { AssistantFileLinkResolverProvider } from "@/assistant-file-links";
import { checkoutStatusQueryKey } from "@/git/query-keys";
import { forgeSearchQueryKey } from "@/git/use-forge-search-query";
import { WEB_RENDERERS } from "./renderers.web";

vi.mock("@/constants/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/platform")>()),
  isWeb: true,
}));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => false,
}));
vi.mock("@/hooks/use-hover-safe-zone", () => ({ useHoverSafeZone: () => undefined }));
// Code blocks hand off to the highlighter or the diagram renderer; stand in for both.
vi.mock("./fence/mermaid", () => ({
  MermaidFence: ({ code }: { code: string }) => <div data-testid="mermaid">{code}</div>,
}));
vi.mock("@/components/highlighted-code-block", () => ({
  HighlightedCodeBlock: ({ code, language }: { code: string; language?: string }) => (
    <pre data-testid="highlighted" data-language={language}>
      {code}
    </pre>
  ),
}));
vi.mock("@/hooks/use-is-local-daemon", () => ({ useIsLocalDaemon: () => false }));
// No host is connected, so the card can only show what a search already left in the cache.
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => null,
  useHostRuntimeIsConnected: () => false,
}));
vi.mock("@/components/ui/floating", async () => {
  const { forwardRef } = await import("react");
  const { View: RNView } = await import("react-native");
  return {
    FloatingSurface: forwardRef<View, React.ComponentProps<typeof RNView>>(
      function FloatingSurface(props, ref) {
        return <RNView ref={ref} testID={props.testID} children={props.children} />;
      },
    ),
  };
});

const SERVER_ID = "server";
const CWD = "/repo";
const OPEN_DELAY_MS = 350;
const PULL_REQUEST: ForgeSearchItem = {
  kind: "change_request",
  forge: "github",
  number: 795,
  title: "Show questionnaires one step at a time",
  url: "https://github.com/acme/app/pull/795",
  state: "merged",
  body: null,
  labels: [],
  projectPath: "acme/app",
  author: "octocat",
  additions: 963,
  deletions: 354,
  changedFiles: 15,
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function renderLink(url: string): HTMLElement {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(checkoutStatusQueryKey(SERVER_ID, CWD), {
    isGit: true,
    remoteUrl: "git@github.com:acme/app.git",
  });
  client.setQueryData(
    forgeSearchQueryKey(SERVER_ID, CWD, "795", ["change_request"], "github", "all"),
    { items: [PULL_REQUEST], authState: "authenticated", error: null, requestId: "search" },
  );
  const Link = WEB_RENDERERS.link!;
  render(
    <QueryClientProvider client={client}>
      <AssistantFileLinkResolverProvider serverId={SERVER_ID} workspaceRoot={CWD}>
        <p>
          <Link link={{ url }} anchorProps={{ href: url }}>
            the link
          </Link>
        </p>
      </AssistantFileLinkResolverProvider>
    </QueryClientProvider>,
  );
  return screen.getByText("the link");
}

function movePointer(link: HTMLElement, type: "pointerover" | "pointerout") {
  act(() => {
    fireEvent(link, new Event(type, { bubbles: true }));
  });
}

function rest(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

function card(): HTMLElement | null {
  return screen.queryByTestId("forge-link-card");
}

describe("a link to an issue or change request", () => {
  it("shows what it points at once the pointer rests on it, and puts it away after", () => {
    vi.useFakeTimers();
    const link = renderLink("https://github.com/acme/app/pull/795/files");

    movePointer(link, "pointerover");
    rest(OPEN_DELAY_MS - 1);
    expect(card()).toBeNull();
    rest(1);

    const text = card()!.textContent!;
    expect(text).toContain(PULL_REQUEST.title);
    expect(text).toContain("acme/app #795");
    expect(text).toContain("octocat");
    expect(text).toContain("+963");
    expect(text).toContain("-354");
    expect(screen.getByTestId("forge-link-card-state-merged")).toBeTruthy();

    movePointer(link, "pointerout");
    rest(200);
    expect(card()).toBeNull();
  });

  it("opens nothing for a pointer that only crosses it", () => {
    vi.useFakeTimers();
    const link = renderLink("https://github.com/acme/app/pull/795");

    movePointer(link, "pointerover");
    rest(OPEN_DELAY_MS - 50);
    movePointer(link, "pointerout");
    rest(1_000);
    expect(card()).toBeNull();
  });

  it.each(["https://github.com/other/repo/pull/795", "https://example.com/docs"])(
    "stays an ordinary link when it is %s, which the workspace cannot look up",
    (url) => {
      vi.useFakeTimers();
      const link = renderLink(url);

      movePointer(link, "pointerover");
      rest(1_000);
      expect(card()).toBeNull();
      expect(screen.queryByTestId("forge-link-hover-card")).toBeNull();
    },
  );
});

describe("web code blocks", () => {
  it("draws a mermaid fence as a diagram and anything else as highlighted code", () => {
    const CodeBlock = WEB_RENDERERS.codeBlock!;
    render(
      <>
        <CodeBlock code="graph TD; A-->B" language="Mermaid" />
        <CodeBlock code="const a = 1;" language="ts" />
      </>,
    );

    expect(screen.getByTestId("mermaid").textContent).toBe("graph TD; A-->B");
    expect(screen.getByTestId("highlighted").textContent).toBe("const a = 1;");
    expect(screen.getByTestId("highlighted").getAttribute("data-language")).toBe("ts");
  });
});

describe("a plain link", () => {
  it("underlines itself while the pointer is over it", () => {
    const link = renderLink("https://example.com/docs").closest("a")!;
    expect(link.style.textDecoration).toBe("");

    fireEvent.mouseEnter(link);
    expect(link.style.textDecoration).toBe("underline");
    fireEvent.mouseLeave(link);
    expect(link.style.textDecoration).toBe("");
  });
});

describe("a file link", () => {
  const TOOLTIP_DELAY_MS = 400;

  it("puts its path away once clicked, as the file opens elsewhere and no pointer leaves it", () => {
    vi.useFakeTimers();
    const link = renderLink("/repo/docs/policy/documentation.md");
    const anchor = link.closest("a")!;
    // The click opens the file in another tab, so the anchor's own handler may end the event.
    anchor.addEventListener("click", (event) => event.stopPropagation());

    fireEvent.mouseEnter(anchor);
    rest(TOOLTIP_DELAY_MS);
    expect(screen.queryByText("docs/policy/documentation.md")).not.toBeNull();

    fireEvent.click(anchor);
    expect(screen.queryByText("docs/policy/documentation.md")).toBeNull();
  });
});
