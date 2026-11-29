/** @vitest-environment jsdom */
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  definePanel,
  getPanelRegistration,
  registerPanel,
  type PanelDescriptor,
  type PanelPresentation,
} from "@/panels/panel-registry";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => `translated:${key}` }),
}));

function Icon() {
  return null;
}

function Component() {
  return null;
}

const presentation: PanelPresentation = {
  label: (t) => t("panels.files.label"),
  subtitle: (t) => t("panels.files.subtitle"),
  tooltip: (t) => t("panels.files.tooltip"),
  icon: Icon,
};

function describeWith(
  useDescriptor: (target: never, context: never) => PanelDescriptor,
): PanelDescriptor {
  let descriptor: PanelDescriptor | null = null;
  function Probe() {
    descriptor = useDescriptor({ kind: "files" } as never, {} as never);
    return null;
  }
  render(<Probe />);
  return descriptor!;
}

beforeEach(() => {
  vi.stubGlobal("React", React);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("definePanel", () => {
  it("combines the kind's manifest with the panel's component", () => {
    const registration = definePanel("files", { component: Component, presentation });

    expect(registration.kind).toBe("files");
    expect(registration.component).toBe(Component);
    expect(registration.presentation).toBe(presentation);
    expect(registration.showCloseButton).toBe(false);
  });

  it("describes a panel with a static presentation in the active language", () => {
    const registration = definePanel("files", { component: Component, presentation });

    expect(describeWith(registration.useDescriptor)).toEqual({
      label: "translated:panels.files.label",
      subtitle: "translated:panels.files.subtitle",
      tooltip: "translated:panels.files.tooltip",
      titleState: "ready",
      icon: Icon,
      statusBucket: null,
    });
  });

  it("prefers the panel's own descriptor hook over its presentation", () => {
    const useDescriptor = (): PanelDescriptor => ({
      label: "#12",
      subtitle: "Pull request",
      tooltip: "#12",
      titleState: "loading",
      icon: Icon,
      statusBucket: null,
    });
    const registration = definePanel("pull_request", {
      component: Component,
      presentation,
      useDescriptor,
    });

    expect(registration.useDescriptor).toBe(useDescriptor);
  });

  it("refuses a panel that can describe itself neither way", () => {
    expect(() => definePanel("files", { component: Component } as never)).toThrow(
      /Panel files requires a presentation/,
    );
  });
});

describe("panel registry", () => {
  it("returns a registered panel by kind and nothing for an unregistered kind", () => {
    const registration = definePanel("files", { component: Component, presentation });

    registerPanel(registration);

    expect(getPanelRegistration("files")).toBe(registration);
    expect(getPanelRegistration("plugin")).toBeUndefined();
  });

  it("lets a later registration replace an earlier one for the same kind", () => {
    const first = definePanel("files", { component: Component, presentation });
    const second = definePanel("files", { component: Component, presentation });

    registerPanel(first);
    registerPanel(second);

    expect(getPanelRegistration("files")).toBe(second);
  });
});
