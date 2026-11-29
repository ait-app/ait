// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectIconImage as WebProjectIconImage } from "./project-icon-image.web";

vi.mock("react-native-svg/css", () => ({
  SvgCss: ({
    xml,
    fallback,
    onError,
  }: {
    xml: string;
    fallback: React.ReactNode;
    onError: (error: Error) => void;
  }) => {
    if (!xml.includes("<svg")) {
      onError(new Error("not an svg"));
      return fallback;
    }
    return <span data-testid="svg-icon" data-xml={xml} />;
  },
}));

type ProjectIconImageComponent = typeof WebProjectIconImage extends (props: infer Props) => unknown
  ? (props: Props & { fallback: React.ReactElement }) => React.ReactNode
  : never;

// `./project-icon-image` resolves to the web file under the web test resolver; the native file
// is loaded by its full name, as the platform bundler would pick it.
async function loadNativeProjectIconImage(): Promise<ProjectIconImageComponent> {
  const nativeModulePath = "./project-icon-image.tsx";
  const loaded = (await import(/* @vite-ignore */ nativeModulePath)) as {
    ProjectIconImage: ProjectIconImageComponent;
  };
  return loaded.ProjectIconImage;
}

const base64 = (text: string) => Buffer.from(text, "utf8").toString("base64");
const fallback = <span data-testid="letter-fallback">A</span>;
const style = { width: 40, height: 40 };

beforeEach(() => {
  vi.stubGlobal("React", React);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ProjectIconImage on native", () => {
  it("draws an SVG icon from its decoded markup, clipped to the icon tile", async () => {
    const ProjectIconImage = await loadNativeProjectIconImage();
    const svg = '<svg viewBox="0 0 8 8"><circle cx="4" cy="4" r="4" /></svg>';
    render(
      <ProjectIconImage
        dataUri={`data:IMAGE/SVG+XML;base64,${base64(svg)}`}
        fallback={fallback}
        style={style}
      />,
    );
    const icon = screen.getByTestId("svg-icon");
    expect(icon.getAttribute("data-xml")).toBe(svg);
    expect((icon.parentElement as HTMLElement).style.overflowX).toBe("hidden");
    expect((icon.parentElement as HTMLElement).style.width).toBe("40px");
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("shows the letter fallback for SVG data that does not parse", async () => {
    const ProjectIconImage = await loadNativeProjectIconImage();
    render(
      <ProjectIconImage
        dataUri={`data:image/svg+xml;base64,${base64("not markup")}`}
        fallback={fallback}
        style={style}
      />,
    );
    expect(screen.getByTestId("letter-fallback")).toBeTruthy();
    expect(screen.queryByTestId("svg-icon")).toBeNull();
  });

  it.each(["image/x-icon", "image/vnd.microsoft.icon"])(
    "shows the letter fallback for %s, which native image views cannot decode",
    async (mimeType) => {
      const ProjectIconImage = await loadNativeProjectIconImage();
      const view = render(
        <ProjectIconImage
          dataUri={`data:${mimeType};base64,AAAB`}
          fallback={fallback}
          style={style}
        />,
      );
      expect(screen.getByTestId("letter-fallback")).toBeTruthy();
      expect(view.container.querySelector("img")).toBeNull();
    },
  );

  it.each([
    "data:image/png;base64,iVBORw0KGgo=",
    "https://example.com/icon.png",
    "data:image/svg+xml;base64,",
  ])("hands %s to the platform image view", async (dataUri) => {
    const ProjectIconImage = await loadNativeProjectIconImage();
    const view = render(<ProjectIconImage dataUri={dataUri} fallback={fallback} style={style} />);
    expect(view.container.querySelector("img")?.getAttribute("src")).toBe(dataUri);
    expect(screen.queryByTestId("letter-fallback")).toBeNull();
    expect(screen.queryByTestId("svg-icon")).toBeNull();
  });
});

describe("ProjectIconImage on the web", () => {
  it("lets the browser decode every icon format itself", () => {
    const dataUri = `data:image/svg+xml;base64,${base64("<svg />")}`;
    const view = render(
      <WebProjectIconImage dataUri={dataUri} fallback={fallback} style={style} />,
    );
    expect(view.container.querySelector("img")?.getAttribute("src")).toBe(dataUri);
    expect(screen.queryByTestId("letter-fallback")).toBeNull();
  });
});
