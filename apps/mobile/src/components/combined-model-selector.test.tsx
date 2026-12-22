/** @vitest-environment jsdom */
import { forwardRef, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n/i18next";
import { CombinedModelSelector } from "@/components/combined-model-selector";

interface BrowserViewProps {
  onSelect: (provider: string, modelId: string) => void;
  onApplyProfile: (profileId: string) => void;
  onEditProfiles?: () => void;
  onRetryProvider?: (provider: string) => void;
  isRetryingProvider: boolean;
  scrolling: string;
  modelPresets?: { cwd: string; selected: unknown; apply: (...args: unknown[]) => void };
}

const mocks = vi.hoisted(() => ({
  isWeb: true,
  compact: false,
  browserInput: null as null | Record<string, unknown>,
  browserView: null as null | Record<string, unknown>,
  prepareToOpen: vi.fn(),
  reset: vi.fn(),
  combobox: null as null | Record<string, unknown>,
}));

vi.mock("@/constants/platform", () => ({
  get isWeb() {
    return mocks.isWeb;
  },
  get isNative() {
    return !mocks.isWeb;
  },
}));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => mocks.compact,
}));
vi.mock("@/components/model-browser-view", () => ({
  resolveModelBrowserScrolling: ({
    isNative,
    isCompact,
  }: {
    isNative: boolean;
    isCompact: boolean;
  }) => (isNative && isCompact ? "sheet" : "independent"),
}));
// The browser's own behaviour is tested with the browser; here it is a set of buttons that
// make each choice the selector has to react to.
vi.mock("@/components/model-browser", () => ({
  useModelBrowser: (input: Record<string, unknown>) => {
    mocks.browserInput = input;
    return {
      prepareToOpen: mocks.prepareToOpen,
      reset: mocks.reset,
      selectedModelLabel: "Claude Sonnet",
      triggerLabel: "Sonnet",
      desktopFixedHeight: 420,
      header: { title: "Models" },
      isProviderView: false,
    };
  },
  ModelProviderGlyph: ({ provider, size }: { provider: string; size: number }) => (
    <i data-testid="provider-glyph" data-provider={provider} data-size={size} />
  ),
  ModelBrowser: (props: BrowserViewProps) => {
    mocks.browserView = props as unknown as Record<string, unknown>;
    return (
      <div data-testid="model-browser">
        <button onClick={() => props.onSelect("codex", "gpt-5")}>pick gpt-5</button>
        <button onClick={() => props.onApplyProfile("profile-1")}>apply profile</button>
        {props.onEditProfiles ? (
          <button onClick={props.onEditProfiles}>edit profiles</button>
        ) : null}
        {props.modelPresets ? (
          <button onClick={() => props.modelPresets?.apply("preset-fast", { scope: "agent" })}>
            apply preset
          </button>
        ) : null}
      </div>
    );
  },
}));
vi.mock("@/components/ui/combobox", () => ({
  Combobox: (props: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    children: ReactNode;
    footer?: ReactNode;
  }) => {
    mocks.combobox = props as unknown as Record<string, unknown>;
    return props.open ? (
      <div role="dialog">
        <button onClick={() => props.onOpenChange(false)}>dismiss</button>
        {props.children}
        {props.footer}
      </div>
    ) : null;
  },
}));
vi.mock("@/components/ui/combobox-trigger", () => ({
  ComboboxTrigger: forwardRef<
    HTMLButtonElement,
    {
      children: ReactNode;
      onPress: () => void;
      disabled: boolean;
      accessibilityLabel: string;
      testID: string;
      chevron?: null;
    }
  >(function Trigger({ children, onPress, disabled, accessibilityLabel, testID, chevron }, ref) {
    return (
      <button
        ref={ref}
        aria-label={accessibilityLabel}
        data-testid={testID}
        data-caret={String(chevron !== null)}
        disabled={disabled}
        onClick={onPress}
      >
        {children}
      </button>
    );
  }),
}));

type SelectorProps = Parameters<typeof CombinedModelSelector>[0];

function renderSelector(props: Partial<SelectorProps> = {}) {
  const onSelect = vi.fn();
  render(
    <CombinedModelSelector
      providers={[]}
      selectedProvider="claude"
      selectedModel="sonnet"
      onSelect={onSelect}
      isLoading={false}
      {...props}
    />,
  );
  return { onSelect };
}

function trigger(): HTMLElement {
  return screen.getByTestId("combined-model-selector");
}

beforeEach(() => {
  mocks.isWeb = true;
  mocks.compact = false;
  mocks.prepareToOpen.mockReset();
  mocks.reset.mockReset();
  mocks.browserView = null;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("combined model selector", () => {
  it("shows the selected model with its provider glyph and opens the model browser", () => {
    const onOpen = vi.fn();
    const onClose = vi.fn();
    renderSelector({ onOpen, onClose, serverId: "host-1", isLoading: true });
    expect(trigger().textContent).toBe("Sonnet");
    expect(trigger().getAttribute("aria-label")).toBe("Select model (Claude Sonnet)");
    expect(screen.getByTestId("provider-glyph").dataset.provider).toBe("claude");
    expect(mocks.browserInput).toMatchObject({
      selectedProvider: "claude",
      selectedModel: "sonnet",
      isLoading: true,
      serverId: "host-1",
      profiles: null,
    });
    expect(screen.queryByTestId("model-browser")).toBeNull();

    fireEvent.click(trigger());
    expect(screen.getByTestId("model-browser")).toBeTruthy();
    expect(mocks.prepareToOpen).toHaveBeenCalledOnce();
    expect(onOpen).toHaveBeenCalledOnce();
    expect(mocks.combobox).toMatchObject({ desktopFixedHeight: 420, header: { title: "Models" } });

    fireEvent.click(screen.getByText("dismiss"));
    expect(screen.queryByTestId("model-browser")).toBeNull();
    expect(mocks.reset).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
    // The trigger toggles: a second press on an open selector closes it.
    fireEvent.click(trigger());
    fireEvent.click(trigger());
    expect(screen.queryByTestId("model-browser")).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("reports the chosen model and closes", () => {
    const { onSelect } = renderSelector();
    fireEvent.click(trigger());
    fireEvent.click(screen.getByText("pick gpt-5"));
    expect(onSelect).toHaveBeenCalledWith("codex", "gpt-5");
    expect(screen.queryByTestId("model-browser")).toBeNull();
    expect(mocks.reset).toHaveBeenCalledOnce();
  });

  it("applies a profile and closes", () => {
    const onApplyProfile = vi.fn();
    renderSelector({ onApplyProfile });
    fireEvent.click(trigger());
    expect(screen.queryByText("edit profiles")).toBeNull();
    fireEvent.click(screen.getByText("apply profile"));
    expect(onApplyProfile).toHaveBeenCalledWith("profile-1");
    expect(screen.queryByTestId("model-browser")).toBeNull();
  });

  it("closes before handing over to the profile editor", () => {
    const order: string[] = [];
    renderSelector({
      onClose: () => order.push("closed"),
      onEditProfiles: () => order.push("editing"),
    });
    fireEvent.click(trigger());
    fireEvent.click(screen.getByText("edit profiles"));
    expect(order).toEqual(["closed", "editing"]);
    expect(screen.queryByTestId("model-browser")).toBeNull();
  });

  it("applies a model preset through the caller's controls and closes", () => {
    const apply = vi.fn();
    const modelPresets = {
      cwd: "/repo",
      contextAgentId: "agent-1",
      contextRevision: 3,
      selectionKnown: true,
      presetActive: false,
      permissionDenied: false,
      supported: true,
      selected: { id: "preset-slow" },
      apply,
    } as unknown as NonNullable<SelectorProps["modelPresets"]>;
    renderSelector({ modelPresets });
    expect(mocks.browserInput).toMatchObject({ cwd: "/repo" });
    fireEvent.click(trigger());
    expect(mocks.browserView?.modelPresets).toMatchObject({
      cwd: "/repo",
      contextAgentId: "agent-1",
      selected: { id: "preset-slow" },
      supported: true,
    });
    fireEvent.click(screen.getByText("apply preset"));
    expect(apply).toHaveBeenCalledWith("preset-fast", { scope: "agent" });
    expect(screen.queryByTestId("model-browser")).toBeNull();
  });

  it("passes provider retry state through to the browser", () => {
    const onRetryProvider = vi.fn();
    renderSelector({ onRetryProvider, isRetryingProvider: true });
    fireEvent.click(trigger());
    expect(mocks.browserView).toMatchObject({
      onRetryProvider,
      isRetryingProvider: true,
      scrolling: "independent",
    });
  });

  it("omits the glyph without a provider and the caret when the toolbar says so", () => {
    renderSelector({ selectedProvider: " ", toolbar: { glyphSize: 20, showCaret: false } });
    expect(screen.queryByTestId("provider-glyph")).toBeNull();
    expect(trigger().dataset.caret).toBe("false");
    cleanup();
    renderSelector({ toolbar: { glyphSize: 20, showCaret: true } });
    expect(screen.getByTestId("provider-glyph").dataset.size).toBe("20");
    expect(trigger().dataset.caret).toBe("true");
  });

  it("names the model's detail on the trigger and shows the footer under the browser", () => {
    renderSelector({
      triggerDetail: "High",
      footer: <div data-testid="picker-footer" />,
    });
    expect(screen.getByTestId("combined-model-selector").textContent).toContain("Sonnet");
    expect(screen.getByTestId("combined-model-detail").textContent).toBe("· High");
    expect(screen.queryByTestId("picker-footer")).toBeNull();

    fireEvent.click(screen.getByTestId("combined-model-selector"));
    const dialog = screen.getByRole("dialog");
    expect(dialog.lastElementChild?.getAttribute("data-testid")).toBe("picker-footer");
  });

  it("stays open after a pick the footer still has a choice for, until the footer closes it", () => {
    const order: string[] = [];
    const onClose = vi.fn();
    const awaitsFooterChoice = vi.fn((provider: string, modelId: string) => {
      order.push(`asked ${provider}/${modelId}`);
      return true;
    });
    const { onSelect } = renderSelector({
      onClose,
      awaitsFooterChoice,
      footer: ({ awaitingChoice, close }) => (
        <button data-testid="picker-footer" data-awaiting={String(awaitingChoice)} onClick={close}>
          level
        </button>
      ),
    });
    onSelect.mockImplementation(() => order.push("selected"));
    fireEvent.click(trigger());
    expect(screen.getByTestId("picker-footer").dataset.awaiting).toBe("false");

    fireEvent.click(screen.getByText("pick gpt-5"));
    // The question comes first: it compares the pick with the model still selected.
    expect(order).toEqual(["asked codex/gpt-5", "selected"]);
    expect(screen.getByTestId("model-browser")).toBeTruthy();
    expect(screen.getByTestId("picker-footer").dataset.awaiting).toBe("true");
    expect(mocks.reset).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("picker-footer"));
    expect(screen.queryByTestId("model-browser")).toBeNull();
    expect(mocks.reset).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();

    // The wait ends with the picker: opened again, the footer is not finishing a pick.
    fireEvent.click(trigger());
    expect(screen.getByTestId("picker-footer").dataset.awaiting).toBe("false");
  });

  it("closes on a pick the footer has nothing to add to, and stops waiting when dismissed", () => {
    const awaitsFooterChoice = vi.fn(() => false);
    renderSelector({
      awaitsFooterChoice,
      footer: ({ awaitingChoice }) => (
        <div data-testid="picker-footer" data-awaiting={String(awaitingChoice)} />
      ),
    });
    fireEvent.click(trigger());
    fireEvent.click(screen.getByText("pick gpt-5"));
    expect(screen.queryByTestId("model-browser")).toBeNull();

    awaitsFooterChoice.mockReturnValue(true);
    fireEvent.click(trigger());
    fireEvent.click(screen.getByText("pick gpt-5"));
    expect(screen.getByTestId("picker-footer").dataset.awaiting).toBe("true");
    fireEvent.click(screen.getByText("dismiss"));
    fireEvent.click(trigger());
    expect(screen.getByTestId("picker-footer").dataset.awaiting).toBe("false");
  });

  it("cannot be opened while disabled", () => {
    renderSelector({ disabled: true });
    fireEvent.click(trigger());
    expect(screen.queryByTestId("model-browser")).toBeNull();
    expect(mocks.prepareToOpen).not.toHaveBeenCalled();
  });
});

describe("combined model selector with a custom trigger", () => {
  it.each([false, true])(
    "hands the trigger its label and state and opens from it (triggerFill=%s)",
    (triggerFill) => {
      const seen: Array<{ isOpen: boolean; disabled: boolean }> = [];
      renderSelector({
        triggerFill,
        renderTrigger: ({ selectedModelLabel, onPress, isOpen, disabled }) => {
          seen.push({ isOpen, disabled });
          return <span onClick={onPress}>{`Model: ${selectedModelLabel}`}</span>;
        },
      });
      expect(trigger().textContent).toBe("Model: Sonnet");
      expect(trigger().getAttribute("aria-label")).toBe("Select model (Claude Sonnet)");
      expect(seen.at(-1)).toEqual({ isOpen: false, disabled: false });
      fireEvent.click(trigger());
      expect(screen.getByTestId("model-browser")).toBeTruthy();
      expect(seen.at(-1)).toEqual({ isOpen: true, disabled: false });
    },
  );
});

describe("combined model selector on native", () => {
  beforeEach(() => {
    mocks.isWeb = false;
    mocks.compact = true;
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
  });

  function nextFrame() {
    act(() => {
      vi.advanceTimersToNextFrame(); // virtual time
    });
  }

  it("shows a placeholder for the first frame so the sheet opens without waiting for the list", () => {
    renderSelector();
    fireEvent.click(trigger());
    expect(screen.getByRole("dialog").textContent).toContain("Loading model selector...");
    expect(screen.queryByTestId("model-browser")).toBeNull();
    nextFrame();
    expect(screen.getByTestId("model-browser")).toBeTruthy();
    expect(mocks.browserView).toMatchObject({ scrolling: "sheet" });
  });

  it("starts from the placeholder again each time it is opened", () => {
    renderSelector();
    fireEvent.click(trigger());
    nextFrame();
    fireEvent.click(screen.getByText("dismiss"));
    fireEvent.click(trigger());
    expect(screen.queryByTestId("model-browser")).toBeNull();
    expect(screen.getByRole("dialog").textContent).toContain("Loading model selector...");
  });

  it("drops the pending frame when it is closed straight away", () => {
    renderSelector();
    fireEvent.click(trigger());
    fireEvent.click(screen.getByText("dismiss"));
    nextFrame();
    fireEvent.click(trigger());
    expect(screen.queryByTestId("model-browser")).toBeNull();
  });
});
