// @vitest-environment jsdom
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canPreviewPdf, FilePdfPreview } from "./pdf-preview.web";

// The test resolver prefers `.web` files, so the native module is loaded by its full file
// name; the name is held in a variable because TypeScript rejects a literal `.tsx` specifier.
const nativePdfFile = "./pdf-preview.tsx";
const native = (await import(/* @vite-ignore */ nativePdfFile)) as typeof import("./pdf-preview");

function setPdfViewerEnabled(value: boolean | undefined): void {
  Object.defineProperty(navigator, "pdfViewerEnabled", { value, configurable: true });
}

beforeEach(() => {
  vi.stubGlobal("React", React);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "pdfViewerEnabled");
});

describe("PDF preview on web", () => {
  it("previews PDFs only in a browser with a built-in PDF viewer", () => {
    setPdfViewerEnabled(true);
    expect(canPreviewPdf()).toBe(true);

    setPdfViewerEnabled(false);
    expect(canPreviewPdf()).toBe(false);

    setPdfViewerEnabled(undefined);
    expect(canPreviewPdf()).toBe(false);
  });

  it("cannot preview where there is no navigator at all", () => {
    vi.stubGlobal("navigator", undefined);

    expect(canPreviewPdf()).toBe(false);
  });

  it("shows the document in a frame that sends no referrer", () => {
    const { container } = render(<FilePdfPreview uri="blob:pdf-1" />);
    const frame = container.querySelector("iframe")!;

    expect(frame.getAttribute("src")).toBe("blob:pdf-1");
    expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(frame.getAttribute("title")).toBe("PDF");
  });
});

describe("PDF preview on native", () => {
  it("has no inline PDF viewer", () => {
    setPdfViewerEnabled(true);

    expect(native.canPreviewPdf()).toBe(false);
    expect(
      render(<native.FilePdfPreview uri="file:///doc.pdf" />).container.childElementCount,
    ).toBe(0);
  });
});
