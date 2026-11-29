// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AttachmentMetadata } from "@/attachments/types";

const h = vi.hoisted(() => ({
  os: "web" as string,
  host: null as unknown,
  share: null as unknown as (uri: string, options: unknown) => Promise<void>,
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("react-native", async (importOriginal) => {
  const original = await importOriginal<typeof import("react-native")>();
  return {
    ...original,
    Platform: {
      ...original.Platform,
      get OS() {
        return h.os;
      },
    },
  };
});
vi.mock("@/desktop/host", () => ({ getDesktopHost: () => h.host }));
vi.mock("expo-sharing", () => ({
  shareAsync: (uri: string, options: unknown) => h.share(uri, options),
}));
vi.mock("@/components/ui/button", () => ({
  Button: (props: {
    children: React.ReactNode;
    disabled: boolean;
    loading: boolean;
    onPress: () => void;
  }) => (
    <button
      type="button"
      disabled={props.disabled}
      data-loading={String(props.loading)}
      onClick={props.onPress}
    >
      {props.children}
    </button>
  ),
}));
vi.mock("@/components/material-file-icon", () => ({ MaterialFileIcon: () => null }));
vi.mock("./pdf-preview", () => ({ canPreviewPdf: () => false, FilePdfPreview: () => null }));

const { FileBinaryPreview } = await import("./binary-preview");

function attachment(overrides: Partial<AttachmentMetadata> = {}): AttachmentMetadata {
  return {
    id: "attachment-1",
    mimeType: "application/zip",
    fileName: "build.zip",
    storageType: "web-indexeddb",
    storageKey: "attachment-1",
    createdAt: 0,
    ...overrides,
  } as AttachmentMetadata;
}

function action(): HTMLButtonElement {
  return screen.getByRole("button") as HTMLButtonElement;
}

async function press(): Promise<void> {
  await act(async () => {
    fireEvent.click(action());
  });
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  h.os = "web";
  h.host = null;
  h.share = vi.fn(async () => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("FileBinaryPreview action", () => {
  it("names the file and says it cannot be previewed", () => {
    render(<FileBinaryPreview attachment={attachment()} uri="blob:zip" />);

    const message = screen.getByTestId("file-binary-preview");
    expect(message.textContent).toContain("build.zip");
    expect(message.textContent).toContain("panels.file.binaryPreviewUnavailable");
  });

  it("downloads the file under its own name in the browser", async () => {
    const clicked: Array<{ href: string; download: string }> = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
      function (this: HTMLAnchorElement) {
        clicked.push({ href: this.href, download: this.download });
      },
    );
    render(<FileBinaryPreview attachment={attachment()} uri="blob:zip" />);
    expect(action().textContent).toBe("panels.file.downloadFile");

    await press();

    expect(clicked).toEqual([{ href: "blob:zip", download: "build.zip" }]);
    expect(h.share).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("falls back to a generic download name for a file without one", async () => {
    const downloads: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
      function (this: HTMLAnchorElement) {
        downloads.push(this.download);
      },
    );
    render(<FileBinaryPreview attachment={attachment({ fileName: "" })} uri="blob:zip" />);

    await press();

    expect(downloads).toEqual(["download"]);
  });

  it("opens the share sheet with the file's type on native", async () => {
    h.os = "ios";
    render(<FileBinaryPreview attachment={attachment()} uri="file:///cache/build.zip" />);
    expect(action().textContent).toBe("panels.file.shareFile");

    await press();

    expect(h.share).toHaveBeenCalledWith("file:///cache/build.zip", {
      mimeType: "application/zip",
    });
  });

  it("opens a desktop file with the system through the desktop host", async () => {
    const openFile = vi.fn(async () => undefined);
    h.host = { opener: { openFile } };
    render(
      <FileBinaryPreview
        attachment={attachment({ storageType: "desktop-file", storageKey: "/tmp/build.zip" })}
        uri="blob:zip"
      />,
    );
    expect(action().textContent).toBe("panels.file.openWithSystem");

    await press();

    expect(openFile).toHaveBeenCalledWith("/tmp/build.zip");
  });

  it("shows why the action failed and clears it on the next attempt", async () => {
    h.os = "ios";
    h.share = vi.fn(async () => {
      throw new Error("sharing is unavailable");
    });
    render(<FileBinaryPreview attachment={attachment()} uri="file:///cache/build.zip" />);

    await press();

    expect(screen.getByRole("alert").textContent).toBe("sharing is unavailable");
    expect(action().getAttribute("data-loading")).toBe("false");

    h.share = vi.fn(async () => undefined);
    await press();

    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    ["the file has no URL yet", attachment(), null],
    ["the attachment is still being prepared", null, "blob:zip"],
  ])("disables the action while %s", (_name, value, uri) => {
    render(<FileBinaryPreview attachment={value} uri={uri} />);

    expect(action().disabled).toBe(true);
  });
});
