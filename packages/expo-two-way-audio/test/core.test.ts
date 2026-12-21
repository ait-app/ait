import { expect, test, vi } from "vitest";
import { enqueuePCMData, releaseAudioSession } from "../src/core";

const native = vi.hoisted(() => ({
  enqueuePCMData: vi.fn().mockReturnValue(true),
  releaseAudioSession: vi.fn(),
}));
vi.mock("expo-modules-core", () => ({ requireNativeModule: () => native }));

test("passes each PCM buffer and its playback ID to the native queue", () => {
  const audio = new Uint8Array([1, 2]);
  expect(enqueuePCMData(audio, "chunk-1")).toBe(true);
  expect(native.enqueuePCMData).toHaveBeenCalledWith(audio, "chunk-1");
  native.enqueuePCMData.mockReturnValueOnce(false);
  expect(enqueuePCMData(audio, "chunk-2")).toBe(false);
});

test("releases the native audio session", () => {
  releaseAudioSession();
  expect(native.releaseAudioSession).toHaveBeenCalledOnce();
});
