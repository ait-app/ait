import { useCallback, useEffect, useState, type ReactElement } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { AgentQueuedInput } from "@ait/protocol/agent-types";
import {
  ArrowUp,
  Check,
  ChevronDown,
  ChevronUp,
  Paperclip,
  Pencil,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react-native";
import {
  accentForegroundIconColorMapping,
  foregroundIconColorMapping,
  mutedIconColorMapping,
  statusWarningIconColorMapping,
} from "@/components/ui/icon-color";
import { ICON_SIZE, type Theme } from "@/styles/theme";

export interface HostQueueDockLabels {
  queuedCount: (count: number) => string;
  startRetryStatus: (attempt: number, maxAttempts: number) => string;
  showAll: string;
  hideExtra: string;
  edit: string;
  saveEdit: string;
  cancelEdit: string;
  steer: string;
  remove: string;
  attachmentCount: (count: number) => string;
}

export interface HostQueueDockProps {
  items: readonly AgentQueuedInput[];
  showSteer?: boolean;
  canSteer: boolean;
  onEdit: (messageId: string, text: string) => Promise<boolean>;
  onSteer: (messageId: string) => Promise<void>;
  onRemove: (messageId: string) => Promise<void>;
  labels: HostQueueDockLabels;
}

export function HostQueueDock({
  items,
  showSteer = true,
  canSteer,
  onEdit,
  onSteer,
  onRemove,
  labels,
}: HostQueueDockProps): ReactElement | null {
  const [expanded, setExpanded] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (items.length <= 1 && expanded) {
      setExpanded(false);
    }
    if (editingId && !items.some((item) => item.messageId === editingId)) {
      setEditingId(null);
      setEditingText("");
    }
  }, [editingId, expanded, items]);

  const toggleExpanded = useCallback(() => {
    setExpanded((prev) => !prev);
  }, []);

  const beginEdit = useCallback((item: AgentQueuedInput) => {
    setEditingId(item.messageId);
    setEditingText(item.text);
  }, []);

  const cancelEdit = useCallback(() => {
    setEditingId(null);
    setEditingText("");
  }, []);

  const saveEdit = useCallback(async () => {
    if (!editingId || busyId) return;
    const trimmed = editingText.trim();
    if (!trimmed) return;
    setBusyId(editingId);
    try {
      const ok = await onEdit(editingId, trimmed);
      if (ok) {
        setEditingId(null);
        setEditingText("");
      }
    } finally {
      setBusyId(null);
    }
  }, [busyId, editingId, editingText, onEdit]);

  const handleSteer = useCallback(
    async (messageId: string) => {
      if (busyId || !canSteer) return;
      setBusyId(messageId);
      try {
        await onSteer(messageId);
      } finally {
        setBusyId(null);
      }
    },
    [busyId, canSteer, onSteer],
  );

  const handleRemove = useCallback(
    async (messageId: string) => {
      if (busyId) return;
      setBusyId(messageId);
      try {
        await onRemove(messageId);
      } finally {
        setBusyId(null);
      }
    },
    [busyId, onRemove],
  );

  if (items.length === 0) return null;

  const visibleItems = expanded || items.length <= 1 ? items : [items[0]];
  const hasCollapsedItems = items.length > 1;
  const headRetry = items[0]?.startRetry;

  return (
    <View style={styles.container} testID="host-queue-dock">
      {headRetry ? (
        <View style={styles.retryHeader} testID="host-queue-retry-status">
          <ThemedRefreshCw size={ICON_SIZE.sm} uniProps={statusWarningIconColorMapping} />
          <Text style={styles.retryHeaderText}>
            {labels.startRetryStatus(headRetry.attempt, headRetry.maxAttempts)}
          </Text>
        </View>
      ) : null}
      {hasCollapsedItems ? (
        <Pressable
          onPress={toggleExpanded}
          style={styles.header}
          accessibilityRole="button"
          accessibilityLabel={expanded ? labels.hideExtra : labels.showAll}
          testID="host-queue-dock-toggle"
        >
          <Text style={styles.headerText}>{labels.queuedCount(items.length)}</Text>
          {expanded ? (
            <ThemedChevronUp size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />
          ) : (
            <ThemedChevronDown size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />
          )}
        </Pressable>
      ) : null}
      {visibleItems.map((item) => {
        const attachmentTotal = item.imageCount + item.attachmentCount;
        const isEditing = editingId === item.messageId;
        const isBusy = busyId === item.messageId;
        return (
          <View
            key={item.messageId}
            style={styles.row}
            testID={`host-queue-item-${item.messageId}`}
          >
            {isEditing ? (
              <TextInput
                value={editingText}
                onChangeText={setEditingText}
                style={styles.editInput}
                autoFocus
                multiline={false}
                onSubmitEditing={() => {
                  void saveEdit();
                }}
                testID={`host-queue-edit-input-${item.messageId}`}
              />
            ) : (
              <View style={styles.content}>
                <Text style={styles.text} numberOfLines={2} ellipsizeMode="tail">
                  {item.text}
                </Text>
                {attachmentTotal > 0 ? (
                  <View style={styles.meta}>
                    <ThemedPaperclip size={12} uniProps={mutedIconColorMapping} />
                    <Text style={styles.metaText}>{labels.attachmentCount(attachmentTotal)}</Text>
                  </View>
                ) : null}
              </View>
            )}
            <View style={styles.actions}>
              {isEditing ? (
                <>
                  <Pressable
                    onPress={() => {
                      void saveEdit();
                    }}
                    disabled={isBusy || editingText.trim().length === 0}
                    style={[
                      styles.actionButton,
                      styles.primaryButton,
                      (isBusy || editingText.trim().length === 0) && styles.disabled,
                    ]}
                    accessibilityLabel={labels.saveEdit}
                    accessibilityRole="button"
                    testID={`host-queue-save-${item.messageId}`}
                  >
                    <ThemedCheck size={ICON_SIZE.sm} uniProps={accentForegroundIconColorMapping} />
                  </Pressable>
                  <Pressable
                    onPress={cancelEdit}
                    disabled={isBusy}
                    style={[styles.actionButton, isBusy && styles.disabled]}
                    accessibilityLabel={labels.cancelEdit}
                    accessibilityRole="button"
                    testID={`host-queue-cancel-${item.messageId}`}
                  >
                    <ThemedX size={ICON_SIZE.sm} uniProps={foregroundIconColorMapping} />
                  </Pressable>
                </>
              ) : (
                <>
                  <Pressable
                    onPress={() => beginEdit(item)}
                    disabled={isBusy}
                    style={[styles.actionButton, isBusy && styles.disabled]}
                    accessibilityLabel={labels.edit}
                    accessibilityRole="button"
                    testID={`host-queue-edit-${item.messageId}`}
                  >
                    <ThemedPencil size={ICON_SIZE.sm} uniProps={foregroundIconColorMapping} />
                  </Pressable>
                  {showSteer ? (
                    <Pressable
                      onPress={() => {
                        void handleSteer(item.messageId);
                      }}
                      disabled={isBusy || !canSteer}
                      style={[
                        styles.actionButton,
                        styles.primaryButton,
                        (isBusy || !canSteer) && styles.disabled,
                      ]}
                      accessibilityLabel={labels.steer}
                      accessibilityRole="button"
                      testID={`host-queue-steer-${item.messageId}`}
                    >
                      <ThemedArrowUp
                        size={ICON_SIZE.sm}
                        uniProps={accentForegroundIconColorMapping}
                      />
                    </Pressable>
                  ) : null}
                  <Pressable
                    onPress={() => {
                      void handleRemove(item.messageId);
                    }}
                    disabled={isBusy}
                    style={[styles.actionButton, isBusy && styles.disabled]}
                    accessibilityLabel={labels.remove}
                    accessibilityRole="button"
                    testID={`host-queue-remove-${item.messageId}`}
                  >
                    <ThemedTrash2 size={ICON_SIZE.sm} uniProps={mutedIconColorMapping} />
                  </Pressable>
                </>
              )}
            </View>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create((theme: Theme) => ({
  container: {
    flexDirection: "column",
    gap: theme.spacing[1.5],
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
  },
  headerText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  retryHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[0.5],
  },
  retryHeaderText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.statusWarning,
  },
  row: {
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
  content: {
    flex: 1,
    gap: theme.spacing[0.5],
  },
  text: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  meta: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  metaText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  editInput: {
    flex: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.md,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
  },
  actionButton: {
    width: 30,
    height: 30,
    borderRadius: theme.borderRadius.full,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.surface2,
  },
  primaryButton: {
    backgroundColor: theme.colors.accent,
  },
  disabled: {
    opacity: 0.45,
  },
}));

const ThemedArrowUp = withUnistyles(ArrowUp);
const ThemedCheck = withUnistyles(Check);
const ThemedChevronDown = withUnistyles(ChevronDown);
const ThemedChevronUp = withUnistyles(ChevronUp);
const ThemedPaperclip = withUnistyles(Paperclip);
const ThemedPencil = withUnistyles(Pencil);
const ThemedRefreshCw = withUnistyles(RefreshCw);
const ThemedTrash2 = withUnistyles(Trash2);
const ThemedX = withUnistyles(X);
