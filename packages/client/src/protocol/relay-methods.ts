import type { MethodSpec } from "./methods.js";

// Transport-owned additions to the canonical Ait method catalog.
export const RELAY_METHODS: Readonly<Record<string, MethodSpec>> = {
  "relay.status.request": {
    method: "relay.status.request",
    kind: "request",
    channel: 1,
    response: "relay.status.response",
  },
};
