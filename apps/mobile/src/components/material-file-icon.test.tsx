// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFileIconSvg } from "@/components/file-icon-svg";
import { createMaterialFileIcon, MaterialFileIcon } from "./material-file-icon";

vi.mock("react-native-svg", () => ({
  SvgXml: ({ xml, width, height }: { xml: string; width: number; height: number }) => (
    <span data-testid="file-icon" data-xml={xml} data-width={width} data-height={height} />
  ),
}));

beforeEach(() => {
  vi.stubGlobal("React", React);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("MaterialFileIcon", () => {
  it("draws the icon that matches the file's type at the requested size", () => {
    render(<MaterialFileIcon fileName="index.ts" size={18} />);
    const icon = screen.getByTestId("file-icon");
    expect(icon.getAttribute("data-xml")).toBe(getFileIconSvg("index.ts"));
    expect(icon.getAttribute("data-width")).toBe("18");
    expect(icon.getAttribute("data-height")).toBe("18");
    expect(getFileIconSvg("index.ts")).not.toBe(getFileIconSvg("README.md"));
  });

  it("binds a file name into a panel icon that only needs a size", () => {
    const ReadmeIcon = createMaterialFileIcon("README.md");
    render(<ReadmeIcon size={14} color="#000" />);
    const icon = screen.getByTestId("file-icon");
    expect(icon.getAttribute("data-xml")).toBe(getFileIconSvg("README.md"));
    expect(icon.getAttribute("data-width")).toBe("14");
  });
});
