import { vi } from "vitest";
import type { HubSession } from "@ait/client/internal/hub";

/** A download's dependencies with a scripted Hub session in place of the account's link. */
export function nativeDownloadHarness() {
  const callbacks = {
    message: (_data: unknown, _binary: boolean) => {},
    close: (_event?: unknown) => {},
  };
  const session = {
    send: vi.fn(),
    consumed: vi.fn(),
    end: vi.fn(),
    onMessage: (handler: typeof callbacks.message) => {
      callbacks.message = handler;
      return () => {
        callbacks.message = () => {};
      };
    },
    onClose: (handler: typeof callbacks.close) => {
      callbacks.close = handler;
      return () => {
        callbacks.close = () => {};
      };
    },
  };
  const account = {
    openHubDownload: vi.fn(async () => session as unknown as HubSession),
  };
  let cancel = () => {};
  const remove = vi.fn();
  const deps = {
    account: async () => account,
    register: vi.fn((close: () => void) => {
      cancel = close;
      return remove;
    }),
  };
  return {
    deps,
    account,
    session,
    remove,
    cancel: () => cancel(),
    message: (data: unknown, binary = false) =>
      callbacks.message(binary ? data : JSON.stringify(data), binary),
    /** The center closed the session with `code`, or the link dropped without one. */
    close: (code?: string) => callbacks.close(code ? { hubCode: code } : undefined),
    flush: async () => {
      for (let i = 0; i < 12; i++) await Promise.resolve();
    },
  };
}
