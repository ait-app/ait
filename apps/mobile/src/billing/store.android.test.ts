import { expect, it, vi } from "vitest";
import { subscriptionStore } from "./store.android";

const native = vi.hoisted(() => ({ transactions: vi.fn().mockResolvedValue([]) }));
vi.mock("expo-modules-core", () => ({ requireOptionalNativeModule: () => native }));

it("reads only undelivered Play purchases unless restoring", async () => {
  await subscriptionStore!.transactions();
  expect(native.transactions).toHaveBeenLastCalledWith("monthly", false);
  await subscriptionStore!.transactions(true);
  expect(native.transactions).toHaveBeenLastCalledWith("monthly", true);
});
