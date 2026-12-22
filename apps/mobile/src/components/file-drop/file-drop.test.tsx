// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { act } from "react";
import { Text } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  serializeWorkspaceFileDragPayload,
  WORKSPACE_FILE_DRAG_MIME,
  type WorkspaceFileDragPayload,
} from "@/attachments/workspace-file-drag";
import { i18n } from "@/i18n/i18next";
import { FileDropBackdrop } from "./file-drop-backdrop";
import { FileDropZone } from "./file-drop-zone";
import type { FileDropSink } from "./types";
import { useFileDrop } from "./use-file-drop";

const persisted = vi.hoisted(() => ({
  persist: vi.fn(async (input: { fileName: string; mimeType: string }) => ({
    id: `stored:${input.fileName}`,
    mimeType: input.mimeType,
  })),
}));

vi.mock("@/attachments/service", () => ({ persistAttachmentFromBlob: persisted.persist }));
vi.mock("react-native-reanimated", async () => {
  const React = await import("react");
  const { View } = await import("react-native");
  return {
    default: { View },
    useAnimatedStyle: (style: () => object) => style(),
    withTiming: (value: number) => value,
    // A shared value that re-renders on write, so the backdrop's animated opacity can be read.
    useSharedValue: <T,>(initial: T) => {
      const [, rerender] = React.useReducer((count: number) => count + 1, 0);
      const ref = React.useRef<{ value: T } | null>(null);
      if (!ref.current) {
        let current = initial;
        ref.current = {
          get value() {
            return current;
          },
          set value(next: T) {
            current = next;
            rerender();
          },
        };
      }
      return ref.current;
    },
  };
});

interface Transfer {
  types: string[];
  files: File[];
  items: never[];
  dropEffect: string;
  getData: (type: string) => string;
}

function transfer(input: { files?: File[]; workspaceFile?: string } = {}): Transfer {
  const types: string[] = [];
  if (input.files) types.push("Files");
  if (input.workspaceFile !== undefined) types.push(WORKSPACE_FILE_DRAG_MIME);
  return {
    types,
    files: input.files ?? [],
    items: [],
    dropEffect: "unset",
    getData: (type) => (type === WORKSPACE_FILE_DRAG_MIME ? (input.workspaceFile ?? "") : ""),
  };
}

/** jsdom has no DragEvent; the listeners only read `dataTransfer` off the event they get. */
function drag(
  type: "dragenter" | "dragover" | "dragleave" | "drop",
  dataTransfer?: Transfer,
  target: Element = screen.getByText("composer"),
) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { dataTransfer: dataTransfer ?? null });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

function Consumer({ sink, disabled }: { sink: FileDropSink; disabled?: boolean }) {
  useFileDrop(sink, { disabled });
  return <Text>composer</Text>;
}

function mount(
  sink: FileDropSink | null,
  options: { zoneDisabled?: boolean; busy?: boolean } = {},
) {
  const tree = (
    current: FileDropSink | null,
    zoneDisabled = options.zoneDisabled,
    busy = options.busy,
  ) => (
    <FileDropZone disabled={zoneDisabled}>
      {current ? <Consumer sink={current} disabled={busy} /> : <Text>composer</Text>}
    </FileDropZone>
  );
  const view = render(tree(sink));
  return {
    update: (next: FileDropSink | null, zoneDisabled?: boolean, busy?: boolean) =>
      view.rerender(tree(next, zoneDisabled, busy)),
  };
}

/** Whether the "Drop files here" overlay is showing. */
function backdropShown(): boolean {
  const overlay = screen.getByText("Drop files here").parentElement?.parentElement;
  return overlay?.style.opacity === "1";
}

const image = () => new File(["png"], "shot.png", { type: "image/png" });
const text = () => new File(["notes"], "notes.txt", { type: "text/plain" });
const workspaceFile: WorkspaceFileDragPayload = {
  version: 1,
  serverId: "host",
  workspaceId: "workspace",
  attachment: { kind: "workspace_file", path: "src/a.ts", selection: { kind: "whole_file" } },
};

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  persisted.persist.mockClear();
});

describe("file drop zone", () => {
  it("shows the backdrop while files are dragged over it and hides it when they leave", () => {
    mount({ onFiles: vi.fn() });
    expect(backdropShown()).toBe(false);

    const enter = drag("dragenter", transfer({ files: [image()] }));
    expect(enter.defaultPrevented).toBe(true);
    expect(backdropShown()).toBe(true);

    // Entering a child fires a second enter before the first leave: the drag is still inside.
    drag("dragenter", transfer({ files: [image()] }));
    drag("dragleave");
    expect(backdropShown()).toBe(true);
    drag("dragleave");
    expect(backdropShown()).toBe(false);
  });

  it("ignores drags that carry no files", () => {
    mount({ onFiles: vi.fn() });
    const dataTransfer = { ...transfer(), types: ["text/plain"] };
    drag("dragenter", dataTransfer);
    expect(backdropShown()).toBe(false);
    drag("dragover", dataTransfer);
    expect(dataTransfer.dropEffect).toBe("none");
    // A drag over with no data store (a synthetic event) is swallowed without advertising anything.
    expect(drag("dragover").defaultPrevented).toBe(true);
  });

  it.each([false, true])(
    "leaves text dragged into a text field to the browser (zone disabled: %s)",
    (zoneDisabled) => {
      const sink = { onFiles: vi.fn(), onGenericFiles: vi.fn(), onWorkspaceFile: vi.fn() };
      render(
        <FileDropZone disabled={zoneDisabled}>
          <Consumer sink={sink} />
          <textarea aria-label="message" />
          <textarea aria-label="locked" readOnly />
        </FileDropZone>,
      );
      const field = screen.getByLabelText("message");
      const steps = ["dragenter", "dragover", "dragleave", "drop"] as const;
      for (const step of steps) {
        const selection = { ...transfer(), types: ["text/plain"] };
        expect(drag(step, selection, field).defaultPrevented).toBe(false);
        expect(selection.dropEffect).toBe("unset");
        // A field that cannot take the text, like the rest of the page, still swallows the drag.
        const locked = drag(step, selection, screen.getByLabelText("locked"));
        expect(locked.defaultPrevented).toBe(true);
      }
      expect(backdropShown()).toBe(false);

      // Files stay the zone's even over the field, so the browser never opens one.
      for (const step of steps) {
        const file = drag(step, transfer({ files: [text()] }), field);
        expect(file.defaultPrevented).toBe(true);
        const workspace = drag(step, transfer({ workspaceFile: "{}" }), field);
        expect(workspace.defaultPrevented).toBe(true);
      }
      expect(sink.onGenericFiles).toHaveBeenCalledTimes(zoneDisabled ? 0 : 1);
    },
  );

  it("offers a copy only when the drop would be taken", () => {
    const view = mount({ onFiles: vi.fn() });
    const accepted = transfer({ files: [image()] });
    drag("dragover", accepted);
    expect(accepted.dropEffect).toBe("copy");

    // A workspace file is only welcome where the consumer can attach one.
    const workspaceOnly = transfer({ workspaceFile: "{}" });
    drag("dragover", workspaceOnly);
    expect(workspaceOnly.dropEffect).toBe("none");
    drag("dragenter", workspaceOnly);
    expect(backdropShown()).toBe(false);
    drag("dragleave");

    view.update({ onFiles: vi.fn(), onWorkspaceFile: vi.fn() });
    const workspaceAccepted = transfer({ workspaceFile: "{}" });
    drag("dragover", workspaceAccepted);
    expect(workspaceAccepted.dropEffect).toBe("copy");
    drag("dragenter", workspaceAccepted);
    expect(backdropShown()).toBe(true);
  });

  it("persists dropped images and hands every file to the generic handler", async () => {
    const sink = { onFiles: vi.fn(), onGenericFiles: vi.fn(), onDirectoryPaths: vi.fn() };
    mount(sink);
    const files = [image(), text()];
    drag("dragenter", transfer({ files }));
    const drop = drag("drop", transfer({ files }));

    expect(drop.defaultPrevented).toBe(true);
    expect(backdropShown()).toBe(false);
    expect(sink.onGenericFiles).toHaveBeenCalledWith([
      { kind: "web-file", file: files[0] },
      { kind: "web-file", file: files[1] },
    ]);
    await waitFor(() =>
      expect(sink.onFiles).toHaveBeenCalledWith([{ id: "stored:shot.png", mimeType: "image/png" }]),
    );
    expect(persisted.persist).toHaveBeenCalledTimes(1);
    expect(persisted.persist).toHaveBeenCalledWith({
      blob: files[0],
      mimeType: "image/png",
      fileName: "shot.png",
    });
    expect(sink.onDirectoryPaths).not.toHaveBeenCalled();
  });

  it("does not persist anything when no image was dropped", () => {
    const sink = { onFiles: vi.fn(), onGenericFiles: vi.fn() };
    mount(sink);
    drag("drop", transfer({ files: [text()] }));
    expect(sink.onGenericFiles).toHaveBeenCalledTimes(1);
    expect(persisted.persist).not.toHaveBeenCalled();
    expect(sink.onFiles).not.toHaveBeenCalled();
  });

  it("hands over a dragged workspace file and drops a payload it cannot read", () => {
    const sink = { onFiles: vi.fn(), onWorkspaceFile: vi.fn() };
    mount(sink);
    drag("drop", transfer({ workspaceFile: serializeWorkspaceFileDragPayload(workspaceFile) }));
    expect(sink.onWorkspaceFile).toHaveBeenCalledWith(workspaceFile);

    drag("drop", transfer({ workspaceFile: "{not json" }));
    expect(sink.onWorkspaceFile).toHaveBeenCalledTimes(1);
  });

  it("reports a failed image save without calling the image handler", async () => {
    persisted.persist.mockRejectedValueOnce(new Error("disk full"));
    const sink = { onFiles: vi.fn() };
    mount(sink);
    drag("drop", transfer({ files: [image()] }));
    await waitFor(() =>
      expect(console.error).toHaveBeenCalledWith(
        "[useDropListeners] Failed to process dropped files:",
        expect.objectContaining({ message: "disk full" }),
      ),
    );
    expect(sink.onFiles).not.toHaveBeenCalled();
  });

  it("rejects drops while its consumer is busy, without showing the backdrop", () => {
    const sink = { onFiles: vi.fn(), onGenericFiles: vi.fn() };
    const view = mount(sink, { busy: true });
    const dataTransfer = transfer({ files: [text()] });
    drag("dragenter", dataTransfer);
    expect(backdropShown()).toBe(false);
    drag("dragover", dataTransfer);
    expect(dataTransfer.dropEffect).toBe("none");
    drag("drop", dataTransfer);
    expect(sink.onGenericFiles).not.toHaveBeenCalled();

    view.update(sink, false, false);
    drag("drop", dataTransfer);
    expect(sink.onGenericFiles).toHaveBeenCalledTimes(1);
  });

  it("accepts nothing while there is no consumer mounted", () => {
    const sink = { onFiles: vi.fn(), onGenericFiles: vi.fn() };
    const view = mount(null);
    const dataTransfer = transfer({ files: [text()] });
    drag("dragenter", dataTransfer);
    expect(backdropShown()).toBe(false);
    drag("dragover", dataTransfer);
    expect(dataTransfer.dropEffect).toBe("none");
    // Still swallowed, so the browser does not navigate to the dropped file.
    expect(drag("drop", dataTransfer).defaultPrevented).toBe(true);

    view.update(sink);
    drag("drop", dataTransfer);
    expect(sink.onGenericFiles).toHaveBeenCalledTimes(1);

    // Unmounting the consumer withdraws its sink again.
    view.update(null);
    drag("drop", dataTransfer);
    expect(sink.onGenericFiles).toHaveBeenCalledTimes(1);
  });

  it("always delivers to the handlers of the latest render", () => {
    const first = { onFiles: vi.fn(), onGenericFiles: vi.fn() };
    const second = { onFiles: vi.fn(), onGenericFiles: vi.fn() };
    const view = mount(first);
    view.update(second);
    drag("drop", transfer({ files: [text()] }));
    expect(first.onGenericFiles).not.toHaveBeenCalled();
    expect(second.onGenericFiles).toHaveBeenCalledTimes(1);
  });

  it("drops an in-progress drag and refuses drops once the zone is disabled", () => {
    const sink = { onFiles: vi.fn(), onGenericFiles: vi.fn() };
    const view = mount(sink);
    const dataTransfer = transfer({ files: [text()] });
    drag("dragenter", dataTransfer);
    expect(backdropShown()).toBe(true);

    view.update(sink, true);
    expect(backdropShown()).toBe(false);
    drag("dragenter", dataTransfer);
    expect(backdropShown()).toBe(false);
    drag("dragover", dataTransfer);
    expect(dataTransfer.dropEffect).toBe("none");
    drag("dragleave");
    drag("drop", dataTransfer);
    expect(sink.onGenericFiles).not.toHaveBeenCalled();
  });

  it("stops listening when it unmounts", () => {
    const sink = { onFiles: vi.fn(), onGenericFiles: vi.fn() };
    mount(sink);
    const target = screen.getByText("composer").parentElement as HTMLElement;
    cleanup();
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.assign(event, { dataTransfer: transfer({ files: [text()] }) });
    target.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(sink.onGenericFiles).not.toHaveBeenCalled();
  });
});

describe("outside a drop zone", () => {
  it("renders no backdrop and lets a consumer mount without one", () => {
    render(
      <>
        <FileDropBackdrop />
        <Consumer sink={{ onFiles: vi.fn() }} disabled />
      </>,
    );
    expect(screen.queryByText("Drop files here")).toBeNull();
    expect(screen.getByText("composer")).toBeTruthy();
  });
});
