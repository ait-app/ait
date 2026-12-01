import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createFixedBrowserViewport,
  createWorkspaceBrowser,
  DEFAULT_BROWSER_URL,
  getBrowserRecord,
  useBrowserStore,
} from ".";

// The store persists through AsyncStorage, whose web build needs `window`; this suite runs in Node.
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => {}),
    removeItem: vi.fn(async () => {}),
  },
}));

afterEach(() => {
  useBrowserStore.setState({ browsersById: {} });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("workspace browser store", () => {
  it("creates a browser on the normalized URL and makes it retrievable", () => {
    const created = createWorkspaceBrowser({ initialUrl: "localhost:5173/app" });

    expect(created.url).toBe("http://localhost:5173/app");
    expect(getBrowserRecord(` ${created.browserId} `)).toMatchObject({
      browserId: created.browserId,
      url: "http://localhost:5173/app",
      title: "",
      isLoading: false,
      viewport: { mode: "responsive" },
    });
  });

  it("opens the default page when no URL is given and gives every browser its own id", () => {
    const first = createWorkspaceBrowser();
    const second = createWorkspaceBrowser();

    expect(first.url).toBe(DEFAULT_BROWSER_URL);
    expect(second.browserId).not.toBe(first.browserId);
    expect(Object.keys(useBrowserStore.getState().browsersById)).toHaveLength(2);
  });

  it("still creates a browser where crypto.randomUUID is unavailable", () => {
    vi.stubGlobal("crypto", {});
    vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);

    const { browserId } = createWorkspaceBrowser();

    expect(browserId).toMatch(/^1700000000000-[0-9a-f]+$/);
    expect(getBrowserRecord(browserId)?.createdAt).toBe(1_700_000_000_000);
  });

  it("finds no record for blank or unknown ids", () => {
    expect(getBrowserRecord("   ")).toBeNull();
    expect(getBrowserRecord("missing")).toBeNull();
  });

  it("updates, resizes and removes a browser", () => {
    const { browserId } = createWorkspaceBrowser();
    const store = useBrowserStore.getState();

    store.updateBrowser(browserId, { title: "Docs", url: "docs.example.test" });
    store.setBrowserViewport(browserId, createFixedBrowserViewport(390.4, 844));

    expect(getBrowserRecord(browserId)).toMatchObject({
      title: "Docs",
      url: "https://docs.example.test",
      viewport: { mode: "fixed", width: 390, height: 844 },
    });

    store.removeBrowser(browserId);
    expect(getBrowserRecord(browserId)).toBeNull();
  });
});
