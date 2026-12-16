/** @vitest-environment jsdom */
import React, { type ComponentProps } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAgentProviderDefinition } from "@ait/protocol/provider-manifest";
import { ComposerKeyboardScopeProvider } from "@/composer/keyboard-scope";
import "@/i18n/i18next";
import { AgentModeControl } from "./mode-control";

const h = vi.hoisted(() => ({ keyboard: null as unknown }));

vi.mock("@/hooks/use-shortcut-keys", () => ({ useShortcutKeys: () => null }));
vi.mock("@/hooks/use-keyboard-action-handler", () => ({
  useKeyboardActionHandler: (input: unknown) => {
    h.keyboard = input;
  },
}));
vi.mock("@/components/ui/combobox", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui/combobox")>();
  return {
    ...actual,
    Combobox: (props: ComponentProps<typeof actual.Combobox>) =>
      props.open ? (
        <div data-testid="mode-menu" data-value={props.value}>
          <input
            data-testid={props.header?.search?.testID}
            placeholder={props.header?.search?.placeholder}
            onChange={(event) => props.header?.search?.onChange(event.target.value)}
          />
          <button data-testid="mode-menu-dismiss" onClick={() => props.onOpenChange?.(false)} />
          {props.options.map((option) => (
            <span key={option.id} data-testid={`mode-${option.id}`}>
              {props.renderOption?.({
                option,
                selected: option.id === props.value,
                active: false,
                onPress: () => props.onSelect(option.id),
              })}
            </span>
          ))}
        </div>
      ) : null,
  };
});

interface KeyboardRegistration {
  enabled: boolean;
  actions: string[];
  handle: (action: { id: string }) => boolean;
}

function keyboard(): KeyboardRegistration {
  return h.keyboard as KeyboardRegistration;
}

const MODES = [
  { id: "ask", label: "Ask" },
  { id: "plan", label: "Plan" },
  { id: "build", label: "Build" },
];

type ControlProps = ComponentProps<typeof AgentModeControl>;

function mount(overrides: Partial<ControlProps> = {}, active = true) {
  const onSelectMode = vi.fn();
  const onClose = vi.fn();
  const element = (next: Partial<ControlProps> = {}, nextActive = active) => (
    <ComposerKeyboardScopeProvider isPaneFocused={nextActive} isActiveComposer={nextActive}>
      <AgentModeControl
        provider="claude"
        providerDefinitions={[]}
        modeOptions={MODES}
        selectedModeId="plan"
        onSelectMode={onSelectMode}
        onClose={onClose}
        {...overrides}
        {...next}
      />
    </ComposerKeyboardScopeProvider>
  );
  const view = render(element());
  return {
    onSelectMode,
    onClose,
    view,
    rerender: (next: Partial<ControlProps> = {}, nextActive = active) =>
      view.rerender(element(next, nextActive)),
  };
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  h.keyboard = null;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AgentModeControl", () => {
  it("shows the selected mode and switches to the one picked from its menu", () => {
    const { onSelectMode, onClose } = mount();
    const trigger = screen.getByTestId("mode-control");
    expect(trigger.getAttribute("aria-label")).toBe("Select agent mode (Plan)");

    fireEvent.click(trigger);
    expect(screen.getByTestId("mode-menu").getAttribute("data-value")).toBe("plan");
    expect(screen.getAllByTestId(/^mode-(ask|plan|build)$/)).toHaveLength(3);
    fireEvent.click(screen.getByText("Build"));

    expect(onSelectMode).toHaveBeenCalledWith("build");
    expect(screen.queryByTestId("mode-menu")).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("filters the menu by the search text and forgets the search when it closes", () => {
    const { onClose } = mount();
    fireEvent.click(screen.getByTestId("mode-control"));

    fireEvent.change(screen.getByTestId("mode-search-input"), { target: { value: "  BUI " } });
    expect(screen.queryByTestId("mode-ask")).toBeNull();
    expect(screen.getByTestId("mode-build")).toBeTruthy();

    fireEvent.click(screen.getByTestId("mode-control"));
    expect(screen.queryByTestId("mode-menu")).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("mode-control"));
    expect(screen.getByTestId("mode-ask")).toBeTruthy();
  });

  it("falls back to the first mode when the stored one is not offered here", () => {
    mount({ selectedModeId: "retired-mode" });

    expect(screen.getByTestId("mode-control").getAttribute("aria-label")).toBe(
      "Select agent mode (Ask)",
    );
  });

  it("renders nothing when the provider has no modes", () => {
    const { view } = mount({ modeOptions: [] });

    expect(view.container.childElementCount).toBe(0);
  });

  it("cycles to the next mode from the keyboard, wrapping at the end", () => {
    const { onSelectMode, rerender } = mount();
    expect(keyboard()).toMatchObject({ enabled: true, actions: ["message-input.mode-cycle"] });

    expect(keyboard().handle({ id: "message-input.mode-cycle" })).toBe(true);
    expect(onSelectMode).toHaveBeenLastCalledWith("build");

    rerender({ selectedModeId: "build" });
    expect(keyboard().handle({ id: "message-input.mode-cycle" })).toBe(true);
    expect(onSelectMode).toHaveBeenLastCalledWith("ask");
    expect(keyboard().handle({ id: "message-input.send" })).toBe(false);
  });

  it("skips AIT YOLO when cycling, allows explicit selection and cycles back out", () => {
    const ait = getAgentProviderDefinition("ait-agent");
    const { onSelectMode, rerender } = mount({
      provider: ait.id,
      providerDefinitions: [ait],
      modeOptions: ait.modes,
      selectedModeId: "acceptEdits",
    });
    expect(keyboard().handle({ id: "message-input.mode-cycle" })).toBe(true);
    expect(onSelectMode).toHaveBeenLastCalledWith("review");
    fireEvent.click(screen.getByTestId("mode-control"));
    expect(screen.queryByTestId("mode-read-only")).toBeNull();
    fireEvent.click(screen.getByText("YOLO"));
    expect(onSelectMode).toHaveBeenLastCalledWith("yolo");
    rerender({ selectedModeId: "yolo" });
    expect(keyboard().handle({ id: "message-input.mode-cycle" })).toBe(true);
    expect(onSelectMode).toHaveBeenLastCalledWith("review");
  });

  it("shows a saved AIT read-only session as Plan when the host has merged them", () => {
    const ait = getAgentProviderDefinition("ait-agent");
    const { onSelectMode } = mount({
      provider: ait.id,
      modeOptions: ait.modes,
      selectedModeId: "read-only",
    });
    fireEvent.click(screen.getByTestId("mode-control"));
    expect(screen.getByTestId("mode-menu").getAttribute("data-value")).toBe("plan");
    expect(onSelectMode).not.toHaveBeenCalled();
  });

  it("leaves the cycle shortcut alone when disabled, inactive or with a single mode", () => {
    const { onSelectMode, rerender } = mount({ disabled: true });
    expect(keyboard().enabled).toBe(false);
    expect(keyboard().handle({ id: "message-input.mode-cycle" })).toBe(false);

    rerender({ disabled: false }, false);
    expect(keyboard().enabled).toBe(false);
    expect(keyboard().handle({ id: "message-input.mode-cycle" })).toBe(false);

    rerender({ disabled: false, modeOptions: [MODES[0]] }, true);
    expect(keyboard().enabled).toBe(false);
    expect(keyboard().handle({ id: "message-input.mode-cycle" })).toBe(false);
    expect(onSelectMode).not.toHaveBeenCalled();
  });
});
