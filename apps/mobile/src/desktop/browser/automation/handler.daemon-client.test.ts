import { BROWSER_AUTOMATION_COMMAND_NAMES } from "@ait/protocol/browser-automation/rpc-schemas";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import type { SessionInboundMessage, SessionOutboundMessage } from "@ait/protocol/messages";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mountBrowserAutomationDaemonClientHandler } from "./handler";

type BrowserAutomationExecuteRequest = Extract<
  SessionOutboundMessage,
  { type: "browser.automation.execute.request" }
>;
type BrowserAutomationExecuteResponse = Extract<
  SessionInboundMessage,
  { type: "browser.automation.execute.response" }
>;

interface Observer {
  snapshot: (value: unknown) => void;
  update: (message: { type: string }) => void;
}

function fakeDaemonClient() {
  const observers = new Set<Observer>();
  const responses: BrowserAutomationExecuteResponse[] = [];
  const registrations: unknown[] = [];
  const release = vi.fn(async () => undefined);
  const client = {
    registerBrowserHost: (registration: unknown) => {
      registrations.push(registration);
      return {
        subscribe: (observer: Observer) => {
          observers.add(observer);
          return () => observers.delete(observer);
        },
        release,
      };
    },
    sendBrowserAutomationExecuteResponse: (response: BrowserAutomationExecuteResponse) => {
      responses.push(response);
    },
  } as unknown as DaemonClient;
  return {
    client,
    responses,
    registrations,
    release,
    observerCount: () => observers.size,
    deliver: (message: { type: string }) =>
      observers.forEach((observer) => observer.update(message)),
    snapshot: () => observers.forEach((observer) => observer.snapshot({ ok: true })),
  };
}

const LIST_TABS: BrowserAutomationExecuteRequest = {
  type: "browser.automation.execute.request",
  requestId: "req-1",
  workspaceId: "workspace-a",
  command: { command: "list_tabs", args: {} },
};

function stubAutomationBridge() {
  const executeAutomationCommand = vi.fn(async (request: BrowserAutomationExecuteRequest) => ({
    requestId: request.requestId,
    ok: true as const,
    result: { command: "list_tabs" as const, tabs: [] },
  }));
  vi.stubGlobal("window", { paseoDesktop: { browser: { executeAutomationCommand } } });
  return executeAutomationCommand;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("mountBrowserAutomationDaemonClientHandler", () => {
  it("registers the desktop app as a browser host and answers automation requests", async () => {
    const executeAutomationCommand = stubAutomationBridge();
    const daemon = fakeDaemonClient();

    mountBrowserAutomationDaemonClientHandler(daemon.client, { serverId: "srv-1" });

    expect(daemon.registrations).toEqual([
      {
        hostKind: "desktop app",
        workspaceScoped: true,
        supportedCommands: [...BROWSER_AUTOMATION_COMMAND_NAMES],
      },
    ]);

    daemon.snapshot();
    daemon.deliver({ type: "browser.host.register.response" });
    daemon.deliver(LIST_TABS);

    await vi.waitFor(() => expect(daemon.responses).toHaveLength(1));
    expect(executeAutomationCommand).toHaveBeenCalledTimes(1);
    expect(executeAutomationCommand).toHaveBeenCalledWith(LIST_TABS);
    expect(daemon.responses[0]).toEqual({
      type: "browser.automation.execute.response",
      payload: { requestId: "req-1", ok: true, result: { command: "list_tabs", tabs: [] } },
    });
  });

  it("stops answering and releases the browser host registration when unmounted", async () => {
    const executeAutomationCommand = stubAutomationBridge();
    const daemon = fakeDaemonClient();
    const unmount = mountBrowserAutomationDaemonClientHandler(daemon.client);
    expect(daemon.observerCount()).toBe(1);

    unmount();
    daemon.deliver(LIST_TABS);

    expect(daemon.observerCount()).toBe(0);
    expect(daemon.release).toHaveBeenCalledTimes(1);
    expect(executeAutomationCommand).not.toHaveBeenCalled();
    expect(daemon.responses).toEqual([]);
  });

  it("logs a registration that could not be released", async () => {
    stubAutomationBridge();
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const daemon = fakeDaemonClient();
    const failure = new Error("connection closed");
    daemon.release.mockRejectedValue(failure);

    mountBrowserAutomationDaemonClientHandler(daemon.client)();

    await vi.waitFor(() =>
      expect(warned).toHaveBeenCalledWith("Failed to release browser host", failure),
    );
  });
});
