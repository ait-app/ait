/** @vitest-environment jsdom */
import React, { type ComponentProps, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSnapshotPayload, ManagedMcpServer } from "@ait/protocol/messages";
import type { ComposerAttachment } from "@/attachments/types";
import {
  buildDraftWorkspaceAttachmentScopeKey,
  resetWorkspaceAttachmentsStore,
  useWorkspaceAttachmentsStore,
} from "@/attachments/workspace-attachments-store";
import { ComposerEditingSession } from "@/composer/editing-session";
import "@/i18n/i18next";
import { useCreateFlowStore } from "@/stores/create-flow-store";
import { useWorkspaceDraftSubmissionStore } from "@/stores/workspace-draft-submission-store";
import { WorkspaceDraftAgentTab } from "./workspace-tab";

const SERVER = "server-1";
const WORKSPACE = "workspace-1";
const TAB = "tab-1";
const DRAFT = "draft-1";

const h = vi.hoisted(() => ({
  client: null as unknown,
  workspace: null as {
    workspaceDirectory: string;
    id: string;
    projectId: string;
    sandbox?: "worktree_writes";
    readOnly?: boolean;
  } | null,
  servers: [] as ManagedMcpServer[],
  draftInput: null as unknown,
  draftInputArgs: null as unknown,
  composer: null as unknown,
  stream: null as unknown,
  commandCenter: null as unknown,
  compact: false,
  containerBelow: false,
  editingSession: null as unknown,
  openWorkspaceChanges: null as unknown as (input: unknown) => void,
}));

vi.mock("@/composer", () => ({
  Composer: (props: unknown) => {
    h.composer = props;
    return <div data-testid="composer" />;
  },
}));
vi.mock("@/composer/draft/input-draft", () => ({
  useAgentInputDraft: (args: unknown) => {
    h.draftInputArgs = args;
    return h.draftInput;
  },
}));
vi.mock("@/composer/editing-session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/composer/editing-session")>()),
  useComposerEditingSession: () => h.editingSession,
}));
vi.mock("@/agent-stream/view", () => ({
  AgentStreamView: (props: { streamItems: { text?: string }[] }) => {
    h.stream = props;
    return (
      <div data-testid="agent-stream">{props.streamItems.map((item) => item.text).join("|")}</div>
    );
  },
}));
vi.mock("@/components/btw-conversation", () => ({
  BtwConversation: (props: { topic: { question: string } }) => (
    <div data-testid="side-conversation">{props.topic.question}</div>
  ),
}));
vi.mock("@/components/file-drop/file-drop-zone", () => ({
  FileDropZone: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("@/runtime/host-runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/runtime/host-runtime")>()),
  useHosts: () => [{ serverId: SERVER, label: "Mac mini" }],
  useHostRuntimeClient: () => h.client,
}));
vi.mock("@/hooks/use-mcp-servers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-mcp-servers")>()),
  useMcpServers: (id: string) => ({ isEnabled: id === SERVER, data: { servers: h.servers } }),
}));
vi.mock("@/stores/session-store-hooks", () => ({
  useWorkspaceFields: (
    _serverId: string,
    _workspaceId: string,
    project: (workspace: { workspaceDirectory: string; id: string }) => unknown,
  ) => (h.workspace ? project(h.workspace) : null),
}));
vi.mock("@/command-center/agent-control-registration", () => ({
  useAgentControlCommandCenterActions: (input: unknown) => {
    h.commandCenter = input;
  },
}));
vi.mock("@/attachments/encode-images", () => ({ encodeImages: async () => [] }));
vi.mock("@/workspace-tabs/open-supporting-view", () => ({
  openWorkspaceChanges: (input: unknown) => h.openWorkspaceChanges(input),
}));
vi.mock("@/hooks/use-settings", () => ({
  useSettings: (selector: (settings: { openInSidePane: string }) => unknown) =>
    selector({ openInSidePane: "side" }),
}));
vi.mock("@/hooks/use-container-width", () => ({
  useContainerWidthBelow: () => ({ onLayout: () => undefined, isBelow: h.containerBelow }),
}));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => h.compact,
}));

interface ComposerProps {
  computerUse?: import("@/composer/computer-use").DraftComputerUseControl;
  managedMcp?: import("@/composer/draft/managed-mcp").DraftMcpServers;
  agentId: string;
  serverId: string;
  workspaceId: string;
  isPaneFocused: boolean;
  isSubmitLoading: boolean;
  autoFocus: boolean;
  autoFocusKey: string;
  cwd: string;
  isCompactLayout: boolean;
  attachmentScopeKeys: string[];
  agentControls: { disabled: boolean; onDropdownClose: () => void; features?: unknown[] };
  onSubmitMessage: (payload: {
    text: string;
    attachments: ComposerAttachment[];
    cwd: string;
  }) => Promise<void>;
  onCreateVoiceAgent: () => Promise<string | null>;
  onFocusInput: (focus: () => void) => void;
  onOpenWorkspaceAttachment: (attachment: unknown) => void;
}

function composer(): ComposerProps {
  return h.composer as ComposerProps;
}

function composerState(overrides: Record<string, unknown> = {}) {
  return {
    computerUseAvailable: true,
    selectedProvider: "claude",
    providerDefinitions: [{ id: "claude" }],
    availableThinkingOptions: [{ id: "low", label: "Low" }],
    selectedThinkingOptionId: "low",
    modeOptions: [{ id: "default", label: "Default" }],
    selectedMode: "stale-mode",
    setModeFromUser: vi.fn(),
    agentControls: {
      features: [
        { type: "toggle", id: "web_search", label: "Web search", value: false },
        { type: "toggle", id: "modelRole.worker", label: "Worker", value: false },
      ],
      onSetFeature: vi.fn(),
      onSelectThinkingOption: vi.fn(),
      onSelectProviderAndModel: vi.fn(),
    },
    workingDir: "/repo",
    isModelLoading: false,
    effectiveModelId: "sonnet",
    effectiveThinkingOptionId: "low",
    availableModels: [{ id: "sonnet" }],
    featureValues: { web_search: false },
    modelPreset: null,
    modelSelectorProviders: [{ id: "claude" }],
    commandDraftConfig: { provider: "claude", cwd: "/repo" },
    persistFormPreferences: vi.fn(async () => undefined),
    ...overrides,
  };
}

function draftInput(overrides: Record<string, unknown> = {}) {
  return {
    composerState: composerState(),
    isHydrated: true,
    clear: vi.fn(),
    replaceText: vi.fn(),
    setAttachments: vi.fn(),
    editText: vi.fn(),
    textSource: { getSnapshot: () => "", subscribe: () => () => undefined },
    textReplacement: { kind: "initial", key: "initial", text: "" },
    attachments: [],
    attachmentFocusRequestId: 3,
    ...overrides,
  };
}

function snapshot(id = "agent-9"): AgentSnapshotPayload {
  return { id, provider: "claude", cwd: "/repo" } as unknown as AgentSnapshotPayload;
}

type TabProps = ComponentProps<typeof WorkspaceDraftAgentTab>;

function mount(overrides: Partial<TabProps> = {}) {
  const onCreated = vi.fn();
  const onOpenWorkspaceFile = vi.fn();
  const element = (next: Partial<TabProps> = {}) => (
    <WorkspaceDraftAgentTab
      serverId={SERVER}
      workspaceId={WORKSPACE}
      tabId={TAB}
      draftId={DRAFT}
      isPaneFocused
      onCreated={onCreated}
      onOpenWorkspaceFile={onOpenWorkspaceFile}
      {...overrides}
      {...next}
    />
  );
  const view = render(element());
  return { onCreated, rerender: (next: Partial<TabProps> = {}) => view.rerender(element(next)) };
}

function createAgentMock(): ReturnType<typeof vi.fn> {
  return (h.client as { createAgent: ReturnType<typeof vi.fn> }).createAgent;
}

function pendingSubmission(overrides: Record<string, unknown> = {}) {
  return {
    serverId: SERVER,
    workspaceId: WORKSPACE,
    draftId: DRAFT,
    text: "start from the picker",
    attachments: [] as ComposerAttachment[],
    cwd: "/repo/worktree",
    provider: "codex",
    clientMessageId: "picker-message",
    timestamp: 1_700_000_000_000,
    ...overrides,
  };
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  h.client = { createAgent: vi.fn(async () => snapshot()) };
  h.workspace = { workspaceDirectory: "/repo", id: WORKSPACE, projectId: "project" };
  h.servers = [];
  h.draftInput = draftInput();
  h.draftInputArgs = null;
  h.composer = null;
  h.stream = null;
  h.commandCenter = null;
  h.compact = false;
  h.containerBelow = false;
  h.editingSession = new ComposerEditingSession();
  h.openWorkspaceChanges = vi.fn();
});

afterEach(() => {
  cleanup();
  useCreateFlowStore.setState({ pendingByDraftId: {} });
  useWorkspaceDraftSubmissionStore.setState({
    pendingByDraftId: {},
    setupByDraftId: {},
    creationByDraftId: {},
    workspaceCreationByDraftId: {},
  });
  resetWorkspaceAttachmentsStore();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("WorkspaceDraftAgentTab", () => {
  const server: ManagedMcpServer = {
    id: "one",
    name: "Documentation",
    type: "http",
    endpoint: "example.test",
    secretKeys: ["Authorization"],
    scope: { mode: "all", projectIds: [] },
    providers: ["claude", "codex"],
  };

  it("applies project scope and sends only managed server overrides alongside Cua", async () => {
    h.servers = [
      server,
      { ...server, id: "two", scope: { mode: "all", projectIds: ["project"] } },
      { ...server, id: "three", scope: { mode: "only", projectIds: ["project"] } },
      { ...server, id: "four", scope: { mode: "only", projectIds: ["other"] } },
      { ...server, id: "five", scope: { mode: "manual", projectIds: [] } },
      { ...server, id: "six", providers: ["codex"] },
    ];
    mount();
    expect(composer().managedMcp?.items.map((item) => item.enabled)).toEqual([
      true,
      false,
      true,
      false,
      false,
      false,
    ]);
    expect(composer().managedMcp?.overrides).toBeUndefined();
    act(() => composer().managedMcp?.toggle("one"));
    act(() => composer().managedMcp?.toggle("five"));
    act(() => composer().managedMcp?.toggle("six"));
    act(() => composer().computerUse?.setEnabled(true));
    await act(async () => {
      await composer().onSubmitMessage({ text: "Inspect", attachments: [], cwd: "/repo" });
    });
    const request = createAgentMock().mock.calls[0][0];
    expect(request.labels).toEqual({
      "ait.mcp.overrides": JSON.stringify({ one: false, five: true }),
    });
    expect(Object.keys(request.config.mcpServers)).toEqual(["cua-driver"]);
    expect(JSON.stringify(request)).not.toContain("example.test");
  });

  it("resets overrides, scopes them to the draft and drops incompatible or deleted servers", () => {
    h.servers = [server];
    const { rerender } = mount();
    const toggle = () => act(() => composer().managedMcp?.toggle("one"));
    toggle();
    rerender({ isPaneFocused: false });
    rerender({ isPaneFocused: true });
    expect(composer().managedMcp?.overrides).toEqual({ one: false });
    toggle();
    expect(composer().managedMcp?.overrides).toBeUndefined();
    toggle();
    act(() => composer().managedMcp?.reset());
    expect(composer().managedMcp?.overrides).toBeUndefined();
    toggle();
    rerender({ draftId: "other" });
    expect(composer().managedMcp?.overrides).toBeUndefined();
    rerender({ serverId: "shared:guest" });
    expect(composer().managedMcp).toBeUndefined();
    h.draftInput = draftInput({ composerState: composerState({ selectedProvider: "omp" }) });
    rerender();
    expect(composer().managedMcp?.items[0]).toMatchObject({ available: false, enabled: false });
    expect(composer().managedMcp?.overrides).toBeUndefined();
    h.draftInput = draftInput();
    h.servers = [{ ...server, id: "replacement" }];
    rerender();
    expect(composer().managedMcp?.overrides).toBeUndefined();
    h.servers = [];
    rerender();
    expect(composer().managedMcp).toBeUndefined();
  });

  it.each([{ sandbox: "worktree_writes" }, { readOnly: true }] as const)(
    "hides managed servers in a confined workspace %o",
    async (confinement) => {
      h.servers = [server];
      h.workspace = {
        id: WORKSPACE,
        workspaceDirectory: "/repo",
        projectId: "project",
        ...confinement,
      };
      mount();
      expect(composer().managedMcp).toBeUndefined();
      await act(async () => {
        await composer().onSubmitMessage({ text: "Inspect", attachments: [], cwd: "/repo" });
      });
      expect(createAgentMock().mock.calls[0][0].labels).toBeUndefined();
    },
  );

  it("adds Cua to the agent created from an enabled draft", async () => {
    mount();
    expect(composer().computerUse?.enabled).toBe(false);
    act(() => composer().computerUse?.setEnabled(true));
    expect(screen.getByTestId("computer-use-host").textContent).toContain("Mac mini");
    await act(async () => {
      await composer().onSubmitMessage({
        text: "Read the calculator",
        attachments: [],
        cwd: "/repo",
      });
    });
    expect(createAgentMock().mock.calls[0][0].config.mcpServers).toEqual({
      "cua-driver": { type: "stdio", command: "cua-driver", args: ["mcp"] },
    });
  });

  it.each([false, undefined])(
    "creates an ordinary agent if the host reports %s availability",
    async (available) => {
      h.draftInput = draftInput({
        composerState: composerState({ computerUseAvailable: available }),
      });
      mount();
      if (available === undefined) expect(composer().computerUse).toBeUndefined();
      else expect(composer().computerUse?.available).toBe(false);
      act(() => composer().computerUse?.setEnabled(true));
      expect(screen.queryByTestId("computer-use-host")).toBeNull();
      await act(async () => {
        await composer().onSubmitMessage({ text: "Hello", attachments: [], cwd: "/repo" });
      });
      expect(createAgentMock().mock.calls[0][0].config.mcpServers).toBeUndefined();
    },
  );

  it("keeps the desktop selection local to its draft and hides it on guest hosts", () => {
    const { rerender } = mount();
    act(() => composer().computerUse?.setEnabled(true));
    rerender({ draftId: "another-draft" });
    expect(composer().computerUse?.enabled).toBe(false);
    rerender({ serverId: "shared:guest" });
    expect(composer().computerUse).toBeUndefined();
  });

  it("binds the composer to the draft in the workspace directory", () => {
    mount({ onOpenImportSheet: vi.fn() });

    expect(h.draftInputArgs).toMatchObject({
      composer: { initialServerId: SERVER, lockedWorkingDir: "/repo", isVisible: true },
    });
    expect(composer()).toMatchObject({
      agentId: TAB,
      serverId: SERVER,
      workspaceId: WORKSPACE,
      isSubmitLoading: false,
      autoFocus: true,
      autoFocusKey: "3",
      cwd: "/repo",
      isCompactLayout: false,
    });
    expect(composer().attachmentScopeKeys).toContain(buildDraftWorkspaceAttachmentScopeKey(DRAFT));
    expect(composer().agentControls.disabled).toBe(false);
    expect(screen.getByTestId("composer-import-agent-pill")).toBeTruthy();
    expect(screen.queryByTestId("agent-stream")).toBeNull();
  });

  it("starts from the setup a draft tab was opened with", () => {
    mount({
      initialSetup: {
        provider: "codex",
        cwd: "/other/checkout",
        modeId: "plan",
        model: "gpt",
        thinkingOptionId: "high",
        featureValues: { web_search: true },
      },
    });

    expect(h.draftInputArgs).toMatchObject({
      composer: {
        lockedWorkingDir: "/other/checkout",
        initialValues: {
          provider: "codex",
          modeId: "plan",
          model: "gpt",
          thinkingOptionId: "high",
        },
        initialFeatureValues: { web_search: true },
      },
    });
  });

  it("creates the agent from the first message and hands the result to the workspace", async () => {
    const { onCreated } = mount();
    const state = (h.draftInput as ReturnType<typeof draftInput>).composerState;
    const scopeKey = buildDraftWorkspaceAttachmentScopeKey(DRAFT);
    useWorkspaceAttachmentsStore.getState().addWorkspaceAttachment({
      scopeKey,
      attachment: {
        kind: "forge.change_request_comment",
        id: "c1",
        title: "Comment",
        text: "note",
      },
    });

    await act(async () => {
      await composer().onSubmitMessage({
        text: "  build the feature  ",
        attachments: [],
        cwd: "/repo",
      });
    });

    expect(createAgentMock()).toHaveBeenCalledTimes(1);
    const request = createAgentMock().mock.calls[0][0];
    expect(request).toMatchObject({
      workspaceId: WORKSPACE,
      initialPrompt: "build the feature",
      config: {
        provider: "claude",
        cwd: "/repo",
        modeId: "default",
        model: "sonnet",
        thinkingOptionId: "low",
        featureValues: { web_search: false },
      },
    });
    expect(request.idempotencyKey).toBe(request.clientMessageId);
    expect(request.modelPreset).toBeUndefined();
    expect(state.persistFormPreferences).toHaveBeenCalledTimes(1);
    expect(onCreated).toHaveBeenCalledWith(snapshot());
    expect((h.draftInput as ReturnType<typeof draftInput>).clear).toHaveBeenCalledWith("sent");
    expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope[scopeKey]).toBeUndefined();
  });

  it("shows the submitted message as a running conversation while the agent is created", async () => {
    let finish: (value: AgentSnapshotPayload) => void = () => undefined;
    createAgentMock().mockImplementation(
      () =>
        new Promise<AgentSnapshotPayload>((resolve) => {
          finish = resolve;
        }),
    );
    const { onCreated } = mount({ onOpenImportSheet: vi.fn() });

    let submission: Promise<void> = Promise.resolve();
    act(() => {
      submission = composer().onSubmitMessage({ text: "hello", attachments: [], cwd: "/repo" });
    });

    expect((await screen.findByTestId("agent-stream")).textContent).toBe("hello");
    const stream = h.stream as {
      context: {
        id: string;
        provider: string;
        status: string;
        currentModeId: string;
        cwd: string;
        model: string;
      };
      turnPresentation: { isActive: boolean };
      pendingMessageSubmissions: unknown[];
    };
    expect(stream.context).toMatchObject({
      id: TAB,
      provider: "claude",
      status: "running",
      currentModeId: "default",
      cwd: "/repo",
      model: "sonnet",
    });
    expect(stream.turnPresentation.isActive).toBe(true);
    expect(stream.pendingMessageSubmissions).toHaveLength(1);
    expect(composer().isSubmitLoading).toBe(true);
    expect(composer().autoFocus).toBe(false);
    expect(composer().agentControls.disabled).toBe(true);
    expect(screen.queryByTestId("composer-import-agent-pill")).toBeNull();
    expect((h.commandCenter as { enabled: boolean }).enabled).toBe(false);

    await act(async () => {
      finish(snapshot());
      await submission;
    });
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it("returns to the draft and shows why the agent could not be created", async () => {
    createAgentMock().mockRejectedValue(new Error("provider is not signed in"));
    const { onCreated } = mount();

    await act(async () => {
      await composer()
        .onSubmitMessage({ text: "hello", attachments: [], cwd: "/repo" })
        .catch(() => undefined);
    });

    expect(await screen.findByText("provider is not signed in")).toBeTruthy();
    expect(screen.queryByTestId("agent-stream")).toBeNull();
    expect(onCreated).not.toHaveBeenCalled();
    expect(composer().isSubmitLoading).toBe(false);
  });

  it("refuses to create while the host is disconnected", async () => {
    h.client = null;
    mount();

    let failure: unknown = null;
    await act(async () => {
      await composer()
        .onSubmitMessage({ text: "hello", attachments: [], cwd: "/repo" })
        .catch((error: unknown) => {
          failure = error;
        });
    });

    expect(failure).toBeInstanceOf(Error);
    expect(screen.queryByTestId("agent-stream")).toBeNull();
    expect(composer().isSubmitLoading).toBe(false);
  });

  it("sends the selected model preset with the request", async () => {
    const modelPreset = { name: "Work", source: "project" };
    h.draftInput = draftInput({ composerState: composerState({ modelPreset }) });
    mount();

    await act(async () => {
      await composer().onSubmitMessage({ text: "hello", attachments: [], cwd: "/repo" });
    });

    expect(createAgentMock().mock.calls[0][0].modelPreset).toEqual(modelPreset);
    const controls = (
      h.commandCenter as {
        controls: {
          models: { selectedModelId: string | null };
          thinking: { options: unknown[] };
          features: { list: { id: string }[] };
        };
      }
    ).controls;
    expect(controls.models.selectedModelId).toBeNull();
    expect(controls.thinking.options).toEqual([]);
    expect(controls.features.list.map((feature) => feature.id)).toEqual(["web_search"]);
  });

  it("creates an empty agent for voice and returns its id", async () => {
    const { onCreated } = mount();

    let agentId: string | null = null;
    await act(async () => {
      agentId = await composer().onCreateVoiceAgent();
    });

    expect(agentId).toBe("agent-9");
    expect(createAgentMock().mock.calls[0][0].initialPrompt).toBeUndefined();
    expect(onCreated).toHaveBeenCalledWith(snapshot());
    expect((h.stream as { streamItems: unknown[] }).streamItems).toEqual([]);
  });

  it("registers the draft's controls with the command center for the focused pane", () => {
    const view = mount();
    const input = () =>
      h.commandCenter as {
        sourceId: string;
        enabled: boolean;
        controls: {
          provider: string;
          models: { selectedModelId: string };
          thinking: { selectedId: string; options: unknown[] };
          modes: { selectedId: string };
          features: { list: unknown[] };
        };
      };
    expect(input()).toMatchObject({
      sourceId: `draft:${SERVER}:${TAB}`,
      enabled: true,
      controls: {
        provider: "claude",
        models: { selectedModelId: "sonnet" },
        thinking: { selectedId: "low" },
        modes: { selectedId: "stale-mode" },
      },
    });
    expect(input().controls.features.list).toHaveLength(2);

    view.rerender({ isPaneFocused: false });
    expect(input().enabled).toBe(false);
    expect(composer().autoFocus).toBe(false);
  });

  it("returns focus to the editor when an agent control menu closes", () => {
    mount();
    const focus = vi.fn();

    composer().agentControls.onDropdownClose();
    expect(focus).not.toHaveBeenCalled();

    composer().onFocusInput(focus);
    composer().agentControls.onDropdownClose();
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it("opens the changes view for a review attachment only", () => {
    h.compact = true;
    mount();

    composer().onOpenWorkspaceAttachment({ kind: "browser_element" });
    expect(h.openWorkspaceChanges).not.toHaveBeenCalled();

    composer().onOpenWorkspaceAttachment({ kind: "review" });
    expect(h.openWorkspaceChanges).toHaveBeenCalledWith(
      expect.objectContaining({
        isCompact: true,
        checkout: { serverId: SERVER, cwd: "/repo", isGit: true },
        preferences: "side",
      }),
    );
  });

  it("shows the side conversation a draft was opened from", () => {
    useWorkspaceAttachmentsStore.getState().addWorkspaceAttachment({
      scopeKey: buildDraftWorkspaceAttachmentScopeKey(DRAFT),
      attachment: {
        kind: "chat_history",
        id: "history-1",
        sideConversation: { topic: { question: "why is it slow?" } },
        attachment: { type: "text", mimeType: "text/plain", title: "Chat", text: "..." },
        source: { serverId: SERVER, agentId: "agent-0" },
      } as never,
    });
    mount();

    expect(screen.getByText("Side conversation")).toBeTruthy();
    expect(screen.getByTestId("side-conversation").textContent).toBe("why is it slow?");
  });

  it("hides the import pill in fullscreen and opens the import sheet when pressed", () => {
    const onOpenImportSheet = vi.fn();
    mount({ onOpenImportSheet });

    fireEvent.click(screen.getByTestId("composer-import-agent-pill"));
    expect(onOpenImportSheet).toHaveBeenCalledTimes(1);

    act(() => (h.editingSession as ComposerEditingSession).setFullscreen(true));
    expect(screen.queryByTestId("composer-import-agent-pill")).toBeNull();
  });

  it("follows its container's width for the compact composer layout", () => {
    h.containerBelow = true;
    mount();

    expect(composer().isCompactLayout).toBe(true);
  });
});

describe("WorkspaceDraftAgentTab with a submission prepared elsewhere", () => {
  it("submits the prepared message with the setup it was prepared with", async () => {
    useWorkspaceDraftSubmissionStore.getState().setPending(
      pendingSubmission({
        modeId: "plan",
        model: "gpt",
        thinkingOptionId: "high",
        featureValues: { a: 1 },
      }),
    );
    const { onCreated } = mount();

    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));

    const request = createAgentMock().mock.calls[0][0];
    expect(request).toMatchObject({
      initialPrompt: "start from the picker",
      config: {
        provider: "codex",
        cwd: "/repo/worktree",
        modeId: "plan",
        model: "gpt",
        thinkingOptionId: "high",
        featureValues: { a: 1 },
      },
    });
    const draft = h.draftInput as ReturnType<typeof draftInput>;
    expect(draft.replaceText).toHaveBeenCalledWith("");
    expect(draft.setAttachments).toHaveBeenCalledWith([]);
    expect(useWorkspaceDraftSubmissionStore.getState().pendingByDraftId[DRAFT]).toBeUndefined();
  });

  it("creates an empty agent when the prepared submission has no message", async () => {
    useWorkspaceDraftSubmissionStore.getState().setPending(pendingSubmission({ text: "  " }));
    const { onCreated } = mount();

    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));

    expect(createAgentMock().mock.calls[0][0].initialPrompt).toBeUndefined();
    expect(createAgentMock().mock.calls[0][0].config).toMatchObject({
      provider: "codex",
      modeId: "default",
    });
  });

  it("puts the prepared message back in the draft when creation fails", async () => {
    createAgentMock().mockRejectedValue(new Error("quota exceeded"));
    const picture: ComposerAttachment = {
      kind: "workspace_file",
      path: "a.ts",
      selection: { kind: "whole_file" },
    };
    useWorkspaceDraftSubmissionStore
      .getState()
      .setPending(pendingSubmission({ attachments: [picture] }));
    mount();
    const draft = h.draftInput as ReturnType<typeof draftInput>;

    await waitFor(() =>
      expect(draft.replaceText).toHaveBeenLastCalledWith("start from the picker"),
    );

    expect(draft.setAttachments).toHaveBeenLastCalledWith([picture]);
    expect(await screen.findByText("quota exceeded")).toBeTruthy();
  });

  it("waits for the draft and its models before submitting", async () => {
    useWorkspaceDraftSubmissionStore.getState().setPending(pendingSubmission());
    h.draftInput = draftInput({ isHydrated: false });
    const view = mount();
    expect(createAgentMock()).not.toHaveBeenCalled();

    h.draftInput = draftInput({ composerState: composerState({ isModelLoading: true }) });
    view.rerender();
    expect(createAgentMock()).not.toHaveBeenCalled();

    h.draftInput = draftInput();
    view.rerender();
    await waitFor(() => expect(view.onCreated).toHaveBeenCalledTimes(1));
  });

  it("observes a creation that is already running instead of sending a second request", async () => {
    useWorkspaceDraftSubmissionStore.getState().setPending(
      pendingSubmission({
        agentCreation: {
          clientMessageId: "picker-message",
          result: Promise.resolve(snapshot("agent-running")),
        },
      }),
    );
    const { onCreated } = mount();

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(snapshot("agent-running")));
    expect(createAgentMock()).not.toHaveBeenCalled();
  });

  it("ignores a submission prepared for another workspace", () => {
    useWorkspaceDraftSubmissionStore
      .getState()
      .setPending(pendingSubmission({ workspaceId: "elsewhere" }));
    mount();

    expect(createAgentMock()).not.toHaveBeenCalled();
    expect(useWorkspaceDraftSubmissionStore.getState().pendingByDraftId[DRAFT]).toBeDefined();
  });

  it("resumes showing a creation that was in flight when the tab remounts", () => {
    useCreateFlowStore.getState().setPending({
      draftId: DRAFT,
      serverId: SERVER,
      agentId: null,
      clientMessageId: "in-flight",
      text: "still creating",
      timestamp: 1_700_000_000_000,
      attachments: [{ type: "text", mimeType: "text/plain", title: "Note", text: "n" }],
    } as never);
    mount();

    expect(screen.getByTestId("agent-stream").textContent).toBe("still creating");
    expect(composer().isSubmitLoading).toBe(true);
  });
});
