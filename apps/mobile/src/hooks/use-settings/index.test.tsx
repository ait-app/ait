/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryClient as appQueryClient } from "@/data/query-client";
import {
  DEFAULT_APP_SETTINGS,
  loadAppSettingsFromStorage,
  persistAppSettings,
  useAppSettings,
  useSettings,
} from "./index";
import { APP_SETTINGS_KEY } from "./keys";
import { APP_SETTINGS_QUERY_KEY } from "./storage";

const env = vi.hoisted(() => ({
  electron: false,
  desktop: {
    settings: { releaseChannel: "beta", daemon: { manageBuiltInDaemon: false } },
    isLoading: false,
    error: null as unknown,
    updateSettings: vi.fn(),
  },
}));

vi.mock("@react-native-async-storage/async-storage", async () => {
  const { createInMemoryKeyValueStorage } = await import("./fakes");
  return { default: createInMemoryKeyValueStorage() };
});
vi.mock("@/desktop/settings/desktop-settings", () => ({
  DEFAULT_DESKTOP_SETTINGS: {
    releaseChannel: "stable",
    notifications: { enabled: true, playSound: true },
    daemon: { manageBuiltInDaemon: true, keepRunningAfterQuit: false, listen: "default" },
  },
  useDesktopSettings: () => env.desktop,
}));
vi.mock("@/desktop/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/desktop/host")>()),
  isElectronRuntime: () => env.electron,
}));

const storage = AsyncStorage as unknown as { entries: Map<string, string> };

function storedSettings(): Record<string, unknown> {
  return JSON.parse(storage.entries.get(APP_SETTINGS_KEY) ?? "{}") as Record<string, unknown>;
}

function mount<T>(hook: () => T) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { view: renderHook(hook, { wrapper }), queryClient };
}

beforeEach(() => {
  storage.entries.clear();
  appQueryClient.clear();
  env.electron = false;
  env.desktop.isLoading = false;
  env.desktop.error = null;
  env.desktop.updateSettings.mockReset();
  env.desktop.updateSettings.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("useAppSettings", () => {
  it("serves defaults while loading, then what was stored", async () => {
    storage.entries.set(APP_SETTINGS_KEY, JSON.stringify({ sendBehavior: "queue" }));
    const { view } = mount(() => useAppSettings());

    expect(view.result.current.isLoading).toBe(true);
    expect(view.result.current.settings.sendBehavior).toBe("steer");

    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    expect(view.result.current.settings.sendBehavior).toBe("queue");
    expect(view.result.current.settings.serviceUrlBehavior).toBe("ask");
    expect(view.result.current.error).toBeNull();
  });

  it("applies an update immediately and persists it", async () => {
    const { view } = mount(() => useAppSettings());
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));

    await act(async () => {
      await view.result.current.updateSettings({ vimKeybindings: true });
    });
    await act(async () => {
      await view.result.current.updateSettings((current) => ({
        codeFontSize: current.codeFontSize + 1,
      }));
    });

    await waitFor(() =>
      expect(view.result.current.settings.codeFontSize).toBe(DEFAULT_APP_SETTINGS.codeFontSize + 1),
    );
    expect(view.result.current.settings.vimKeybindings).toBe(true);
    expect(storedSettings()).toMatchObject({
      vimKeybindings: true,
      codeFontSize: DEFAULT_APP_SETTINGS.codeFontSize + 1,
    });
  });

  it("logs and rethrows when a save cannot be written", async () => {
    const { view } = mount(() => useAppSettings());
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    const failure = new Error("quota exceeded");
    vi.spyOn(AsyncStorage, "setItem").mockRejectedValue(failure);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    await act(async () => {
      await expect(view.result.current.updateSettings({ vimKeybindings: true })).rejects.toThrow(
        "quota exceeded",
      );
    });

    expect(logged).toHaveBeenCalledWith("[AppSettings] Failed to save settings:", failure);
  });

  it("resets every app setting to its default", async () => {
    storage.entries.set(
      APP_SETTINGS_KEY,
      JSON.stringify({ sendBehavior: "queue", vimKeybindings: true }),
    );
    const { view } = mount(() => useAppSettings());
    await waitFor(() => expect(view.result.current.settings.vimKeybindings).toBe(true));

    await act(async () => {
      await view.result.current.resetSettings();
    });

    await waitFor(() => expect(view.result.current.settings.vimKeybindings).toBe(false));
    expect(view.result.current.settings.sendBehavior).toBe("steer");
    expect(storedSettings()).toMatchObject({ sendBehavior: "steer", vimKeybindings: false });
  });

  it("logs and rethrows when a reset cannot be written", async () => {
    const { view } = mount(() => useAppSettings());
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    const failure = new Error("storage locked");
    vi.spyOn(AsyncStorage, "setItem").mockRejectedValue(failure);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    await act(async () => {
      await expect(view.result.current.resetSettings()).rejects.toThrow("storage locked");
    });

    expect(logged).toHaveBeenCalledWith("[AppSettings] Failed to reset settings:", failure);
  });
});

describe("useSettings", () => {
  it("combines app settings with the desktop app's own", async () => {
    const { view } = mount(() => useSettings());
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));

    expect(view.result.current.settings).toMatchObject({
      sendBehavior: "steer",
      manageBuiltInDaemon: false,
      releaseChannel: "beta",
    });
    expect(view.result.current.error).toBeNull();
  });

  it("reports loading and errors from the desktop side too", async () => {
    env.desktop.isLoading = true;
    env.desktop.error = new Error("ipc down");
    const { view } = mount(() => useSettings());

    await waitFor(() => expect(view.result.current.error).toEqual(new Error("ipc down")));
    expect(view.result.current.isLoading).toBe(true);
  });

  it("selects a single value", async () => {
    storage.entries.set(APP_SETTINGS_KEY, JSON.stringify({ sendBehavior: "queue" }));
    const { view } = mount(() => useSettings((settings) => settings.sendBehavior));

    await waitFor(() => expect(view.result.current).toBe("queue"));
  });

  it("sends each half of an update to the store that owns it", async () => {
    env.electron = true;
    const { view } = mount(() => useSettings());
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));

    await act(async () => {
      await view.result.current.updateSettings({
        vimKeybindings: true,
        manageBuiltInDaemon: true,
        releaseChannel: "stable",
      });
    });

    expect(storedSettings()).toMatchObject({ vimKeybindings: true });
    expect(storedSettings()).not.toHaveProperty("releaseChannel");
    expect(env.desktop.updateSettings).toHaveBeenCalledExactlyOnceWith({
      daemon: { manageBuiltInDaemon: true },
      releaseChannel: "stable",
    });
  });

  it("writes nothing for the half an update does not touch", async () => {
    env.electron = true;
    const { view } = mount(() => useSettings());
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));
    const write = vi.spyOn(AsyncStorage, "setItem");

    await act(async () => {
      await view.result.current.updateSettings({ releaseChannel: "beta" });
    });
    expect(write).not.toHaveBeenCalled();
    expect(env.desktop.updateSettings).toHaveBeenCalledExactlyOnceWith({ releaseChannel: "beta" });

    await act(async () => {
      await view.result.current.updateSettings({ vimKeybindings: true });
    });
    expect(env.desktop.updateSettings).toHaveBeenCalledOnce();
  });

  it("ignores desktop-only settings outside the desktop app", async () => {
    const { view } = mount(() => useSettings());
    await waitFor(() => expect(view.result.current.isLoading).toBe(false));

    await act(async () => {
      await view.result.current.updateSettings({ manageBuiltInDaemon: true, vimKeybindings: true });
      await view.result.current.resetSettings();
    });

    expect(env.desktop.updateSettings).not.toHaveBeenCalled();
    expect(storedSettings()).toMatchObject({ vimKeybindings: false });
  });

  it("resets the desktop settings as well in the desktop app", async () => {
    env.electron = true;
    storage.entries.set(APP_SETTINGS_KEY, JSON.stringify({ vimKeybindings: true }));
    const { view } = mount(() => useSettings());
    await waitFor(() => expect(view.result.current.settings.vimKeybindings).toBe(true));

    await act(async () => {
      await view.result.current.resetSettings();
    });

    await waitFor(() => expect(view.result.current.settings.vimKeybindings).toBe(false));
    expect(env.desktop.updateSettings).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ releaseChannel: "stable" }),
    );
  });
});

describe("app settings outside React", () => {
  it("persists a change through the app's query client", async () => {
    await persistAppSettings({ sendBehavior: "queue" });

    expect(storedSettings()).toMatchObject({ sendBehavior: "queue" });
    expect(appQueryClient.getQueryData(APP_SETTINGS_QUERY_KEY)).toMatchObject({
      sendBehavior: "queue",
    });
    await expect(loadAppSettingsFromStorage()).resolves.toMatchObject({ sendBehavior: "queue" });
  });
});
