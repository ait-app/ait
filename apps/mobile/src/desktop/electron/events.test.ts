import { afterEach, describe, expect, it, vi } from "vitest";
import { listenToDesktopEvent } from "./events";

function stubEvents(on: unknown): void {
  vi.stubGlobal("window", { paseoDesktop: { events: { on } } });
}

afterEach(() => vi.unstubAllGlobals());

describe("listenToDesktopEvent", () => {
  it("unwraps event envelopes and passes bare payloads through", async () => {
    let emit: ((payload: unknown) => void) | undefined;
    const unlisten = vi.fn();
    const on = vi.fn(async (_event: string, handler: (payload: unknown) => void) => {
      emit = handler;
      return unlisten;
    });
    stubEvents(on);
    const received: unknown[] = [];

    const stop = await listenToDesktopEvent<unknown>("open-agent", (payload) =>
      received.push(payload),
    );
    emit?.({ payload: { agentId: "a1" } });
    emit?.({ agentId: "a2" });
    emit?.("plain");
    emit?.(null);
    stop();

    expect(on).toHaveBeenCalledWith("open-agent", expect.any(Function));
    expect(received).toEqual([{ agentId: "a1" }, { agentId: "a2" }, "plain", null]);
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it("returns a no-op unsubscribe when the bridge does not provide one", async () => {
    stubEvents(() => undefined);

    const stop = await listenToDesktopEvent("open-agent", () => undefined);

    expect(stop()).toBeUndefined();
  });

  it("rejects when the desktop event API is unavailable", async () => {
    vi.stubGlobal("window", { paseoDesktop: {} });

    await expect(listenToDesktopEvent("open-agent", () => undefined)).rejects.toThrow(
      "Desktop event API is unavailable.",
    );
  });
});
