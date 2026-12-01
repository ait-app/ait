// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SidebarCalloutProvider,
  SidebarCalloutViewport,
  useSidebarCallouts,
  type SidebarCalloutsApi,
} from "./sidebar-callout-context";

const STORAGE_KEY = "@paseo:sidebar-callout-dismissals";

const storage = vi.hoisted(() => ({
  values: new Map<string, string>(),
  getItem: vi.fn(),
  setItem: vi.fn(),
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: storage.getItem, setItem: storage.setItem },
}));
vi.mock("@/components/sidebar-callout", () => ({
  SidebarCallout: (props: { title: string; testID?: string; onDismiss?: () => void }) => (
    <div data-testid={props.testID ?? "callout"}>
      <span>{props.title}</span>
      {props.onDismiss ? <button onClick={props.onDismiss}>Dismiss</button> : null}
    </div>
  ),
}));

let api: SidebarCalloutsApi | null = null;
function CaptureApi() {
  api = useSidebarCallouts();
  return null;
}

async function renderCallouts() {
  const view = render(
    <SidebarCalloutProvider>
      <CaptureApi />
      <SidebarCalloutViewport />
    </SidebarCalloutProvider>,
  );
  // Let the provider finish reading persisted dismissals.
  await act(async () => {
    await Promise.resolve(storage.getItem.mock.results[0]?.value).catch(() => undefined);
  });
  return view;
}

beforeEach(() => {
  storage.values.clear();
  storage.getItem.mockImplementation(async (key: string) => storage.values.get(key) ?? null);
  storage.setItem.mockImplementation(async (key: string, value: string) => {
    storage.values.set(key, value);
  });
});

afterEach(() => {
  cleanup();
  api = null;
  vi.restoreAllMocks();
  storage.getItem.mockReset();
  storage.setItem.mockReset();
});

describe("SidebarCalloutProvider", () => {
  it("requires a provider", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => renderHook(() => useSidebarCallouts())).toThrow(
      "useSidebarCallouts must be used within SidebarCalloutProvider",
    );
  });

  it("shows the highest-priority callout and removes it when its owner unregisters", async () => {
    await renderCallouts();
    expect(screen.queryByText("Low")).toBeNull();

    let unregister = () => {};
    act(() => {
      api!.show({ id: "low", title: "Low", priority: 1 });
      unregister = api!.show({ id: "high", title: "High", priority: 10 });
    });
    expect(screen.getByText("High")).toBeTruthy();
    expect(screen.queryByText("Low")).toBeNull();

    act(() => unregister());
    expect(screen.getByText("Low")).toBeTruthy();

    act(() => api!.clear());
    expect(screen.queryByText("Low")).toBeNull();
  });

  it("persists a dismissal and keeps the callout hidden after a restart", async () => {
    const onDismiss = vi.fn();
    const first = await renderCallouts();
    act(() => {
      api!.show({ id: "tip", title: "Tip", dismissalKey: "tip-v1", onDismiss });
    });
    fireEvent.click(screen.getByText("Dismiss"));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Tip")).toBeNull();
    await vi.waitFor(() =>
      expect(JSON.parse(storage.values.get(STORAGE_KEY)!)).toEqual(["tip-v1"]),
    );
    first.unmount();

    storage.getItem.mockClear();
    await renderCallouts();
    act(() => {
      api!.show({ id: "tip", title: "Tip", dismissalKey: "tip-v1" });
    });
    expect(screen.queryByText("Tip")).toBeNull();
  });

  it("offers no dismiss control for a callout that cannot be dismissed", async () => {
    await renderCallouts();
    act(() => {
      api!.show({ id: "required", title: "Required", dismissible: false });
    });
    expect(screen.getByText("Required")).toBeTruthy();
    expect(screen.queryByText("Dismiss")).toBeNull();
  });

  it("keeps working when dismissals cannot be read or saved", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    storage.getItem.mockImplementation(async () => {
      throw new Error("storage locked");
    });
    storage.setItem.mockImplementation(async () => {
      throw new Error("disk full");
    });
    await renderCallouts();
    expect(error).toHaveBeenCalledWith(
      "[SidebarCallouts] Failed to load dismissed callouts",
      expect.any(Error),
    );

    act(() => {
      api!.show({ id: "tip", title: "Tip", dismissalKey: "tip-v1" });
    });
    fireEvent.click(screen.getByText("Dismiss"));
    expect(screen.queryByText("Tip")).toBeNull();
    await vi.waitFor(() =>
      expect(error).toHaveBeenCalledWith(
        "[SidebarCallouts] Failed to persist dismissed callouts",
        expect.any(Error),
      ),
    );
  });
});
