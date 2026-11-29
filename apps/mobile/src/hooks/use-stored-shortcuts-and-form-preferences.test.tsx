/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFormPreferences } from "./use-form-preferences";
import { useKeyboardShortcutOverrides } from "./use-keyboard-shortcut-overrides";

vi.mock("@react-native-async-storage/async-storage", async () => {
  const { createInMemoryKeyValueStorage } = await import("@/hooks/use-settings/fakes");
  return { default: createInMemoryKeyValueStorage() };
});

const OVERRIDES_KEY = "@paseo:keyboard-shortcut-overrides";
const PREFERENCES_KEY = "@paseo:create-agent-preferences";
const storage = AsyncStorage as unknown as { entries: Map<string, string> };

function stored(key: string): unknown {
  const raw = storage.entries.get(key);
  return raw === undefined ? undefined : JSON.parse(raw);
}

function mount<T>(hook: () => T) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return renderHook(hook, { wrapper });
}

beforeEach(() => {
  storage.entries.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("useKeyboardShortcutOverrides", () => {
  it("loads the stored overrides", async () => {
    storage.entries.set(OVERRIDES_KEY, JSON.stringify({ "sidebar-toggle": "Ctrl+J" }));
    const view = mount(() => useKeyboardShortcutOverrides());
    expect(view.result.current).toMatchObject({
      isLoading: true,
      overrides: {},
      hasOverrides: false,
    });

    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    expect(view.result.current.overrides).toEqual({ "sidebar-toggle": "Ctrl+J" });
    expect(view.result.current.hasOverrides).toBe(true);
  });

  it("rebinds, unassigns and restores a shortcut, persisting each step", async () => {
    const view = mount(() => useKeyboardShortcutOverrides());
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));

    await act(async () => {
      await view.result.current.setOverride("sidebar-toggle", "Ctrl+J");
    });
    await waitFor(() =>
      expect(view.result.current.overrides).toEqual({ "sidebar-toggle": "Ctrl+J" }),
    );
    expect(stored(OVERRIDES_KEY)).toEqual({ "sidebar-toggle": "Ctrl+J" });

    await act(async () => {
      await view.result.current.clearOverride("sidebar-toggle");
    });
    await waitFor(() => expect(view.result.current.overrides).toEqual({ "sidebar-toggle": null }));
    expect(stored(OVERRIDES_KEY)).toEqual({ "sidebar-toggle": null });

    await act(async () => {
      await view.result.current.removeOverride("sidebar-toggle");
    });
    await waitFor(() => expect(view.result.current.hasOverrides).toBe(false));
  });

  it("forgets every override on reset", async () => {
    storage.entries.set(OVERRIDES_KEY, JSON.stringify({ a: "Ctrl+J", b: null }));
    const view = mount(() => useKeyboardShortcutOverrides());
    await waitFor(() => expect(view.result.current.hasOverrides).toBe(true));

    await act(async () => {
      await view.result.current.resetAll();
    });

    await waitFor(() => expect(view.result.current.overrides).toEqual({}));
    expect(storage.entries.has(OVERRIDES_KEY)).toBe(false);
  });

  it("puts the shortcut back and logs when the change cannot be saved", async () => {
    const view = mount(() => useKeyboardShortcutOverrides());
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    const failure = new Error("quota exceeded");
    vi.spyOn(AsyncStorage, "setItem").mockRejectedValue(failure);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    await act(async () => {
      await view.result.current.setOverride("sidebar-toggle", "Ctrl+J");
    });

    await waitFor(() => expect(view.result.current.overrides).toEqual({}));
    expect(logged).toHaveBeenCalledWith(
      "[KeyboardShortcutOverrides] Failed to save overrides:",
      failure,
    );
  });

  it("falls back to the defaults when storage cannot be read", async () => {
    const failure = new Error("storage unavailable");
    vi.spyOn(AsyncStorage, "getItem").mockRejectedValue(failure);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const view = mount(() => useKeyboardShortcutOverrides());

    await waitFor(() => expect(view.result.current.isLoading).toBe(false));

    expect(view.result.current.overrides).toEqual({});
    expect(logged).toHaveBeenCalledWith(
      "[KeyboardShortcutOverrides] Failed to load overrides:",
      failure,
    );
  });
});

describe("useFormPreferences", () => {
  it("starts from defaults and persists updates for the next form", async () => {
    const view = mount(() => useFormPreferences());
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    expect(view.result.current.preferences).toEqual({});

    let saved: unknown;
    await act(async () => {
      saved = await view.result.current.updatePreferences({ provider: "codex" });
    });
    await act(async () => {
      await view.result.current.updatePreferences((current) => ({
        ...current,
        isolation: "worktree",
      }));
    });

    expect(saved).toEqual({ provider: "codex" });
    await waitFor(() =>
      expect(view.result.current.preferences).toEqual({ provider: "codex", isolation: "worktree" }),
    );
    expect(stored(PREFERENCES_KEY)).toEqual({ provider: "codex", isolation: "worktree" });
  });
});
