/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SidebarCalloutOptions } from "@/contexts/sidebar-callout-context";

const mocks = vi.hoisted(() => ({
  isElectronMac: true,
  show: vi.fn(),
  openExternalUrl: vi.fn(),
}));

vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
// The shared helper caches a positive answer for the whole process.
vi.mock("@/constants/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/platform")>()),
  getIsElectronMac: () => mocks.isElectronMac,
}));
vi.mock("@/contexts/sidebar-callout-context", () => {
  const api = { show: mocks.show, dismiss: vi.fn(), clear: vi.fn() };
  return { useSidebarCallouts: () => api };
});
vi.mock("@/components/sidebar-callout", () => ({
  SidebarCalloutDescriptionText: ({ children }: { children: ReactNode }) => <p>{children}</p>,
}));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: mocks.openExternalUrl }));

import { RosettaCalloutSource } from "./rosetta-callout-source";

let hide: ReturnType<typeof vi.fn>;
let invoke: ReturnType<typeof vi.fn<(command: string) => Promise<unknown>>>;

function shownCallout(): SidebarCalloutOptions {
  const call = mocks.show.mock.calls.at(-1) as [SidebarCalloutOptions] | undefined;
  if (!call) throw new Error("Expected the Rosetta callout to be shown");
  return call[0];
}

async function renderSource() {
  const view = render(<RosettaCalloutSource />);
  await act(async () => {});
  return view;
}

beforeEach(() => {
  mocks.isElectronMac = true;
  hide = vi.fn();
  mocks.show.mockReset().mockReturnValue(hide);
  mocks.openExternalUrl.mockReset().mockResolvedValue(undefined);
  invoke = vi.fn(async () => ({ appVersion: "1.2.0", runningUnderARM64Translation: true }));
  window.paseoDesktop = { platform: "darwin", invoke };
});

afterEach(() => {
  cleanup();
  delete window.paseoDesktop;
  vi.restoreAllMocks();
});

describe("RosettaCalloutSource", () => {
  it("warns an Intel build running under Rosetta and links the Apple Silicon download", async () => {
    await renderSource();

    expect(invoke).toHaveBeenCalledWith("desktop_get_runtime_info", undefined);
    const callout = shownCallout();
    expect(callout).toMatchObject({
      id: "desktop-rosetta-warning",
      priority: 300,
      title: "desktop.rosetta.title",
      variant: "error",
      dismissible: false,
      testID: "rosetta-callout",
    });
    const { container } = render(<>{callout.description}</>);
    expect([...container.querySelectorAll("p")].map((p) => p.textContent)).toEqual([
      "desktop.rosetta.runningIntel",
      "desktop.rosetta.highCpu",
    ]);

    expect(callout.actions).toHaveLength(1);
    expect(callout.actions?.[0]).toMatchObject({
      label: "desktop.rosetta.download",
      variant: "primary",
    });
    callout.actions?.[0]?.onPress();
    expect(mocks.openExternalUrl).toHaveBeenCalledWith(
      "https://github.com/ait-app/ait/releases/download/v1.2.0/Ait-1.2.0-arm64.dmg",
    );
  });

  it("links the releases page when the app version is unknown", async () => {
    invoke.mockResolvedValue({ runningUnderARM64Translation: true });

    await renderSource();
    shownCallout().actions?.[0]?.onPress();

    expect(mocks.openExternalUrl).toHaveBeenCalledWith("https://github.com/ait-app/ait/releases");
  });

  it("stays quiet on a native Apple Silicon build", async () => {
    invoke.mockResolvedValue({ appVersion: "1.2.0", runningUnderARM64Translation: false });

    await renderSource();

    expect(mocks.show).not.toHaveBeenCalled();
  });

  it("does not query runtime info outside the macOS desktop app", async () => {
    mocks.isElectronMac = false;

    await renderSource();

    expect(invoke).not.toHaveBeenCalled();
    expect(mocks.show).not.toHaveBeenCalled();
  });

  it("logs a failed runtime query without showing a warning", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    invoke.mockRejectedValue(new Error("ipc closed"));

    await renderSource();

    expect(warned).toHaveBeenCalledWith(
      "[RosettaCallout] Failed to load desktop runtime info",
      expect.any(Error),
    );
    expect(mocks.show).not.toHaveBeenCalled();
  });

  it("withdraws the warning on unmount and ignores a late runtime answer", async () => {
    const view = await renderSource();
    view.unmount();
    expect(hide).toHaveBeenCalledTimes(1);

    mocks.show.mockClear();
    let answer!: (value: unknown) => void;
    invoke.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const pending = await renderSource();
    pending.unmount();
    await act(async () => answer({ runningUnderARM64Translation: true }));

    expect(mocks.show).not.toHaveBeenCalled();
  });
});
