import { Eye, EyeOff } from "lucide-react-native";
import { useDeferredValue } from "react";
import { ScrollView, Text } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { useStore, type StoreApi } from "zustand";
import { UserMessageBody } from "@/components/user-message-body";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { isWeb } from "@/constants/platform";

export function MarkdownPreviewButton({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const { t } = useTranslation();
  const label = t("composer.input.markdownPreview");
  return (
    <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger asChild>
        <Button
          variant={open ? "secondary" : "ghost"}
          size="xs"
          style={styles.button}
          onPress={onToggle}
          onPointerDown={isWeb ? (event) => event.preventDefault() : undefined}
          accessibilityLabel={label}
          accessibilityState={{ expanded: open }}
          leftIcon={open ? EyeOff : Eye}
        />
      </TooltipTrigger>
      <TooltipContent side="top" align="center" offset={8}>
        <Text style={styles.tooltip}>{label}</Text>
      </TooltipContent>
    </Tooltip>
  );
}

/** Only this pane subscribes to every edit. Typing takes priority over rendering the preview. */
export function MarkdownPreview({
  draft,
  maxHeight,
}: {
  draft: StoreApi<string>;
  maxHeight: number | "45%";
}) {
  const text = useDeferredValue(useStore(draft));
  return (
    <ScrollView
      testID="composer-markdown-preview"
      style={[styles.preview, { maxHeight }]}
      keyboardShouldPersistTaps="handled"
      nestedScrollEnabled
    >
      <UserMessageBody message={text.trim()} textStyle={styles.text} />
    </ScrollView>
  );
}

const styles = StyleSheet.create((theme) => ({
  tooltip: { color: theme.colors.popoverForeground, fontSize: theme.fontSize.base },
  button: { width: 28, height: 28, padding: 0, borderRadius: theme.borderRadius.full },
  preview: {
    flexGrow: 0,
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.border,
    marginBottom: theme.spacing[2],
    paddingBottom: theme.spacing[2],
  },
  text: {
    fontSize: theme.fontSize.content,
    color: theme.colors.foreground,
    ...(isWeb ? { overflowWrap: "anywhere" as const } : {}),
  },
}));
