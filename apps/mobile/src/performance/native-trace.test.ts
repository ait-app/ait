import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  module: { current: null as null | { beginSection: unknown; endSection: unknown } },
  profileBuild: { current: true },
  requested: [] as string[],
}));

vi.mock("expo-modules-core", () => ({
  requireOptionalNativeModule: (name: string) => {
    h.requested.push(name);
    return h.module.current;
  },
}));
vi.mock("@/constants/build-profile", () => ({
  get isProfileBuild() {
    return h.profileBuild.current;
  },
}));

async function load(input: { native: boolean; profileBuild: boolean }) {
  const native = { beginSection: vi.fn(), endSection: vi.fn() };
  h.module.current = input.native ? native : null;
  h.profileBuild.current = input.profileBuild;
  vi.resetModules();
  return { native, ...(await import("./native-trace")) };
}

afterEach(() => {
  h.requested.length = 0;
});

describe("native performance trace", () => {
  it("is enabled only in a profile build that ships the native trace module", async () => {
    const enabled = await load({ native: true, profileBuild: true });
    expect(h.requested).toEqual(["PaseoNativeTrace"]);
    expect(enabled.nativePerformanceTrace.isEnabled()).toBe(true);

    expect(
      (await load({ native: true, profileBuild: false })).nativePerformanceTrace.isEnabled(),
    ).toBe(false);
    expect(
      (await load({ native: false, profileBuild: true })).nativePerformanceTrace.isEnabled(),
    ).toBe(false);
  });

  it("names a section by its name alone or with its arguments", async () => {
    const { native, nativePerformanceTrace } = await load({ native: true, profileBuild: true });

    nativePerformanceTrace.beginSection("decode");
    nativePerformanceTrace.beginSection("decode", { agent: "a1", bytes: "512" });
    nativePerformanceTrace.endSection();

    expect(native.beginSection.mock.calls).toEqual([["decode"], ["decode|agent=a1;bytes=512"]]);
    expect(native.endSection).toHaveBeenCalledTimes(1);
  });

  it("marks an instant as an immediately closed section", async () => {
    const { native, traceInstant } = await load({ native: true, profileBuild: true });

    traceInstant("first-paint", { screen: "workspace" });

    expect(native.beginSection).toHaveBeenCalledExactlyOnceWith("first-paint|screen=workspace");
    expect(native.endSection).toHaveBeenCalledTimes(1);
    expect(native.beginSection.mock.invocationCallOrder[0]).toBeLessThan(
      native.endSection.mock.invocationCallOrder[0]!,
    );
  });

  it("records nothing outside profile builds", async () => {
    const { native, traceInstant } = await load({ native: true, profileBuild: false });
    traceInstant("first-paint");
    expect(native.beginSection).not.toHaveBeenCalled();
    expect(native.endSection).not.toHaveBeenCalled();
  });

  it("tolerates sections when the native module is missing", async () => {
    const { nativePerformanceTrace, traceInstant } = await load({
      native: false,
      profileBuild: true,
    });

    expect(nativePerformanceTrace.beginSection("decode")).toBeUndefined();
    expect(nativePerformanceTrace.endSection()).toBeUndefined();
    expect(traceInstant("first-paint")).toBeUndefined();
  });
});
