import { describe, expect, it } from "vitest";
import {
  defaultWebSocketFactory,
  nativeWebSocketFactory,
} from "@ait/client/internal/daemon-client-websocket-transport";
// The test resolver prefers `.web.ts`; name the native file explicitly.
const websocketFactoryPath = "./websocket-factory.ts";
const { createAppWebSocketFactory: createNativeFactory } = (await import(
  /* @vite-ignore */ websocketFactoryPath
)) as typeof import("./websocket-factory");
import { createAppWebSocketFactory as createWebFactory } from "./websocket-factory.web";

describe("createAppWebSocketFactory", () => {
  it("uses the React Native socket factory on native, which can send handshake headers", () => {
    expect(createNativeFactory()).toBe(nativeWebSocketFactory);
  });

  it("uses the browser socket factory on the web", () => {
    expect(createWebFactory()).toBe(defaultWebSocketFactory);
    expect(createWebFactory()).not.toBe(createNativeFactory());
  });
});
