// @vitest-environment jsdom
import { BackHandler, Platform } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";
import { systemBackPress } from "./back-press";

const originalOS = Platform.OS;

afterEach(() => {
  Platform.OS = originalOS;
  vi.restoreAllMocks();
});

describe("systemBackPress", () => {
  it("listens for the hardware Back press on Android until unsubscribed", () => {
    Platform.OS = "android";
    const remove = vi.fn();
    const addEventListener = vi
      .spyOn(BackHandler, "addEventListener")
      .mockReturnValue({ remove } as ReturnType<typeof BackHandler.addEventListener>);
    const onBackPress = vi.fn(() => true);

    const unsubscribe = systemBackPress.subscribe(onBackPress);

    expect(addEventListener).toHaveBeenCalledExactlyOnceWith("hardwareBackPress", onBackPress);
    expect(remove).not.toHaveBeenCalled();
    unsubscribe();
    expect(remove).toHaveBeenCalledOnce();
  });

  it("registers nothing where there is no Back press", () => {
    Platform.OS = "ios";
    const addEventListener = vi.spyOn(BackHandler, "addEventListener");

    const unsubscribe = systemBackPress.subscribe(() => true);
    unsubscribe();

    expect(addEventListener).not.toHaveBeenCalled();
  });
});
