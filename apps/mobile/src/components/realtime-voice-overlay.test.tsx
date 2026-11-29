// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { RealtimeVoiceOverlay } from "./realtime-voice-overlay";

const voice = vi.hoisted(() => ({ volume: 0.4, isSpeaking: true }));

vi.mock("@/contexts/voice-context", () => ({ useVoiceTelemetry: () => voice }));
vi.mock("./volume-meter", () => ({
  VolumeMeter: (props: { volume: number; isMuted: boolean; isSpeaking: boolean }) => (
    <span data-testid="volume-meter" data-props={JSON.stringify(props)} />
  ),
}));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <span data-testid="spinner" />,
}));
vi.mock("lucide-react-native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lucide-react-native")>()),
  Mic: () => <span data-icon="Mic" />,
  MicOff: () => <span data-icon="MicOff" />,
  Square: () => <span data-icon="Square" />,
}));

function renderOverlay(props: Partial<React.ComponentProps<typeof RealtimeVoiceOverlay>> = {}) {
  const onToggleMute = vi.fn();
  const onStop = vi.fn();
  const view = render(
    <RealtimeVoiceOverlay
      isMuted={false}
      isSwitching={false}
      onToggleMute={onToggleMute}
      onStop={onStop}
      {...props}
    />,
  );
  return { onToggleMute, onStop, ...view };
}

beforeEach(async () => {
  vi.stubGlobal("React", React);
  await i18n.changeLanguage("en");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("RealtimeVoiceOverlay", () => {
  it("feeds the meter the live microphone level and mute state", () => {
    renderOverlay({ isMuted: true });
    expect(JSON.parse(screen.getByTestId("volume-meter").getAttribute("data-props") ?? "")).toEqual(
      { volume: 0.4, isMuted: true, isSpeaking: true },
    );
  });

  it("mutes and stops the session from its two buttons", () => {
    const { onToggleMute, onStop } = renderOverlay();
    const mute = screen.getByRole("button", { name: "Mute realtime voice" });
    expect(mute.querySelector("[data-icon]")?.getAttribute("data-icon")).toBe("Mic");
    fireEvent.click(mute);
    expect(onToggleMute).toHaveBeenCalledTimes(1);

    const stop = screen.getByRole("button", { name: "Stop realtime voice and interrupt turn" });
    expect(stop.querySelector("[data-icon]")?.getAttribute("data-icon")).toBe("Square");
    fireEvent.click(stop);
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("offers unmuting while muted", () => {
    renderOverlay({ isMuted: true });
    const unmute = screen.getByRole("button", { name: "Unmute realtime voice" });
    expect(unmute.querySelector("[data-icon]")?.getAttribute("data-icon")).toBe("MicOff");
    expect(screen.queryByRole("button", { name: "Mute realtime voice" })).toBeNull();
  });

  it("locks both buttons and shows progress while the voice session is switching", () => {
    const { onToggleMute, onStop } = renderOverlay({ isSwitching: true });
    const mute = screen.getByRole("button", { name: "Mute realtime voice" });
    const stop = screen.getByRole("button", { name: "Stop realtime voice and interrupt turn" });
    expect(mute.getAttribute("aria-disabled")).toBe("true");
    expect(stop.getAttribute("aria-disabled")).toBe("true");
    expect(stop.querySelector('[data-testid="spinner"]')).not.toBeNull();

    fireEvent.click(mute);
    fireEvent.click(stop);
    expect(onToggleMute).not.toHaveBeenCalled();
    expect(onStop).not.toHaveBeenCalled();
  });
});
