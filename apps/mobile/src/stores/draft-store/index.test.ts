import AsyncStorage from "@react-native-async-storage/async-storage";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@ait/client/internal/daemon-client";
import { retainAttachmentForGarbageCollection } from "@/attachments/gc-retention";
import type { AttachmentMetadata } from "@/attachments/types";
import { useWorkspaceAttachmentsStore } from "@/attachments/workspace-attachments-store";
import { useCreateFlowStore } from "@/stores/create-flow-store";
import { useSessionStore } from "@/stores/session-store";
import { refreshSharedDraftState, registerDraftEditorPublication, useDraftStore } from "./index";
import type { DraftRecord } from "./state";

const service = vi.hoisted(() => ({
  garbageCollectAttachments: vi.fn(async (_input: { referencedIds: Set<string> }) => {}),
  persistAttachmentFromDataUrl: vi.fn(),
  persistAttachmentFromFileUri: vi.fn(),
}));

const storedValues = vi.hoisted(() => new Map<string, string>());

vi.mock("@/attachments/service", () => service);
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async (key: string) => storedValues.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      storedValues.set(key, value);
    }),
    removeItem: vi.fn(async (key: string) => {
      storedValues.delete(key);
    }),
  },
}));

function metadata(id: string): AttachmentMetadata {
  return {
    id,
    mimeType: "image/png",
    storageType: "native-file",
    storageKey: `/cache/${id}.png`,
    createdAt: 1,
  };
}

function record(input: unknown, overrides: Partial<DraftRecord> = {}): DraftRecord {
  return {
    input: input as DraftRecord["input"],
    lifecycle: "active",
    updatedAt: Date.now(),
    version: 1,
    ...overrides,
  };
}

async function referencedIdsOfNextGc(): Promise<Set<string>> {
  await vi.waitFor(() => expect(service.garbageCollectAttachments).toHaveBeenCalled());
  return service.garbageCollectAttachments.mock.calls.at(-1)![0].referencedIds;
}

beforeEach(() => {
  vi.clearAllMocks();
  storedValues.clear();
  useDraftStore.setState({ drafts: {}, createModalDraft: null });
});

afterEach(() => {
  vi.restoreAllMocks();
  useSessionStore.getState().clearSession("draft-host");
  useCreateFlowStore.setState({ pendingByDraftId: {} });
  useWorkspaceAttachmentsStore.setState({ attachmentsByScope: {} });
});

describe("legacy draft hydration", () => {
  it("migrates data-URL and file images and drops images that cannot be migrated", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    service.persistAttachmentFromDataUrl.mockResolvedValue(metadata("from-data"));
    service.persistAttachmentFromFileUri
      .mockResolvedValueOnce(metadata("from-file"))
      .mockRejectedValueOnce(new Error("file gone"));
    useDraftStore.setState({
      drafts: {
        legacy: record({
          text: "hello",
          images: [
            metadata("already"),
            { uri: "data:image/png;base64,AA==", mimeType: "image/png" },
            { uri: "file:///photo.png" },
            { uri: "file:///missing.png" },
          ],
        }),
      },
    });

    const draft = await useDraftStore.getState().hydrateDraftInput({ draftKey: "legacy" });

    expect(draft?.text).toBe("hello");
    expect(
      draft?.attachments.map((attachment) => attachment.kind === "image" && attachment.metadata.id),
    ).toEqual(["already", "from-data", "from-file"]);
    expect(service.persistAttachmentFromDataUrl).toHaveBeenCalledWith({
      dataUrl: "data:image/png;base64,AA==",
      mimeType: "image/png",
    });
    expect(console.warn).toHaveBeenCalledWith(
      "[DraftStore] Failed to migrate legacy draft attachment",
      expect.objectContaining({ uri: "file:///missing.png" }),
    );
    expect(useDraftStore.getState().getDraftInput("legacy")).toEqual(draft);
    expect(useDraftStore.getState().drafts.legacy?.version).toBe(2);
  });

  it("returns nothing for a finalized draft", async () => {
    useDraftStore.setState({
      drafts: { sent: record({ text: "", attachments: [] }, { lifecycle: "sent" }) },
    });

    await expect(
      useDraftStore.getState().hydrateDraftInput({ draftKey: "sent" }),
    ).resolves.toBeUndefined();
  });

  it("keeps a draft saved while its legacy images were migrating", async () => {
    let finish!: (value: AttachmentMetadata) => void;
    service.persistAttachmentFromFileUri.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    useDraftStore.setState({
      drafts: { racing: record({ text: "old", images: [{ uri: "file:///a.png" }] }) },
    });

    const hydrating = useDraftStore.getState().hydrateDraftInput({ draftKey: "racing" });
    await vi.waitFor(() => expect(service.persistAttachmentFromFileUri).toHaveBeenCalled());
    useDraftStore
      .getState()
      .saveDraftInput({ draftKey: "racing", draft: { text: "typed", attachments: [] } });
    finish(metadata("late"));
    await hydrating;

    expect(useDraftStore.getState().getDraftInput("racing")).toEqual({
      text: "typed",
      attachments: [],
    });
  });
});

describe("clearing drafts", () => {
  it("ignores an unknown draft and deletes a draft cleared without a lifecycle", () => {
    useDraftStore
      .getState()
      .saveDraftInput({ draftKey: "kept", draft: { text: "x", attachments: [] } });
    const before = useDraftStore.getState();

    useDraftStore.getState().clearDraftInput({ draftKey: "unknown" });
    expect(useDraftStore.getState()).toBe(before);

    useDraftStore.getState().clearDraftInput({ draftKey: "kept" });
    expect(useDraftStore.getState().drafts).toEqual({});
  });
});

describe("attachment garbage collection", () => {
  it("keeps attachments that drafts, pending creates, sessions and workspace screenshots still use", async () => {
    useCreateFlowStore.setState({
      pendingByDraftId: {
        active: { lifecycle: "active", images: [metadata("pending-create")] },
        done: { lifecycle: "sent", images: [metadata("finished-create")] },
        bare: { lifecycle: "active" },
      } as never,
    });
    useSessionStore.getState().initializeSession("draft-host", null as unknown as DaemonClient);
    useSessionStore.getState().setAgentStreamTail(
      "draft-host",
      new Map([
        [
          "agent-1",
          [
            { kind: "assistant_message", id: "a", text: "hi", timestamp: new Date(0) },
            {
              kind: "user_message",
              id: "u",
              text: "look",
              timestamp: new Date(0),
              images: [metadata("streamed")],
            },
          ],
        ],
      ]) as never,
    );
    useWorkspaceAttachmentsStore.setState({
      attachmentsByScope: {
        scope: [
          { kind: "browser_element", attachment: { screenshot: metadata("screenshot") } },
          { kind: "browser_element", attachment: {} },
        ],
      } as never,
    });
    useDraftStore.setState({
      drafts: {
        stale: record({ text: "", attachments: [] }, { lifecycle: "sent", updatedAt: 0 }),
      },
    });

    const release = retainAttachmentForGarbageCollection("retained");

    useDraftStore.getState().saveDraftInput({
      draftKey: "draft",
      draft: { text: "", attachments: [{ kind: "image", metadata: metadata("in-draft") }] },
    });
    const referenced = await referencedIdsOfNextGc();
    release();

    expect([...referenced].sort()).toEqual([
      "in-draft",
      "pending-create",
      "retained",
      "screenshot",
      "streamed",
    ]);
    expect(useDraftStore.getState().drafts.stale).toBeUndefined();
  });
});

describe("shared draft state", () => {
  /** Hydrates the store, then saves `text` for `draft:shared` as another window would. */
  async function hydrateThenSaveElsewhere(text: string) {
    await useDraftStore.persist.rehydrate();
    storedValues.set(
      "paseo-drafts",
      JSON.stringify({
        state: {
          drafts: { "draft:shared": record({ text, attachments: [] }) },
          createModalDraft: null,
        },
        version: 5,
      }),
    );
  }

  it("refuses to refresh while an editor holds unpublished input", async () => {
    await hydrateThenSaveElsewhere("saved in another window");
    const publish = vi.fn();
    const stop = registerDraftEditorPublication(publish, () => false);

    try {
      await expect(refreshSharedDraftState()).resolves.toBe(false);
      // It gives up before asking editors to publish, not only when accepting the save.
      expect(publish).not.toHaveBeenCalled();
      expect(useDraftStore.getState().drafts["draft:shared"]).toBeUndefined();
    } finally {
      stop();
    }
  });

  it("takes another window's save once the editors allow it", async () => {
    await hydrateThenSaveElsewhere("saved in another window");
    const stop = registerDraftEditorPublication(
      () => {},
      () => true,
    );

    try {
      await expect(refreshSharedDraftState()).resolves.toBe(true);
      expect(useDraftStore.getState().getDraftInput("draft:shared")).toEqual({
        text: "saved in another window",
        attachments: [],
      });
    } finally {
      stop();
    }
  });
});

describe("persisted draft restoration", () => {
  it("migrates an older persisted store on rehydration", async () => {
    await AsyncStorage.setItem(
      "paseo-drafts",
      JSON.stringify({
        state: { drafts: { restored: { text: "from disk" } } },
        version: 4,
      }),
    );

    await useDraftStore.persist.rehydrate();

    expect(useDraftStore.getState().getDraftInput("restored")).toEqual({
      text: "from disk",
      attachments: [],
    });
  });
});
