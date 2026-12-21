/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AttachmentFrame,
  AttachmentLabel,
  AttachmentPill,
  AttachmentThumbnail,
} from "@/components/attachment-pill";
import type { AttachmentMetadata } from "@/attachments/types";

const mocks = vi.hoisted(() => ({
  compact: false,
  previewUrl: null as string | null,
  previewFor: null as unknown,
}));

vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => mocks.compact,
}));
vi.mock("@/attachments/use-attachment-preview-url", () => ({
  useAttachmentPreviewUrl: (metadata: unknown) => {
    mocks.previewFor = metadata;
    return mocks.previewUrl;
  },
}));

function renderPill(props: Partial<Parameters<typeof AttachmentPill>[0]> = {}) {
  const onOpen = vi.fn();
  const onRemove = vi.fn();
  render(
    <AttachmentPill
      onOpen={onOpen}
      onRemove={onRemove}
      openAccessibilityLabel="Open notes.md"
      removeAccessibilityLabel="Remove notes.md"
      testID="pill"
      {...props}
    >
      <AttachmentLabel title="notes.md" subtitle="Markdown" />
    </AttachmentPill>,
  );
  return { onOpen, onRemove };
}

function removeIsVisible(): boolean {
  return getComputedStyle(screen.getByLabelText("Remove notes.md")).opacity !== "0";
}

beforeEach(() => {
  mocks.compact = false;
  mocks.previewUrl = null;
});

afterEach(cleanup);

describe("attachment pill", () => {
  it("opens from its body and removes from its close button", () => {
    const { onOpen, onRemove } = renderPill();
    expect(screen.getByTestId("pill").getAttribute("aria-label")).toBe("Open notes.md");
    expect(screen.getByTestId("pill").textContent).toBe("notes.mdMarkdown");
    fireEvent.click(screen.getByTestId("pill"));
    expect(onOpen).toHaveBeenCalledOnce();
    expect(onRemove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText("Remove notes.md"));
    expect(onRemove).toHaveBeenCalledOnce();
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it("does nothing while disabled", () => {
    const { onOpen, onRemove } = renderPill({ disabled: true });
    fireEvent.click(screen.getByTestId("pill"));
    fireEvent.click(screen.getByLabelText("Remove notes.md"));
    expect(onOpen).not.toHaveBeenCalled();
    expect(onRemove).not.toHaveBeenCalled();
  });

  it("reveals the remove button only while the pointer is over the pill on desktop", () => {
    renderPill();
    const body = screen.getByTestId("pill");
    const remove = screen.getByLabelText("Remove notes.md");
    expect(removeIsVisible()).toBe(false);
    fireEvent.pointerEnter(body, { pointerType: "mouse" });
    expect(removeIsVisible()).toBe(true);
    // Moving from the body onto the button keeps it visible.
    fireEvent.pointerEnter(remove, { pointerType: "mouse" });
    fireEvent.pointerLeave(body, { pointerType: "mouse" });
    expect(removeIsVisible()).toBe(true);
    fireEvent.pointerLeave(remove, { pointerType: "mouse" });
    expect(removeIsVisible()).toBe(false);
  });

  it("always shows the remove button on compact screens, which have no hover", () => {
    mocks.compact = true;
    renderPill();
    expect(removeIsVisible()).toBe(true);
  });
});

describe("attachment frame", () => {
  it("is a plain frame without a press handler and a button with one", () => {
    const view = render(
      <AttachmentFrame testID="frame">
        <AttachmentLabel title="plan.pdf" subtitle="PDF" icon={<i data-testid="icon" />} />
      </AttachmentFrame>,
    );
    const frame = screen.getByTestId("frame");
    expect(frame.getAttribute("role")).toBeNull();
    expect(frame.textContent).toBe("plan.pdfPDF");
    expect(screen.getByTestId("icon")).toBeTruthy();

    const onPress = vi.fn();
    view.rerender(
      <AttachmentFrame testID="frame" onPress={onPress} accessibilityLabel="Open plan.pdf">
        <AttachmentLabel title="plan.pdf" subtitle="PDF" />
      </AttachmentFrame>,
    );
    const button = screen.getByRole("button", { name: "Open plan.pdf" });
    fireEvent.click(button);
    expect(onPress).toHaveBeenCalledOnce();
    expect(screen.queryByTestId("icon")).toBeNull();
  });
});

describe("attachment thumbnail", () => {
  const metadata = { id: "att-1", mimeType: "image/png" } as AttachmentMetadata;

  it("shows a placeholder until the preview resolves, then the image", () => {
    const view = render(<AttachmentThumbnail metadata={metadata} />);
    expect(mocks.previewFor).toBe(metadata);
    expect(view.container.querySelector("img")).toBeNull();
    expect(view.container.firstElementChild).not.toBeNull();

    mocks.previewUrl = "blob:preview-1";
    view.rerender(<AttachmentThumbnail metadata={metadata} />);
    expect(view.container.querySelector("img")?.getAttribute("src")).toBe("blob:preview-1");
  });
});
