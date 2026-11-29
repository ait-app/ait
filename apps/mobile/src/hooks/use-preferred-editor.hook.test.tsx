/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolvePreferredEditorId, usePreferredEditor } from "./use-preferred-editor";

vi.mock("@react-native-async-storage/async-storage", async () => {
  const { createInMemoryKeyValueStorage } = await import("@/hooks/use-settings/fakes");
  return { default: createInMemoryKeyValueStorage() };
});

const STORAGE_KEY = "@paseo:preferred-editor";
const storage = AsyncStorage as unknown as { entries: Map<string, string> };

function mount() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return renderHook(() => usePreferredEditor(), { wrapper });
}

beforeEach(() => {
  storage.entries.clear();
});

afterEach(cleanup);

describe("usePreferredEditor", () => {
  it("is undecided while loading and then reports the stored editor", async () => {
    storage.entries.set(STORAGE_KEY, "cursor");
    const view = mount();

    expect(view.result.current.isLoading).toBe(true);
    expect(view.result.current.preferredEditorId).toBeUndefined();

    await waitFor(() => expect(view.result.current.preferredEditorId).toBe("cursor"));
    expect(view.result.current.isLoading).toBe(false);
  });

  it("reports no preference when nothing usable is stored", async () => {
    storage.entries.set(STORAGE_KEY, "   ");
    const view = mount();

    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    expect(view.result.current.preferredEditorId).toBeNull();
  });

  it("stores a chosen editor and forgets it again when cleared", async () => {
    const view = mount();
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));

    await act(async () => {
      await view.result.current.updatePreferredEditor("vscode");
    });
    await waitFor(() => expect(view.result.current.preferredEditorId).toBe("vscode"));
    expect(storage.entries.get(STORAGE_KEY)).toBe("vscode");

    await act(async () => {
      await view.result.current.updatePreferredEditor(null);
    });
    await waitFor(() => expect(view.result.current.preferredEditorId).toBeNull());
    expect(storage.entries.has(STORAGE_KEY)).toBe(false);
  });
});

describe("resolvePreferredEditorId while loading", () => {
  it("picks nothing until the stored preference is known", () => {
    expect(resolvePreferredEditorId(["cursor", "vscode"], undefined)).toBeNull();
    expect(resolvePreferredEditorId(["cursor", "vscode"], null)).toBe("cursor");
  });
});
