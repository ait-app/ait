/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@/i18n/i18next";
import { DictationOverlay } from "@/components/dictation-controls";

vi.mock("@/components/volume-meter", () => ({
  VolumeMeter: ({ volume }: { volume: number }) => <meter data-testid="volume" value={volume} />,
}));

type OverlayProps = Parameters<typeof DictationOverlay>[0];

function renderOverlay(props: Partial<OverlayProps> = {}) {
  const handlers = {
    onCancel: vi.fn(),
    onAccept: vi.fn(),
    onAcceptAndSend: vi.fn(),
    onRetry: vi.fn(),
    onDiscard: vi.fn(),
  };
  const view = render(
    <DictationOverlay
      volume={0.4}
      duration={0}
      isRecording
      isProcessing={false}
      status="recording"
      {...handlers}
      {...props}
    />,
  );
  return { ...handlers, container: view.container };
}

function buttonLabels(): string[] {
  return screen.getAllByRole("button").map((button) => button.getAttribute("aria-label") ?? "");
}

afterEach(cleanup);

describe("dictation overlay", () => {
  it("renders nothing while dictation is idle", () => {
    const { container } = renderOverlay({ isRecording: false, status: "idle" });
    expect(container.innerHTML).toBe("");
  });

  it("offers cancel, insert, and insert-and-send while recording", () => {
    const handlers = renderOverlay({ duration: 75 });
    expect(buttonLabels()).toEqual([
      "Cancel dictation",
      "Insert transcription",
      "Insert transcription and send",
    ]);
    expect(handlers.container.textContent).toBe("01:15");
    expect((screen.getByTestId("volume") as HTMLMeterElement).value).toBeCloseTo(0.4);

    fireEvent.click(screen.getByLabelText("Insert transcription"));
    expect(handlers.onAccept).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByLabelText("Insert transcription and send"));
    expect(handlers.onAcceptAndSend).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByLabelText("Cancel dictation"));
    expect(handlers.onCancel).toHaveBeenCalledOnce();
    expect(handlers.onDiscard).not.toHaveBeenCalled();
  });

  it.each([
    [0, "00:00"],
    [9, "00:09"],
    [600, "10:00"],
    [3725, "62:05"],
  ])("shows %d seconds as %s", (duration, text) => {
    const { container } = renderOverlay({ duration });
    expect(container.textContent).toBe(text);
  });

  it("locks every action while the recording is being transcribed", () => {
    const handlers = renderOverlay({
      isRecording: false,
      isProcessing: true,
      status: "uploading",
    });
    expect(buttonLabels()).toEqual(["Cancel dictation"]);
    const cancel = screen.getByLabelText("Cancel dictation");
    expect(cancel.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(cancel);
    expect(handlers.onCancel).not.toHaveBeenCalled();
  });

  it("explains a failure and offers retry or discard", () => {
    const handlers = renderOverlay({
      isRecording: false,
      status: "failed",
      errorText: "microphone unavailable",
      duration: 5,
    });
    expect(buttonLabels()).toEqual(["Cancel dictation", "Retry dictation"]);
    expect(handlers.container.textContent).toBe("00:05Dictation failed: microphone unavailable");
    fireEvent.click(screen.getByLabelText("Retry dictation"));
    expect(handlers.onRetry).toHaveBeenCalledOnce();
    // Cancelling a failed dictation discards the kept recording.
    fireEvent.click(screen.getByLabelText("Cancel dictation"));
    expect(handlers.onDiscard).toHaveBeenCalledOnce();
    expect(handlers.onCancel).not.toHaveBeenCalled();
  });

  it("falls back to a generic failure message and to cancel when discard is not offered", () => {
    const handlers = renderOverlay({
      isRecording: false,
      status: "failed",
      onDiscard: undefined,
    });
    expect(handlers.container.textContent).toContain("Dictation failed. Tap retry.");
    fireEvent.click(screen.getByLabelText("Cancel dictation"));
    expect(handlers.onCancel).toHaveBeenCalledOnce();
  });

  it("keeps cancel available when a retry of a failed dictation is processing", () => {
    const handlers = renderOverlay({ isRecording: false, isProcessing: true, status: "failed" });
    expect(buttonLabels()).toEqual(["Cancel dictation"]);
    fireEvent.click(screen.getByLabelText("Cancel dictation"));
    expect(handlers.onDiscard).toHaveBeenCalledOnce();
  });
});
