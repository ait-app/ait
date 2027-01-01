import type { Page, WebSocketRoute } from "@playwright/test";
import { readClientRequest } from "./ait-frames";
import { daemonWsRoutePattern } from "./daemon-port";

type WebSocketMessage = string | Buffer;

interface SendAgentMessageRequest {
  type: "agent.message.send.request";
  requestId: string;
  agentId: string;
  /** Absent when the client sends into an idle agent. */
  activeTurnBehavior?: string;
}

function readSendRequest(message: WebSocketMessage): SendAgentMessageRequest | null {
  const request = readClientRequest(message);
  if (request?.type !== "agent.message.send.request") return null;
  return request;
}

// The local queue and a host-owned queue use different RPCs. Exercise the
// local fallback on a host that advertises send, but no queue mutation.
export function withoutHostQueue(message: WebSocketMessage): WebSocketMessage {
  if (typeof message !== "string" || !message.includes("implemented_capabilities")) return message;
  const handshake = JSON.parse(message);
  if (handshake.type !== "server_info") return message;
  handshake.info.implemented_capabilities = handshake.info.implemented_capabilities.filter(
    (method: string) => method !== "agent.queue.update.request",
  );
  return JSON.stringify(handshake);
}

export async function gateNextAgentMessage(page: Page, options: { localQueue?: boolean } = {}) {
  const pendingSockets = new Set<WebSocketRoute>();
  const heldMessages: Array<(() => void) | null> = [];
  const requests: SendAgentMessageRequest[] = [];
  const requestWaiters = new Set<() => void>();

  await page.routeWebSocket(daemonWsRoutePattern(), (ws) => {
    const server = ws.connectToServer();

    ws.onMessage((message) => {
      const request = readSendRequest(message);
      if (request) {
        heldMessages.push(() => server.send(message));
        pendingSockets.add(ws);
        requests.push(request);
        for (const resolve of requestWaiters) resolve();
        requestWaiters.clear();
        return;
      }
      server.send(message);
    });

    server.onMessage((message) =>
      ws.send(options.localQueue ? withoutHostQueue(message) : message),
    );
  });

  const waitForRequest = async (count = 1): Promise<SendAgentMessageRequest> => {
    while (requests.length < count) {
      await new Promise<void>((resolve) => requestWaiters.add(resolve));
    }
    return requests[count - 1];
  };

  return {
    waitForRequest,
    accept(index = 0) {
      const heldMessage = heldMessages[index];
      if (!heldMessage) {
        throw new Error("No held send-agent-message request to accept");
      }
      heldMessage();
      heldMessages[index] = null;
    },
    async disconnect(): Promise<void> {
      if (!pendingSockets.size) throw new Error("No browser daemon socket to disconnect");
      await Promise.all(
        [...pendingSockets].map((socket) =>
          socket.close({ code: 1008, reason: "Dropped by submission test." }),
        ),
      );
    },
  };
}
