/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentFeature } from "@ait/protocol/agent-types";
import { i18n } from "@/i18n/i18next";
import { AgentFeaturesControl, ComposerFeatureCommandsProvider } from "./features-menu";

const selectCommand = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/use-agent-autocomplete", () => ({
  useAgentAutocomplete: ({
    userInput,
    setUserInput,
  }: {
    userInput: string;
    setUserInput: (value: string) => void;
  }) => ({
    options: userInput
      ? [
          {
            id: "compact",
            label: "/compact",
            type: "provider_command",
            command: {
              name: "compact",
              source: "builtin",
              argumentHint: "",
              description: "Compact conversation",
            },
          },
        ]
      : [],
    onSelectOption: (option: { id: string }) => {
      selectCommand(option.id);
      setUserInput(`/${option.id} `);
    },
    isLoading: false,
  }),
}));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));

const features: AgentFeature[] = [
  { type: "toggle", id: "autoRetry", label: "Automatic retry", value: false },
  {
    type: "select",
    id: "permission",
    label: "Tools",
    value: "ask",
    options: [
      { id: "ask", label: "Ask" },
      { id: "allow", label: "Allow" },
    ],
  },
  {
    type: "select",
    id: "modelRole.advisor",
    label: "Advisor model",
    value: "test/model",
    options: [],
  },
];

beforeEach(async () => {
  vi.stubGlobal("React", React);
  selectCommand.mockClear();
  await i18n.changeLanguage("en");
});
afterEach(cleanup);

it("uses a searchable anchored menu for real functions, excluding model configuration", async () => {
  const onSetFeature = vi.fn();
  render(<AgentFeaturesControl features={features} onSetFeature={onSetFeature} />);
  fireEvent.click(screen.getByTestId("agent-controls-features"));
  expect(await screen.findByPlaceholderText("Search features...")).toBeTruthy();
  expect(screen.queryByText("Advisor model")).toBeNull();
  fireEvent.click(screen.getByText("Automatic retry"));
  expect(onSetFeature).toHaveBeenCalledWith("autoRetry", true);
  fireEvent.click(screen.getByText("Tools"));
  fireEvent.click(await screen.findByText("Allow"));
  expect(onSetFeature).toHaveBeenCalledWith("permission", "allow");
  expect(screen.getByText("Automatic retry")).toBeTruthy();
});

it("loads allowed operations through the shared command menu and inserts the selected command", async () => {
  const setUserInput = vi.fn();
  render(
    <ComposerFeatureCommandsProvider value={{ serverId: "host", agentId: "agent", setUserInput }}>
      <AgentFeaturesControl features={features} onSetFeature={vi.fn()} />
    </ComposerFeatureCommandsProvider>,
  );
  expect(selectCommand).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId("agent-controls-features"));
  const search = await screen.findByPlaceholderText("Search features...");
  fireEvent.change(search, { target: { value: "compact" } });
  expect(screen.queryByText("Automatic retry")).toBeNull();
  fireEvent.click(await screen.findByText("/compact"));
  expect(setUserInput).toHaveBeenCalledWith("/compact ");
  expect(screen.queryByPlaceholderText("Search features...")).toBeNull();
});

it("disables the trigger while configuration is unavailable", () => {
  render(<AgentFeaturesControl features={features} disabled />);
  expect(screen.getByTestId("agent-controls-features").getAttribute("aria-disabled")).toBe("true");
});

it("lists features read-only when nothing can change them", async () => {
  render(<AgentFeaturesControl features={features} />);
  fireEvent.click(screen.getByTestId("agent-controls-features"));

  fireEvent.click(await screen.findByText("Tools"));

  expect(screen.queryByText("Allow")).toBeNull();
  expect(screen.getByText("Automatic retry")).toBeTruthy();
});

it("returns from a feature's options to the feature list", async () => {
  render(<AgentFeaturesControl features={features} onSetFeature={vi.fn()} />);
  fireEvent.click(screen.getByTestId("agent-controls-features"));
  fireEvent.click(await screen.findByText("Tools"));
  expect(await screen.findByText("Allow")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: /back/i }));

  expect(await screen.findByText("Automatic retry")).toBeTruthy();
  expect(screen.queryByText("Allow")).toBeNull();
});

it("lets a draft select compatible MCP servers and restore the project defaults", async () => {
  const toggle = vi.fn();
  const reset = vi.fn();
  const managedMcp = {
    items: [
      {
        id: "a",
        name: "Docs",
        type: "http" as const,
        available: true,
        defaultEnabled: false,
        enabled: true,
      },
      {
        id: "b",
        name: "Browser",
        type: "stdio" as const,
        available: false,
        defaultEnabled: true,
        enabled: false,
      },
      {
        id: "c",
        name: "Tracker",
        type: "http" as const,
        available: true,
        defaultEnabled: true,
        enabled: true,
      },
    ],
    overrides: { a: true },
    toggle,
    reset,
  };
  render(
    <ComposerFeatureCommandsProvider
      value={{ serverId: "host", agentId: "draft", setUserInput: vi.fn(), managedMcp }}
    >
      <AgentFeaturesControl />
    </ComposerFeatureCommandsProvider>,
  );
  fireEvent.click(screen.getByTestId("agent-controls-features"));
  const row = await screen.findByTestId("mcp-servers");
  expect(row.textContent).toContain("2/3");
  fireEvent.click(row);
  const first = await screen.findByTestId("mcp-server-a");
  expect(first.textContent).toContain("Off by default");
  const unsupported = screen.getByTestId("mcp-server-b");
  expect(unsupported.textContent).toContain("Unsupported");
  expect(screen.getByTestId("mcp-server-c").textContent).toContain("On by default");
  fireEvent.click(unsupported);
  expect(toggle).not.toHaveBeenCalled();
  fireEvent.click(first);
  expect(toggle).toHaveBeenCalledExactlyOnceWith("a");
  fireEvent.click(screen.getByText("Restore project defaults"));
  expect(reset).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: /back/i }));
  expect(screen.getByTestId("mcp-servers")).toBeTruthy();
});

it.each([true, false])(
  "shows the target host and honors desktop availability (%s)",
  async (available) => {
    const setEnabled = vi.fn();
    const computerUse = { host: "Mac mini", enabled: false, available, setEnabled };
    render(
      <ComposerFeatureCommandsProvider
        value={{ serverId: "host", agentId: "draft", setUserInput: vi.fn(), computerUse }}
      >
        <AgentFeaturesControl />
      </ComposerFeatureCommandsProvider>,
    );
    fireEvent.click(screen.getByTestId("agent-controls-features"));
    const row = await screen.findByTestId("computer-use");
    expect(row.textContent).toContain("Mac mini");
    fireEvent.click(row);
    if (available) expect(setEnabled).toHaveBeenCalledWith(true);
    else expect(setEnabled).not.toHaveBeenCalled();
  },
);
