import type { Page } from "@playwright/test";
import type { ProviderUsage } from "@ait/protocol/messages";
import { readClientRequest } from "./ait-frames";
import { daemonWsRoutePattern } from "./daemon-port";

interface ProviderUsageFixturePayload {
  fetchedAt: string;
  providers: ProviderUsage[];
}

export interface ProviderUsageFixture {
  requestedAgents(): string[];
}

export async function installProviderUsageFixture(
  page: Page,
  payloads: ProviderUsageFixturePayload[],
): Promise<ProviderUsageFixture> {
  const requests: string[] = [];

  function payloadForRequest(): ProviderUsageFixturePayload {
    const index = Math.min(requests.length - 1, payloads.length - 1);
    const payload = payloads[index];
    if (!payload) {
      throw new Error("Provider usage fixture requires at least one payload.");
    }
    return payload;
  }

  await page.routeWebSocket(daemonWsRoutePattern(), (ws) => {
    const server = ws.connectToServer();

    ws.onMessage((message) => {
      const sessionMessage = readClientRequest(message);
      // The pinned sidebar asks for host usage independently of this agent's meter.
      if (sessionMessage?.type === "provider.usage.list.request" && sessionMessage.agentId) {
        requests.push(sessionMessage.agentId);
        const requestId = sessionMessage.requestId;
        if (typeof requestId !== "string") {
          throw new Error("provider.usage.list.request missing requestId");
        }
        const payload = payloadForRequest();
        ws.send(
          JSON.stringify({
            type: "response",
            request_id: requestId,
            result: { fetchedAt: payload.fetchedAt, providers: payload.providers },
          }),
        );
        return;
      }
      server.send(message);
    });

    server.onMessage((message) => ws.send(message));
  });

  return { requestedAgents: () => [...requests] };
}
