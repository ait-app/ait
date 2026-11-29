/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChangesPreferences } from "./index";
import { CHANGES_PREFERENCES_STORAGE_KEY, DEFAULT_CHANGES_PREFERENCES } from "./storage";

vi.mock("@react-native-async-storage/async-storage", async () => {
  const { createInMemoryKeyValueStorage } = await import("@/hooks/use-settings/fakes");
  return { default: createInMemoryKeyValueStorage() };
});

const storage = AsyncStorage as unknown as { entries: Map<string, string> };

function mount() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return renderHook(() => useChangesPreferences(), { wrapper });
}

beforeEach(() => {
  storage.entries.clear();
});

afterEach(cleanup);

describe("useChangesPreferences", () => {
  it("serves defaults while loading, then the stored preferences", async () => {
    storage.entries.set(
      CHANGES_PREFERENCES_STORAGE_KEY,
      JSON.stringify({ layout: "split", wrapLines: true }),
    );
    const view = mount();

    expect(view.result.current.isLoading).toBe(true);
    expect(view.result.current.preferences).toEqual(DEFAULT_CHANGES_PREFERENCES);

    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    expect(view.result.current.preferences).toEqual({
      ...DEFAULT_CHANGES_PREFERENCES,
      layout: "split",
      wrapLines: true,
    });
  });

  it("merges an update into what is shown and what is stored", async () => {
    const view = mount();
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));

    await act(async () => {
      await view.result.current.updatePreferences({ hideWhitespace: true });
    });
    await act(async () => {
      await view.result.current.updatePreferences({ layout: "split" });
    });

    const expected = { ...DEFAULT_CHANGES_PREFERENCES, hideWhitespace: true, layout: "split" };
    await waitFor(() => expect(view.result.current.preferences).toEqual(expected));
    expect(JSON.parse(storage.entries.get(CHANGES_PREFERENCES_STORAGE_KEY) ?? "{}")).toEqual(
      expected,
    );
  });
});
