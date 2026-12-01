/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient, FileReadResult } from "@ait/client/internal/daemon-client";
import type { FileVersion } from "@ait/protocol/messages";
import { useSessionStore } from "@/stores/session-store";
import type { FileEditorModel } from "./editor/model";

const SERVER = "host-a";
const ROOT = "/workspace";

interface SourceViewProps {
  content: string;
  filename: string;
  location: { path: string; lineStart?: number };
  navigationRevision: number;
  size: number;
  tooLargeMessage: string;
}

interface EditorViewProps {
  model: FileEditorModel;
  filename: string;
  vimEnabled: boolean;
  navigationRevision: number;
  onCursorChange: (position: { line: number; column: number }) => void;
  onVimModeChange: (mode: string | null) => void;
}

interface MarkdownProps {
  source: string;
  filePath: string;
  workspaceRoot?: string;
  serverId?: string;
}

const h = vi.hoisted(() => ({
  web: true,
  active: true,
  appVisible: true,
  vim: false,
  previewUrl: null as string | null,
  confirm: null as unknown as (input: unknown) => Promise<boolean>,
  published: null as unknown,
  source: null as unknown,
  editor: null as unknown,
  markdown: null as unknown,
  binary: null as unknown,
}));

vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key} ${JSON.stringify(params)}` : key,
  }),
}));
// The shared unistyles test double has no `UnistylesRuntime.getTheme`, which the pane reads.
vi.mock("react-native-unistyles", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native-unistyles")>();
  return {
    ...actual,
    UnistylesRuntime: { ...actual.UnistylesRuntime, getTheme: () => actual.useUnistyles().theme },
  };
});
vi.mock("@/components/ui/button", () => ({
  Button: (props: { children: ReactNode; onPress: () => void; loading?: boolean }) => (
    <button type="button" data-loading={String(Boolean(props.loading))} onClick={props.onPress}>
      {props.children}
    </button>
  ),
}));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <span data-testid="spinner" />,
}));
vi.mock("@/components/ui/pane-content-toolbar", () => ({
  PaneContentToolbar: (props: { children: ReactNode; testID: string }) => (
    <div data-testid={props.testID}>{props.children}</div>
  ),
}));
vi.mock("@/components/ui/segmented-control", () => ({
  SegmentedControl: (props: {
    value: string;
    testID: string;
    options: Array<{ value: string; label: string; testID: string }>;
    onValueChange: (value: string) => void;
  }) => (
    <div data-testid={props.testID} data-value={props.value}>
      {props.options.map((option) => (
        <button
          key={option.value}
          type="button"
          data-testid={option.testID}
          onClick={() => props.onValueChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("@/attachments/use-attachment-preview-url", () => ({
  useAttachmentPreviewUrl: (attachment: { id: string } | null) =>
    attachment ? h.previewUrl : null,
}));
vi.mock("@/attachments/service", () => ({
  persistAttachmentFromBytes: vi.fn(
    async (input: { id: string; mimeType: string; fileName: string }) => ({
      id: input.id,
      mimeType: input.mimeType,
      fileName: input.fileName,
      storageType: "desktop-file",
      storageKey: `/preview/${input.id}`,
      createdAt: 0,
    }),
  ),
}));
vi.mock("@/hooks/use-retained-panel-active", () => ({
  useRetainedPanelActive: () => h.active,
}));
vi.mock("@/hooks/use-app-visible", () => ({ useAppActivelyVisible: () => h.appVisible }));
vi.mock("@/constants/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/platform")>()),
  get isWeb() {
    return h.web;
  },
}));
vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({ settings: { vimKeybindings: h.vim } }),
}));
vi.mock("./binary-preview", () => ({
  FileBinaryPreview: (props: unknown) => {
    h.binary = props;
    return <div data-testid="binary-preview" />;
  },
}));
vi.mock("./html-preview", () => ({
  FileHtmlPreview: (props: { html: string; testID: string }) => (
    <div data-testid={props.testID}>{props.html}</div>
  ),
}));
vi.mock("./markdown-preview", () => ({
  FileMarkdownPreview: (props: MarkdownProps) => {
    h.markdown = props;
    return <div data-testid="markdown-preview">{props.source}</div>;
  },
}));
vi.mock("./editor/view", () => ({
  FileEditorView: (props: unknown) => {
    h.editor = props;
    return <div data-testid="file-editor" />;
  },
}));
vi.mock("./source/view", () => ({
  FileSourceView: (props: SourceViewProps) => {
    h.source = props;
    return <div data-testid="file-source">{props.content}</div>;
  },
}));
vi.mock("@/utils/confirm-dialog", () => ({
  confirmDialog: (input: unknown) => h.confirm(input),
}));
vi.mock("@/panels/panel-instance-attributes", () => ({
  usePublishPanelInstanceAttributes: (attributes: unknown) => {
    h.published = attributes;
  },
}));
vi.mock("@/components/zoomable-viewport/image", () => ({
  ZoomableImage: (props: { uri: string; testID: string }) => (
    <img data-testid={props.testID} src={props.uri} alt="" />
  ),
}));

const { FilePane } = await import("./pane");

interface FakeClient {
  file: FileReadResult | Error;
  onVersion: ((version: FileVersion) => void) | null;
  unsubscribe: ReturnType<typeof vi.fn>;
  readFile: ReturnType<typeof vi.fn>;
  subscribeFile: ReturnType<typeof vi.fn>;
  writeFile: ReturnType<typeof vi.fn>;
}

function textFile(path: string, content: string, overrides: Partial<FileReadResult> = {}) {
  const bytes = new TextEncoder().encode(content);
  return {
    bytes,
    mime: "text/plain",
    size: bytes.byteLength,
    path,
    kind: "text",
    modifiedAt: "2026-08-20T00:00:00.000Z",
    revision: "rev-1",
    ...overrides,
  } as FileReadResult;
}

function readyVersion(file: FileReadResult): FileVersion {
  return {
    status: "ready",
    cwd: ROOT,
    path: file.path,
    size: file.size,
    modifiedAt: file.modifiedAt,
    revision: file.revision,
  };
}

function createClient(file: FileReadResult | Error): FakeClient {
  const client: FakeClient = {
    file,
    onVersion: null,
    unsubscribe: vi.fn(),
    readFile: vi.fn(async () => {
      if (client.file instanceof Error) throw client.file;
      return client.file;
    }),
    subscribeFile: vi.fn(async (_target: unknown, onVersion: (version: FileVersion) => void) => {
      client.onVersion = onVersion;
      const initial: FileVersion =
        client.file instanceof Error
          ? { status: "missing", cwd: ROOT, path: "missing" }
          : readyVersion(client.file);
      return { initial, unsubscribe: client.unsubscribe };
    }),
    writeFile: vi.fn(async (input: { content: string }) => ({
      status: "ok",
      size: input.content.length,
      modifiedAt: "2026-08-21T00:00:00.000Z",
      revision: "rev-written",
    })),
  };
  return client;
}

let client: FakeClient;

/** Connects a host; `editing` makes it one that supports workspace file editing. */
function connect(file: FileReadResult | Error, editing = false): void {
  client = createClient(file);
  useSessionStore.getState().initializeSession(SERVER, client as unknown as DaemonClient);
  if (!editing) return;
  useSessionStore.setState((previous) => ({
    sessions: {
      ...previous.sessions,
      [SERVER]: {
        ...previous.sessions[SERVER]!,
        serverInfo: { features: { workspaceFileEditing: true } },
      } as (typeof previous.sessions)[string],
    },
  }));
}

function pane(path: string, props: Partial<React.ComponentProps<typeof FilePane>> = {}) {
  return (
    <FilePane
      serverId={SERVER}
      workspaceRoot={ROOT}
      location={{ path }}
      navigationRevision={1}
      {...props}
    />
  );
}

async function settle(): Promise<void> {
  // Read, preview preparation and attachment persistence each take a turn.
  for (let turn = 0; turn < 4; turn += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function open(path: string, props: Partial<React.ComponentProps<typeof FilePane>> = {}) {
  const view = render(pane(path, props));
  await settle();
  return view;
}

/** Replaces the file on disk and tells the pane's subscription about it. */
async function changeOnDisk(next: FileReadResult | Error, version?: FileVersion): Promise<void> {
  client.file = next;
  await act(async () => {
    client.onVersion!(version ?? readyVersion(next as FileReadResult));
  });
  await settle();
}

function source(): SourceViewProps {
  return h.source as SourceViewProps;
}

function editor(): EditorViewProps {
  return h.editor as EditorViewProps;
}

function bar(): HTMLElement {
  return screen.getByTestId("file-panel-bar");
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  h.web = true;
  h.active = true;
  h.appVisible = true;
  h.vim = false;
  h.previewUrl = null;
  h.confirm = vi.fn(async () => true);
  h.published = null;
  h.source = null;
  h.editor = null;
  h.markdown = null;
  h.binary = null;
});

afterEach(() => {
  cleanup();
  useSessionStore.getState().clearSession(SERVER);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("FilePane reading a file", () => {
  it("says the host is disconnected when there is no session to read through", async () => {
    await open("src/main.ts");

    expect(screen.getByTestId("workspace-file-pane").textContent).toBe(
      "workspace.terminal.hostDisconnected",
    );
  });

  it("shows a loading state, then the file's source with its size and line count", async () => {
    connect(textFile("src/main.ts", "one\ntwo\nthree"));
    const view = render(pane("src/main.ts"));

    expect(screen.getByTestId("file-preview-loading").textContent).toBe("panels.file.loading");

    await settle();

    expect(client.readFile).toHaveBeenCalledWith(
      ROOT,
      "src/main.ts",
      undefined,
      expect.any(Number),
    );
    expect(client.subscribeFile).not.toHaveBeenCalled();
    expect(source()).toMatchObject({
      content: "one\ntwo\nthree",
      filename: "src/main.ts",
      location: { path: "src/main.ts" },
      navigationRevision: 1,
      size: 13,
      tooLargeMessage: "panels.file.tooLargeToDisplay",
    });
    expect(bar().textContent).toContain("13 B");
    expect(bar().textContent).toContain('panels.file.editor.lines {"count":3}');
    expect(screen.queryByTestId("file-preview-mode")).toBeNull();
    expect(view.container.querySelector('[data-testid="file-editor"]')).toBeNull();
  });

  it.each([
    [1536, "1.5 KB"],
    [3 * 1024 * 1024, "3.0 MB"],
  ])("formats a %i byte file as %s", async (size, label) => {
    connect(textFile("notes.txt", "hello", { size }));
    await open("notes.txt");

    expect(bar().textContent).toContain(label);
  });

  it("keeps loading and reads nothing for a blank path", async () => {
    connect(textFile("src/main.ts", "one"));
    await open("   ");

    expect(screen.getByTestId("file-preview-loading")).toBeTruthy();
    expect(client.readFile).not.toHaveBeenCalled();
  });

  it.each([
    ["its tab is in the background", () => (h.active = false)],
    ["the app is not visible", () => (h.appVisible = false)],
  ])("does not read while %s", async (_name, arrange) => {
    arrange();
    connect(textFile("src/main.ts", "one"));
    await open("src/main.ts");

    expect(client.readFile).not.toHaveBeenCalled();
  });

  it("re-reads the file when its tab comes back to the foreground", async () => {
    connect(textFile("src/main.ts", "one"));
    const view = await open("src/main.ts");
    h.active = false;
    view.rerender(pane("src/main.ts"));
    await settle();
    client.file = textFile("src/main.ts", "one\ntwo", { revision: "rev-2" });

    h.active = true;
    view.rerender(pane("src/main.ts"));
    await settle();

    expect(client.readFile).toHaveBeenCalledTimes(2);
    expect(source().content).toBe("one\ntwo");
  });

  it("shows a read failure with a retry that reads again", async () => {
    connect(new Error("permission denied"));
    await open("secret.txt");

    expect(screen.getByTestId("workspace-file-pane").textContent).toContain("permission denied");
    expect(screen.queryByTestId("file-panel-bar")).toBeNull();

    client.file = textFile("secret.txt", "now readable");
    fireEvent.click(screen.getByText("common.actions.retry"));
    await settle();

    expect(client.readFile).toHaveBeenCalledTimes(2);
    expect(source().content).toBe("now readable");
  });

  it("explains that a file is too large instead of offering a retry", async () => {
    connect(new Error("File is too large to display"));
    await open("dump.sql");

    expect(screen.getByTestId("file-source-too-large").textContent).toBe(
      "panels.file.tooLargeToDisplay",
    );
    expect(screen.queryByText("common.actions.retry")).toBeNull();
  });
});

describe("FilePane previews", () => {
  it("renders Markdown and switches to its source on request", async () => {
    connect(textFile("docs/README.md", "# Title"));
    await open("docs/README.md");

    expect(screen.getByTestId("markdown-preview").textContent).toBe("# Title");
    expect(h.markdown).toMatchObject({
      source: "# Title",
      filePath: "docs/README.md",
      workspaceRoot: ROOT,
      serverId: SERVER,
    });
    expect(screen.getByTestId("file-preview-mode").getAttribute("data-value")).toBe("preview");

    fireEvent.click(screen.getByTestId("file-mode-source"));

    expect(screen.queryByTestId("markdown-preview")).toBeNull();
    expect(source().content).toBe("# Title");
    expect(screen.getByTestId("file-preview-mode").getAttribute("data-value")).toBe("source");
  });

  it("starts in source when asked to, and returns to that mode for another file", async () => {
    connect(textFile("docs/README.md", "# Title"));
    const view = await open("docs/README.md", { initialMode: "source" });
    expect(screen.getByTestId("file-source")).toBeTruthy();

    fireEvent.click(screen.getByTestId("file-mode-preview"));
    expect(screen.getByTestId("markdown-preview")).toBeTruthy();

    client.file = textFile("docs/OTHER.md", "# Other");
    view.rerender(pane("docs/OTHER.md", { initialMode: "source" }));
    await settle();

    expect(screen.queryByTestId("markdown-preview")).toBeNull();
    expect(source().content).toBe("# Other");
  });

  it("lands on the source, with no mode toggle, when a line is targeted", async () => {
    connect(textFile("docs/README.md", "# Title\n\nBody"));
    await open("docs/README.md", { location: { path: "docs/README.md", lineStart: 3 } });

    expect(screen.queryByTestId("markdown-preview")).toBeNull();
    expect(screen.queryByTestId("file-preview-mode")).toBeNull();
    expect(source().location).toEqual({ path: "docs/README.md", lineStart: 3 });
  });

  it("renders an HTML file as a document", async () => {
    connect(textFile("site/index.html", "<h1>Hi</h1>"));
    await open("site/index.html");

    expect(screen.getByTestId("file-html-preview").textContent).toBe("<h1>Hi</h1>");
    expect(screen.queryByTestId("file-source")).toBeNull();
  });

  it("shows an image once its preview has a URL", async () => {
    connect(
      textFile("logo.png", "png-bytes", {
        kind: "image",
        mime: "image/png",
      } as Partial<FileReadResult>),
    );
    const view = await open("logo.png");

    expect(screen.queryByTestId("image-file-preview")).toBeNull();
    expect(screen.getByTestId("spinner")).toBeTruthy();
    expect(bar().textContent).not.toContain("panels.file.editor.lines");

    h.previewUrl = "blob:logo";
    view.rerender(pane("logo.png"));

    expect(screen.getByTestId("image-file-preview").getAttribute("src")).toBe("blob:logo");
  });

  it("hands any other binary file to the binary preview with its attachment", async () => {
    h.previewUrl = "blob:archive";
    connect(
      textFile("build.zip", "zip-bytes", {
        kind: "binary",
        mime: "application/zip",
      } as Partial<FileReadResult>),
    );
    await open("build.zip");

    expect(screen.getByTestId("binary-preview")).toBeTruthy();
    expect(h.binary).toMatchObject({
      uri: "blob:archive",
      attachment: { mimeType: "application/zip", fileName: "build.zip" },
    });
  });
});

describe("FilePane editing", () => {
  it("opens a text file in the editor on a host that supports editing", async () => {
    h.vim = true;
    connect(textFile("src/main.ts", "one\ntwo"), true);
    await open("src/main.ts");

    expect(client.subscribeFile).toHaveBeenCalledWith(
      { cwd: ROOT, path: "src/main.ts" },
      expect.any(Function),
    );
    expect(screen.getByTestId("file-editor")).toBeTruthy();
    expect(editor()).toMatchObject({
      filename: "main.ts",
      vimEnabled: true,
      navigationRevision: 1,
    });
    expect(editor().model.getSnapshot()).toMatchObject({ content: "one\ntwo", status: "clean" });
    expect(bar().textContent).toContain("7 B");
    expect(bar().textContent).toContain("Ln 1, Col 1");
    expect(bar().textContent).toContain("NORMAL");
    expect(h.published).toMatchObject({ modified: false });
  });

  it("follows the editor's cursor and vim mode in the bar", async () => {
    connect(textFile("src/main.ts", "one\ntwo"), true);
    await open("src/main.ts");
    expect(bar().textContent).not.toContain("NORMAL");

    act(() => {
      editor().onCursorChange({ line: 2, column: 3 });
      editor().onVimModeChange("INSERT");
    });

    expect(bar().textContent).toContain("Ln 2, Col 3");
    expect(bar().textContent).toContain("INSERT");
  });

  it("marks unsaved edits, publishes them to the tab, and writes them on save", async () => {
    connect(textFile("src/main.ts", "one"), true);
    await open("src/main.ts");

    act(() => editor().model.edit("one\ntwo"));

    expect(bar().querySelector('[aria-label="panels.file.editor.unsavedChanges"]')).not.toBeNull();
    expect(bar().textContent).toContain('panels.file.editor.lines {"count":2}');
    const published = h.published as { modified: boolean; suspendPendingSave: () => () => void };
    expect(published.modified).toBe(true);

    let finishWrite: (result: unknown) => void = () => {};
    client.writeFile.mockReturnValueOnce(
      new Promise((resolve) => {
        finishWrite = resolve;
      }),
    );
    let saved: Promise<void> = Promise.resolve();
    act(() => {
      saved = editor().model.save();
    });

    expect(client.writeFile).toHaveBeenCalledWith({
      cwd: ROOT,
      path: "src/main.ts",
      content: "one\ntwo",
      expectedModifiedAt: "2026-08-20T00:00:00.000Z",
      expectedRevision: "rev-1",
    });
    expect(bar().textContent).toContain("panels.file.editor.saving");

    await act(async () => {
      finishWrite({
        status: "ok",
        size: 7,
        modifiedAt: "2026-08-21T00:00:00.000Z",
        revision: "rev-2",
      });
      await saved;
    });

    expect(bar().textContent).not.toContain("panels.file.editor.saving");
    expect((h.published as { modified: boolean }).modified).toBe(false);
  });

  it("holds back the pending autosave while the tab asks it to", async () => {
    vi.useFakeTimers();
    try {
      connect(textFile("src/main.ts", "one"), true);
      render(pane("src/main.ts"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0); // virtual time
      });
      act(() => editor().model.edit("one!"));

      const resume = (h.published as { suspendPendingSave: () => () => void }).suspendPendingSave();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000); // virtual time
      });
      expect(client.writeFile).not.toHaveBeenCalled();

      resume();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000); // virtual time
      });
      expect(client.writeFile).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports a failed save in the bar", async () => {
    connect(textFile("src/main.ts", "one"), true);
    await open("src/main.ts");
    client.writeFile.mockRejectedValueOnce(new Error("disk full"));

    act(() => editor().model.edit("one!"));
    await act(() => editor().model.save());

    expect(bar().textContent).toContain("panels.file.editor.saveFailed");
  });

  it("takes an outside change straight in while there are no local edits", async () => {
    connect(textFile("src/main.ts", "one"), true);
    await open("src/main.ts");

    await changeOnDisk(textFile("src/main.ts", "changed elsewhere", { revision: "rev-2" }));

    expect(editor().model.getSnapshot()).toMatchObject({
      content: "changed elsewhere",
      status: "clean",
    });
    expect(screen.queryByTestId("file-conflict-alert")).toBeNull();
  });

  it("raises a conflict for an outside change over local edits and can overwrite it", async () => {
    connect(textFile("src/main.ts", "one"), true);
    await open("src/main.ts");
    act(() => editor().model.edit("mine"));

    await changeOnDisk(textFile("src/main.ts", "theirs", { revision: "rev-2" }));

    const alert = screen.getByTestId("file-conflict-alert");
    expect(alert.textContent).toContain("panels.file.editor.changedOnDisk");
    expect(alert.textContent).toContain("panels.file.editor.conflictDescription");

    fireEvent.click(screen.getByText("panels.file.editor.overwrite"));
    await settle();

    expect(client.writeFile).toHaveBeenCalledWith(
      expect.objectContaining({ content: "mine", expectedRevision: "rev-2" }),
    );
    expect(screen.queryByTestId("file-conflict-alert")).toBeNull();
  });

  it("asks before reloading over local edits, and keeps them when declined", async () => {
    h.confirm = vi.fn(async () => false);
    connect(textFile("src/main.ts", "one"), true);
    await open("src/main.ts");
    act(() => editor().model.edit("mine"));
    await changeOnDisk(textFile("src/main.ts", "theirs", { revision: "rev-2" }));

    fireEvent.click(screen.getByText("panels.file.editor.reload"));
    await settle();

    expect(h.confirm).toHaveBeenCalledWith({
      title: "panels.file.editor.reloadTitle",
      message: "panels.file.editor.reloadMessage",
      confirmLabel: "panels.file.editor.reload",
      destructive: true,
    });
    expect(editor().model.getSnapshot().content).toBe("mine");

    h.confirm = vi.fn(async () => true);
    fireEvent.click(screen.getByText("panels.file.editor.reload"));
    await settle();

    expect(editor().model.getSnapshot()).toMatchObject({ content: "theirs", status: "clean" });
    expect(screen.queryByTestId("file-conflict-alert")).toBeNull();
  });

  it("says the file was deleted, keeping the editor's content and offering no actions", async () => {
    connect(textFile("src/main.ts", "one"), true);
    await open("src/main.ts");

    await changeOnDisk(new Error("File not found"), {
      status: "missing",
      cwd: ROOT,
      path: "src/main.ts",
    });

    const alert = screen.getByTestId("file-conflict-alert");
    expect(alert.textContent).toContain("panels.file.editor.deletedTitle");
    expect(alert.textContent).toContain("panels.file.editor.preservedDescription");
    expect(alert.querySelector("button")).toBeNull();
    expect(editor().model.getSnapshot().content).toBe("one");
  });

  it("reloads a recreated file without asking when there are no local edits", async () => {
    connect(textFile("src/main.ts", "one"), true);
    await open("src/main.ts");
    await changeOnDisk(new Error("File not found"), {
      status: "missing",
      cwd: ROOT,
      path: "src/main.ts",
    });
    await changeOnDisk(textFile("src/main.ts", "recreated", { revision: "rev-3" }));
    expect(screen.getByTestId("file-conflict-alert")).toBeTruthy();

    fireEvent.click(screen.getByText("panels.file.editor.reload"));
    await settle();

    expect(h.confirm).not.toHaveBeenCalled();
    expect(editor().model.getSnapshot()).toMatchObject({ content: "recreated", status: "clean" });
    expect(screen.queryByTestId("file-conflict-alert")).toBeNull();
  });

  it("offers a retry when the file can no longer be checked, and recovers through it", async () => {
    connect(textFile("src/main.ts", "one"), true);
    await open("src/main.ts");

    await changeOnDisk(new Error("stat failed"), {
      status: "error",
      cwd: ROOT,
      path: "src/main.ts",
      error: "stat failed",
    });

    const alert = screen.getByTestId("file-conflict-alert");
    expect(alert.textContent).toContain("panels.file.editor.checkFailedTitle");
    expect(screen.queryByText("panels.file.editor.reload")).toBeNull();

    client.file = textFile("src/main.ts", "one");
    fireEvent.click(screen.getByText("common.actions.retry"));
    await settle();

    expect(screen.queryByTestId("file-conflict-alert")).toBeNull();
    expect(editor().model.getSnapshot().status).toBe("clean");
  });

  it("previews an editable Markdown file from the editor's content", async () => {
    connect(textFile("docs/README.md", "# Title"), true);
    await open("docs/README.md");

    expect(screen.getByTestId("markdown-preview").textContent).toBe("# Title");
    expect(screen.queryByTestId("file-editor")).toBeNull();
    expect(bar().textContent).not.toContain("Ln 1, Col 1");

    fireEvent.click(screen.getByTestId("file-mode-source"));
    act(() => editor().model.edit("# Edited"));
    fireEvent.click(screen.getByTestId("file-mode-preview"));

    expect(screen.getByTestId("markdown-preview").textContent).toBe("# Edited");
    expect(h.markdown).toMatchObject({ workspaceRoot: ROOT });
  });

  it("stops watching the file when the pane closes", async () => {
    connect(textFile("src/main.ts", "one"), true);
    const view = await open("src/main.ts");

    view.unmount();

    expect(client.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["outside the web client", () => (h.web = false), 5],
    ["for a file over the editing limit", () => {}, 1024 * 1024 + 1],
  ])("shows read-only source %s", async (_name, arrange, size) => {
    arrange();
    connect(textFile("src/main.ts", "one", { size }), true);
    await open("src/main.ts");

    expect(screen.queryByTestId("file-editor")).toBeNull();
    expect(source().content).toBe("one");
  });
});
