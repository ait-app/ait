import { readClientRequest } from "./ait-frames";
import type { Page } from "@playwright/test";
import { daemonWsRoutePattern } from "./daemon-port";

type WebSocketMessage = string | Buffer;

function fileReadRequest(message: WebSocketMessage, path: string): boolean {
  const request = readClientRequest(message);
  return (
    request?.type === "fs.explorer.request" && request.mode === "file" && request.path === path
  );
}

export async function delayFileReadResponse(page: Page, path: string) {
  let delayed: (() => void) | null = null;
  let resolveDelayed: (() => void) | null = null;
  const delayedResponse = new Promise<void>((resolve) => {
    resolveDelayed = resolve;
  });
  await page.routeWebSocket(daemonWsRoutePattern(), (ws) => {
    const server = ws.connectToServer();
    server.onMessage((message) => {
      ws.send(message);
    });
    // Hold the outgoing JSON request. The corresponding body response travels as
    // binary frames, so intercepting the response cannot identify this read.
    ws.onMessage((message) => {
      if (delayed || !fileReadRequest(message, path)) {
        server.send(message);
        return;
      }
      delayed = () => server.send(message);
      resolveDelayed?.();
    });
  });
  return {
    waitUntilHeld: () => delayedResponse,
    release: () => delayed?.(),
  };
}
