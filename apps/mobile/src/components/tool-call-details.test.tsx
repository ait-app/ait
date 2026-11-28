// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolCallDetail } from "@ait/protocol/agent-types";
import { i18n } from "@/i18n/i18next";
import { ToolCallDetailsContent } from "./tool-call-details";

interface DiffViewerProps {
  diffLines: { type: string; content: string }[];
  maxHeight?: number;
  fillAvailableHeight?: boolean;
}

const diffViewer = vi.hoisted(() => ({ props: null as DiffViewerProps | null }));

// The diff viewer has its own suite; here it reports the lines it was asked to show.
vi.mock("./diff-viewer", () => ({
  DiffViewer: (props: DiffViewerProps) => {
    diffViewer.props = props;
    return (
      <pre data-testid="diff">
        {props.diffLines.map((line) => `${line.type}:${line.content}`).join("\n")}
      </pre>
    );
  },
}));

const worktreeSetup: ToolCallDetail = {
  type: "worktree_setup",
  worktreePath: "/tmp/wt",
  branchName: "feature-x",
  log: "",
  commands: [],
};

const subAgent: ToolCallDetail = {
  type: "sub_agent",
  childSessionId: "child-1",
  log: "",
};

async function renderInLanguage(language: string, detail: ToolCallDetail) {
  await i18n.changeLanguage(language);
  render(<ToolCallDetailsContent toolName="tool" detail={detail} />);
}

describe("ToolCallDetailsContent labels", () => {
  beforeEach(() => vi.stubGlobal("React", React));
  afterEach(async () => {
    cleanup();
    vi.unstubAllGlobals();
    await i18n.changeLanguage("en");
  });

  it("describes a worktree setup with no log yet in the active app language", async () => {
    await renderInLanguage("en", worktreeSetup);
    expect(screen.getByText("Preparing worktree feature-x at /tmp/wt")).toBeTruthy();
    cleanup();

    await renderInLanguage("es", worktreeSetup);
    expect(screen.getByText("Preparando el worktree feature-x en /tmp/wt")).toBeTruthy();
  });

  it("names the sub-agent session in the active app language", async () => {
    await renderInLanguage("en", subAgent);
    expect(screen.getByText("session child-1")).toBeTruthy();
    cleanup();

    await renderInLanguage("es", subAgent);
    expect(screen.getByText("sesión child-1")).toBeTruthy();
  });

  it("lists an Ait agent call's fields in the catalog order", () => {
    render(
      <ToolCallDetailsContent
        toolName="mcp__ait__create_agent"
        detail={{
          type: "unknown",
          input: {
            title: "Greeter",
            settings: { approvals: "never" },
            internal: true,
            notifyOnFinish: true,
          },
          output: null,
        }}
      />,
    );
    const labels = ["Title", "Notify on finish", "Internal", "Settings"].map((label) =>
      screen.getByText(label),
    );
    const renderedOrder = [...labels]
      .sort((left, right) =>
        left.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
      )
      .map((element) => element.textContent);
    expect(renderedOrder).toEqual(["Title", "Notify on finish", "Internal", "Settings"]);
  });

  it("lays out an unknown tool's code, text output and moved images without JSON syntax", () => {
    render(
      <ToolCallDetailsContent
        toolName="cua_repl.js"
        detail={{
          type: "unknown",
          input: { code: "await tab.goto('https://example.com')\ntext(await tab.title())" },
          output: {
            content: [
              { type: "text", text: "Script completed" },
              { type: "text", text: "[Image]" },
            ],
          },
        }}
      />,
    );
    expect(screen.getByText("Input")).toBeTruthy();
    expect(screen.getByText("Code")).toBeTruthy();
    expect(screen.getByText("Output")).toBeTruthy();
    expect(screen.getByText("Script completed")).toBeTruthy();
    expect(screen.getByText("Images shown below: 1")).toBeTruthy();
    expect(document.body.textContent).not.toContain('"code"');
    expect(document.body.textContent).not.toContain('"content"');
  });

  it("shows a skill call as a labeled field", () => {
    render(
      <ToolCallDetailsContent
        toolName="Skill"
        detail={{
          type: "unknown",
          input: { skill: "superpowers:brainstorming" },
          output: "Launching skill: superpowers:brainstorming",
        }}
      />,
    );
    expect(screen.getByText("Skill")).toBeTruthy();
    expect(screen.getByText("superpowers:brainstorming")).toBeTruthy();
    expect(screen.getByText("Launching skill: superpowers:brainstorming")).toBeTruthy();
  });
});

describe("ToolCallDetailsContent bodies", () => {
  beforeEach(() => {
    vi.stubGlobal("React", React);
    diffViewer.props = null;
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  function body(): string {
    return document.body.textContent ?? "";
  }

  it("says there is nothing to show, or shows a skeleton while the call is still loading", () => {
    const empty = render(<ToolCallDetailsContent toolName="tool" />);
    expect(body()).toBe("No additional details available");
    empty.unmount();

    const loading = render(<ToolCallDetailsContent toolName="tool" showLoadingSkeleton />);
    expect(body()).toBe("");
    expect(loading.container.firstElementChild?.children).toHaveLength(3);
  });

  it("shows a shell command as a prompt followed by its output", () => {
    render(
      <ToolCallDetailsContent
        detail={{ type: "shell", command: "ls -la\n", output: "\ntotal 0\nfile.txt" }}
      />,
    );
    expect(body()).toBe("$ ls -la\n\ntotal 0\nfile.txt");
  });

  it("shows only the prompt line for a command without output", () => {
    render(<ToolCallDetailsContent detail={{ type: "shell", command: "true" }} />);
    expect(body()).toBe("$ true");
  });

  it("shows the worktree setup log once there is one", () => {
    render(<ToolCallDetailsContent detail={{ ...worktreeSetup, log: "\n$ npm ci\nadded 3" }} />);
    expect(body()).toBe("$ npm ci\nadded 3");
  });

  it("lists a sub-agent's tool activity above the rest of its log", () => {
    render(
      <ToolCallDetailsContent
        detail={{
          type: "sub_agent",
          childSessionId: "child-1",
          subAgentType: "explorer",
          description: "Find the bug",
          log: "\n[read_file] src/a.ts\n\n[shell.exec]\nThinking about the fix\n[] not an action",
        }}
      />,
    );
    expect(screen.getByText("Read File")).toBeTruthy();
    expect(screen.getByText("src/a.ts")).toBeTruthy();
    expect(screen.getByText("Shell Exec")).toBeTruthy();
    expect(screen.getByText(/Thinking about the fix/).textContent).toBe(
      "Thinking about the fix\n[] not an action",
    );
    // The type and description only stand in while there is no activity.
    expect(body()).not.toContain("explorer: Find the bug");
  });

  it("describes a sub-agent by type and description until it reports activity", () => {
    const describe = (detail: Partial<Extract<ToolCallDetail, { type: "sub_agent" }>>) => {
      cleanup();
      render(<ToolCallDetailsContent detail={{ type: "sub_agent", log: "", ...detail }} />);
      return body();
    };
    expect(describe({ subAgentType: "explorer", description: "Find the bug" })).toBe(
      "explorer: Find the bug",
    );
    expect(describe({ subAgentType: "explorer" })).toBe("explorer");
    expect(describe({ description: "Find the bug" })).toBe("Find the bug");
    expect(describe({})).toBe("Sub-agent activity");
    // Actions alone need no fallback line.
    expect(describe({ subAgentType: "explorer", log: "[grep] TODO" })).toBe("GrepTODO");
  });

  it("builds an edit's diff from the old and new text, or from a unified diff", () => {
    const edit = render(
      <ToolCallDetailsContent
        detail={{ type: "edit", filePath: "notes.txt", oldString: "one\ntwo", newString: "one\n2" }}
        maxHeight={120}
      />,
    );
    const lines = diffViewer.props?.diffLines.map((line) => `${line.type}:${line.content}`) ?? [];
    expect(lines).toContain("remove:-two");
    expect(lines).toContain("add:+2");
    expect(diffViewer.props).toMatchObject({ maxHeight: 120, fillAvailableHeight: false });
    edit.unmount();

    render(
      <ToolCallDetailsContent
        detail={{
          type: "edit",
          filePath: "notes.txt",
          unifiedDiff: "@@ -1,2 +1,2 @@\n one\n-two\n+deux",
        }}
        fillAvailableHeight
      />,
    );
    const unified = diffViewer.props?.diffLines.map((line) => `${line.type}:${line.content}`) ?? [];
    expect(unified).toContain("remove:-two");
    expect(unified).toContain("add:+deux");
    expect(diffViewer.props).toMatchObject({ maxHeight: undefined, fillAvailableHeight: true });
  });

  it("shows written and read file content, numbering read lines from their offset", () => {
    const write = render(
      <ToolCallDetailsContent
        detail={{ type: "write", filePath: "notes.txt", content: "hello\nworld" }}
      />,
    );
    expect(body()).toContain("hello");
    expect(body()).toContain("world");
    write.unmount();

    const emptyWrite = render(
      <ToolCallDetailsContent detail={{ type: "write", filePath: "notes.txt", content: "" }} />,
    );
    expect(body()).toBe("");
    emptyWrite.unmount();

    render(
      <ToolCallDetailsContent
        detail={{
          type: "read",
          filePath: "src/a.ts",
          content: "const a = 1;\nconst b = 2;",
          offset: 41,
        }}
      />,
    );
    expect(body()).toContain("const");
    expect(body()).toContain("41");
    expect(body()).toContain("42");
  });

  it("has nothing to show for a read without content", () => {
    render(<ToolCallDetailsContent detail={{ type: "read", filePath: "src/a.ts" }} />);
    expect(body()).toBe("No additional details available");
  });

  it("shows each kind of search result in its own section", () => {
    const { container } = render(
      <ToolCallDetailsContent
        detail={{
          type: "search",
          query: "needle",
          content: "src/a.ts:3: needle",
          filePaths: ["src/a.ts", "src/b.ts"],
          webResults: [
            { title: "Needle docs", url: "https://example.com/docs" },
            { title: "Needle blog", url: "https://example.com/blog" },
          ],
          annotations: ["first note", "second note"],
        }}
      />,
    );
    expect(container.firstElementChild?.children).toHaveLength(4);
    expect(screen.getByText("src/a.ts:3: needle")).toBeTruthy();
    expect(screen.getByText(/src\/b\.ts/).textContent).toBe("src/a.ts\nsrc/b.ts");
    expect(screen.getByText(/Needle docs/).textContent).toBe(
      "Needle docs\nhttps://example.com/docs\n\nNeedle blog\nhttps://example.com/blog",
    );
    expect(screen.getByText(/first note/).textContent).toBe("first note\n\nsecond note");
  });

  it("has nothing to show for a search that found nothing", () => {
    render(<ToolCallDetailsContent detail={{ type: "search", query: "needle" }} />);
    expect(body()).toBe("No additional details available");
  });

  it("shows a fetched URL above its result", () => {
    const withResult = render(
      <ToolCallDetailsContent
        detail={{ type: "fetch", url: "https://example.com", result: "Example Domain" }}
      />,
    );
    expect(body()).toBe("https://example.com\n\nExample Domain");
    withResult.unmount();

    render(<ToolCallDetailsContent detail={{ type: "fetch", url: "https://example.com" }} />);
    expect(body()).toBe("https://example.com");
  });

  it("shows plain text details and an unknown tool's bare text input as prose", () => {
    const plain = render(<ToolCallDetailsContent detail={{ type: "plain_text", text: "Done." }} />);
    expect(body()).toBe("Done.");
    plain.unmount();

    const emptyPlain = render(<ToolCallDetailsContent detail={{ type: "plain_text", text: "" }} />);
    expect(body()).toBe("No additional details available");
    emptyPlain.unmount();

    render(
      <ToolCallDetailsContent
        toolName="note"
        detail={{ type: "unknown", input: "remember this", output: null }}
      />,
    );
    expect(body()).toBe("remember this");
  });

  it("appends the error below the details, and shows it alone when there are none", () => {
    const withDetail = render(
      <ToolCallDetailsContent
        detail={{ type: "shell", command: "false" }}
        errorText="exit status 1"
      />,
    );
    expect(body()).toBe("$ falseErrorexit status 1");
    withDetail.unmount();

    render(<ToolCallDetailsContent errorText="tool crashed" showLoadingSkeleton />);
    expect(body()).toBe("Errortool crashed");
  });
});
