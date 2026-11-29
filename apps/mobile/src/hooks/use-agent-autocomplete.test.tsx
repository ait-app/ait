/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Agent } from "@/stores/session-store";
import { useSessionStore } from "@/stores/session-store";
import { useAgentAutocomplete, type AgentAutocompleteOption } from "./use-agent-autocomplete";
import type { AgentSlashCommand } from "./use-agent-commands-query";

type ServerInfo = { features?: { agentCommandOwnership?: boolean } } | null;

const runtime = vi.hoisted(() => ({
  connected: true,
  hasClient: true,
  sideQuestions: false,
  serverInfo: null as { features?: { agentCommandOwnership?: boolean } } | null,
  listCommands: vi.fn(),
  getDirectorySuggestions: vi.fn(),
}));

const client = {
  listCommands: runtime.listCommands,
  getDirectorySuggestions: runtime.getDirectorySuggestions,
  supportsSideQuestions: () => runtime.sideQuestions,
  getLastServerInfoMessage: (): ServerInfo => runtime.serverInfo,
};

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => (runtime.hasClient ? client : null),
  useHostRuntimeIsConnected: () => runtime.connected,
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const serverId = "server-a";
const agentId = "agent-1";

function makeAgent(overrides: Partial<Agent> = {}): Agent {
  return {
    serverId,
    id: agentId,
    provider: "codex",
    status: "running",
    createdAt: new Date("2026-04-01T03:00:00.000Z"),
    updatedAt: new Date("2026-04-01T03:00:00.000Z"),
    lastUserMessageAt: null,
    lastActivityAt: new Date("2026-04-01T03:00:00.000Z"),
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: "Agent 1",
    cwd: " /repo ",
    model: null,
    parentAgentId: null,
    labels: {},
    archivedAt: null,
    ...overrides,
    turn: overrides.turn ?? { phase: "idle", cancellationRequestId: null },
  };
}

function commandsResponse(
  commands: AgentSlashCommand[],
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    requestId: "req",
    agentId,
    error: null,
    commands,
    ownershipApplicable: false,
    ownershipComplete: false,
    ...extra,
  };
}

const compact: AgentSlashCommand = {
  name: "compact",
  description: "Compact context",
  argumentHint: "[focus]",
  source: "builtin",
};
const review: AgentSlashCommand = {
  name: "review",
  description: "Review changes",
  argumentHint: "",
  kind: "skill",
  source: "skill",
};

interface HookProps {
  userInput: string;
  cursorIndex?: number;
  agentId?: string;
  serverId?: string;
  draftConfig?: Parameters<typeof useAgentAutocomplete>[0]["draftConfig"];
  canExecuteClientSlashCommand?: boolean;
  withClientHandler?: boolean;
}

function mount(initial: HookProps) {
  const setUserInput = vi.fn();
  const onAutocompleteApplied = vi.fn();
  const onClientSlashCommand = vi.fn();
  const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const view = renderHook(
    (props: HookProps) =>
      useAgentAutocomplete({
        userInput: props.userInput,
        cursorIndex: props.cursorIndex ?? props.userInput.length,
        setUserInput,
        serverId: props.serverId ?? serverId,
        agentId: props.agentId ?? agentId,
        draftConfig: props.draftConfig,
        onAutocompleteApplied,
        onClientSlashCommand: props.withClientHandler === false ? undefined : onClientSlashCommand,
        canExecuteClientSlashCommand: props.canExecuteClientSlashCommand,
      }),
    { wrapper, initialProps: initial },
  );
  return { view, setUserInput, onAutocompleteApplied, onClientSlashCommand, queryClient };
}

function labels(options: AgentAutocompleteOption[]): string[] {
  return options.map((option) => option.label);
}

function optionByLabel(options: AgentAutocompleteOption[], label: string): AgentAutocompleteOption {
  const option = options.find((candidate) => candidate.label === label);
  if (!option) throw new Error(`Missing option ${label}`);
  return option;
}

beforeEach(() => {
  runtime.connected = true;
  runtime.hasClient = true;
  runtime.sideQuestions = false;
  runtime.serverInfo = { features: { agentCommandOwnership: false } };
  runtime.listCommands.mockReset();
  runtime.getDirectorySuggestions.mockReset();
  runtime.listCommands.mockResolvedValue(commandsResponse([compact, review]));
  runtime.getDirectorySuggestions.mockResolvedValue({ entries: [], directories: [], error: null });
  useSessionStore.setState((state) => ({ ...state, sessions: {} }));
  useSessionStore.getState().initializeSession(serverId, {} as DaemonClient);
  useSessionStore.getState().setAgents(serverId, new Map([[agentId, makeAgent()]]));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useSessionStore.setState((state) => ({ ...state, sessions: {} }));
});

describe("useAgentAutocomplete command menu", () => {
  it("stays hidden while the composer holds plain text", () => {
    const { view } = mount({ userInput: "hello there" });

    expect(view.result.current.isVisible).toBe(false);
    expect(view.result.current.options).toEqual([]);
    expect(view.result.current.isLoading).toBe(false);
    expect(view.result.current.errorMessage).toBeUndefined();
    expect(view.result.current.selectedIndex).toBe(-1);
    expect(runtime.listCommands).not.toHaveBeenCalled();
    expect(runtime.getDirectorySuggestions).not.toHaveBeenCalled();
  });

  it("lists client and provider commands with the first one nearest the input", async () => {
    const { view } = mount({ userInput: "/" });

    expect(view.result.current.isVisible).toBe(false);
    expect(view.result.current.isLoading).toBe(true);
    expect(view.result.current.loadingText).toBe("agentAutocomplete.loadingCommands");
    expect(view.result.current.emptyText).toBe("agentAutocomplete.noCommands");

    await waitFor(() => expect(view.result.current.isVisible).toBe(true));

    expect(runtime.listCommands).toHaveBeenCalledWith({ agentId, draftConfig: undefined });
    expect(labels(view.result.current.options)).toEqual(["/review", "/compact", "/clear", "/exit"]);
    expect(view.result.current.isLoading).toBe(false);
    expect(view.result.current.selectedIndex).toBe(3);
    expect(optionByLabel(view.result.current.options, "/exit")).toMatchObject({
      type: "client_command",
      id: "exit",
      kind: "command",
      description: "composer.clientCommands.archiveAgent",
      detail: undefined,
    });
    expect(optionByLabel(view.result.current.options, "/compact")).toMatchObject({
      type: "provider_command",
      id: "compact",
      description: "Compact context",
      detail: "builtin · [focus]",
    });
  });

  it("narrows the list to the typed query and matches client aliases", async () => {
    const { view } = mount({ userInput: "/comp" });
    await waitFor(() => expect(view.result.current.isVisible).toBe(true));
    expect(labels(view.result.current.options)).toEqual(["/compact"]);

    view.rerender({ userInput: "/qui" });
    await waitFor(() => expect(labels(view.result.current.options)).toEqual(["/exit"]));
  });

  it("offers the side question command when the host answers /btw itself", async () => {
    runtime.sideQuestions = true;
    runtime.listCommands.mockResolvedValue(
      commandsResponse([{ name: "btw", description: "Provider btw", argumentHint: "" }, compact]),
    );
    const { view } = mount({ userInput: "/bt" });
    await waitFor(() => expect(view.result.current.isVisible).toBe(true));

    expect(view.result.current.options).toHaveLength(1);
    expect(view.result.current.options[0]).toMatchObject({
      type: "provider_command",
      label: "/btw",
      description: "btw.commandDescription",
      detail: "ait · [question]",
    });
  });

  it("leaves a provider-owned /btw alone when the host cannot answer side questions", async () => {
    runtime.listCommands.mockResolvedValue(
      commandsResponse([{ name: "btw", description: "Provider btw", argumentHint: "" }]),
    );
    const { view } = mount({ userInput: "/bt" });
    await waitFor(() => expect(view.result.current.isVisible).toBe(true));

    expect(view.result.current.options).toHaveLength(1);
    expect(view.result.current.options[0]).toMatchObject({
      label: "/btw",
      description: "Provider btw",
      detail: undefined,
    });
  });

  it("drops provider commands that shadow a client command on a legacy host", async () => {
    runtime.listCommands.mockResolvedValue(
      commandsResponse([
        { name: "clear", description: "Provider clear", argumentHint: "" },
        compact,
      ]),
    );
    const { view } = mount({ userInput: "/" });
    await waitFor(() => expect(view.result.current.isVisible).toBe(true));

    expect(labels(view.result.current.options)).toEqual(["/compact", "/clear", "/exit"]);
    expect(optionByLabel(view.result.current.options, "/clear").type).toBe("client_command");
  });

  it("hands a name to the provider when its complete catalog claims it", async () => {
    runtime.serverInfo = { features: { agentCommandOwnership: true } };
    runtime.listCommands.mockResolvedValue(
      commandsResponse(
        [
          { name: "clear", description: "Provider clear", argumentHint: "", source: "extension" },
          { name: "status", description: "Builtin status", argumentHint: "", source: "builtin" },
          {
            name: "status",
            description: "Extension status",
            argumentHint: "",
            source: "extension",
          },
        ],
        { ownershipApplicable: true, ownershipComplete: true },
      ),
    );
    const { view } = mount({ userInput: "/" });
    await waitFor(() => expect(view.result.current.isVisible).toBe(true));

    expect(labels(view.result.current.options)).toEqual(["/status", "/clear", "/exit"]);
    expect(optionByLabel(view.result.current.options, "/clear")).toMatchObject({
      type: "provider_command",
      description: "Provider clear",
    });
    // Two native claimants of different kinds: the menu cannot say which one runs.
    expect(optionByLabel(view.result.current.options, "/status")).toMatchObject({
      description: "Extension status",
      detail: "agentAutocomplete.ownershipAmbiguous",
    });
  });

  it("hides client commands until the host reports who owns them", async () => {
    runtime.serverInfo = null;
    const { view } = mount({ userInput: "/" });
    await waitFor(() => expect(view.result.current.isVisible).toBe(true));

    expect(labels(view.result.current.options)).toEqual(["/review", "/compact"]);
  });

  it("offers only skills for a command typed in the middle of a prompt", async () => {
    const { view } = mount({ userInput: "please /" });
    await waitFor(() => expect(view.result.current.isVisible).toBe(true));

    expect(labels(view.result.current.options)).toEqual(["/review"]);
  });

  it("omits client commands and sends the trimmed configuration for a draft", async () => {
    runtime.sideQuestions = true;
    const draftConfig = {
      provider: "opencode",
      cwd: "  /draft  ",
      modeId: " build ",
      model: "  ",
      thinkingOptionId: " high ",
      featureValues: { fast: true },
    };
    const { view } = mount({ userInput: "/", agentId: "", draftConfig });
    await waitFor(() => expect(view.result.current.isVisible).toBe(true));

    expect(runtime.listCommands).toHaveBeenCalledWith({
      agentId: "",
      draftConfig: {
        provider: "opencode",
        cwd: "/draft",
        modeId: "build",
        thinkingOptionId: "high",
        featureValues: { fast: true },
      },
    });
    expect(labels(view.result.current.options)).toEqual(["/review", "/compact"]);
  });

  it("treats a draft without a working directory as no draft at all", () => {
    const { view } = mount({
      userInput: "/",
      agentId: "",
      draftConfig: { provider: "opencode", cwd: "   ", featureValues: {} },
    });

    expect(view.result.current.isVisible).toBe(false);
    expect(runtime.listCommands).not.toHaveBeenCalled();
  });

  it("stays hidden without a host", () => {
    const { view } = mount({ userInput: "/", serverId: "" });

    expect(view.result.current.isVisible).toBe(false);
    expect(runtime.listCommands).not.toHaveBeenCalled();
  });

  it("reports why the commands could not be loaded", async () => {
    vi.useFakeTimers();
    runtime.listCommands.mockResolvedValue(commandsResponse([], { error: "catalog exploded" }));
    const { view } = mount({ userInput: "/" });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000); // virtual time
    });

    expect(runtime.listCommands).toHaveBeenCalledTimes(4);
    expect(view.result.current.errorMessage).toBe("catalog exploded");
    expect(view.result.current.isLoading).toBe(false);
  });

  it("asks for an open session when the live catalog is unavailable", async () => {
    vi.useFakeTimers();
    runtime.listCommands.mockResolvedValue(
      commandsResponse([], {
        error: "Command catalog is unavailable",
        ownershipApplicable: true,
        ownershipComplete: false,
      }),
    );
    const { view } = mount({ userInput: "/" });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000); // virtual time
    });

    expect(view.result.current.errorMessage).toBe("agentAutocomplete.sessionCatalogUnavailable");
  });
});

describe("useAgentAutocomplete command selection", () => {
  it("replaces the typed fragment with the chosen provider command", async () => {
    const { view, setUserInput, onAutocompleteApplied } = mount({ userInput: "/comp" });
    await waitFor(() => expect(view.result.current.isVisible).toBe(true));

    act(() => view.result.current.onSelectOption(view.result.current.options[0]));

    expect(setUserInput).toHaveBeenCalledWith("/compact ");
    expect(onAutocompleteApplied).toHaveBeenCalledOnce();
  });

  it("keeps the prompt that follows the cursor", async () => {
    const { view, setUserInput } = mount({ userInput: "/comp the thread", cursorIndex: 5 });
    await waitFor(() => expect(view.result.current.isVisible).toBe(true));

    act(() => view.result.current.onSelectOption(view.result.current.options[0]));

    expect(setUserInput).toHaveBeenCalledWith("/compact the thread");
  });

  it("runs an immediate client command under the alias the user typed", async () => {
    const { view, setUserInput, onClientSlashCommand, onAutocompleteApplied } = mount({
      userInput: "/q",
      canExecuteClientSlashCommand: true,
    });
    await waitFor(() => expect(view.result.current.isVisible).toBe(true));
    const exit = optionByLabel(view.result.current.options, "/exit");

    act(() => view.result.current.onSelectOption(exit));

    expect(onClientSlashCommand).toHaveBeenCalledOnce();
    expect(onClientSlashCommand.mock.calls[0]?.[0]).toMatchObject({ name: "exit" });
    expect(onClientSlashCommand.mock.calls[0]?.[1]).toBe("q");
    expect(setUserInput).not.toHaveBeenCalled();
    expect(onAutocompleteApplied).not.toHaveBeenCalled();
  });

  it("inserts a client command when the composer cannot execute it", async () => {
    const { view, setUserInput, onClientSlashCommand } = mount({
      userInput: "/ex",
      canExecuteClientSlashCommand: false,
    });
    await waitFor(() => expect(view.result.current.isVisible).toBe(true));

    act(() =>
      view.result.current.onSelectOption(optionByLabel(view.result.current.options, "/exit")),
    );

    expect(onClientSlashCommand).not.toHaveBeenCalled();
    expect(setUserInput).toHaveBeenCalledWith("/exit ");
  });

  it("resolves the command against the live input passed with the selection", async () => {
    const { view, setUserInput } = mount({ userInput: "/c" });
    await waitFor(() => expect(view.result.current.isVisible).toBe(true));
    const option = optionByLabel(view.result.current.options, "/compact");

    act(() =>
      view.result.current.onSelectOption(option, {
        text: "/compa",
        selection: { start: 6, end: 6 },
      }),
    );
    expect(setUserInput).toHaveBeenLastCalledWith("/compact ");

    // The input moved on to plain text before the selection landed: nothing to replace.
    setUserInput.mockClear();
    act(() =>
      view.result.current.onSelectOption(option, {
        text: "no command here",
        selection: { start: 15, end: 15 },
      }),
    );
    expect(setUserInput).not.toHaveBeenCalled();
  });

  it("writes the command into an empty composer when no fragment is active", async () => {
    const { view, setUserInput, onAutocompleteApplied } = mount({ userInput: "/c" });
    await waitFor(() => expect(view.result.current.isVisible).toBe(true));
    const option = optionByLabel(view.result.current.options, "/compact");

    view.rerender({ userInput: "plain" });
    act(() => view.result.current.onSelectOption(option));

    expect(setUserInput).toHaveBeenCalledWith("/compact ");
    expect(onAutocompleteApplied).toHaveBeenCalledOnce();
  });
});

describe("useAgentAutocomplete keyboard", () => {
  it("moves the highlight and applies it on Enter using the event's input", async () => {
    const { view, setUserInput } = mount({ userInput: "/" });
    await waitFor(() => expect(view.result.current.selectedIndex).toBe(3));
    const preventDefault = vi.fn();
    const input = { text: "/", selection: { start: 1, end: 1 } };

    let handled = false;
    act(() => {
      handled = view.result.current.onKeyPress({ key: "ArrowUp", preventDefault, input });
    });
    expect(handled).toBe(true);
    expect(view.result.current.selectedIndex).toBe(2);

    act(() => {
      view.result.current.onKeyPress({ key: "ArrowDown", preventDefault, input });
    });
    expect(view.result.current.selectedIndex).toBe(3);

    act(() => {
      view.result.current.onKeyPress({ key: "ArrowUp", preventDefault, input });
    });
    act(() => {
      view.result.current.onKeyPress({ key: "ArrowUp", preventDefault, input });
    });
    expect(labels(view.result.current.options)[view.result.current.selectedIndex]).toBe("/compact");

    act(() => {
      handled = view.result.current.onKeyPress({ key: "Enter", preventDefault, input });
    });
    expect(handled).toBe(true);
    expect(setUserInput).toHaveBeenCalledWith("/compact ");
    expect(preventDefault).toHaveBeenCalledTimes(5);
  });

  it("removes a leading command on Escape and leaves other keys to the input", async () => {
    const { view, setUserInput } = mount({ userInput: "/comp rest", cursorIndex: 5 });
    await waitFor(() => expect(view.result.current.isVisible).toBe(true));
    const preventDefault = vi.fn();
    const input = { text: "/comp rest", selection: { start: 5, end: 5 } };

    let handled = true;
    act(() => {
      handled = view.result.current.onKeyPress({ key: "a", preventDefault, input });
    });
    expect(handled).toBe(false);
    expect(preventDefault).not.toHaveBeenCalled();

    act(() => {
      handled = view.result.current.onKeyPress({ key: "Escape", preventDefault, input });
    });
    expect(handled).toBe(true);
    expect(setUserInput).toHaveBeenCalledWith(" rest");
  });

  it("does not claim Escape for a command typed mid-prompt", async () => {
    const { view, setUserInput } = mount({ userInput: "please /rev" });
    await waitFor(() => expect(view.result.current.isVisible).toBe(true));
    const preventDefault = vi.fn();

    let handled = true;
    act(() => {
      handled = view.result.current.onKeyPress({
        key: "Escape",
        preventDefault,
        input: { text: "please /rev", selection: { start: 11, end: 11 } },
      });
    });

    expect(handled).toBe(false);
    expect(setUserInput).not.toHaveBeenCalled();
  });

  it("ignores keys while the menu is closed", () => {
    const { view } = mount({ userInput: "plain" });
    const preventDefault = vi.fn();

    const handled = view.result.current.onKeyPress({
      key: "Enter",
      preventDefault,
      input: { text: "plain", selection: { start: 5, end: 5 } },
    });

    expect(handled).toBe(false);
    expect(preventDefault).not.toHaveBeenCalled();
  });
});

describe("useAgentAutocomplete file mentions", () => {
  it("searches the agent's working directory and lists files and folders", async () => {
    runtime.getDirectorySuggestions.mockResolvedValue({
      error: null,
      directories: ["ignored"],
      entries: [
        { path: "src/app.ts", kind: "file" },
        { path: "src/lib", kind: "directory" },
        { path: "src/link", kind: "symlink" },
        null,
      ],
    });
    const { view } = mount({ userInput: "open @src" });

    expect(view.result.current.loadingText).toBe("agentAutocomplete.searchingWorkspace");
    expect(view.result.current.emptyText).toBe("agentAutocomplete.noFiles");
    expect(view.result.current.isVisible).toBe(true);
    expect(view.result.current.isLoading).toBe(true);

    await waitFor(() => expect(view.result.current.options).toHaveLength(2));

    expect(runtime.getDirectorySuggestions).toHaveBeenCalledWith({
      cwd: "/repo",
      query: "src",
      limit: 50,
      includeFiles: true,
      includeDirectories: true,
    });
    expect(runtime.listCommands).not.toHaveBeenCalled();
    expect(view.result.current.isLoading).toBe(false);
    expect(view.result.current.options).toEqual([
      {
        type: "workspace_entry",
        id: "directory:src/lib",
        label: "src/lib",
        kind: "directory",
        entryPath: "src/lib",
        mention: { start: 5, end: 9, query: "src" },
      },
      {
        type: "workspace_entry",
        id: "file:src/app.ts",
        label: "src/app.ts",
        kind: "file",
        entryPath: "src/app.ts",
        mention: { start: 5, end: 9, query: "src" },
      },
    ]);
  });

  it("falls back to the directory list of an older host", async () => {
    runtime.getDirectorySuggestions.mockResolvedValue({
      error: null,
      directories: ["docs", "e2e"],
    });
    const { view } = mount({ userInput: "@" });

    await waitFor(() => expect(view.result.current.options).toHaveLength(2));

    expect(view.result.current.options.map((option) => [option.kind, option.label])).toEqual([
      ["directory", "e2e"],
      ["directory", "docs"],
    ]);
  });

  it("replaces the mention with the quoted path", async () => {
    runtime.getDirectorySuggestions.mockResolvedValue({
      error: null,
      entries: [{ path: 'docs/my "notes".md', kind: "file" }],
    });
    const { view, setUserInput, onAutocompleteApplied } = mount({
      userInput: "read @doc please",
      cursorIndex: 9,
    });
    await waitFor(() => expect(view.result.current.options).toHaveLength(1));

    act(() => view.result.current.onSelectOption(view.result.current.options[0]));

    expect(setUserInput).toHaveBeenCalledWith('read "docs/my \\"notes\\".md" please');
    expect(onAutocompleteApplied).toHaveBeenCalledOnce();
  });

  it("ignores a file selection once the mention is gone from the input", async () => {
    runtime.getDirectorySuggestions.mockResolvedValue({
      error: null,
      entries: [{ path: "docs/a.md", kind: "file" }],
    });
    const { view, setUserInput, onAutocompleteApplied } = mount({ userInput: "@doc" });
    await waitFor(() => expect(view.result.current.options).toHaveLength(1));

    act(() =>
      view.result.current.onSelectOption(view.result.current.options[0], {
        text: "no mention",
        selection: { start: 10, end: 10 },
      }),
    );

    expect(setUserInput).not.toHaveBeenCalled();
    expect(onAutocompleteApplied).not.toHaveBeenCalled();
  });

  it("uses the draft's working directory before an agent exists", async () => {
    runtime.getDirectorySuggestions.mockResolvedValue({
      error: null,
      entries: [{ path: "README.md", kind: "file" }],
    });
    const { view } = mount({
      userInput: "@READ",
      agentId: "",
      draftConfig: { provider: "codex", cwd: " /draft ", featureValues: {} },
    });

    await waitFor(() => expect(view.result.current.options).toHaveLength(1));

    expect(runtime.getDirectorySuggestions.mock.calls[0]?.[0]).toMatchObject({
      cwd: "/draft",
      query: "READ",
    });
  });

  it("surfaces the host's search error", async () => {
    runtime.getDirectorySuggestions.mockResolvedValue({ error: "search failed", entries: [] });
    const { view } = mount({ userInput: "@x" });

    await waitFor(() => expect(view.result.current.errorMessage).toBe("search failed"));
    expect(view.result.current.options).toEqual([]);
  });

  it("does not search while the host is disconnected or the directory is unknown", () => {
    runtime.connected = false;
    const offline = mount({ userInput: "@x" });
    expect(offline.view.result.current.isVisible).toBe(true);
    expect(runtime.getDirectorySuggestions).not.toHaveBeenCalled();
    offline.view.unmount();

    runtime.connected = true;
    useSessionStore.getState().setAgents(serverId, new Map([[agentId, makeAgent({ cwd: "  " })]]));
    const noCwd = mount({ userInput: "@x" });
    expect(noCwd.view.result.current.isVisible).toBe(false);
    expect(runtime.getDirectorySuggestions).not.toHaveBeenCalled();
  });

  it("waits for the query to settle before searching again", async () => {
    vi.useFakeTimers();
    runtime.getDirectorySuggestions.mockResolvedValue({ error: null, entries: [] });
    const { view } = mount({ userInput: "@a" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0); // virtual time
    });
    expect(runtime.getDirectorySuggestions).toHaveBeenCalledTimes(1);

    view.rerender({ userInput: "@ab" });
    view.rerender({ userInput: "@abc" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(179); // virtual time
    });
    expect(runtime.getDirectorySuggestions).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1); // virtual time
    });
    expect(runtime.getDirectorySuggestions).toHaveBeenCalledTimes(2);
    expect(runtime.getDirectorySuggestions.mock.calls[1]?.[0]).toMatchObject({ query: "abc" });
  });
});
