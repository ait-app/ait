import { Pressable, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { ToastApi } from "@/components/toast-host";
import { WORKSPACE_ARCHIVE_UNDO_WINDOW_MS } from "@/workspace/workspace-archive";

interface ArchiveUndoToastProps {
  message: string;
  undoLabel: string;
  onUndo: () => void;
}

function ArchiveUndoToast({ message, undoLabel, onUndo }: ArchiveUndoToastProps) {
  return (
    <View style={styles.row}>
      <Text style={styles.message} numberOfLines={2}>
        {message}
      </Text>
      <Pressable
        accessibilityRole="button"
        onPress={onUndo}
        hitSlop={8}
        testID="workspace-archive-undo"
      >
        <Text style={styles.undo}>{undoLabel}</Text>
      </Pressable>
    </View>
  );
}

/**
 * Show an undo toast for an archive and resolve once the person decides: true when they pressed
 * Undo within `windowMs`, false when the window ran out and the archive should be sent.
 */
export function waitForArchiveUndo(input: {
  toast: Pick<ToastApi, "show">;
  message: string;
  undoLabel: string;
  windowMs?: number;
}): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    let dismiss: (() => void) | void = undefined;
    const settle = (undone: boolean) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      dismiss?.();
      resolve(undone);
    };
    const timer = setTimeout(
      () => settle(false),
      input.windowMs ?? WORKSPACE_ARCHIVE_UNDO_WINDOW_MS,
    );
    dismiss = input.toast.show(
      <ArchiveUndoToast
        message={input.message}
        undoLabel={input.undoLabel}
        onUndo={() => settle(true)}
      />,
      { durationMs: null, testID: "workspace-archive-undo-toast" },
    );
  });
}

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
  },
  message: {
    flexShrink: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  undo: {
    color: theme.colors.primary,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
  },
}));
