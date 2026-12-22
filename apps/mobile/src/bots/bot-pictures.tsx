import React, { useCallback, useLayoutEffect, useMemo, useState } from "react";
import { View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { Camera, ClipboardPaste, Image as ImageIcon } from "lucide-react-native";
import { useTranslation } from "react-i18next";
import { withUnistyles } from "react-native-unistyles";
import { encodeImages } from "@/attachments/encode-images";
import { isRasterImageFile } from "@/attachments/file-types";
import { retainAttachmentForGarbageCollection } from "@/attachments/gc-retention";
import { ImageBudgetError, type ImageSendLimits } from "@/attachments/image-send";
import {
  deleteAttachments,
  persistAttachmentFromBlob,
  persistAttachmentFromDataUrl,
  persistAttachmentFromFileUri,
} from "@/attachments/service";
import type { AttachmentMetadata, ComposerAttachment } from "@/attachments/types";
import { AttachmentLightbox, type ImageLightboxSource } from "@/components/attachment-lightbox";
import { AttachmentPill, AttachmentThumbnail } from "@/components/attachment-pill";
import type { DroppedItem } from "@/components/file-drop/types";
import { useFileDrop } from "@/components/file-drop/use-file-drop";
import { mutedIconColorMapping } from "@/components/ui/icon-color";
import { pickAndPersistImages } from "@/composer/actions";
import { readClipboardImage } from "@/composer/clipboard-image";
import type { AttachmentMenuItem } from "@/composer/input/input";
import { normalizeNativePastedImages, type NativePastedFile } from "@/composer/native-pasted-image";
import { isNative } from "@/constants/platform";
import { useToast } from "@/contexts/toast-context";
import type { PickedImageAttachmentInput } from "@/hooks/image-attachment-picker";
import { useImageAttachmentPicker } from "@/hooks/use-image-attachment-picker";
import { ICON_SIZE } from "@/styles/theme";
import { MAX_BOT_INPUT_IMAGES } from "@ait/protocol/bot/types";
import { botChatStyles as chatStyles } from "./styles";

const ThemedImageIcon = withUnistyles(ImageIcon);
const ThemedCamera = withUnistyles(Camera);
const ThemedClipboardPaste = withUnistyles(ClipboardPaste);

const NO_PICTURES: AttachmentMetadata[] = [];
const NO_MENU_ITEMS: AttachmentMenuItem[] = [];
const persister = {
  persistFromBlob: persistAttachmentFromBlob,
  persistFromDataUrl: persistAttachmentFromDataUrl,
  persistFromFileUri: persistAttachmentFromFileUri,
};

const MIB = 1024 * 1024;
/** Unpadded base64 groups only, so the decoded size can never pass `bytes`. */
const base64Length = (bytes: number) => Math.floor(bytes / 3) * 4;
/**
 * The largest file the host shows the model itself; it passes a larger one only as a path, which a
 * Bot without file tools cannot open. It is 5 MiB in base64, the smallest limit for one picture
 * among the model APIs. Stills are recompressed to fit; an animation cannot be, and goes as it is.
 */
const MAX_INLINE_PICTURE_BYTES = 3_932_160;
/** What the host accepts in one Bot input: 10 MiB a picture and 40 MiB together, decoded. */
const BOT_PICTURE_LIMITS: ImageSendLimits = {
  maxImages: MAX_BOT_INPUT_IMAGES,
  maxImageBase64: base64Length(10 * MIB),
  maxStillBase64: base64Length(MAX_INLINE_PICTURE_BYTES),
  maxPromptBytes: base64Length(40 * MIB),
};

/** Encodes pictures for a Bot input, reporting a broken limit in the reader's language. */
export async function encodeBotPictures(
  pictures: AttachmentMetadata[],
  t: (key: "bots.tooManyPictures" | "bots.picturesTooLarge") => string,
) {
  if (pictures.length > MAX_BOT_INPUT_IMAGES) throw new Error(t("bots.tooManyPictures"));
  try {
    return await encodeImages(pictures, undefined, BOT_PICTURE_LIMITS);
  } catch (error) {
    throw error instanceof ImageBudgetError ? new Error(t("bots.picturesTooLarge")) : error;
  }
}

/** The pictures waiting in the Bot composer; none, and no way to add one, unless `supported`. */
export function useBotPictures(supported: boolean) {
  const { t } = useTranslation();
  const toast = useToast();
  const { pickImages, takePhoto } = useImageAttachmentPicker();
  const [attached, setAttached] = useState(NO_PICTURES);
  const [saving, setSaving] = useState(0);
  // Nothing else references these files, so attachment garbage collection would delete them.
  useLayoutEffect(() => {
    const releases = attached.map((picture) => retainAttachmentForGarbageCollection(picture.id));
    return () => {
      for (const release of releases) release();
    };
  }, [attached]);
  const add = useCallback(
    (pictures: AttachmentMetadata[]) => setAttached((current) => [...current, ...pictures]),
    [],
  );
  const remove = useCallback((pictures: AttachmentMetadata[]) => {
    const ids = new Set(pictures.map((picture) => picture.id));
    setAttached((current) => current.filter((picture) => !ids.has(picture.id)));
    void deleteAttachments(pictures);
  }, []);
  /**
   * Holds sending while a pasted or picked picture is stored, so it cannot miss its message. A
   * dropped one is not held, as in the agent composer: the drop zone reports it once it is stored.
   */
  const trackSave = useCallback((save: Promise<unknown>) => {
    setSaving((count) => count + 1);
    void save.finally(() => setSaving((count) => count - 1));
  }, []);
  const attach = useCallback(
    async (pick: () => Promise<PickedImageAttachmentInput[] | null>, failure: string) => {
      try {
        const picked = await pick();
        if (!picked?.length) return;
        const save = pickAndPersistImages({ pickImages: async () => picked, persister }).then(add);
        trackSave(save.catch(() => undefined));
        await save;
      } catch (error) {
        console.error("[Bot] Failed to attach a picture:", error);
        toast.error(failure);
      }
    },
    [add, toast, trackSave],
  );
  const pasteFiles = useCallback(
    (files: readonly NativePastedFile[]) => {
      void attach(
        async () => normalizeNativePastedImages(files),
        t("composer.errors.pasteImageFailed"),
      );
    },
    [attach, t],
  );
  const menuItems = useMemo<AttachmentMenuItem[]>(() => {
    const items: AttachmentMenuItem[] = [
      {
        id: "image",
        label: t("composer.attachments.addImage"),
        icon: <ThemedImageIcon size={ICON_SIZE.md} uniProps={mutedIconColorMapping} />,
        onSelect: () => void attach(pickImages, t("imageAttachmentPicker.failedToSelect")),
      },
    ];
    if (!isNative) return items;
    const readClipboard = async () => {
      const image = await readClipboardImage(Clipboard);
      if (!image) toast.error(t("composer.errors.noClipboardImage"));
      return image ? [image] : null;
    };
    items.push(
      {
        id: "camera",
        label: t("composer.attachments.takePhoto"),
        icon: <ThemedCamera size={ICON_SIZE.md} uniProps={mutedIconColorMapping} />,
        onSelect: () => void attach(takePhoto, t("imageAttachmentPicker.failedToTakePhoto")),
      },
      {
        id: "paste-image",
        label: t("composer.attachments.pasteImage"),
        icon: <ThemedClipboardPaste size={ICON_SIZE.md} uniProps={mutedIconColorMapping} />,
        onSelect: () => void attach(readClipboard, t("composer.errors.pasteImageFailed")),
      },
    );
    return items;
  }, [attach, pickImages, t, takePhoto, toast]);
  const pictures = supported ? attached : NO_PICTURES;
  const attachments = useMemo<ComposerAttachment[]>(
    () => pictures.map((metadata) => ({ kind: "image", metadata })),
    [pictures],
  );
  return {
    pictures,
    saving: saving > 0,
    add,
    remove,
    /** What `MessageInput` needs to take pictures; without support it takes none. */
    inputProps: {
      attachments,
      attachmentMenuItems: supported ? menuItems : NO_MENU_ITEMS,
      ...(supported
        ? { onAddImages: add, onPasteImages: pasteFiles, trackImagePasteSave: trackSave }
        : {}),
    },
  };
}

/** The attached pictures above the Bot's text input, each removable until it is sent. */
export function BotPictureTray({
  pictures,
  disabled,
  onRemove,
}: {
  pictures: AttachmentMetadata[];
  disabled: boolean;
  onRemove: (pictures: AttachmentMetadata[]) => void;
}) {
  const { t } = useTranslation();
  const [lightbox, setLightbox] = useState<ImageLightboxSource | null>(null);
  const closeLightbox = useCallback(() => setLightbox(null), []);
  return (
    <View style={chatStyles.pictures} testID="bot-pictures">
      {pictures.map((metadata) => (
        <AttachmentPill
          key={metadata.id}
          testID="bot-picture"
          onOpen={() => setLightbox({ type: "attachment", metadata })}
          onRemove={() => onRemove([metadata])}
          openAccessibilityLabel={t("composer.attachments.openImage")}
          removeAccessibilityLabel={t("composer.attachments.removeImage")}
          disabled={disabled}
        >
          <AttachmentThumbnail metadata={metadata} />
        </AttachmentPill>
      ))}
      <AttachmentLightbox source={lightbox} onClose={closeLightbox} />
    </View>
  );
}

/** Takes pictures dropped on the surrounding `FileDropZone`; a Bot accepts no other file. */
export function BotPictureDrop({
  disabled,
  onAdd,
}: {
  disabled: boolean;
  onAdd: (pictures: AttachmentMetadata[]) => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const refuse = () => toast.error(t("bots.picturesOnly"));
  useFileDrop(
    {
      onFiles: onAdd,
      onGenericFiles: (items: DroppedItem[]) => {
        if (items.some(({ file }) => !isRasterImageFile(file))) refuse();
      },
      onDirectoryPaths: refuse,
    },
    { disabled },
  );
  return null;
}
