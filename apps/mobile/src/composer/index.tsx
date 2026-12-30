import { dispatchBtwCommand, resolveBtwCommand, type BtwCommand } from "@/btw";
import { BtwPanel } from "@/components/provider-side-questions";
import { useBtwPanelState } from "@/btw/use-panel";
import { getFileTypeLabel } from "@/attachments/file-types";
import {
  useComposerEditingSession,
  useComposerFullscreen,
  type ComposerEditingSession,
} from "./editing-session";
import { usePanelStore } from "@/stores/panel-store";
import type { SelectedFile } from "@/attachments/selected-file";
import {
  deleteAttachments,
  persistAttachmentFromBlob,
  persistAttachmentFromDataUrl,
  persistAttachmentFromFileUri,
} from "@/attachments/service";
import type {
  AttachmentMetadata,
  ComposerAttachment,
  UserComposerAttachment,
  WorkspaceComposerAttachment,
  WorkspaceFileComposerAttachment,
} from "@/attachments/types";
import {
  useWorkspaceAttachmentsForScopes,
  useWorkspaceAttachmentsStore,
} from "@/attachments/workspace-attachments-store";
import {
  appendWorkspaceFileAttachment,
  getWorkspaceFileAttachmentKey,
  getWorkspaceFileAttachmentSubtitle,
} from "@/attachments/workspace-file";
import {
  resolveWorkspaceFileDrop,
  type WorkspaceFileDragPayload,
} from "@/attachments/workspace-file-drag";
import {
  commandOwnershipAmbiguous,
  resolveClientSlashCommand,
  type ClientSlashCommand,
} from "@/client-slash-commands";
import { checkCommandPreflight } from "@/client-slash-commands/preflight";
import { buildQuoteAttachment } from "@/chat-quote/attachment";
import { useChatQuoteHandler, type QuotedPassage } from "@/chat-quote/target";
import { CommandArgumentHint } from "@/composer/command-argument-hint-view";
import { agentCommandRevisionKey } from "@/data/agent-commands-query";
import { useQueryClient } from "@tanstack/react-query";
import { AttachmentLightbox, type ImageLightboxSource } from "@/components/attachment-lightbox";
import {
  AttachmentFrame,
  AttachmentLabel,
  AttachmentPill,
  AttachmentThumbnail,
} from "@/components/attachment-pill";
import { ContextWindowMeter } from "@/components/context-window-meter";
import type { DroppedItem } from "@/components/file-drop/types";
import { insertDirectoryPaths } from "./attachments/directory-drop";
import { useFileDrop } from "@/components/file-drop/use-file-drop";
import type { AutocompleteOption } from "@/components/ui/autocomplete";
import { AutocompletePopover } from "@/components/ui/autocomplete-popover";
import { Combobox, ComboboxItem, type ComboboxOption } from "@/components/ui/combobox";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { Shortcut } from "@/components/ui/shortcut";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  accentForegroundIconColorMapping,
  foregroundIconColorMapping,
  mutedIconColorMapping,
} from "@/components/ui/icon-color";
import {
  cancelComposerAgent,
  dispatchComposerAgentMessage,
  editQueuedComposerMessage,
  findForgeItemByOption,
  isAttachmentSelectedForForgeItem,
  openComposerAttachment,
  pickAndPersistImages,
  queueComposerMessage,
  removeComposerAttachmentAtIndex,
  sendQueuedComposerMessageNow,
  toggleForgeAttachmentFromPicker,
  uploadFileAttachments,
  type AttachmentPersister,
  type QueueWriter,
  type QueuedComposerMessage,
} from "@/composer/actions";
import { AfterPaintPublication } from "@/composer/after-paint-publication";
import {
  AgentControls,
  DraftAgentControls,
  type DraftAgentControlsProps,
} from "@/composer/agent-controls";
import { droppedItemsToSelectedFiles } from "@/composer/attachments/drop";
import { resolveComposerAttachmentSubmitFormat } from "@/composer/attachments/submit";
import { composerWorkspaceAttachment } from "@/composer/attachments/workspace";
import { restoreSentContextAttachments } from "@/composer/attachments/workspace-cleanup";
import { resolveComposerInputMode, type ComposerInputMode } from "@/composer/input-mode";
import { ComposerKeyboardScopeProvider, useComposerKeyboardScope } from "@/composer/keyboard-scope";
import { createMessageSubmissionWriter } from "@/composer/submission/writer";
import { isDeliveredSendError } from "@/stores/message-submission-model";
import {
  joinRestoredText,
  readLiveDraftText,
  runImmediateClientSlashCommand,
  submitAgentInput,
} from "@/composer/submit";
import { FOOTER_HEIGHT, useIsCompactFormFactor } from "@/constants/layout";
import { isNative, isWeb } from "@/constants/platform";
import { useToast } from "@/contexts/toast-context";
import { useVoiceOptional } from "@/contexts/voice-context";
import { getForgePresentation } from "@/git/forge";
import { ForgeBrandIcon } from "@/git/forge-icon";
import { useForgeSearchQuery } from "@/git/use-forge-search-query";
import { useCheckoutPrStatusQuery } from "@/git/use-pr-status-query";
import { useCheckoutStatusQuery } from "@/git/use-status-query";
import { useAgentAutocomplete } from "@/hooks/use-agent-autocomplete";
import type { DraftComputerUseControl } from "@/composer/computer-use";
import { ComposerFeatureCommandsProvider } from "@/composer/agent-controls/features-menu";
import { featureCommandDraft } from "@/composer/agent-controls/feature-command-draft";
import { fetchAgentCommands, type DraftCommandConfig } from "@/hooks/use-agent-commands-query";
import { useFilePicker } from "@/hooks/use-file-picker";
import { useImageAttachmentPicker } from "@/hooks/use-image-attachment-picker";
import { useIsDictationReady } from "@/hooks/use-is-dictation-ready";
import { useKeyboardActionHandler } from "@/hooks/use-keyboard-action-handler";
import { useAppSettings } from "@/hooks/use-settings";
import { useShortcutKeys } from "@/hooks/use-shortcut-keys";
import type { MessageInputKeyboardActionKind } from "@/keyboard/actions";
import type { KeyboardActionDefinition } from "@/keyboard/keyboard-action-dispatcher";
import {
  getHostRuntimeStore,
  useHostRuntimeAgentDirectoryStatus,
  useHostRuntimeClient,
  useHostRuntimeIsConnected,
} from "@/runtime/host-runtime";
import {
  selectAgentTurnPresentation,
  selectTypedPrompts,
  useSessionStore,
} from "@/stores/session-store";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import { encodeImages } from "@/attachments/encode-images";
import { openExternalUrl } from "@/utils/open-external-url";
import { RenderProfile } from "@/utils/render-profiler";
import { focusWithRetries } from "@/utils/web-focus";
import type { AgentQueuedInput } from "@ait/protocol/agent-types";
import type { ActiveTurnBehavior, ForgeSearchItem } from "@ait/protocol/messages";
import { HostQueueDock } from "@/composer/host-queue-dock";
import * as Clipboard from "expo-clipboard";
import type { TFunction } from "i18next";
import {
  ArrowUp,
  AudioLines,
  Camera,
  CircleDot,
  ClipboardPaste,
  FileText,
  GitPullRequest,
  Image as ImageIcon,
  Paperclip,
  Pencil,
  Square,
} from "lucide-react-native";
import {
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
} from "react";
import { useTranslation } from "react-i18next";
import {
  Pressable,
  StyleSheet as RNStyleSheet,
  Text,
  View,
  type PressableStateCallbackType,
} from "react-native";
import { StyleSheet, useUnistyles, withUnistyles } from "react-native-unistyles";
import { useStore } from "zustand";
import { useShallow } from "zustand/shallow";
import { createStore, type StoreApi } from "zustand/vanilla";
import { readClipboardImage } from "./clipboard-image";
import { useComposerForgeAutoAttach } from "./forge-auto-attach";
import {
  MessageInput,
  type AttachmentMenuItem,
  type ComposerKeyPressEvent,
  type MessageInputRef,
} from "./input/input";
import { resolveActiveSendBehavior } from "./input/state";
import { useComposerVoiceStart } from "./voice-start";
import { normalizeNativePastedImages, type NativePastedFile } from "./native-pasted-image";
import {
  PromptSuggestionHint,
  PromptSuggestionKeycap,
  promptSuggestionGhost,
  usePromptSuggestion,
} from "./prompt-suggestion";
import type { ComposerTextSource } from "./text-source";
import type { ImageAttachment, MessagePayload, TextReplacement } from "./types";
const composerImageAttachmentPersister: Pick<
  AttachmentPersister,
  "persistFromBlob" | "persistFromDataUrl" | "persistFromFileUri"
> = {
  persistFromBlob: persistAttachmentFromBlob,
  persistFromDataUrl: persistAttachmentFromDataUrl,
  persistFromFileUri: persistAttachmentFromFileUri,
};

type QueuedMessage = QueuedComposerMessage;

type AttachmentListUpdater =
  | UserComposerAttachment[]
  | ((prev: UserComposerAttachment[]) => UserComposerAttachment[]);

const EMPTY_ATTACHMENT_SCOPE_KEYS: readonly string[] = [];

function noop() {}

function resolveIsDesktopWebBreakpoint(isMobile: boolean): boolean {
  return isWeb && !isMobile;
}

function resolveMessagePlaceholder(
  inputMode: ComposerInputMode,
  isDesktopWebBreakpoint: boolean,
  t: TFunction,
  override: string | undefined,
): string {
  // A terminal placeholder names what it launches ("Prompt Codex", "Run a
  // command"), which depends on the selected profile. Only the caller knows
  // that, so it wins when supplied.
  if (override !== undefined) {
    return override;
  }
  if (inputMode === "terminal") {
    return t("composer.placeholders.terminal");
  }
  return isDesktopWebBreakpoint
    ? t("composer.placeholders.desktop")
    : t("composer.placeholders.mobile");
}

function buildCancelButtonStyle(isConnected: boolean, isCancellingAgent: boolean): object[] {
  const disabled = !isConnected || isCancellingAgent ? styles.buttonDisabled : undefined;
  return [styles.cancelButton, disabled].filter((value): value is object => Boolean(value));
}

function buildRealtimeVoiceButtonStyle(
  hovered: boolean | undefined,
  voiceButtonDisabled: boolean,
  reserveLeadingSpace: boolean,
): object[] {
  const hoveredStyle = hovered ? styles.iconButtonHovered : undefined;
  const disabledStyle = voiceButtonDisabled ? styles.buttonDisabled : undefined;
  const reserveStyle = reserveLeadingSpace ? styles.realtimeVoiceButtonCompactReserve : undefined;
  return [styles.realtimeVoiceButton, reserveStyle, hoveredStyle, disabledStyle].filter(
    (value): value is object => Boolean(value),
  );
}

function buildAgentStateSelector(serverId: string, agentId: string) {
  return (state: ReturnType<typeof useSessionStore.getState>) => {
    const agent = state.sessions[serverId]?.agents?.get(agentId) ?? null;
    return {
      status: agent?.status ?? null,
      hasStatistics:
        !!agent &&
        (state.sessions[serverId]?.serverInfo?.features?.agentStatistics === true ||
          agent.lastUsage?.inputTokens != null ||
          agent.lastUsage?.cachedInputTokens != null ||
          agent.lastUsage?.outputTokens != null ||
          agent.lastUsage?.totalCostUsd != null),
      contextWindowMaxTokens: agent?.lastUsage?.contextWindowMaxTokens ?? null,
      contextWindowUsedTokens: agent?.lastUsage?.contextWindowUsedTokens ?? null,
      totalCostUsd: agent?.lastUsage?.totalCostUsd ?? null,
      model: agent?.model ?? null,
      provider: agent?.provider ?? null,
      supportsRealtimeVoice: agent?.capabilities?.supportsRealtimeVoice === true,
      supportsSteer: agent?.capabilities?.supportsSteer,
    };
  };
}

function renderContextWindowMeter(
  contextWindowMaxTokens: number | null,
  contextWindowUsedTokens: number | null,
  totalCostUsd: number | null,
  serverId: string,
  agentId: string | null,
  showUsage: boolean,
  glyphSize: number,
): ReactElement | null {
  const hasData = contextWindowMaxTokens !== null && contextWindowUsedTokens !== null;
  if (!hasData && !showUsage) {
    return null;
  }
  return (
    <ContextWindowMeter
      maxTokens={contextWindowMaxTokens}
      usedTokens={contextWindowUsedTokens}
      totalCostUsd={totalCostUsd}
      serverId={serverId}
      agentId={agentId ?? ""}
      glyphSize={glyphSize}
    />
  );
}

interface RenderLeftContentArgs {
  agentControls: DraftAgentControlsProps | undefined;
  agentId: string;
  serverId: string;
  focusInput: () => void;
  isCompactLayout: boolean;
  showAgentControls: boolean;
}

function renderLeftContent(args: RenderLeftContentArgs): ReactElement | null {
  const { agentControls, agentId, serverId, focusInput, isCompactLayout } = args;
  if (!args.showAgentControls) return null;
  if (agentControls) {
    return <DraftAgentControls {...agentControls} isCompactLayout={isCompactLayout} />;
  }
  return (
    <AgentControls
      agentId={agentId}
      serverId={serverId}
      onDropdownClose={focusInput}
      isCompactLayout={isCompactLayout}
    />
  );
}

interface PendingFileAttachment {
  id: number;
  file: SelectedFile;
}

interface RenderAttachmentTrayArgs {
  selectedAttachments: ComposerAttachment[];
  pendingFiles: PendingFileAttachment[];
  isComposerLocked: boolean;
  handleOpenAttachment: (attachment: ComposerAttachment) => void;
  handleRemoveAttachment: (index: number) => void;
  labels: {
    openImage: string;
    removeImage: string;
    removeFile: string;
    openGithub: (kind: string, numberLabel: string) => string;
    removeGithub: (kind: string, numberLabel: string) => string;
  };
}

function renderAttachmentTray(args: RenderAttachmentTrayArgs): ReactElement | null {
  const {
    selectedAttachments,
    pendingFiles,
    isComposerLocked,
    handleOpenAttachment,
    handleRemoveAttachment,
    labels,
  } = args;
  if (selectedAttachments.length === 0 && pendingFiles.length === 0) return null;
  return (
    <View style={styles.attachmentTray} testID="composer-attachment-tray">
      {selectedAttachments.map((attachment, index) =>
        renderComposerAttachmentPill({
          attachment,
          index,
          disabled: isComposerLocked,
          onOpen: handleOpenAttachment,
          onRemove: handleRemoveAttachment,
          labels,
        }),
      )}
      {pendingFiles.map(({ id, file }) => (
        <AttachmentFrame key={id} testID="composer-pending-file-attachment">
          <AttachmentLabel
            icon={pendingFilePillIcon}
            title={file.fileName}
            subtitle={getFileTypeLabel(file.fileName) ?? ""}
          />
        </AttachmentFrame>
      ))}
    </View>
  );
}

interface RenderQueueTrackArgs {
  queuedMessages: readonly QueuedMessage[];
  handleEditQueuedMessage: (id: string) => void;
  handleSendQueuedNow: (id: string) => Promise<void>;
  editLabel: string;
  sendNowLabel: string;
}

function renderQueueTrack(args: RenderQueueTrackArgs): ReactElement | null {
  const { queuedMessages, handleEditQueuedMessage, handleSendQueuedNow, editLabel, sendNowLabel } =
    args;
  if (queuedMessages.length === 0) return null;
  return (
    <View style={styles.queueTrack}>
      {queuedMessages.map((item) => (
        <QueuedMessageRow
          key={item.id}
          item={item}
          onEdit={handleEditQueuedMessage}
          onSendNow={handleSendQueuedNow}
          editLabel={editLabel}
          sendNowLabel={sendNowLabel}
        />
      ))}
    </View>
  );
}

interface RenderComposerAttachmentPillArgs {
  attachment: ComposerAttachment;
  index: number;
  disabled: boolean;
  onOpen: (attachment: ComposerAttachment) => void;
  onRemove: (index: number) => void;
  labels: RenderAttachmentTrayArgs["labels"];
}

function renderComposerAttachmentPill(args: RenderComposerAttachmentPillArgs): ReactElement {
  const { attachment, index, disabled, onOpen, onRemove, labels } = args;
  if (attachment.kind === "image") {
    return (
      <ImageAttachmentPill
        key={attachment.metadata.id}
        attachment={attachment}
        index={index}
        disabled={disabled}
        onOpen={onOpen}
        onRemove={onRemove}
        openLabel={labels.openImage}
        removeLabel={labels.removeImage}
      />
    );
  }
  if (attachment.kind === "file") {
    return (
      <FileAttachmentPill
        key={attachment.attachment.id}
        attachment={attachment}
        index={index}
        disabled={disabled}
        onRemove={onRemove}
        removeLabel={labels.removeFile}
      />
    );
  }
  if (attachment.kind === "workspace_file") {
    return (
      <WorkspaceFileAttachmentPill
        key={`workspace-file:${getWorkspaceFileAttachmentKey(attachment)}`}
        attachment={attachment}
        index={index}
        disabled={disabled}
        onRemove={onRemove}
        removeLabel={labels.removeFile}
      />
    );
  }
  if (composerWorkspaceAttachment.is(attachment)) {
    return composerWorkspaceAttachment.renderPill({
      attachment,
      index,
      disabled,
      onOpen,
      onRemove,
    });
  }
  return (
    <GithubAttachmentPill
      key={`${attachment.item.kind}:${attachment.item.number}`}
      attachment={attachment}
      index={index}
      disabled={disabled}
      onOpen={onOpen}
      onRemove={onRemove}
      openLabel={labels.openGithub}
      removeLabel={labels.removeGithub}
    />
  );
}

function resolveErrorMessage(error: unknown): string | null {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return null;
}

function focusMessageInputWithPlatformStrategy(messageInputRef: {
  current: MessageInputRef | null;
}): void {
  if (isNative) {
    messageInputRef.current?.focus();
    return;
  }
  focusWithRetries({
    focus: () => messageInputRef.current?.focus(),
    isFocused: () => {
      const el = messageInputRef.current?.getNativeElement?.() ?? null;
      const active = typeof document !== "undefined" ? document.activeElement : null;
      return Boolean(el) && active === el;
    },
  });
}

interface DispatchComposerKeyboardActionArgs {
  action: KeyboardActionDefinition;
  isPaneFocused: boolean;
  messageInputRef: { current: MessageInputRef | null };
  isAgentRunning: boolean;
  isCancellingAgent: boolean;
  isConnected: boolean;
  handleCancelAgent: () => void;
  focusMessageInputForKeyboardAction: () => void;
}

function dispatchComposerKeyboardAction(args: DispatchComposerKeyboardActionArgs): boolean {
  const {
    action,
    isPaneFocused,
    messageInputRef,
    isAgentRunning,
    isCancellingAgent,
    isConnected,
    handleCancelAgent,
    focusMessageInputForKeyboardAction,
  } = args;
  if (!isPaneFocused) return false;

  if (action.id === "agent.interrupt") {
    if (messageInputRef.current?.runKeyboardAction("dictation-cancel")) return true;
    if (!isAgentRunning || isCancellingAgent || !isConnected) return false;
    handleCancelAgent();
    return true;
  }

  if (action.id === "message-input.focus") {
    focusMessageInputForKeyboardAction();
    return true;
  }

  const passthroughAction = resolveMessageInputPassthroughAction(action.id);
  if (!passthroughAction) return false;
  const result = messageInputRef.current?.runKeyboardAction(passthroughAction);
  // Enter and Space are these actions' default keys. The editor claims them only when it acts,
  // so they still reach a focused control otherwise.
  if (
    passthroughAction === "send" ||
    passthroughAction === "dictation-confirm" ||
    passthroughAction === "voice-mute-toggle"
  ) {
    return result ?? false;
  }
  return true;
}

function ComposerKeyboardRegistration({
  messageInputRef,
  isAgentRunning,
  isCancellingAgent,
  isConnected,
  handleCancelAgent,
  focusMessageInputForKeyboardAction,
  isMessageInputFocused,
  handlerId,
}: Omit<DispatchComposerKeyboardActionArgs, "action" | "isPaneFocused"> & {
  isMessageInputFocused: boolean;
  handlerId: string;
}) {
  const { isActiveComposer } = useComposerKeyboardScope();
  const handleKeyboardAction = useCallback(
    (action: KeyboardActionDefinition): boolean =>
      dispatchComposerKeyboardAction({
        action,
        isPaneFocused: isActiveComposer,
        messageInputRef,
        isAgentRunning,
        isCancellingAgent,
        isConnected,
        handleCancelAgent,
        focusMessageInputForKeyboardAction,
      }),
    [
      focusMessageInputForKeyboardAction,
      handleCancelAgent,
      isActiveComposer,
      isAgentRunning,
      isCancellingAgent,
      isConnected,
      messageInputRef,
    ],
  );

  useKeyboardActionHandler({
    handlerId,
    actions: [
      "agent.interrupt",
      "message-input.focus",
      "message-input.send",
      "message-input.dictation-toggle",
      "message-input.dictation-cancel",
      "message-input.dictation-confirm",
      "message-input.voice-toggle",
      "message-input.voice-mute-toggle",
    ],
    enabled: isActiveComposer,
    priority: isMessageInputFocused ? 200 : 100,
    isActive: () => isActiveComposer,
    handle: handleKeyboardAction,
  });
  return null;
}

function ComposerAutocomplete(props: React.ComponentProps<typeof AutocompletePopover>) {
  const { isActiveComposer } = useComposerKeyboardScope();
  return <AutocompletePopover {...props} visible={isActiveComposer && props.visible} />;
}

function resolveMessageInputPassthroughAction(
  actionId: string,
): MessageInputKeyboardActionKind | null {
  switch (actionId) {
    case "message-input.send":
      return "send";
    case "message-input.dictation-confirm":
      return "dictation-confirm";
    case "message-input.dictation-toggle":
      return "dictation-toggle";
    case "message-input.dictation-cancel":
      return "dictation-cancel";
    case "message-input.voice-toggle":
      return "voice-toggle";
    case "message-input.voice-mute-toggle":
      return "voice-mute-toggle";
    default:
      return null;
  }
}

interface QueuedMessageRowProps {
  item: QueuedMessage;
  onEdit: (id: string) => void;
  onSendNow: (id: string) => void;
  editLabel: string;
  sendNowLabel: string;
}

function QueuedMessageRow({
  item,
  onEdit,
  onSendNow,
  editLabel,
  sendNowLabel,
}: QueuedMessageRowProps) {
  const handleEdit = useCallback(() => {
    onEdit(item.id);
  }, [onEdit, item.id]);
  const handleSendNow = useCallback(() => {
    onSendNow(item.id);
  }, [onSendNow, item.id]);
  return (
    <View style={styles.queueItem}>
      <Text style={styles.queueText} numberOfLines={2} ellipsizeMode="tail">
        {item.text}
      </Text>
      <View style={styles.queueActions}>
        <Pressable
          onPress={handleEdit}
          style={styles.queueActionButton}
          accessibilityLabel={editLabel}
          accessibilityRole="button"
        >
          <ThemedPencil size={ICON_SIZE.sm} uniProps={foregroundIconColorMapping} />
        </Pressable>
        <Pressable
          onPress={handleSendNow}
          style={[styles.queueActionButton, styles.queueSendButton]}
          accessibilityLabel={sendNowLabel}
          accessibilityRole="button"
        >
          <ThemedArrowUp size={ICON_SIZE.sm} uniProps={accentForegroundIconColorMapping} />
        </Pressable>
      </View>
    </View>
  );
}

interface ImageAttachmentPillProps {
  attachment: Extract<ComposerAttachment, { kind: "image" }>;
  index: number;
  disabled: boolean;
  onOpen: (attachment: ComposerAttachment) => void;
  onRemove: (index: number) => void;
  openLabel: string;
  removeLabel: string;
}

function ImageAttachmentPill({
  attachment,
  index,
  disabled,
  onOpen,
  onRemove,
  openLabel,
  removeLabel,
}: ImageAttachmentPillProps) {
  const handleOpen = useCallback(() => {
    onOpen(attachment);
  }, [onOpen, attachment]);
  const handleRemove = useCallback(() => {
    onRemove(index);
  }, [onRemove, index]);
  return (
    <AttachmentPill
      testID="composer-image-attachment-pill"
      onOpen={handleOpen}
      onRemove={handleRemove}
      openAccessibilityLabel={openLabel}
      removeAccessibilityLabel={removeLabel}
      disabled={disabled}
    >
      <AttachmentThumbnail metadata={attachment.metadata} />
    </AttachmentPill>
  );
}

interface GithubAttachmentPillProps {
  attachment: Extract<
    ComposerAttachment,
    { kind: "forge_change_request" | "forge_issue" | "github_pr" | "github_issue" }
  >;
  index: number;
  disabled: boolean;
  onOpen: (attachment: ComposerAttachment) => void;
  onRemove: (index: number) => void;
  openLabel: (kind: string, numberLabel: string) => string;
  removeLabel: (kind: string, numberLabel: string) => string;
}

function GithubAttachmentPill({
  attachment,
  index,
  disabled,
  onOpen,
  onRemove,
  openLabel,
  removeLabel,
}: GithubAttachmentPillProps) {
  const item = attachment.item;
  const presentation = getForgePresentation(item.forge ?? "github");
  const isChangeRequest = item.kind === "change_request";
  const kindLabel = isChangeRequest ? presentation.changeRequestAbbrev : "issue";
  const subtitleKind = isChangeRequest ? presentation.changeRequestAbbrev : "Issue";
  const numberPrefix = isChangeRequest ? presentation.numberPrefix : presentation.issueNumberPrefix;
  const handleOpen = useCallback(() => {
    onOpen(attachment);
  }, [onOpen, attachment]);
  const handleRemove = useCallback(() => {
    onRemove(index);
  }, [onRemove, index]);
  return (
    <AttachmentPill
      testID="composer-github-attachment-pill"
      onOpen={handleOpen}
      onRemove={handleRemove}
      openAccessibilityLabel={openLabel(kindLabel, `${numberPrefix}${item.number}`)}
      removeAccessibilityLabel={removeLabel(kindLabel, `${numberPrefix}${item.number}`)}
      disabled={disabled}
    >
      <AttachmentLabel
        icon={isChangeRequest ? githubPrPillIcon : githubIssuePillIcon}
        title={item.title}
        subtitle={`${subtitleKind} ${numberPrefix}${item.number}`}
      />
    </AttachmentPill>
  );
}

interface FileAttachmentPillProps {
  attachment: Extract<ComposerAttachment, { kind: "file" }>;
  index: number;
  disabled: boolean;
  onRemove: (index: number) => void;
  removeLabel: string;
}

function FileAttachmentPill({
  attachment,
  index,
  disabled,
  onRemove,
  removeLabel,
}: FileAttachmentPillProps) {
  const { t } = useTranslation();
  const handleRemove = useCallback(() => {
    onRemove(index);
  }, [onRemove, index]);
  const fileName = attachment.attachment.fileName;
  return (
    <AttachmentPill
      testID="composer-file-attachment-pill"
      onOpen={noop}
      onRemove={handleRemove}
      openAccessibilityLabel={fileName}
      removeAccessibilityLabel={removeLabel}
      disabled={disabled}
    >
      <AttachmentLabel
        icon={filePillIcon}
        title={fileName}
        subtitle={getFileTypeLabel(fileName) ?? t("message.attachments.file")}
      />
    </AttachmentPill>
  );
}

interface WorkspaceFileAttachmentPillProps {
  attachment: WorkspaceFileComposerAttachment;
  index: number;
  disabled: boolean;
  onRemove: (index: number) => void;
  removeLabel: string;
}

function WorkspaceFileAttachmentPill({
  attachment,
  index,
  disabled,
  onRemove,
  removeLabel,
}: WorkspaceFileAttachmentPillProps) {
  const handleRemove = useCallback(() => {
    onRemove(index);
  }, [index, onRemove]);
  const fileName = attachment.path.split("/").pop() ?? attachment.path;
  return (
    <AttachmentPill
      testID="composer-workspace-file-attachment-pill"
      onOpen={noop}
      onRemove={handleRemove}
      openAccessibilityLabel={fileName}
      removeAccessibilityLabel={removeLabel}
      disabled={disabled}
    >
      <AttachmentLabel
        icon={filePillIcon}
        title={fileName}
        subtitle={getWorkspaceFileAttachmentSubtitle(attachment)}
      />
    </AttachmentPill>
  );
}

interface GithubPickerOptionProps {
  label: string;
  testID: string;
  active: boolean;
  selected: boolean;
  item: ForgeSearchItem;
  onToggle: (item: ForgeSearchItem) => void;
}

function GithubPickerOption({
  label,
  testID,
  active,
  selected,
  item,
  onToggle,
}: GithubPickerOptionProps) {
  const handlePress = useCallback(() => {
    onToggle(item);
  }, [onToggle, item]);
  const leadingSlot = useMemo(
    () =>
      item.kind === "change_request" ? (
        <ThemedGitPullRequest size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />
      ) : (
        <ThemedCircleDot size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />
      ),
    [item.kind],
  );
  return (
    <ComboboxItem
      testID={testID}
      label={label}
      selected={selected}
      active={active}
      onPress={handlePress}
      leadingSlot={leadingSlot}
    />
  );
}

interface ComposerProps {
  agentId: string;
  serverId: string;
  workspaceId?: string | null;
  isPaneFocused: boolean;
  onSubmitMessage?: (payload: MessagePayload) => Promise<void>;
  /** Create and open an empty draft session, returning its real Agent ID for voice. */
  onCreateVoiceAgent?: () => Promise<string | null>;
  onClientSlashCommand?: (command: ClientSlashCommand) => Promise<void>;
  /** When true, the submit button is enabled even without text or images (e.g. external attachment selected). */
  hasExternalContent?: boolean;
  /** When true, the composer can submit even with no text or attachments. */
  allowEmptySubmit?: boolean;
  /** Optional accessibility label for the primary submit button. */
  submitButtonAccessibilityLabel?: string;
  /** Optional testID for the primary submit button. */
  submitButtonTestID?: string;
  submitIcon?: "arrow" | "return";
  /** Externally controlled loading state. When true, disables the submit button. */
  isSubmitLoading?: boolean;
  /** When true, waits for pasted forge links to resolve before enabling submit. */
  waitForForgeAutoAttachOnSubmit?: boolean;
  submitBehavior?: "clear" | "preserve-and-lock";
  /** When true, blurs the input immediately when submitting. */
  blurOnSubmit?: boolean;
  textSource: ComposerTextSource;
  onChangeText: (text: string) => void;
  textReplacement: TextReplacement;
  attachments: UserComposerAttachment[];
  attachmentScopeKeys?: readonly string[];
  /**
   * Where passages quoted from this conversation wait to be sent: a scope of its own, read
   * here in addition to `attachmentScopeKeys`. Without one the composer takes no quotes.
   */
  quoteScopeKey?: string;
  onOpenWorkspaceAttachment?: (attachment: WorkspaceComposerAttachment) => void;
  onChangeAttachments: (updater: AttachmentListUpdater) => void;
  onForgeChangeRequestDetected?: () => void;
  onForgeChangeRequestAutoAttach?: (item: ForgeSearchItem) => void;
  cwd: string;
  clearDraft: (lifecycle: "sent" | "abandoned") => void;
  /** When true, auto-focuses the text input on web. */
  autoFocus?: boolean;
  /** Changing this value requests focus again while autoFocus remains true. */
  autoFocusKey?: string;
  /** Callback to expose a focus function to parent components (desktop only). */
  onFocusInput?: (focus: () => void) => void;
  /** Optional draft context for listing commands before an agent exists. */
  computerUse?: DraftComputerUseControl;
  commandDraftConfig?: DraftCommandConfig;
  /** Called when a message is about to be sent (any path: keyboard, dictation, queued). */
  onMessageSent?: () => void;
  onComposerHeightChange?: (height: number) => void;
  onAttentionInputFocus?: () => void;
  onAttentionPromptSend?: () => void;
  /** Controlled agent controls rendered in input area (draft flows). */
  agentControls?: DraftAgentControlsProps;
  /** Extra styles merged onto the message input wrapper (e.g. elevated background). */
  inputWrapperStyle?: import("react-native").ViewStyle;
  /** Optional panel/container layout breakpoint. Defaults to the screen breakpoint. */
  isCompactLayout?: boolean;
  /**
   * What this composer is for. Terminal drops the chat-agent affordances and
   * uses the terminal font; see `@/composer/input-mode`. Callers set the mode
   * and nothing else — never branch on it at the call site.
   */
  inputMode?: ComposerInputMode;
  /** Renders the current text as static text on the same surface, for content there is nothing to type into. */
  readOnly?: boolean;
  /** Replaces the submit icon with this label, still inside the composer's own toolbar row. */
  submitLabel?: string;
  /** Overrides the mode's default placeholder, for text only the caller can build. */
  placeholder?: string;
  /**
   * The host that also lays out the dock and chrome shares this session so its
   * fullscreen state and the composer's agree. Defaults to the tab's session for
   * `inputMode`.
   */
  editingSession?: ComposerEditingSession;
}

const EMPTY_ARRAY: readonly QueuedMessage[] = [];
const EMPTY_HOST_QUEUE: readonly AgentQueuedInput[] = [];
const StableMessageInput = memo(MessageInput);

function resolveContextWindowValues(
  rawMax: number | null,
  rawUsed: number | null,
): { contextWindowMaxTokens: number | null; contextWindowUsedTokens: number | null } {
  if (typeof rawMax === "number" && typeof rawUsed === "number") {
    return { contextWindowMaxTokens: rawMax, contextWindowUsedTokens: rawUsed };
  }
  return { contextWindowMaxTokens: null, contextWindowUsedTokens: null };
}

interface ComposerAutocompleteHandle {
  onKeyPress: (event: ComposerKeyPressEvent) => boolean;
}

function ComposerAutocompleteBinding({
  text,
  cursor,
  configuration,
  inputRef,
  anchorRef,
  show,
  ref,
}: {
  text: ComposerTextSource;
  cursor: StoreApi<number>;
  configuration: Omit<
    Parameters<typeof useAgentAutocomplete>[0],
    "userInput" | "cursorIndex" | "onAutocompleteApplied"
  >;
  inputRef: React.RefObject<MessageInputRef | null>;
  anchorRef: React.RefObject<View | null>;
  show: boolean;
  ref: React.Ref<ComposerAutocompleteHandle>;
}) {
  const userInput = useSyncExternalStore(text.subscribe, text.getSnapshot, text.getSnapshot);
  const cursorIndex = useStore(cursor);
  const autocomplete = useAgentAutocomplete({
    ...configuration,
    userInput,
    cursorIndex: Math.min(cursorIndex, userInput.length),
    onAutocompleteApplied: () => inputRef.current?.focus(),
  });
  const handleKeyPress = autocomplete.onKeyPress;
  useImperativeHandle(ref, () => ({ onKeyPress: (event) => show && handleKeyPress(event) }), [
    show,
    handleKeyPress,
  ]);
  const selectOption = autocomplete.onSelectOption;
  const onSelect = useCallback(
    (option: AutocompleteOption) => selectOption(option, inputRef.current?.getInputSnapshot()),
    [selectOption, inputRef],
  );
  return (
    <ComposerAutocomplete
      visible={autocomplete.isVisible && show}
      anchorRef={anchorRef}
      options={autocomplete.options}
      selectedIndex={autocomplete.selectedIndex}
      onSelect={onSelect}
      isLoading={autocomplete.isLoading}
      errorMessage={autocomplete.errorMessage}
      loadingText={autocomplete.loadingText}
      emptyText={autocomplete.emptyText}
    />
  );
}

function ComposerForgeBinding({
  text,
  configuration,
  ref,
  onResolvingChange,
}: {
  text: ComposerTextSource;
  configuration: Omit<Parameters<typeof useComposerForgeAutoAttach>[0], "text">;
  ref: React.Ref<ReturnType<typeof useComposerForgeAutoAttach>>;
  onResolvingChange: (resolving: boolean) => void;
}) {
  const value = useSyncExternalStore(text.subscribe, text.getSnapshot, text.getSnapshot);
  const binding = useComposerForgeAutoAttach({ ...configuration, text: value });
  useImperativeHandle(ref, () => binding, [binding]);
  useLayoutEffect(
    () => onResolvingChange(binding.isResolving),
    [binding.isResolving, onResolvingChange],
  );
  return null;
}

interface ComposerCancelButtonProps {
  buttonIconSize: number;
  cancelButtonStyle: (object | undefined)[];
  handleCancelAgent: () => void;
  isConnected: boolean;
  isCancellingAgent: boolean;
  agentInterruptKeys: ReturnType<typeof useShortcutKeys>;
  t: TFunction;
}

function ComposerCancelButton({
  buttonIconSize,
  cancelButtonStyle,
  handleCancelAgent,
  isConnected,
  isCancellingAgent,
  agentInterruptKeys,
  t,
}: ComposerCancelButtonProps) {
  const { theme } = useUnistyles();
  const iconColor = theme.colors.primaryForeground;
  const accessibilityLabel = isCancellingAgent
    ? t("composer.cancel.cancelingAgent")
    : t("composer.cancel.stopAgent");
  const icon = isCancellingAgent ? (
    <LoadingSpinner size="small" color={iconColor} />
  ) : (
    <Square size={buttonIconSize} color={iconColor} fill={iconColor} />
  );
  const shortcutNode = agentInterruptKeys ? <Shortcut chord={agentInterruptKeys} /> : null;
  return (
    <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger
        onPress={handleCancelAgent}
        disabled={!isConnected || isCancellingAgent}
        accessibilityLabel={accessibilityLabel}
        accessibilityRole="button"
        style={cancelButtonStyle}
      >
        {icon}
      </TooltipTrigger>
      <TooltipContent side="top" align="center" offset={8}>
        <View style={styles.tooltipRow}>
          <Text style={styles.tooltipText}>{t("composer.cancel.interrupt")}</Text>
          {shortcutNode}
        </View>
      </TooltipContent>
    </Tooltip>
  );
}

interface ComposerVoiceModeButtonProps {
  buttonIconSize: number;
  handleToggleRealtimeVoice: () => void;
  isConnected: boolean;
  isVoiceSwitching: boolean;
  realtimeVoiceButtonStyle: (
    state: PressableStateCallbackType & { hovered?: boolean },
  ) => (object | undefined)[];
  voiceToggleKeys: ReturnType<typeof useShortcutKeys>;
  t: TFunction;
}

interface ComposerRightControlsSlotProps extends ComposerVoiceModeButtonProps {
  isVoiceModeForAgent: boolean;
  isVoiceAvailable: boolean;
  isAgentRunning: boolean;
  hasSendableContent: boolean;
  isCompact: boolean;
  showVoice: boolean;
}

function ComposerRightControlsSlot({
  isVoiceModeForAgent,
  isVoiceAvailable,
  isAgentRunning,
  hasSendableContent,
  isCompact,
  showVoice,
  ...voiceProps
}: ComposerRightControlsSlotProps) {
  const hideVoiceForCompactInput = isCompact && hasSendableContent;
  const showVoiceModeButton =
    showVoice &&
    !isVoiceModeForAgent &&
    isVoiceAvailable &&
    !isAgentRunning &&
    !hideVoiceForCompactInput;
  if (!showVoiceModeButton) return null;
  return (
    <View style={styles.rightControls}>
      <ComposerVoiceModeButton {...voiceProps} />
    </View>
  );
}

function ComposerVoiceModeButton({
  buttonIconSize,
  handleToggleRealtimeVoice,
  isConnected,
  isVoiceSwitching,
  realtimeVoiceButtonStyle,
  voiceToggleKeys,
  t,
}: ComposerVoiceModeButtonProps) {
  const shortcutNode = voiceToggleKeys ? <Shortcut chord={voiceToggleKeys} /> : null;
  const renderTriggerContent = useCallback(
    ({ hovered }: PressableStateCallbackType & { hovered?: boolean }) => {
      if (isVoiceSwitching) {
        return <LoadingSpinner size="small" color="white" />;
      }
      const colorMapping = hovered ? foregroundIconColorMapping : mutedIconColorMapping;
      return <ThemedAudioLines size={buttonIconSize} uniProps={colorMapping} />;
    },
    [buttonIconSize, isVoiceSwitching],
  );
  return (
    <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger
        onPress={handleToggleRealtimeVoice}
        disabled={!isConnected || isVoiceSwitching}
        accessibilityLabel={t("composer.voice.enableVoiceMode")}
        accessibilityRole="button"
        style={realtimeVoiceButtonStyle}
      >
        {renderTriggerContent}
      </TooltipTrigger>
      <TooltipContent side="top" align="center" offset={8}>
        <View style={styles.tooltipRow}>
          <Text style={styles.tooltipText}>{t("composer.voice.voiceMode")}</Text>
          {shortcutNode}
        </View>
      </TooltipContent>
    </Tooltip>
  );
}

export function Composer({ isPaneFocused, ...props }: ComposerProps) {
  // A compact overlay panel (agent list, explorer) covers the pane without taking its
  // focus. The composer gives up input from the moment the user asks for the panel,
  // not when its motion settles, so the exit action and autocomplete never race it.
  // Pane focus stays put, so the keyboard the panel dismisses is a blur in the
  // user's own pane: closing the panel does not bring focus back.
  const isCompact = useIsCompactFormFactor();
  const overlayPanelRequested = usePanelStore((state) => state.mobilePanel.target !== "agent");
  const coveredByOverlayPanel = isCompact && overlayPanelRequested;
  return (
    <ComposerKeyboardScopeProvider
      isPaneFocused={isPaneFocused}
      isActiveComposer={isPaneFocused && !coveredByOverlayPanel}
    >
      <RenderProfile id="ComposerContent">
        <ComposerContent {...props} />
      </RenderProfile>
    </ComposerKeyboardScopeProvider>
  );
}

type ComposerContentProps = Omit<ComposerProps, "isPaneFocused">;

const ComposerContent = memo(ComposerContentImpl);

// oxlint-disable-next-line complexity
function ComposerContentImpl({
  agentId,
  serverId,
  workspaceId,
  onSubmitMessage,
  onCreateVoiceAgent,
  onClientSlashCommand,
  hasExternalContent = false,
  allowEmptySubmit = false,
  submitButtonAccessibilityLabel,
  submitButtonTestID,
  submitIcon = "arrow",
  isSubmitLoading = false,
  waitForForgeAutoAttachOnSubmit = false,
  submitBehavior = "clear",
  blurOnSubmit = false,
  textSource,
  onChangeText,
  textReplacement,
  attachments,
  attachmentScopeKeys = EMPTY_ATTACHMENT_SCOPE_KEYS,
  quoteScopeKey,
  onOpenWorkspaceAttachment,
  onChangeAttachments,
  onForgeChangeRequestDetected,
  onForgeChangeRequestAutoAttach,
  cwd,
  clearDraft,
  autoFocus = false,
  autoFocusKey,
  onFocusInput,
  computerUse,
  commandDraftConfig,
  onMessageSent,
  onComposerHeightChange,
  onAttentionInputFocus,
  onAttentionPromptSend,
  agentControls,
  inputWrapperStyle,
  isCompactLayout: isCompactLayoutOverride,
  inputMode = "chat",
  editingSession: providedEditingSession,
  readOnly = false,
  submitLabel,
  placeholder,
}: ComposerContentProps) {
  const mode = resolveComposerInputMode(inputMode);
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const buttonIconSize = isWeb ? ICON_SIZE.md : ICON_SIZE.lg;
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const agentDirectoryStatus = useHostRuntimeAgentDirectoryStatus(serverId);
  const toast = useToast();
  const toastErrorRef = useRef(toast.error);
  toastErrorRef.current = toast.error;
  const voice = useVoiceOptional();
  const voiceToggleKeys = useShortcutKeys("voice-toggle");
  const agentInterruptKeys = useShortcutKeys("agent-interrupt");
  const isDictationReady = useIsDictationReady({
    serverId,
    isConnected,
    agentDirectoryStatus,
  });

  const { settings: appSettings } = useAppSettings();

  const agentState = useSessionStore(useShallow(buildAgentStateSelector(serverId, agentId)));

  const queuedMessagesRaw = useSessionStore((state) =>
    state.sessions[serverId]?.queuedMessages?.get(agentId),
  );
  const queuedMessages = queuedMessagesRaw ?? EMPTY_ARRAY;
  const supportsAgentInputQueue = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.agentInputQueue === true,
  );
  const hostQueueRaw = useSessionStore((state) =>
    state.sessions[serverId]?.agentInputQueues?.get(agentId),
  );
  const hostNextTurn = hostQueueRaw?.nextTurn ?? EMPTY_HOST_QUEUE;

  const setQueuedMessages = useSessionStore((state) => state.setQueuedMessages);

  const isCompactFormFactor = useIsCompactFormFactor();
  const isCompactLayout = isCompactLayoutOverride ?? isCompactFormFactor;
  const isDesktopWebBreakpoint = resolveIsDesktopWebBreakpoint(isCompactFormFactor);
  const isDesktopLayout = resolveIsDesktopWebBreakpoint(isCompactLayout);
  const promptSuggestion = usePromptSuggestion(
    serverId,
    agentId,
    inputMode === "chat" && !readOnly,
  );
  // The suggestion takes the placeholder's place, so it shows exactly while the draft is empty.
  const messagePlaceholder = promptSuggestion
    ? promptSuggestionGhost(promptSuggestion)
    : resolveMessagePlaceholder(inputMode, isDesktopLayout, t, placeholder);
  const hasText = useSyncExternalStore(
    textSource.subscribe,
    () => textSource.getSnapshot().trim().length > 0,
    () => textSource.getSnapshot().trim().length > 0,
  );
  const readAttachmentScopeKeys = useMemo(
    () => (quoteScopeKey ? [...attachmentScopeKeys, quoteScopeKey] : attachmentScopeKeys),
    [attachmentScopeKeys, quoteScopeKey],
  );
  const workspaceAttachments = useWorkspaceAttachmentsForScopes(readAttachmentScopeKeys);
  const {
    selectedAttachments,
    buildOutgoingAttachments,
    removeAttachment,
    openAttachment,
    beginSubmit,
    clearSentAttachments,
    completeSubmit,
    resetSuppression,
  } = composerWorkspaceAttachment.useBinding({
    normalAttachments: attachments,
    workspaceAttachments,
    onOpenWorkspaceAttachment,
  });
  const setSelectedAttachments = onChangeAttachments;
  const latestUserAttachmentsRef = useRef(attachments);
  latestUserAttachmentsRef.current = attachments;
  const checkoutStatusQuery = useCheckoutStatusQuery({ serverId, cwd });
  const supportsForgeSearch = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.forgeSearch === true,
  );
  const forgeAutoAttachRef = useRef<ReturnType<typeof useComposerForgeAutoAttach>>(null);
  const [isForgeResolving, setIsForgeResolving] = useState(false);
  const forgeConfiguration = useMemo(
    () => ({
      remoteUrl: checkoutStatusQuery.status?.remoteUrl ?? null,
      attachments,
      client,
      isConnected,
      serverId,
      cwd,
      supportsForgeSearch,
      setAttachments: setSelectedAttachments,
      onChangeRequestDetected: onForgeChangeRequestDetected,
      onChangeRequestAdded: onForgeChangeRequestAutoAttach,
    }),
    [
      checkoutStatusQuery.status,
      attachments,
      client,
      isConnected,
      serverId,
      cwd,
      supportsForgeSearch,
      setSelectedAttachments,
      onForgeChangeRequestDetected,
      onForgeChangeRequestAutoAttach,
    ],
  );
  const cursor = useMemo(() => createStore<number>(() => 0), []);
  const cursorPublication = useMemo(
    () => new AfterPaintPublication<number>((position) => cursor.setState(position)),
    [cursor],
  );
  useEffect(() => () => cursorPublication.cancel(), [cursorPublication]);
  const autocompleteRef = useRef<ComposerAutocompleteHandle>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [pendingFiles, setPendingFiles] = useState<PendingFileAttachment[]>([]);
  const nextPendingFileId = useRef(0);
  const isUploadingFile = pendingFiles.length > 0;
  const [pendingImagePastes, setPendingImagePastes] = useState(0);
  const editingSession = useComposerEditingSession(inputMode, providedEditingSession);
  const isFullscreen = useComposerFullscreen(editingSession);
  const [sendError, setSendError] = useState<string | null>(null);
  const [isMessageInputFocused, setIsMessageInputFocused] = useState(false);
  const [isGithubPickerOpen, setIsGithubPickerOpen] = useState(false);
  const [githubSearchQuery, setGithubSearchQuery] = useState("");
  const [lightboxMetadata, setLightboxMetadata] = useState<AttachmentMetadata | null>(null);
  const {
    opened: btwOpened,
    request: btwRequest,
    open: openBtwPanel,
    consume: consumeBtwRequest,
    onOpenedChange: setBtwOpened,
  } = useBtwPanelState({ serverId, agentId });
  const hasBtwSource = useSessionStore(
    (state) => state.sessions[serverId]?.agents.has(agentId) ?? false,
  );
  const attachButtonRef = useRef<View | null>(null);
  const messageInputRef = useRef<MessageInputRef>(null);
  const isComposerLocked = submitBehavior === "preserve-and-lock" && isSubmitLoading;
  const keyboardHandlerIdRef = useRef(
    `message-input:${serverId}:${agentId}:${Math.random().toString(36).slice(2)}`,
  );

  const replaceUserInput = useCallback(
    (text: string, selection?: { start: number; end: number }) => {
      if (messageInputRef.current) {
        messageInputRef.current.replaceText(text, selection);
        return;
      }
      onChangeText(text);
    },
    [onChangeText],
  );

  const executeClientSlashCommand = useCallback(
    (command: ClientSlashCommand): boolean => {
      if (command.execution !== "immediate" || !onClientSlashCommand) {
        return false;
      }

      if (blurOnSubmit) {
        messageInputRef.current?.blur();
      }
      void runImmediateClientSlashCommand({
        run: () => onClientSlashCommand(command),
        clearComposer: () => {
          clearDraft("sent");
          replaceUserInput("");
          setSelectedAttachments([]);
          resetSuppression();
        },
        setSendError,
        setIsProcessing,
        onError: (error) => {
          console.error("[Composer] Failed to run client slash command:", error);
        },
      });
      return true;
    },
    [
      blurOnSubmit,
      clearDraft,
      onClientSlashCommand,
      resetSuppression,
      setSelectedAttachments,
      replaceUserInput,
    ],
  );

  const { pickImages, takePhoto } = useImageAttachmentPicker();
  const { pickFiles } = useFilePicker();
  const agentIdRef = useRef(agentId);
  const serverIdRef = useRef(serverId);
  serverIdRef.current = serverId;
  agentIdRef.current = agentId;
  const commandCheckInFlight = useRef(false);
  const composerMounted = useRef(true);
  useEffect(() => {
    composerMounted.current = true;
    return () => {
      composerMounted.current = false;
    };
  }, []);
  const sendAgentMessageRef = useRef<
    | ((
        agentId: string,
        text: string,
        attachments: ComposerAttachment[],
        activeTurnBehavior: ActiveTurnBehavior,
      ) => Promise<void>)
    | null
  >(null);
  const effectiveSupportsSteerRef = useRef(true);
  const activeSendBehaviorRef = useRef<ActiveTurnBehavior>(
    appSettings.sendBehavior === "steer" ? "steer" : appSettings.sendBehavior,
  );
  const onSubmitMessageRef = useRef(onSubmitMessage);

  const addImages = useCallback(
    (images: ImageAttachment[]) => {
      setSelectedAttachments((prev) => [
        ...prev,
        ...images.map((metadata) => ({ kind: "image" as const, metadata })),
      ]);
    },
    [setSelectedAttachments],
  );

  const addFiles = useCallback(
    (files: UserComposerAttachment[]) => {
      setSelectedAttachments((prev) => [...prev, ...files]);
    },
    [setSelectedAttachments],
  );

  const focusInput = useCallback(() => {
    if (isNative) return;
    focusMessageInputWithPlatformStrategy(messageInputRef);
  }, []);

  const handleDirectoryPathsDropped = useCallback(
    (paths: string[]) => {
      const fallback = textSource.getSnapshot();
      const input = messageInputRef.current?.getInputSnapshot() ?? {
        text: fallback,
        selection: { start: fallback.length, end: fallback.length },
      };
      const updated = insertDirectoryPaths(input, paths);
      replaceUserInput(updated.text, updated.selection);
      focusInput();
    },
    [focusInput, replaceUserInput, textSource],
  );

  const quotePassage = useCallback(
    (passage: QuotedPassage) => {
      const attachment = quoteScopeKey ? buildQuoteAttachment(passage, quoteScopeKey) : null;
      if (!attachment) {
        return;
      }
      useWorkspaceAttachmentsStore
        .getState()
        .addWorkspaceAttachment({ scopeKey: attachment.scopeKey, attachment });
      focusInput();
    },
    [focusInput, quoteScopeKey],
  );
  useChatQuoteHandler(quoteScopeKey ? quotePassage : null);

  const handleWorkspaceFileDropped = useCallback(
    (payload: WorkspaceFileDragPayload) => {
      if (!workspaceId) {
        return;
      }
      const attachment = resolveWorkspaceFileDrop({ payload, serverId, workspaceId });
      if (!attachment) {
        return;
      }
      setSelectedAttachments((current) => appendWorkspaceFileAttachment(current, attachment));
      focusInput();
    },
    [focusInput, serverId, setSelectedAttachments, workspaceId],
  );

  useEffect(() => {
    onFocusInput?.(focusInput);
  }, [focusInput, onFocusInput]);

  const submitMessage = useCallback(
    async (
      text: string,
      submitAttachments: ComposerAttachment[],
      behaviorOverride?: ActiveTurnBehavior,
    ) => {
      onMessageSent?.();
      if (onSubmitMessageRef.current) {
        await onSubmitMessageRef.current({ text, attachments: submitAttachments, cwd });
        return;
      }
      if (!sendAgentMessageRef.current) {
        throw new Error(t("workspace.terminal.hostDisconnected"));
      }
      const canSteer = effectiveSupportsSteerRef.current;
      let behavior: ActiveTurnBehavior;
      if (behaviorOverride) {
        behavior =
          behaviorOverride === "steer" && !canSteer
            ? supportsAgentInputQueue
              ? "queue"
              : "interrupt"
            : behaviorOverride;
      } else if (supportsAgentInputQueue) {
        const active = activeSendBehaviorRef.current;
        behavior = active === "steer" ? (canSteer ? "steer" : "queue") : active;
      } else {
        behavior = appSettings.sendBehavior === "steer" ? "steer" : "interrupt";
      }
      await sendAgentMessageRef.current(agentIdRef.current, text, submitAttachments, behavior);
    },
    [appSettings.sendBehavior, cwd, onMessageSent, supportsAgentInputQueue, t],
  );

  useEffect(() => {
    agentIdRef.current = agentId;
  }, [agentId]);

  useEffect(() => {
    sendAgentMessageRef.current = async (
      targetAgentId: string,
      text: string,
      sendAttachments: ComposerAttachment[],
      activeTurnBehavior: ActiveTurnBehavior,
    ) => {
      if (!client) {
        throw new Error(t("workspace.terminal.hostDisconnected"));
      }
      await dispatchComposerAgentMessage({
        client,
        agentId: targetAgentId,
        text,
        attachments: sendAttachments,
        attachmentSubmitFormat: resolveComposerAttachmentSubmitFormat({
          supportsForgeAttachments: supportsForgeSearch,
        }),
        encodeImages,
        submission: createMessageSubmissionWriter(serverId),
        activeTurnBehavior,
        activeTurnId:
          activeTurnBehavior === "steer"
            ? (selectAgentTurnPresentation(
                useSessionStore.getState().sessions[serverId],
                targetAgentId,
              ).turnId ?? undefined)
            : undefined,
      });
      onAttentionPromptSend?.();
    };
  }, [appSettings.sendBehavior, client, onAttentionPromptSend, serverId, supportsForgeSearch, t]);

  useEffect(() => {
    onSubmitMessageRef.current = onSubmitMessage;
  }, [onSubmitMessage]);

  const isAgentRunning = useSessionStore(
    (state) => selectAgentTurnPresentation(state.sessions[serverId], agentId).isActive,
  );
  const isCancellingAgent = useSessionStore(
    (state) => selectAgentTurnPresentation(state.sessions[serverId], agentId).isCancelling,
  );
  // Queueing behind a permission prompt would strand the message: the turn is
  // parked until the request is answered.
  const hasPendingPermission = useSessionStore((state) => {
    const pendingPermissions = state.sessions[serverId]?.pendingPermissions;
    if (!pendingPermissions) return false;
    for (const permission of pendingPermissions.values()) {
      if (permission.agentId === agentId) return true;
    }
    return false;
  });
  const effectiveSupportsSteer = supportsAgentInputQueue
    ? agentState.supportsSteer === true
    : agentState.supportsSteer !== false;
  const activeSendBehavior = resolveActiveSendBehavior(
    appSettings.sendBehavior,
    hasPendingPermission,
    { supportsSteer: effectiveSupportsSteer },
  );
  effectiveSupportsSteerRef.current = effectiveSupportsSteer;
  activeSendBehaviorRef.current = activeSendBehavior;
  const hasAgent = agentState.status !== null;

  const queueWriter = useMemo<QueueWriter>(
    () => ({
      read: (id) => useSessionStore.getState().sessions[serverId]?.queuedMessages?.get(id) ?? [],
      write: (updater) => setQueuedMessages(serverId, updater),
    }),
    [serverId, setQueuedMessages],
  );

  const queueMessage = useCallback(
    (queuedMessage: string, queuedAttachments: ComposerAttachment[]) => {
      if (supportsAgentInputQueue && !onSubmitMessageRef.current && sendAgentMessageRef.current) {
        const trimmed = queuedMessage.trim();
        if (!trimmed && queuedAttachments.length === 0) return;
        const targetAgentId = agentIdRef.current;
        replaceUserInput("");
        setSelectedAttachments([]);
        void sendAgentMessageRef
          .current(targetAgentId, trimmed, queuedAttachments, "queue")
          .then(() => {
            resetSuppression();
            clearSentAttachments(queuedAttachments);
          })
          .catch((error: unknown) => {
            if (!isDeliveredSendError(error)) {
              const currentText = readLiveDraftText(messageInputRef.current, textSource);
              replaceUserInput(joinRestoredText(trimmed, currentText));
              setSelectedAttachments([
                ...composerWorkspaceAttachment.userAttachmentsOnly(queuedAttachments),
                ...latestUserAttachmentsRef.current,
              ]);
            }
            const message = resolveErrorMessage(error);
            setSendError(message || t("composer.errors.failedToSend"));
          });
        return;
      }
      const result = queueComposerMessage({
        agentId,
        text: queuedMessage,
        attachments: queuedAttachments,
        queue: queueWriter,
      });
      if (!result.queued) return;

      replaceUserInput("");
      setSelectedAttachments([]);
      resetSuppression();
      clearSentAttachments(queuedAttachments);
    },
    [
      agentId,
      clearSentAttachments,
      queueWriter,
      resetSuppression,
      setSelectedAttachments,
      supportsAgentInputQueue,
      replaceUserInput,
      t,
      textSource,
    ],
  );

  const sendMessageWithContent = useCallback(
    async (
      outgoingMessage: string,
      outgoingAttachments: ComposerAttachment[],
      forceSend?: boolean,
      behaviorOverride?: ActiveTurnBehavior,
    ) => {
      const result = await submitAgentInput({
        message: outgoingMessage,
        attachments: outgoingAttachments,
        hasExternalContent,
        allowEmptySubmit,
        forceSend,
        submitBehavior,
        isAgentRunning,
        // Parent-managed submits are still valid submit paths even when the
        // transport is disconnected, because the parent decides the failure mode.
        canSubmit: Boolean(sendAgentMessageRef.current || onSubmitMessageRef.current),
        queueMessage: ({ message: queuedText, attachments: queuedAttachments }) => {
          queueMessage(queuedText, queuedAttachments);
        },
        submitMessage: async ({ message: submitText, attachments: submitAttachments }) => {
          if (submitBehavior !== "preserve-and-lock") {
            beginSubmit(submitAttachments);
          }
          await submitMessage(submitText, submitAttachments, behaviorOverride);
        },
        clearDraft,
        readCurrentDraft: () => ({
          text: readLiveDraftText(messageInputRef.current, textSource),
          attachments: latestUserAttachmentsRef.current,
        }),
        setUserInput: replaceUserInput,
        setAttachments: (nextAttachments) => {
          setSelectedAttachments(composerWorkspaceAttachment.userAttachmentsOnly(nextAttachments));
        },
        setSendError,
        setIsProcessing,
        onSubmitError: (error) => {
          console.error("[AgentInput] Failed to send message:", error);
        },
        failedToSendMessage: t("composer.errors.failedToSend"),
      });
      completeSubmit({
        result,
        outgoingAttachments,
      });
    },
    [
      allowEmptySubmit,
      beginSubmit,
      clearDraft,
      completeSubmit,
      hasExternalContent,
      isAgentRunning,
      queueMessage,
      setSelectedAttachments,
      replaceUserInput,
      submitBehavior,
      submitMessage,
      t,
      textSource,
    ],
  );

  const openBtw = useCallback(
    (command: BtwCommand) => {
      if (command.attachmentsUnsupported) {
        setSendError(t("btw.attachmentsUnsupported"));
        return;
      }
      if (!hasBtwSource) {
        setSendError(t("btw.requiresConversation"));
        return;
      }
      openBtwPanel(command.question);
      replaceUserInput("");
      clearDraft("sent");
    },
    [clearDraft, hasBtwSource, openBtwPanel, replaceUserInput, t],
  );

  const checkFreshCommandOwnership = useCallback(async () => {
    if (commandCheckInFlight.current) return null;
    const serverInfo = client?.getLastServerInfoMessage?.();
    if (!serverInfo) {
      setSendError(t("agentAutocomplete.ownershipUnavailable"));
      return null;
    }
    const supportsOwnership =
      (serverInfo.features as { agentCommandOwnership?: boolean } | undefined)
        ?.agentCommandOwnership === true;
    if (supportsOwnership && (!client || !isConnected)) {
      setSendError(t("agentAutocomplete.ownershipUnavailable"));
      return null;
    }
    const currentText = readLiveDraftText(messageInputRef.current, textSource);
    const currentAttachments = latestUserAttachmentsRef.current;
    const currentContext = () => {
      const agent = useSessionStore.getState().sessions[serverId]?.agents?.get(agentId);
      return JSON.stringify([agent?.provider, agent?.cwd, agent?.runtimeInfo?.sessionId]);
    };
    const context = currentContext();
    const revisionKey = agentCommandRevisionKey(serverId, agentId);
    const revision = queryClient.getQueryData<number>(revisionKey) ?? 0;
    commandCheckInFlight.current = true;
    try {
      const result = await checkCommandPreflight({
        supportsOwnership,
        fetchCatalog: () => {
          if (!client) throw new Error("Client unavailable");
          return fetchAgentCommands({ client, agentId, draftConfig: commandDraftConfig });
        },
        isCurrent: () =>
          composerMounted.current &&
          serverIdRef.current === serverId &&
          agentIdRef.current === agentId &&
          getHostRuntimeStore().getClient(serverId) === client &&
          currentContext() === context &&
          (queryClient.getQueryData<number>(revisionKey) ?? 0) === revision &&
          readLiveDraftText(messageInputRef.current, textSource) === currentText &&
          latestUserAttachmentsRef.current === currentAttachments,
      });
      if (result.status === "unavailable") {
        setSendError(t("agentAutocomplete.ownershipUnavailable"));
      }
      if (result.status === "session-unavailable") {
        setSendError(t("agentAutocomplete.sessionCatalogUnavailable"));
      }
      return result.status === "ready" ? result.ownership : null;
    } finally {
      commandCheckInFlight.current = false;
    }
  }, [agentId, client, commandDraftConfig, isConnected, queryClient, serverId, t, textSource]);

  const runClientSlashCommand = useCallback(
    (command: ClientSlashCommand, invokedName: string) => {
      void checkFreshCommandOwnership().then((ownership) => {
        if (!ownership) return;
        if (commandOwnershipAmbiguous(`/${invokedName}`, ownership)) {
          setSendError(t("agentAutocomplete.ownershipAmbiguous"));
          return;
        }
        const accepted = resolveClientSlashCommand({
          text: `/${invokedName}`,
          hasAttachments: false,
          ownership,
        });
        if (accepted?.kind === command.kind) executeClientSlashCommand(accepted);
        else setSendError(t("agentAutocomplete.ownershipUnavailable"));
      });
    },
    [checkFreshCommandOwnership, executeClientSlashCommand, t],
  );

  const handleSubmit = useCallback(
    (payload: MessagePayload) => {
      const outgoingAttachments = buildOutgoingAttachments(attachments);
      const btw = resolveBtwCommand({
        text: payload.text,
        hasAttachments: outgoingAttachments.length > 0,
      });
      if (btw && inputMode === "chat") {
        void dispatchBtwCommand({
          checkOwnership: checkFreshCommandOwnership,
          onSide: () => openBtw(btw),
          onNative: () => {
            if (blurOnSubmit) messageInputRef.current?.blur();
            void sendMessageWithContent(
              payload.text,
              outgoingAttachments,
              payload.forceSend,
              payload.activeTurnBehavior,
            );
          },
          onUncertain: () => setSendError(t("agentAutocomplete.ownershipAmbiguous")),
        });
        return;
      }
      const candidate = resolveClientSlashCommand({
        text: payload.text,
        hasAttachments: outgoingAttachments.length > 0,
      });
      if (candidate && onClientSlashCommand) {
        void checkFreshCommandOwnership().then((ownership) => {
          if (!ownership) return;
          if (commandOwnershipAmbiguous(payload.text, ownership)) {
            setSendError(t("agentAutocomplete.ownershipAmbiguous"));
            return;
          }
          const command = resolveClientSlashCommand({
            text: payload.text,
            hasAttachments: false,
            ownership,
          });
          if (command && executeClientSlashCommand(command)) return;
          if (blurOnSubmit) messageInputRef.current?.blur();
          void sendMessageWithContent(
            payload.text,
            outgoingAttachments,
            payload.forceSend,
            payload.activeTurnBehavior,
          );
        });
        return;
      }
      if (blurOnSubmit) {
        messageInputRef.current?.blur();
      }
      void sendMessageWithContent(
        payload.text,
        outgoingAttachments,
        payload.forceSend,
        payload.activeTurnBehavior,
      );
    },
    [
      attachments,
      blurOnSubmit,
      buildOutgoingAttachments,
      checkFreshCommandOwnership,
      executeClientSlashCommand,
      inputMode,
      onClientSlashCommand,
      openBtw,
      sendMessageWithContent,
      t,
    ],
  );

  const handlePickImage = useCallback(async () => {
    try {
      const newImages = await pickAndPersistImages({
        pickImages,
        persister: composerImageAttachmentPersister,
      });
      if (newImages.length === 0) return;
      addImages(newImages);
    } catch (error) {
      console.error("[Composer] Failed to attach picked image:", error);
      toastErrorRef.current(t("imageAttachmentPicker.failedToSelect"));
    }
  }, [addImages, pickImages, t]);

  const handleTakePhoto = useCallback(async () => {
    try {
      const newImages = await pickAndPersistImages({
        pickImages: takePhoto,
        persister: composerImageAttachmentPersister,
      });
      if (newImages.length === 0) return;
      addImages(newImages);
    } catch (error) {
      console.error("[Composer] Failed to attach camera photo:", error);
      toastErrorRef.current(t("imageAttachmentPicker.failedToTakePhoto"));
    }
  }, [addImages, takePhoto, t]);

  const handlePasteImage = useCallback(async () => {
    try {
      const newImages = await pickAndPersistImages({
        pickImages: async () => {
          const image = await readClipboardImage(Clipboard);
          return image ? [image] : null;
        },
        persister: composerImageAttachmentPersister,
      });
      if (newImages.length === 0) {
        toastErrorRef.current(t("composer.errors.noClipboardImage"));
        return;
      }
      addImages(newImages);
    } catch (error) {
      console.error("[Composer] Failed to paste clipboard image:", error);
      toastErrorRef.current(t("composer.errors.pasteImageFailed"));
    }
  }, [addImages, t]);

  const handleNativePasteImages = useCallback(
    (files: readonly NativePastedFile[]) => {
      setPendingImagePastes((pending) => pending + 1);
      void pickAndPersistImages({
        pickImages: async () => normalizeNativePastedImages(files),
        persister: composerImageAttachmentPersister,
      })
        .then((newImages) => {
          if (newImages.length > 0) {
            addImages(newImages);
          }
          return undefined;
        })
        .catch((error) => {
          console.error("[Composer] Failed to persist pasted image:", error);
          toastErrorRef.current(t("composer.errors.pasteImageFailed"));
        })
        .finally(() => {
          setPendingImagePastes((pending) => Math.max(0, pending - 1));
        });
    },
    [addImages, t],
  );

  const trackImagePasteSave = useCallback((save: Promise<unknown>) => {
    setPendingImagePastes((pending) => pending + 1);
    void save.finally(() => {
      setPendingImagePastes((pending) => Math.max(0, pending - 1));
    });
  }, []);

  const uploadSelectedFiles = useCallback(
    async (files: SelectedFile[]) => {
      if (files.length === 0) return;
      if (!client) {
        toastErrorRef.current(t("composer.errors.daemonClientDisconnected"));
        return;
      }

      const placeholders = files.map((file) => ({ id: nextPendingFileId.current++, file }));
      setPendingFiles((pending) => [...pending, ...placeholders]);
      try {
        const { attachments: uploaded, error } = await uploadFileAttachments({ client, files });
        if (uploaded.length > 0) {
          addFiles(uploaded);
        }
        if (error) {
          console.error("[Composer] Failed to upload file:", error);
          toastErrorRef.current(error.message);
        }
      } catch (error) {
        console.error("[Composer] Failed to upload file:", error);
        toastErrorRef.current(
          error instanceof Error ? error.message : t("composer.errors.uploadFailed"),
        );
      } finally {
        setPendingFiles((pending) => pending.filter((entry) => !placeholders.includes(entry)));
      }
    },
    [addFiles, client, t],
  );

  const handlePickFile = useCallback(async () => {
    if (!client) {
      toastErrorRef.current(t("composer.errors.daemonClientDisconnected"));
      return;
    }
    try {
      const files = await pickFiles();
      if (!files) return;
      await uploadSelectedFiles(files);
    } catch (error) {
      console.error("[Composer] Failed to upload file:", error);
      toastErrorRef.current(
        error instanceof Error ? error.message : t("composer.errors.uploadFailed"),
      );
    }
  }, [client, pickFiles, t, uploadSelectedFiles]);

  const handleGenericFilesDropped = useCallback(
    async (items: DroppedItem[]) => {
      try {
        const files = droppedItemsToSelectedFiles(items);
        if (files.length === 0) return;
        if (!client || !isConnected) {
          toastErrorRef.current(t("composer.errors.daemonClientDisconnected"));
          return;
        }
        await uploadSelectedFiles(files);
      } catch (error) {
        console.error("[Composer] Failed to upload dropped files:", error);
        toastErrorRef.current(
          error instanceof Error ? error.message : t("composer.errors.uploadFailed"),
        );
      }
    },
    [client, isConnected, t, uploadSelectedFiles],
  );

  const handleRemoveAttachment = useCallback(
    (index: number) => {
      forgeAutoAttachRef.current?.markForgeAttachmentRemoved(selectedAttachments[index]);
      const didRemoveWorkspaceAttachment = removeAttachment({
        selectedAttachments,
        index,
      });
      if (didRemoveWorkspaceAttachment) {
        return;
      }
      setSelectedAttachments((prev) =>
        removeComposerAttachmentAtIndex({ attachments: prev, index, deleteAttachments }),
      );
    },
    [removeAttachment, selectedAttachments, setSelectedAttachments],
  );

  const handleOpenAttachment = useCallback(
    (attachment: ComposerAttachment) => {
      openComposerAttachment({
        attachment,
        setLightboxMetadata,
        openWorkspaceAttachment: openAttachment,
        openExternalUrl: (url) => {
          void openExternalUrl(url);
        },
      });
    },
    [openAttachment],
  );

  const handleCancelAgent = useCallback(() => {
    const targetAgentId = agentIdRef.current;
    const cancellation = cancelComposerAgent({
      client,
      agentId: targetAgentId,
      isAgentRunning,
      isCancellingAgent,
      isConnected,
      keepQueue: supportsAgentInputQueue,
      refreshAgentSnapshot: () =>
        getHostRuntimeStore().refreshAgentSnapshot(serverId, targetAgentId),
    });
    if (!cancellation) return;
    const requestId = getHostRuntimeStore().beginAgentCancellation(serverId, targetAgentId);
    void cancellation
      .catch((error) => {
        const message = resolveErrorMessage(error);
        if (message && message.trim().length > 0) {
          toastErrorRef.current(message);
        }
      })
      .finally(() => {
        getHostRuntimeStore().settleAgentCancellation(serverId, targetAgentId, requestId);
      });
    messageInputRef.current?.focus();
  }, [client, isAgentRunning, isCancellingAgent, isConnected, serverId, supportsAgentInputQueue]);

  const focusMessageInputForKeyboardAction = useCallback(() => {
    focusMessageInputWithPlatformStrategy(messageInputRef);
  }, []);

  const isVoiceModeForAgent = voice?.isVoiceModeForAgent(serverId, agentId) ?? false;

  const hasSendableContent = hasText || selectedAttachments.length > 0 || hasExternalContent;
  const canCreateVoiceAgent = Boolean(onCreateVoiceAgent) && !hasSendableContent;
  const supportsRealtimeVoice = hasAgent
    ? agentState.supportsRealtimeVoice
    : agentControls?.providerDefinitions.find(
        (entry) => entry.id === agentControls.selectedProvider,
      )?.supportsRealtimeVoice === true;
  const reportVoiceError = useCallback((message: string) => toastErrorRef.current(message), []);
  const {
    startVoice,
    isStarting: isStartingVoice,
    isAvailable: isVoiceAvailable,
  } = useComposerVoiceStart({
    voice,
    serverId,
    agentId,
    hasAgent,
    supportsRealtimeVoice,
    disabled: !isConnected || isAgentRunning || isSubmitLoading || !mode.showVoice,
    createVoiceAgent: canCreateVoiceAgent ? onCreateVoiceAgent : undefined,
    onError: reportVoiceError,
  });
  const handleToggleRealtimeVoice = useCallback(() => {
    void startVoice();
  }, [startVoice]);

  const handleEditQueuedMessage = useCallback(
    (id: string) => {
      const result = editQueuedComposerMessage({
        agentId,
        messageId: id,
        queue: queueWriter,
      });
      if (!result) return;
      // Pull the queued message in ahead of the current draft instead of replacing it.
      replaceUserInput(joinRestoredText(result.text, textSource.getSnapshot()));
      setSelectedAttachments([...result.attachments, ...latestUserAttachmentsRef.current]);
      restoreSentContextAttachments(result.workspaceAttachments, attachmentScopeKeys[0]);
    },
    [
      agentId,
      attachmentScopeKeys,
      queueWriter,
      replaceUserInput,
      setSelectedAttachments,
      textSource,
    ],
  );

  const handleSendQueuedNow = useCallback(
    async (id: string) => {
      if (!sendAgentMessageRef.current && !onSubmitMessageRef.current) return;
      // Reuse the regular send path; server-side send atomically interrupts any active run.
      const result = await sendQueuedComposerMessageNow({
        agentId,
        messageId: id,
        queue: queueWriter,
        submitMessage: ({ text, attachments: queuedAttachments }) =>
          submitMessage(text, queuedAttachments),
        failedToSendMessage: t("composer.errors.failedToSend"),
      });
      if (result.status === "failed") {
        setSendError(result.errorMessage);
      }
    },
    [agentId, queueWriter, submitMessage, t],
  );

  const handleQueue = useCallback(
    (payload: MessagePayload) => {
      const outgoingAttachments = buildOutgoingAttachments(attachments);
      const btw = resolveBtwCommand({
        text: payload.text,
        hasAttachments: outgoingAttachments.length > 0,
      });
      if (btw && inputMode === "chat") {
        void dispatchBtwCommand({
          checkOwnership: checkFreshCommandOwnership,
          onSide: () => openBtw(btw),
          onNative: () => queueMessage(payload.text, outgoingAttachments),
          onUncertain: () => setSendError(t("agentAutocomplete.ownershipAmbiguous")),
        });
        return;
      }
      const candidate = resolveClientSlashCommand({
        text: payload.text,
        hasAttachments: outgoingAttachments.length > 0,
      });
      if (candidate && onClientSlashCommand) {
        void checkFreshCommandOwnership().then((ownership) => {
          if (!ownership) return;
          if (commandOwnershipAmbiguous(payload.text, ownership)) {
            setSendError(t("agentAutocomplete.ownershipAmbiguous"));
            return;
          }
          const command = resolveClientSlashCommand({
            text: payload.text,
            hasAttachments: false,
            ownership,
          });
          if (command && executeClientSlashCommand(command)) return;
          queueMessage(payload.text, outgoingAttachments);
        });
        return;
      }
      queueMessage(payload.text, outgoingAttachments);
    },
    [
      attachments,
      buildOutgoingAttachments,
      checkFreshCommandOwnership,
      executeClientSlashCommand,
      inputMode,
      onClientSlashCommand,
      openBtw,
      queueMessage,
      t,
    ],
  );

  const acceptPromptSuggestion = useCallback(() => {
    if (!promptSuggestion || textSource.getSnapshot() !== "") return false;
    replaceUserInput(promptSuggestion);
    focusInput();
    return true;
  }, [focusInput, promptSuggestion, replaceUserInput, textSource]);

  // Command autocomplete navigates first; Tab in an empty draft then takes the suggestion.
  // Shift+Tab keeps moving focus backwards.
  const handleCommandKeyPress = useCallback(
    (event: ComposerKeyPressEvent) => {
      if (autocompleteRef.current?.onKeyPress(event)) return true;
      if (event.key !== "Tab" || event.shiftKey || !acceptPromptSuggestion()) return false;
      event.preventDefault();
      return true;
    },
    [acceptPromptSuggestion],
  );

  const cancelButtonStyle = useMemo(
    () => buildCancelButtonStyle(isConnected, isCancellingAgent),
    [isConnected, isCancellingAgent],
  );

  const isVoiceSwitching = isStartingVoice || isSubmitLoading || (voice?.isVoiceSwitching ?? false);
  const voiceButtonDisabled = !isConnected || isVoiceSwitching;
  const realtimeVoiceButtonStyle = useCallback(
    (state: PressableStateCallbackType & { hovered?: boolean }) =>
      buildRealtimeVoiceButtonStyle(state.hovered, voiceButtonDisabled, isCompactLayout),
    [isCompactLayout, voiceButtonDisabled],
  );

  const activeActionContent = useMemo(
    () => (
      <ComposerCancelButton
        buttonIconSize={buttonIconSize}
        cancelButtonStyle={cancelButtonStyle}
        handleCancelAgent={handleCancelAgent}
        isConnected={isConnected}
        isCancellingAgent={isCancellingAgent}
        agentInterruptKeys={agentInterruptKeys}
        t={t}
      />
    ),
    [
      agentInterruptKeys,
      buttonIconSize,
      cancelButtonStyle,
      handleCancelAgent,
      isCancellingAgent,
      isConnected,
      t,
    ],
  );

  const rightContent = useMemo(
    () => (
      <ComposerRightControlsSlot
        isVoiceModeForAgent={isVoiceModeForAgent}
        isVoiceAvailable={isVoiceAvailable}
        isAgentRunning={isAgentRunning}
        hasSendableContent={hasSendableContent}
        isCompact={isCompactLayout}
        showVoice={mode.showVoice}
        buttonIconSize={buttonIconSize}
        handleToggleRealtimeVoice={handleToggleRealtimeVoice}
        isConnected={isConnected}
        isVoiceSwitching={isVoiceSwitching}
        realtimeVoiceButtonStyle={realtimeVoiceButtonStyle}
        voiceToggleKeys={voiceToggleKeys}
        t={t}
      />
    ),
    [
      buttonIconSize,
      handleToggleRealtimeVoice,
      isVoiceAvailable,
      hasSendableContent,
      isAgentRunning,
      isConnected,
      isCompactLayout,
      isVoiceModeForAgent,
      isVoiceSwitching,
      mode.showVoice,
      realtimeVoiceButtonStyle,
      t,
      voiceToggleKeys,
    ],
  );

  const { contextWindowMaxTokens, contextWindowUsedTokens } = resolveContextWindowValues(
    agentState.contextWindowMaxTokens,
    agentState.contextWindowUsedTokens,
  );

  const showUsage =
    agentState.hasStatistics || agentState.status === "initializing" || isAgentRunning;
  const contextWindowMeterGlyphSize = isCompactLayout ? ICON_SIZE.md : buttonIconSize;

  const contextWindowMeter = useMemo(
    () =>
      renderContextWindowMeter(
        contextWindowMaxTokens,
        contextWindowUsedTokens,
        agentState.totalCostUsd,
        serverId,
        agentId,
        showUsage,
        contextWindowMeterGlyphSize,
      ),
    [
      contextWindowMaxTokens,
      contextWindowUsedTokens,
      agentState.totalCostUsd,
      serverId,
      agentId,
      showUsage,
      contextWindowMeterGlyphSize,
    ],
  );
  const beforeVoiceContent = useMemo(
    () =>
      hasAgent ? <View style={styles.contextWindowMeterSlot}>{contextWindowMeter}</View> : null,
    [contextWindowMeter, hasAgent],
  );

  const hasGithubAttachment = useMemo(
    () =>
      selectedAttachments.some(
        (attachment) =>
          attachment.kind === "forge_change_request" ||
          attachment.kind === "forge_issue" ||
          attachment.kind === "github_pr" ||
          attachment.kind === "github_issue",
      ),
    [selectedAttachments],
  );
  // Composer stays mounted for each focused agent, so avoid a forge CLI call
  // until the forge-specific picker or attachment presentation is visible.
  const { forge } = useCheckoutPrStatusQuery({
    serverId,
    cwd,
    enabled: isConnected && cwd.trim().length > 0 && (isGithubPickerOpen || hasGithubAttachment),
  });
  const forgePresentation = useMemo(() => getForgePresentation(forge), [forge]);

  const githubSearchQueryTrimmed = githubSearchQuery.trim();
  const githubSearchResultsQuery = useForgeSearchQuery({
    client,
    serverId,
    cwd,
    query: githubSearchQueryTrimmed,
    supportsForgeSearch,
    enabled: isGithubPickerOpen && isConnected && cwd.trim().length > 0,
  });

  const githubSearchItemsRaw = githubSearchResultsQuery.data?.items;
  const githubSearchItems = useMemo(() => githubSearchItemsRaw ?? [], [githubSearchItemsRaw]);
  const githubSearchOptions: ComboboxOption[] = useMemo(
    () =>
      githubSearchItems.map((item) => {
        const presentation = getForgePresentation(item.forge ?? "github");
        const numberPrefix =
          item.kind === "change_request"
            ? presentation.numberPrefix
            : presentation.issueNumberPrefix;
        return {
          id: `${item.kind}:${item.number}`,
          label: `${numberPrefix}${item.number} ${item.title}`,
          description: githubSearchQueryTrimmed,
        };
      }),
    [githubSearchItems, githubSearchQueryTrimmed],
  );

  const attachmentMenuItems = useMemo<AttachmentMenuItem[]>(() => {
    const items: AttachmentMenuItem[] = [
      {
        id: "image",
        label: t("composer.attachments.addImage"),
        icon: <ThemedImageIcon size={ICON_SIZE.md} uniProps={mutedIconColorMapping} />,
        onSelect: () => {
          void handlePickImage();
        },
      },
    ];
    if (isNative) {
      items.push({
        id: "camera",
        label: t("composer.attachments.takePhoto"),
        icon: <ThemedCamera size={ICON_SIZE.md} uniProps={mutedIconColorMapping} />,
        onSelect: () => {
          void handleTakePhoto();
        },
      });
      items.push({
        id: "paste-image",
        label: t("composer.attachments.pasteImage"),
        icon: <ThemedClipboardPaste size={ICON_SIZE.md} uniProps={mutedIconColorMapping} />,
        onSelect: () => {
          void handlePasteImage();
        },
      });
    }
    items.push(
      {
        id: "github",
        label: t("composer.attachments.addIssueOrPr", {
          context: forgePresentation.changeRequestContext,
        }),
        icon: renderForgeAttachmentIcon(forgePresentation.icon),
        onSelect: () => {
          setIsGithubPickerOpen(true);
        },
      },

      {
        id: "file",
        label: t("composer.attachments.addFile"),
        icon: <ThemedPaperclip size={ICON_SIZE.md} uniProps={mutedIconColorMapping} />,
        onSelect: () => {
          void handlePickFile();
        },
      },
    );
    return items;
  }, [
    forgePresentation,
    handlePasteImage,
    handlePickFile,
    handlePickImage,
    handleTakePhoto,

    t,
  ]);

  const handleToggleGithubItem = useCallback(
    (item: ForgeSearchItem) => {
      const nextAttachments = toggleForgeAttachmentFromPicker({
        current: attachments,
        item,
        markForgeAttachmentRemoved: (attachment) =>
          forgeAutoAttachRef.current?.markForgeAttachmentRemoved(attachment),
      });
      setSelectedAttachments(nextAttachments);
      setIsGithubPickerOpen(false);
      setGithubSearchQuery("");
    },
    [attachments, setSelectedAttachments, setGithubSearchQuery, setIsGithubPickerOpen],
  );

  const insertFeatureCommand = useCallback(
    (command: string) => {
      const current = readLiveDraftText(messageInputRef.current, textSource);
      replaceUserInput(featureCommandDraft(current, command));
      focusInput();
    },
    [focusInput, replaceUserInput, textSource],
  );
  const featureCommandContext = useMemo(
    () => ({
      serverId,
      agentId,
      draftConfig: commandDraftConfig,
      computerUse,
      setUserInput: insertFeatureCommand,
    }),
    [serverId, agentId, commandDraftConfig, computerUse, insertFeatureCommand],
  );
  const leftContent = useMemo(
    () => (
      <ComposerFeatureCommandsProvider value={featureCommandContext}>
        {renderLeftContent({
          agentControls,
          agentId,
          serverId,
          focusInput,
          isCompactLayout,
          showAgentControls: mode.showAgentControls,
        })}
      </ComposerFeatureCommandsProvider>
    ),
    [
      agentControls,
      agentId,
      featureCommandContext,
      focusInput,
      isCompactLayout,
      mode.showAgentControls,
      serverId,
    ],
  );

  const handleAttachButtonRef = useCallback((node: View | null) => {
    attachButtonRef.current = node;
  }, []);

  const handleSelectionChange = useCallback(
    (selection: { start: number; end: number }) => {
      if (isWeb) {
        cursorPublication.stage(selection.start);
      } else {
        cursor.setState(selection.start);
      }
    },
    [cursorPublication, cursor],
  );

  const handleFocusChange = useCallback(
    (focused: boolean) => {
      setIsMessageInputFocused(focused);
      if (focused) {
        onAttentionInputFocus?.();
      }
    },
    [onAttentionInputFocus],
  );

  const handleLightboxClose = useCallback(() => {
    setLightboxMetadata(null);
  }, []);
  const lightboxSource = useMemo<ImageLightboxSource | null>(
    () => (lightboxMetadata ? { type: "attachment", metadata: lightboxMetadata } : null),
    [lightboxMetadata],
  );

  const handleGithubPickerOpenChange = useCallback(
    (open: boolean) => {
      setIsGithubPickerOpen(open);
      if (!open) {
        setGithubSearchQuery("");
      }
    },
    [setGithubSearchQuery],
  );

  const renderGithubPickerOption = useCallback(
    ({ option, active }: { option: ComboboxOption; selected: boolean; active: boolean }) => {
      const item = findForgeItemByOption(githubSearchItems, option.id);
      if (!item) {
        return <View key={option.id} />;
      }
      const selected = isAttachmentSelectedForForgeItem(selectedAttachments, item);
      return (
        <GithubPickerOption
          key={option.id}
          testID={`composer-github-option-${option.id}`}
          label={option.label}
          selected={selected}
          active={active}
          item={item}
          onToggle={handleToggleGithubItem}
        />
      );
    },
    [githubSearchItems, selectedAttachments, handleToggleGithubItem],
  );

  // Fullscreen fills the dock slot: the chain down to the input stretches and drops
  // the inline padding, which the fullscreen presentation supplies itself.
  const inputAreaContainerStyle = useMemo(
    () => [
      styles.inputAreaContainer,
      isComposerLocked && styles.inputAreaLocked,
      isFullscreen && styles.inputAreaFullscreen,
    ],
    [isComposerLocked, isFullscreen],
  );
  const inputAreaContentStyle = useMemo(
    () => [styles.inputAreaContent, isFullscreen && styles.fullscreenFill],
    [isFullscreen],
  );
  const messageInputContainerStyle = useMemo(
    () => [styles.messageInputContainer, isFullscreen && styles.fullscreenFill],
    [isFullscreen],
  );

  const attachmentTray = useMemo(
    () =>
      renderAttachmentTray({
        selectedAttachments,
        pendingFiles,
        isComposerLocked,
        handleOpenAttachment,
        handleRemoveAttachment,
        labels: {
          openImage: t("composer.attachments.openImage"),
          removeImage: t("composer.attachments.removeImage"),
          removeFile: t("composer.attachments.removeFile"),
          openGithub: (kind: string, numberLabel: string) =>
            t("composer.attachments.openGithub", { kind, number: numberLabel }),
          removeGithub: (kind: string, numberLabel: string) =>
            t("composer.attachments.removeGithub", { kind, number: numberLabel }),
        },
      }),
    [
      handleOpenAttachment,
      handleRemoveAttachment,
      isComposerLocked,
      selectedAttachments,
      pendingFiles,
      t,
    ],
  );

  const handleEditHostQueued = useCallback(
    async (messageId: string, text: string): Promise<boolean> => {
      if (!client) return false;
      try {
        const response = await client.updateAgentQueue(agentIdRef.current, {
          messageId,
          action: "edit",
          text,
        });
        useSessionStore.getState().setAgentInputQueue(serverId, agentIdRef.current, response.queue);
        if (!response.accepted) {
          setSendError(response.error ?? t("composer.errors.failedToSend"));
          return false;
        }
        return true;
      } catch (error) {
        setSendError(resolveErrorMessage(error) || t("composer.errors.failedToSend"));
        return false;
      }
    },
    [client, serverId, t],
  );

  const handleRemoveHostQueued = useCallback(
    async (messageId: string): Promise<void> => {
      if (!client) return;
      try {
        const response = await client.updateAgentQueue(agentIdRef.current, {
          messageId,
          action: "remove",
        });
        useSessionStore.getState().setAgentInputQueue(serverId, agentIdRef.current, response.queue);
        if (!response.accepted) {
          setSendError(response.error ?? t("composer.errors.failedToSend"));
        }
      } catch (error) {
        setSendError(resolveErrorMessage(error) || t("composer.errors.failedToSend"));
      }
    },
    [client, serverId, t],
  );

  const handleSteerHostQueued = useCallback(
    async (messageId: string): Promise<void> => {
      if (!client) return;
      try {
        const response = await client.updateAgentQueue(agentIdRef.current, {
          messageId,
          action: "steer",
        });
        useSessionStore.getState().setAgentInputQueue(serverId, agentIdRef.current, response.queue);
        if (!response.accepted) {
          setSendError(response.error ?? t("composer.errors.failedToSend"));
        }
      } catch (error) {
        setSendError(resolveErrorMessage(error) || t("composer.errors.failedToSend"));
      }
    },
    [client, serverId, t],
  );

  const handleSteerAllQueued = useCallback(() => {
    if (!client || !supportsAgentInputQueue || !effectiveSupportsSteer) return;
    const ids = hostNextTurn.map((item) => item.messageId);
    if (ids.length === 0) return;
    void (async () => {
      for (const messageId of ids) {
        try {
          const response = await client.updateAgentQueue(agentIdRef.current, {
            messageId,
            action: "steer",
          });
          useSessionStore
            .getState()
            .setAgentInputQueue(serverId, agentIdRef.current, response.queue);
          if (!response.accepted) {
            setSendError(response.error ?? t("composer.errors.failedToSend"));
            break;
          }
        } catch (error) {
          setSendError(resolveErrorMessage(error) || t("composer.errors.failedToSend"));
          break;
        }
      }
    })();
  }, [client, effectiveSupportsSteer, hostNextTurn, serverId, supportsAgentInputQueue, t]);

  const queueList = useMemo(() => {
    if (supportsAgentInputQueue && hostNextTurn.length > 0) {
      return (
        <HostQueueDock
          items={hostNextTurn}
          showSteer={isAgentRunning}
          canSteer={isAgentRunning && effectiveSupportsSteer && isConnected}
          onEdit={handleEditHostQueued}
          onSteer={handleSteerHostQueued}
          onRemove={handleRemoveHostQueued}
          labels={{
            queuedCount: (count) => t("composer.attachments.queuedCount", { count }),
            startRetryStatus: (attempt, maxAttempts) =>
              t("composer.attachments.startRetryStatus", { attempt, maxAttempts }),
            showAll: t("composer.attachments.showQueuedMessages"),
            hideExtra: t("composer.attachments.hideQueuedMessages"),
            edit: t("composer.attachments.editQueuedMessage"),
            saveEdit: t("composer.attachments.saveQueuedMessage"),
            cancelEdit: t("composer.attachments.cancelQueuedMessageEdit"),
            steer: t("composer.attachments.sendQueuedMessageNow"),
            remove: t("composer.attachments.removeQueuedMessage"),
            attachmentCount: (count) => t("composer.attachments.queuedAttachmentCount", { count }),
          }}
        />
      );
    }
    return renderQueueTrack({
      queuedMessages,
      handleEditQueuedMessage,
      handleSendQueuedNow,
      editLabel: t("composer.attachments.editQueuedMessage"),
      sendNowLabel: t("composer.attachments.sendQueuedMessageNow"),
    });
  }, [
    effectiveSupportsSteer,
    handleEditHostQueued,
    handleEditQueuedMessage,
    handleRemoveHostQueued,
    handleSendQueuedNow,
    handleSteerHostQueued,
    hostNextTurn,
    isAgentRunning,
    isConnected,
    queuedMessages,
    supportsAgentInputQueue,
    t,
  ]);

  const commandHintContent = useMemo(
    () =>
      inputMode === "chat" && !readOnly ? (
        <>
          <CommandArgumentHint
            text={textSource}
            serverId={serverId}
            agentId={agentId}
            draftConfig={commandDraftConfig}
          />
          {promptSuggestion && !isDesktopLayout ? (
            <PromptSuggestionHint
              text={textSource}
              suggestion={promptSuggestion}
              onAccept={acceptPromptSuggestion}
            />
          ) : null}
        </>
      ) : null,
    [
      inputMode,
      readOnly,
      textSource,
      serverId,
      agentId,
      commandDraftConfig,
      promptSuggestion,
      isDesktopLayout,
      acceptPromptSuggestion,
    ],
  );

  // On desktop the key that takes the suggestion follows the ghost text inside the input.
  const showsPromptSuggestionKeycap = promptSuggestion !== null && isDesktopLayout;
  const promptSuggestionKeycap = useMemo(
    () => (showsPromptSuggestionKeycap ? <PromptSuggestionKeycap /> : null),
    [showsPromptSuggestionKeycap],
  );

  const autocompleteConfiguration = useMemo(
    () => ({
      setUserInput: replaceUserInput,
      serverId,
      agentId,
      draftConfig: commandDraftConfig,
      canExecuteClientSlashCommand: buildOutgoingAttachments(attachments).length === 0,
      onClientSlashCommand: runClientSlashCommand,
    }),
    [
      replaceUserInput,
      serverId,
      agentId,
      commandDraftConfig,
      buildOutgoingAttachments,
      attachments,
      runClientSlashCommand,
    ],
  );
  const getPromptHistory = useCallback(
    () => selectTypedPrompts(useSessionStore.getState().sessions[serverId], agentId),
    [agentId, serverId],
  );
  const messageInputContainerRef = useRef<View>(null);
  const [btwAnchorLayoutVersion, setBtwAnchorLayoutVersion] = useState(0);
  const handleBtwAnchorLayout = useCallback(
    () => setBtwAnchorLayoutVersion((version) => version + 1),
    [],
  );

  const isSubmitLoadingVisible =
    isProcessing || isSubmitLoading || isStartingVoice || isUploadingFile || pendingImagePastes > 0;
  const isSubmitDisabled =
    isSubmitLoadingVisible || (waitForForgeAutoAttachOnSubmit && isForgeResolving);

  // Disable drops while submitting/uploading: the submit path clears and restores attachments,
  // so a drop in that window would be lost or land on a locked draft. `disabled` hides the
  // backdrop and rejects the drop atomically, instead of accepting a drop with no feedback.
  useFileDrop(
    {
      onFiles: addImages,
      onGenericFiles: handleGenericFilesDropped,
      onWorkspaceFile: handleWorkspaceFileDropped,
      onDirectoryPaths: handleDirectoryPathsDropped,
    },
    { disabled: isSubmitLoadingVisible },
  );

  const messageInputAutoFocus = autoFocus && isDesktopWebBreakpoint;
  const submitLoadingPressHandler = isAgentRunning ? handleCancelAgent : undefined;
  const sendErrorNode = useMemo(
    () =>
      sendError ? (
        <Text accessibilityRole="alert" style={styles.sendErrorText}>
          {sendError}
        </Text>
      ) : null,
    [sendError],
  );
  const githubEmptyText = githubSearchResultsQuery.isFetching
    ? t("composer.github.searching")
    : t("composer.github.noResults");

  return (
    <>
      <ComposerKeyboardRegistration
        handlerId={keyboardHandlerIdRef.current}
        messageInputRef={messageInputRef}
        isAgentRunning={isAgentRunning}
        isCancellingAgent={isCancellingAgent}
        isConnected={isConnected}
        handleCancelAgent={handleCancelAgent}
        focusMessageInputForKeyboardAction={focusMessageInputForKeyboardAction}
        isMessageInputFocused={isMessageInputFocused}
      />
      <View
        style={
          isFullscreen ? animatedStaticStyles.fullscreenContainer : animatedStaticStyles.container
        }
      >
        <AttachmentLightbox source={lightboxSource} onClose={handleLightboxClose} />
        {/* Input area */}
        <View style={inputAreaContainerStyle}>
          <View style={inputAreaContentStyle}>
            {isFullscreen ? null : queueList}
            {!isFullscreen && sendErrorNode}
            {!isFullscreen && inputMode === "chat" && !readOnly && hasBtwSource ? (
              <BtwPanel
                anchorRef={messageInputContainerRef}
                anchorLayoutVersion={btwAnchorLayoutVersion}
                key={`${serverId}:${agentId}`}
                serverId={serverId}
                agentId={agentId}
                workspaceId={workspaceId}
                disabled={readOnly || !isConnected}
                opened={btwOpened}
                request={btwRequest}
                onRequestConsumed={consumeBtwRequest}
                onOpenedChange={setBtwOpened}
              />
            ) : null}

            <View
              ref={messageInputContainerRef}
              onLayout={handleBtwAnchorLayout}
              style={messageInputContainerStyle}
            >
              <ComposerAutocompleteBinding
                text={textSource}
                cursor={cursor}
                inputRef={messageInputRef}
                anchorRef={messageInputContainerRef}
                show={mode.showAutocomplete && !isFullscreen}
                ref={autocompleteRef}
                configuration={autocompleteConfiguration}
              />
              <ComposerForgeBinding
                text={textSource}
                configuration={forgeConfiguration}
                ref={forgeAutoAttachRef}
                onResolvingChange={setIsForgeResolving}
              />

              {/* MessageInput handles everything: text, dictation, attachments, all buttons */}
              <RenderProfile id="MessageInput">
                <StableMessageInput
                  ref={messageInputRef}
                  editingSession={editingSession}
                  submissionError={sendErrorNode}
                  value={textSource.getSnapshot()}
                  onChangeText={onChangeText}
                  onSubmit={handleSubmit}
                  hasExternalContent={hasExternalContent}
                  allowEmptySubmit={allowEmptySubmit}
                  submitButtonAccessibilityLabel={submitButtonAccessibilityLabel}
                  submitButtonTestID={submitButtonTestID}
                  submitIcon={submitIcon}
                  isSubmitDisabled={isSubmitDisabled}
                  isSubmitLoading={isSubmitLoadingVisible}
                  preserveHeightOnSubmit={submitBehavior === "preserve-and-lock"}
                  attachments={selectedAttachments}
                  cwd={cwd}
                  attachmentMenuItems={attachmentMenuItems}
                  onAttachButtonRef={handleAttachButtonRef}
                  onAddImages={addImages}
                  onPasteImages={handleNativePasteImages}
                  trackImagePasteSave={trackImagePasteSave}
                  client={client}
                  isReadyForDictation={isDictationReady}
                  placeholder={messagePlaceholder}
                  autoFocus={messageInputAutoFocus}
                  autoFocusKey={`${serverId}:${agentId}:${autoFocusKey ?? ""}`}
                  disabled={isSubmitLoading || isStartingVoice}
                  leftContent={leftContent}
                  beforeVoiceContent={beforeVoiceContent}
                  rightContent={rightContent}
                  activeActionContent={activeActionContent}
                  voiceServerId={serverId}
                  voiceAgentId={agentId}
                  onStartRealtimeVoice={handleToggleRealtimeVoice}
                  isAgentRunning={isAgentRunning}
                  defaultSendBehavior={activeSendBehavior}
                  onQueue={handleQueue}
                  onSubmitLoadingPress={submitLoadingPressHandler}
                  onKeyPress={handleCommandKeyPress}
                  onSelectionChange={handleSelectionChange}
                  onFocusChange={handleFocusChange}
                  onHeightChange={onComposerHeightChange}
                  inputWrapperStyle={inputWrapperStyle}
                  attachmentSlot={attachmentTray}
                  inputHint={commandHintContent}
                  placeholderSuffix={promptSuggestionKeycap}
                  inputMode={inputMode}
                  readOnly={readOnly}
                  textReplacement={textReplacement}
                  getPromptHistory={getPromptHistory}
                  submitLabel={submitLabel}
                  onAlternateEmptySubmit={
                    supportsAgentInputQueue && effectiveSupportsSteer && hostNextTurn.length > 0
                      ? handleSteerAllQueued
                      : undefined
                  }
                />
              </RenderProfile>
              <Combobox
                options={githubSearchOptions}
                value=""
                onSelect={noop}
                keepOpenOnSelect
                searchable
                searchPlaceholder={t("composer.github.searchPlaceholder", {
                  context: forgePresentation.changeRequestContext,
                })}
                title={t("composer.github.title", {
                  context: forgePresentation.changeRequestContext,
                })}
                open={isGithubPickerOpen}
                onOpenChange={handleGithubPickerOpenChange}
                onSearchQueryChange={setGithubSearchQuery}
                desktopPlacement="top-start"
                anchorRef={attachButtonRef}
                emptyText={githubEmptyText}
                renderOption={renderGithubPickerOption}
              />
            </View>
          </View>
        </View>
      </View>
    </>
  );
}

const animatedStaticStyles = RNStyleSheet.create({
  container: {
    flexDirection: "column",
    // Propagate the viewport's height constraint down to the scrolling input.
    flexShrink: 1,
    position: "relative",
  },
  fullscreenContainer: {
    flexDirection: "column",
    flex: 1,
    minHeight: 0,
    position: "relative",
  },
});

const styles = StyleSheet.create((theme: Theme) => ({
  inputAreaContainer: {
    flexShrink: 1,
    position: "relative",
    minHeight: FOOTER_HEIGHT,
    marginHorizontal: "auto",
    alignItems: "center",
    width: "100%",
    overflow: "visible",
    paddingHorizontal: theme.spacing[4],
    paddingBottom: theme.spacing[4],
  },
  inputAreaLocked: {
    opacity: 0.6,
  },
  inputAreaFullscreen: {
    flex: 1,
    minHeight: 0,
    alignItems: "stretch",
    paddingHorizontal: 0,
    paddingBottom: 0,
  },
  fullscreenFill: {
    flex: 1,
    minHeight: 0,
    maxWidth: "100%",
  },
  inputAreaContent: {
    flexShrink: 1,
    width: "100%",
    maxWidth: theme.contentMaxWidth,
    gap: theme.spacing[3],
  },
  messageInputContainer: {
    flexShrink: 1,
    position: "relative",
    width: "100%",
    gap: theme.spacing[3],
  },
  cancelButton: {
    width: 28,
    height: 28,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.primary,
    alignItems: "center",
    justifyContent: "center",
    marginLeft: theme.spacing[1],
  },
  rightControls: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  contextWindowMeterSlot: {
    minWidth: 28,
    height: 28,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  realtimeVoiceButton: {
    width: 28,
    height: 28,
    borderRadius: theme.borderRadius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  realtimeVoiceButtonCompactReserve: {
    marginLeft: theme.spacing[1],
  },
  iconButtonHovered: {
    backgroundColor: theme.colors.surface2,
  },
  attachmentTray: {
    flexDirection: "row",
    gap: theme.spacing[2],
    flexWrap: "wrap",
  },
  tooltipRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  tooltipText: {
    fontSize: theme.fontSize.base,
    color: theme.colors.popoverForeground,
  },
  buttonDisabled: {
    opacity: 0.5,
  },
  queueTrack: {
    flexDirection: "column",
    gap: theme.spacing[2],
  },
  queueItem: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    backgroundColor: theme.colors.surface1,
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    gap: theme.spacing[2],
  },
  queueText: {
    flex: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  queueActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  queueActionButton: {
    width: 32,
    height: 32,
    borderRadius: theme.borderRadius.full,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.surface2,
  },
  queueSendButton: {
    backgroundColor: theme.colors.accent,
  },
  sendErrorText: {
    color: theme.colors.palette.red[500],
    fontSize: theme.fontSize.base,
  },
})) as unknown as Record<string, object>;

const ThemedAttachmentSpinner = withUnistyles(LoadingSpinner);
const ThemedPencil = withUnistyles(Pencil);
const ThemedArrowUp = withUnistyles(ArrowUp);
const ThemedGitPullRequest = withUnistyles(GitPullRequest);
const ThemedCircleDot = withUnistyles(CircleDot);
const ThemedAudioLines = withUnistyles(AudioLines);
const ThemedPaperclip = withUnistyles(Paperclip);
const ThemedImageIcon = withUnistyles(ImageIcon);
const ThemedCamera = withUnistyles(Camera);
const ThemedClipboardPaste = withUnistyles(ClipboardPaste);
const ThemedFileText = withUnistyles(FileText);

function renderForgeAttachmentIcon(icon: string): ReactElement {
  return <ForgeBrandIcon iconKind={icon} size={ICON_SIZE.md} uniProps={mutedIconColorMapping} />;
}

const githubPrPillIcon = (
  <ThemedGitPullRequest size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />
);
const githubIssuePillIcon = (
  <ThemedCircleDot size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />
);
const filePillIcon = <ThemedFileText size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />;

const pendingFilePillIcon = <ThemedAttachmentSpinner size={18} uniProps={mutedIconColorMapping} />;
