import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { subscribeSystemPanelBack as subscribeWithoutNativeSource } from "./system-back-source";

const native = vi.hoisted(() => ({
  module: null as unknown,
  requested: [] as string[],
}));

vi.mock("expo-modules-core", () => ({
  requireOptionalNativeModule: (name: string) => {
    native.requested.push(name);
    return native.module;
  },
}));

const { subscribeSystemPanelBack } = await import("./system-back-source.android");

interface FakeModule {
  listeners: Map<string, (event: { edge: "left" | "right" | null }) => void>;
  remove: ReturnType<typeof vi.fn>;
  setEnabled: ReturnType<typeof vi.fn>;
  addListener: ReturnType<typeof vi.fn>;
}

function createModule(): FakeModule {
  const module: FakeModule = {
    listeners: new Map(),
    remove: vi.fn(),
    setEnabled: vi.fn(),
    addListener: vi.fn(
      (event: string, listener: (event: { edge: "left" | "right" | null }) => void) => {
        module.listeners.set(event, listener);
        return { remove: module.remove };
      },
    ),
  };
  return module;
}

beforeEach(() => {
  native.module = null;
  native.requested = [];
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Android system Back edge source", () => {
  it("turns the native edge reporting on and forwards each back gesture", () => {
    const module = createModule();
    native.module = module;
    const listener = vi.fn();

    subscribeSystemPanelBack(listener);

    expect(native.requested).toEqual(["AitPanelGestures"]);
    expect(module.setEnabled).toHaveBeenCalledWith(true);

    module.listeners.get("backGesture")!({ edge: "left" });
    expect(listener).toHaveBeenCalledWith({ edge: "left" });
  });

  it("turns the reporting off and removes its listener on unsubscribe", () => {
    const module = createModule();
    native.module = module;

    const unsubscribe = subscribeSystemPanelBack(vi.fn());
    unsubscribe();

    expect(module.setEnabled).toHaveBeenLastCalledWith(false);
    expect(module.remove).toHaveBeenCalledTimes(1);
  });

  it("is a no-op on a client built without the native module", () => {
    const listener = vi.fn();

    const unsubscribe = subscribeSystemPanelBack(listener);

    expect(() => unsubscribe()).not.toThrow();
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("system Back edge source on other platforms", () => {
  it("never reports an edge and does not reach for the native module", () => {
    const listener = vi.fn();

    const unsubscribe = subscribeWithoutNativeSource(listener);
    unsubscribe();

    expect(listener).not.toHaveBeenCalled();
    expect(native.requested).toEqual([]);
  });
});
