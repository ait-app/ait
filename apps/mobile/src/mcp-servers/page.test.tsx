/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n/i18next";
import { McpServersPage } from "./index";
import { snapshot } from "./test-data";

const mocks = vi.hoisted(() => ({
  client: null as unknown,
  confirm: vi.fn(),
  connected: true,
  supported: true,
  alert: vi.fn(),
}));

vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => mocks.supported }));
vi.mock("@/runtime/host-runtime", () => ({
  isSharedResourceServerId: () => false,
  useHostRuntimeClient: () => mocks.client,
  useHostRuntimeIsConnected: () => mocks.connected,
}));
vi.mock("@/utils/show-alert", () => ({ showAlert: mocks.alert }));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: mocks.confirm }));
vi.mock("@react-navigation/native", async () => {
  const { useEffect } = await import("react");
  return { useFocusEffect: (effect: () => void) => useEffect(effect, [effect]) };
});
vi.mock("@/components/provider-icons", () => ({ getProviderIcon: () => () => null }));
// Reanimated has no jsdom host; the real switch is covered by its own test.
vi.mock("@/components/ui/switch", () => ({
  Switch: ({
    value,
    disabled,
    onValueChange,
    accessibilityLabel,
    testID,
  }: {
    value: boolean;
    disabled?: boolean;
    onValueChange?: (value: boolean) => void;
    accessibilityLabel?: string;
    testID?: string;
  }) => (
    <button
      role="switch"
      aria-checked={value}
      aria-disabled={disabled}
      aria-label={accessibilityLabel}
      data-testid={testID}
      disabled={disabled}
      onClick={() => onValueChange?.(!value)}
    />
  ),
}));
vi.mock("@/components/adaptive-modal-sheet", async () => {
  const { EditingTextInput } = await import("@/components/ui/text-input");
  return {
    AdaptiveTextInput: EditingTextInput,
    AdaptiveModalSheet: ({
      header,
      children,
      footer,
      onClose,
    }: {
      header: { title: string };
      children: ReactNode;
      footer?: ReactNode;
      onClose: () => void;
    }) => (
      <div role="dialog" aria-label={header.title}>
        {children}
        {footer}
        <button data-testid="sheet-close" onClick={onClose} />
      </div>
    ),
  };
});

const definitions = {
  claude: {
    type: "stdio" as const,
    command: "npx",
    args: ["files-mcp"],
    env: { TOKEN: null },
  },
  codex: { type: "stdio" as const, command: "uvx", env: { TOKEN: null } },
};

function fakeClient() {
  const reply = async () => ({ requestId: "r", ...snapshot });
  return {
    listMcpServers: vi.fn(reply),
    setMcpServerEnabled: vi.fn(reply),
    removeMcpServer: vi.fn(reply),
    saveMcpServer: vi.fn(reply),
    getMcpServer: vi.fn(async (name: string, provider: "claude" | "codex" = "claude") => ({
      name,
      provider,
      config: definitions[provider],
    })),
  };
}

let client: ReturnType<typeof fakeClient>;

/** Returns how to render again, after a mock has changed. */
function renderPage(): () => void {
  const queryClient = new QueryClient();
  const page = () => (
    <QueryClientProvider client={queryClient}>
      <McpServersPage serverId="host" />
    </QueryClientProvider>
  );
  const { rerender } = render(page());
  return () => rerender(page());
}

async function open() {
  const rerender = renderPage();
  await screen.findByTestId("mcp-server-docs");
  return rerender;
}

const toggle = (server: string, provider: string) =>
  screen.getByTestId(`mcp-cell-${server}-${provider}`);
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = async (testID: string) => {
  await act(async () => {
    fireEvent.click(screen.getByTestId(testID));
  });
};
const openServer = async (name: string) => {
  const rerender = await open();
  await press(`mcp-server-${name}`);
  return rerender;
};
const choose = async (name: string, action: "edit" | "remove") => {
  await press(`mcp-menu-${name}`);
  fireEvent.click(await screen.findByTestId(`mcp-${action}-${name}`));
};
const saveDisabled = () => screen.getByTestId("mcp-save").getAttribute("aria-disabled") === "true";

beforeEach(() => {
  client = fakeClient();
  mocks.client = client;
  mocks.confirm.mockReset();
  mocks.alert.mockReset();
  mocks.connected = true;
  mocks.supported = true;
});
afterEach(cleanup);

describe("MCP servers page", () => {
  it("lists each server with the CLIs it is on in", async () => {
    await open();
    expect(screen.getByTestId("mcp-server-docs").textContent).toBe(
      "docsClaudeHTTP · https://docs.example.com/mcp",
    );
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.getByTestId("mcp-server-files").getAttribute("aria-label")).toBe(
      "files details, Claude, Settings differ between CLIs, stdio · npx files-mcp",
    );
  });

  it("keeps the list and shows the error when a refresh fails", async () => {
    await open();
    client.listMcpServers.mockRejectedValueOnce(new Error("offline"));
    await press("mcp-refresh");
    expect(await screen.findByText("offline")).toBeTruthy();
    expect(screen.getByTestId("mcp-server-docs")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    });
    await waitFor(() => expect(screen.queryByText("offline")).toBeNull());
  });

  it.each([
    [false, true, "Connect to this host to manage its MCP servers"],
    [true, false, "Connect to a host you own with an up-to-date Ait to manage its MCP servers"],
  ])("says why it is unavailable: connected %s, supported %s", (connected, supported, text) => {
    mocks.connected = connected;
    mocks.supported = supported;
    renderPage();
    expect(screen.getByText(text)).toBeTruthy();
  });

  it("enables, disables and copies a server per CLI", async () => {
    await openServer("docs");
    expect(toggle("docs", "claude").getAttribute("aria-checked")).toBe("true");
    expect(toggle("docs", "pi").getAttribute("aria-label")).toBe("Add docs to Pi");
    await act(async () => {
      fireEvent.click(toggle("docs", "pi"));
    });
    expect(client.setMcpServerEnabled).toHaveBeenLastCalledWith({
      name: "docs",
      provider: "pi",
      enabled: true,
    });
    await act(async () => {
      fireEvent.click(toggle("docs", "claude"));
    });
    expect(client.setMcpServerEnabled).toHaveBeenLastCalledWith({
      name: "docs",
      provider: "claude",
      enabled: false,
    });
  });

  it("shows a failed change in an alert", async () => {
    client.setMcpServerEnabled.mockRejectedValue(new Error("nope"));
    await openServer("docs");
    await act(async () => {
      fireEvent.click(toggle("docs", "claude"));
    });
    expect(mocks.alert).toHaveBeenCalledWith("Could not update MCP servers", "nope");
  });

  it("does not press an unsupported cell and says why", async () => {
    await openServer("docs");
    expect(toggle("docs", "codex").getAttribute("aria-label")).toBe(
      "docs in Codex: No HTTP support",
    );
    fireEvent.click(toggle("docs", "codex"));
    expect(client.setMcpServerEnabled).not.toHaveBeenCalled();
  });

  it("blocks copying while CLIs differ, and names unreadable but not missing CLIs", async () => {
    await openServer("files");
    expect(screen.getByTestId("mcp-differs").textContent).toContain("CLIs hold different settings");
    fireEvent.click(toggle("files", "pi"));
    expect(client.setMcpServerEnabled).not.toHaveBeenCalled();
    expect(screen.getByTestId("mcp-unreadable-omp").textContent).toBe(
      "Could not read the Oh My Pi configuration at /h/.omp/mcp.json. Check its format and permissions, then refresh. Ait leaves the file untouched.",
    );
    expect(screen.queryByText(/opencode/i)).toBeNull();
  });

  it("removes a server only after a confirmation naming its CLIs", async () => {
    await open();
    mocks.confirm.mockResolvedValueOnce(false);
    await choose("files", "remove");
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledOnce());
    expect(client.removeMcpServer).not.toHaveBeenCalled();
    mocks.confirm.mockResolvedValueOnce(true);
    await choose("files", "remove");
    await waitFor(() => expect(client.removeMcpServer).toHaveBeenCalledWith("files"));
    expect(mocks.confirm).toHaveBeenLastCalledWith(
      expect.objectContaining({
        message: "files will be removed from: Claude, Codex",
        destructive: true,
      }),
    );
  });
});

describe("MCP server editor", () => {
  async function edit(name: string) {
    const rerender = await openServer(name);
    await press("mcp-server-edit");
    await screen.findByDisplayValue("npx");
    return rerender;
  }

  it("opens from the row menu too", async () => {
    await open();
    await choose("files", "edit");
    expect(await screen.findByDisplayValue("npx")).toBeTruthy();
  });

  it("keeps a saved secret left blank and sends the CLI it started from", async () => {
    await edit("files");
    expect(screen.getByLabelText("Value").getAttribute("placeholder")).toBe(
      "Saved, leave blank to keep",
    );
    await press("mcp-save");
    expect(client.saveMcpServer).toHaveBeenCalledWith({
      name: "files",
      mode: "update",
      source: "claude",
      config: { type: "stdio", command: "npx", args: ["files-mcp"], env: { TOKEN: null } },
      providers: ["claude", "codex"],
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("starts from the CLI the host picks, and says which", async () => {
    await edit("files");
    expect(client.getMcpServer).toHaveBeenCalledWith("files", undefined);
    expect(screen.getByTestId("mcp-source").textContent).toContain("Claude");
  });

  it("starts over from another CLI's settings, and replaces a secret typed anew", async () => {
    await edit("files");
    await press("mcp-source");
    fireEvent.click(await screen.findByTestId("mcp-source-codex"));
    await screen.findByDisplayValue("uvx");
    expect(client.getMcpServer).toHaveBeenLastCalledWith("files", "codex");
    type("Value", "fresh");
    await press("mcp-save");
    expect(client.saveMcpServer).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "codex",
        config: { type: "stdio", command: "uvx", env: { TOKEN: "fresh" } },
      }),
    );
  });

  it("requires a value once a saved entry is renamed", async () => {
    await edit("files");
    type("Key", "OTHER");
    expect(saveDisabled()).toBe(true);
    type("Value", "v");
    expect(saveDisabled()).toBe(false);
  });

  it("stays open and locked until the host has answered", async () => {
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof client.saveMcpServer>>>();
    client.saveMcpServer.mockReturnValue(pending.promise);
    await edit("files");
    await press("mcp-save");
    expect(screen.getByLabelText("Command").hasAttribute("readonly")).toBe(true);
    await press("sheet-close");
    expect(screen.getByRole("dialog")).toBeTruthy();
    await act(async () => pending.resolve({ requestId: "r", ...snapshot }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("names the chosen CLIs that cannot use the type", async () => {
    await edit("files");
    await press("mcp-type-http");
    expect(
      screen.getByText(
        "Codex cannot use HTTP. Change the type, or leave them out under “Save to”.",
      ),
    ).toBeTruthy();
    expect(saveDisabled()).toBe(true);
  });

  it("names the chosen CLIs that cannot set a working directory", async () => {
    await edit("files");
    type("Working directory", "/w");
    expect(screen.getByText(/^Claude.* cannot set a working directory/)).toBeTruthy();
    expect(saveDisabled()).toBe(true);
    await press("mcp-target-claude");
    expect(saveDisabled()).toBe(false);
  });

  it("saves an address only its CLI can complete, unless it is changed", async () => {
    const url = "${API_BASE}/mcp";
    client.getMcpServer.mockResolvedValue({
      requestId: "r",
      name: "docs",
      provider: "claude",
      config: { type: "http", url },
    } as never);
    await openServer("docs");
    await press("mcp-server-edit");
    await screen.findByDisplayValue(url);
    expect(saveDisabled()).toBe(false);
    type("URL", "${OTHER}/mcp");
    expect(saveDisabled()).toBe(true);
  });

  it("keeps what was typed and the failed save while the host is out of reach", async () => {
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof client.saveMcpServer>>>();
    client.saveMcpServer.mockReturnValue(pending.promise);
    const rerender = await edit("files");
    type("Command", "bunx");
    await press("mcp-save");
    mocks.connected = false;
    rerender();
    await act(async () => pending.reject(new Error("connection lost")));
    expect(screen.getByTestId("mcp-save-error").textContent).toBe("connection lost");
    expect(saveDisabled()).toBe(true);

    mocks.connected = true;
    rerender();
    expect(screen.getByDisplayValue("bunx")).toBeTruthy();
    expect(screen.getByTestId("mcp-save-error").textContent).toBe("connection lost");
    expect(saveDisabled()).toBe(false);
  });

  it("shows the host's error and stays open when saving fails", async () => {
    client.saveMcpServer.mockRejectedValue(new Error("nope"));
    await edit("files");
    await press("mcp-save");
    expect(screen.getByTestId("mcp-save-error").textContent).toBe("nope");
    expect(mocks.alert).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("validates a new server and limits it to CLIs that support its type", async () => {
    await open();
    await press("mcp-add");
    const dialog = within(screen.getByRole("dialog"));
    for (const [name, message] of [
      ["bad name", "Use 1-64 letters, digits, _ or -"],
      ["ait", "This name is reserved"],
      ["docs", "This name is already used"],
    ]) {
      type("Name", name!);
      expect(dialog.getByText(message!)).toBeTruthy();
    }
    type("Name", "fresh");
    fireEvent.click(screen.getByTestId("mcp-type-http"));
    expect(screen.getByTestId("mcp-target-codex").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByTestId("mcp-target-claude"));
    type("URL", "ftp://example.com");
    expect(dialog.getByText("Enter an http or https URL")).toBeTruthy();
    expect(saveDisabled()).toBe(true);
    type("URL", "https://example.com/mcp");
    await press("mcp-save");
    expect(client.saveMcpServer).toHaveBeenCalledWith({
      name: "fresh",
      mode: "create",
      config: { type: "http", url: "https://example.com/mcp" },
      providers: ["claude"],
    });
  });

  it("needs a CLI and a command before saving, and reads no definition to add", async () => {
    await open();
    await press("mcp-add");
    type("Name", "fresh");
    type("Command", "run");
    expect(saveDisabled()).toBe(true);
    expect(screen.getByText("Choose at least one CLI")).toBeTruthy();
    fireEvent.click(screen.getByTestId("mcp-target-codex"));
    await waitFor(() => expect(saveDisabled()).toBe(false));
    type("Command", " ");
    expect(saveDisabled()).toBe(true);
    expect(client.getMcpServer).not.toHaveBeenCalled();
  });
});
