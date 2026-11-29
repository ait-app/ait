/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SidebarCalloutOptions } from "@/contexts/sidebar-callout-context";
import type { UseDesktopAppUpdaterReturn } from "@/desktop/updates/use-desktop-app-updater";
import { i18n } from "@/i18n/i18next";

const mocks = vi.hoisted(() => ({
  updater: {} as Record<string, unknown>,
  show: vi.fn(),
  openChangelog: vi.fn(),
}));

vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({
    t: (key: string, values?: unknown) => `${key}${values ? JSON.stringify(values) : ""}`,
  }),
}));
vi.mock("@/contexts/sidebar-callout-context", () => {
  const api = { show: mocks.show, dismiss: vi.fn(), clear: vi.fn() };
  return { useSidebarCallouts: () => api };
});
vi.mock("@/components/sidebar-callout", () => ({
  SidebarCalloutDescriptionText: ({ children }: { children: ReactNode }) => <p>{children}</p>,
}));
vi.mock("@/desktop/updates/use-desktop-app-updater", () => ({
  useDesktopAppUpdater: () => mocks.updater,
}));
vi.mock("@/changelog", () => ({ openChangelog: mocks.openChangelog }));

import { UpdateCalloutSource } from "./update-callout-source";

let hide: ReturnType<typeof vi.fn>;

function setUpdater(patch: Partial<UseDesktopAppUpdaterReturn>): void {
  mocks.updater = {
    isDesktopApp: true,
    status: "idle",
    availableUpdate: null,
    errorMessage: null,
    isInstalling: false,
    checkForUpdates: vi.fn(async () => null),
    installUpdate: vi.fn(async () => null),
    ...patch,
  };
}

function shownCallout(): SidebarCalloutOptions {
  const call = mocks.show.mock.calls.at(-1) as [SidebarCalloutOptions] | undefined;
  if (!call) throw new Error("Expected a sidebar callout to be shown");
  return call[0];
}

function descriptionText(callout: SidebarCalloutOptions): string[] {
  const { container } = render(<>{callout.description}</>);
  const paragraphs = [...container.querySelectorAll("p")].map((p) => p.textContent ?? "");
  return paragraphs.length > 0 ? paragraphs : [container.textContent ?? ""];
}

function action(callout: SidebarCalloutOptions, label: string) {
  const found = callout.actions?.find((candidate) => candidate.label === label);
  if (!found) throw new Error(`Expected a callout action labelled ${label}`);
  return found;
}

beforeEach(() => {
  hide = vi.fn();
  mocks.show.mockReset().mockReturnValue(hide);
  mocks.openChangelog.mockReset();
  setUpdater({});
});

afterEach(cleanup);

describe("UpdateCalloutSource", () => {
  it("shows nothing while no update is pending or outside the desktop app", () => {
    render(<UpdateCalloutSource />);
    expect(mocks.show).not.toHaveBeenCalled();
    cleanup();

    setUpdater({ isDesktopApp: false, status: "available" });
    render(<UpdateCalloutSource />);
    expect(mocks.show).not.toHaveBeenCalled();
  });

  it("announces an available update with changelog and install actions", () => {
    setUpdater({
      status: "available",
      availableUpdate: { latestVersion: "1.3.0" } as UseDesktopAppUpdaterReturn["availableUpdate"],
    });

    render(<UpdateCalloutSource />);

    const callout = shownCallout();
    expect(callout).toMatchObject({
      id: "desktop-update",
      dismissalKey: "desktop-update:available:1.3.0",
      priority: 200,
      title: i18n.t("desktop.updates.callout.availableTitle"),
      variant: "default",
      testID: "update-callout",
    });
    expect(callout.icon).toBeTruthy();
    expect(descriptionText(callout)).toEqual([
      'desktop.updates.callout.versionReady{"version":"v1.3.0"}',
      "desktop.updates.callout.restartWarning",
    ]);

    action(callout, i18n.t("desktop.updates.callout.whatsNew")).onPress();
    expect(mocks.openChangelog).toHaveBeenCalledTimes(1);

    const install = action(callout, i18n.t("desktop.updates.callout.installAndRestart"));
    expect(install).toMatchObject({ variant: "primary", disabled: false });
    install.onPress();
    expect(mocks.updater.installUpdate).toHaveBeenCalledTimes(1);
  });

  it("falls back to a generic description when the new version is unknown", () => {
    setUpdater({ status: "available" });

    render(<UpdateCalloutSource />);

    expect(descriptionText(shownCallout())[0]).toBe("desktop.updates.callout.newVersionReady");
  });

  it("replaces the callout while installing and disables the install action", () => {
    setUpdater({ status: "available" });
    const view = render(<UpdateCalloutSource />);
    const installBefore = mocks.updater.installUpdate;

    setUpdater({ status: "installing", isInstalling: true, installUpdate: installBefore as never });
    view.rerender(<UpdateCalloutSource />);

    expect(hide).toHaveBeenCalledTimes(1);
    expect(mocks.show).toHaveBeenCalledTimes(2);
    const callout = shownCallout();
    expect(callout.title).toBe(i18n.t("desktop.updates.callout.installingTitle"));
    expect(callout.icon).toBeUndefined();
    expect(descriptionText(callout)).toEqual(["desktop.updates.callout.installingDescription"]);
    expect(action(callout, i18n.t("desktop.updates.callout.installingAction")).disabled).toBe(true);
  });

  it("reports a failed update and retries the check", () => {
    setUpdater({ status: "error", errorMessage: "Signature mismatch" });

    render(<UpdateCalloutSource />);

    const callout = shownCallout();
    expect(callout).toMatchObject({
      title: i18n.t("desktop.updates.callout.failedTitle"),
      variant: "error",
    });
    expect(descriptionText(callout)).toEqual(["Signature mismatch"]);
    action(callout, i18n.t("common.actions.retry")).onPress();
    expect(mocks.updater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(mocks.updater.installUpdate).not.toHaveBeenCalled();
  });

  it("withdraws the callout when it unmounts", () => {
    setUpdater({ status: "available" });
    const view = render(<UpdateCalloutSource />);

    view.unmount();

    expect(hide).toHaveBeenCalledTimes(1);
  });
});
