/** @vitest-environment jsdom */
import React, { useRef, type ComponentProps, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import type { ProviderSelectorProvider } from "@/provider-selection/provider-selection";
import { CompactModelSheet } from "./model-sheet";

interface FakeBrowser {
  input: { providers: ProviderSelectorProvider[] };
  header: { title: string; search?: { placeholder: string } };
  selectedModelLabel: string;
  triggerLabel: string;
  showAll: ReturnType<typeof vi.fn>;
  reset: ReturnType<typeof vi.fn>;
  drillDown: ReturnType<typeof vi.fn>;
}

interface BrowserProps {
  state: FakeBrowser;
  onSelect: (provider: string, modelId: string) => void;
  onApplyProfile?: (profileId: string) => void;
  onEditProfiles?: () => void;
  modelPresets?: { apply: (...args: unknown[]) => void; cwd?: string | null };
  rootBrowseContent?: ReactNode;
}

const harness = vi.hoisted(() => ({
  compact: false,
  browsers: [] as FakeBrowser[],
  browserProps: new Map<FakeBrowser, BrowserProps>(),
  sheetHeaders: new Map<string, unknown>(),
}));

vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => harness.compact }));
vi.mock("@/components/model-browser", () => ({
  useModelBrowser: (input: FakeBrowser["input"]) => {
    const ref = useRef<FakeBrowser | null>(null);
    if (!ref.current) {
      ref.current = {
        input,
        header: { title: "Models", search: { placeholder: "Search all providers" } },
        selectedModelLabel: "codex/gpt-5.4",
        triggerLabel: "codex/gpt-5.4",
        showAll: vi.fn(),
        reset: vi.fn(),
        drillDown: vi.fn(),
      };
      harness.browsers.push(ref.current);
    }
    ref.current.input = input;
    return ref.current;
  },
  ModelBrowser: (props: BrowserProps) => {
    harness.browserProps.set(props.state, props);
    return <>{props.rootBrowseContent}</>;
  },
}));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    visible,
    children,
    testID,
    header,
    onClose,
  }: ComponentProps<typeof import("@/components/adaptive-modal-sheet").AdaptiveModalSheet>) => {
    harness.sheetHeaders.set(testID ?? "", header);
    return visible ? (
      <div data-testid={testID}>
        <button type="button" data-testid={`${testID}-close`} onClick={onClose} />
        {children}
      </div>
    ) : null;
  },
}));

const providers = [
  { id: "codex", label: "Codex" },
  { id: "claude", label: "Claude" },
] as ProviderSelectorProvider[];

function root(): FakeBrowser {
  return harness.browsers[0]!;
}
function browser(): FakeBrowser {
  return harness.browsers[1]!;
}
function propsOf(state: FakeBrowser): BrowserProps {
  const props = harness.browserProps.get(state);
  if (!props) throw new Error("model browser not rendered");
  return props;
}

function renderSheet(overrides: Partial<ComponentProps<typeof CompactModelSheet>> = {}) {
  const handlers = {
    onSelect: vi.fn(),
    onOpen: vi.fn(),
    onClose: vi.fn(),
    onApplyProfile: vi.fn(),
    onEditProfiles: vi.fn(),
  };
  render(
    <CompactModelSheet
      providers={providers}
      selectedProvider="codex"
      selectedModel="gpt-5.4"
      thinkingLabel="High"
      isLoading={false}
      glyphSize={16}
      canSwitchProvider
      {...handlers}
      {...overrides}
    >
      <div data-testid="extra-controls" />
    </CompactModelSheet>,
  );
  return handlers;
}

beforeEach(async () => {
  vi.stubGlobal("React", React);
  await i18n.changeLanguage("en");
  harness.compact = false;
  harness.browsers.length = 0;
  harness.browserProps.clear();
  harness.sheetHeaders.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("CompactModelSheet on desktop", () => {
  it("shows the short model name and opens the sheet with every provider", () => {
    const handlers = renderSheet();
    const trigger = screen.getByTestId("combined-model-selector");

    expect(trigger.textContent).toBe("gpt-5.4High");
    fireEvent.click(trigger);

    expect(root().showAll).toHaveBeenCalledOnce();
    expect(handlers.onOpen).toHaveBeenCalledOnce();
    expect(screen.getByTestId("agent-controls-model-sheet")).toBeTruthy();
    expect(screen.getByTestId("extra-controls")).toBeTruthy();
  });

  it("closes and resets both browsers after a model is picked", () => {
    const handlers = renderSheet();
    fireEvent.click(screen.getByTestId("combined-model-selector"));

    act(() => propsOf(root()).onSelect("claude", "opus"));

    expect(handlers.onSelect).toHaveBeenCalledWith("claude", "opus");
    expect(screen.queryByTestId("agent-controls-model-sheet")).toBeNull();
    expect(root().reset).toHaveBeenCalled();
    expect(browser().reset).toHaveBeenCalled();
    expect(handlers.onClose).toHaveBeenCalledOnce();
  });

  it("toggles closed when the trigger is pressed again", () => {
    const handlers = renderSheet();
    const trigger = screen.getByTestId("combined-model-selector");

    fireEvent.click(trigger);
    fireEvent.click(trigger);

    expect(screen.queryByTestId("agent-controls-model-sheet")).toBeNull();
    expect(handlers.onClose).toHaveBeenCalledOnce();
  });

  it("closes after applying a profile or a preset and before editing profiles", () => {
    const apply = vi.fn();
    const handlers = renderSheet({ modelPresets: { cwd: "/repo", apply } });

    fireEvent.click(screen.getByTestId("combined-model-selector"));
    act(() => propsOf(root()).onApplyProfile?.("profile-1"));
    expect(handlers.onApplyProfile).toHaveBeenCalledWith("profile-1");
    expect(screen.queryByTestId("agent-controls-model-sheet")).toBeNull();

    fireEvent.click(screen.getByTestId("combined-model-selector"));
    act(() => propsOf(root()).modelPresets?.apply("codex", { modelId: "x" }, { name: "Work" }));
    expect(apply).toHaveBeenCalledWith("codex", { modelId: "x" }, { name: "Work" });
    expect(screen.queryByTestId("agent-controls-model-sheet")).toBeNull();

    fireEvent.click(screen.getByTestId("combined-model-selector"));
    act(() => propsOf(root()).onEditProfiles?.());
    expect(handlers.onEditProfiles).toHaveBeenCalledOnce();
    expect(screen.queryByTestId("agent-controls-model-sheet")).toBeNull();
    expect(handlers.onClose).toHaveBeenCalledTimes(3);
  });

  it("limits a fixed-provider sheet to the selected provider and narrows its search", () => {
    renderSheet({ canSwitchProvider: false, selectedProvider: "claude" });

    expect(root().input.providers.map((provider) => provider.id)).toEqual(["claude"]);
    expect(harness.sheetHeaders.get("agent-controls-model-sheet")).toMatchObject({
      title: "Select model",
      search: { placeholder: expect.not.stringMatching(/^Search all providers$/) },
    });
  });

  it("falls back to the first provider when the selected one is not offered", () => {
    renderSheet({ canSwitchProvider: false, selectedProvider: "gemini" });

    expect(root().input.providers.map((provider) => provider.id)).toEqual(["codex"]);
  });
});

describe("CompactModelSheet on a phone", () => {
  beforeEach(() => {
    harness.compact = true;
  });

  it("keeps the settings sheet open while searching a model", () => {
    const handlers = renderSheet();
    fireEvent.click(screen.getByTestId("combined-model-selector"));
    root().showAll.mockClear();

    act(() => propsOf(root()).onSelect("codex", "gpt-5.4-mini"));

    expect(handlers.onSelect).toHaveBeenCalledWith("codex", "gpt-5.4-mini");
    expect(root().showAll).toHaveBeenCalledOnce();
    expect(screen.getByTestId("agent-controls-model-sheet")).toBeTruthy();
  });

  it("pushes a browser of every provider and closes it after a pick", () => {
    const handlers = renderSheet();
    fireEvent.click(screen.getByTestId("combined-model-selector"));

    fireEvent.click(screen.getByTestId("agent-controls-model"));
    expect(browser().showAll).toHaveBeenCalledOnce();
    expect(screen.getByTestId("agent-controls-model-browser-sheet")).toBeTruthy();

    act(() => propsOf(browser()).onSelect("claude", "opus"));
    expect(handlers.onSelect).toHaveBeenCalledWith("claude", "opus");
    expect(screen.queryByTestId("agent-controls-model-browser-sheet")).toBeNull();
    expect(browser().reset).toHaveBeenCalled();
    expect(screen.getByTestId("agent-controls-model-sheet")).toBeTruthy();
  });

  it("opens a fixed-provider browser on that provider's models", () => {
    renderSheet({ canSwitchProvider: false });
    fireEvent.click(screen.getByTestId("combined-model-selector"));

    fireEvent.click(screen.getByTestId("agent-controls-model"));

    expect(browser().drillDown).toHaveBeenCalledWith("codex", "Codex");
    fireEvent.click(screen.getByTestId("agent-controls-model-browser-sheet-close"));
    expect(screen.queryByTestId("agent-controls-model-browser-sheet")).toBeNull();
  });
});
