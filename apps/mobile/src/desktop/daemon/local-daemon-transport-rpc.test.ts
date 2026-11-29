import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultLocalDaemonTransportRpc } from "./local-daemon-transport-rpc";

afterEach(() => vi.unstubAllGlobals());

describe("defaultLocalDaemonTransportRpc", () => {
  it("drives a transport session through the desktop main process", async () => {
    const invocations: Array<[string, Record<string, unknown> | undefined]> = [];
    const unlisten = vi.fn();
    let emit: ((payload: unknown) => void) | undefined;
    vi.stubGlobal("window", {
      paseoDesktop: {
        invoke: async (command: string, args?: Record<string, unknown>) => {
          invocations.push([command, args]);
        },
        events: {
          on: async (_event: string, handler: (payload: unknown) => void) => {
            emit = handler;
            return unlisten;
          },
        },
      },
    });
    const events: unknown[] = [];
    const target = { transportType: "socket" as const, transportPath: "/tmp/ait.sock" };

    const stop = await defaultLocalDaemonTransportRpc.listenToEvents((event) => events.push(event));
    await defaultLocalDaemonTransportRpc.openSession({ sessionId: "s1", target });
    emit?.({ sessionId: "s1", kind: "open" });
    await defaultLocalDaemonTransportRpc.sendMessage({ sessionId: "s1", text: "ping" });
    await defaultLocalDaemonTransportRpc.closeSession("s1");
    stop();

    expect(invocations).toEqual([
      ["open_local_daemon_transport", { sessionId: "s1", target }],
      ["send_local_daemon_transport_message", { sessionId: "s1", text: "ping" }],
      ["close_local_daemon_transport", { sessionId: "s1" }],
    ]);
    expect(events).toEqual([expect.objectContaining({ sessionId: "s1", kind: "open" })]);
    expect(unlisten).toHaveBeenCalledTimes(1);
  });
});
