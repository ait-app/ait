import { useMemo, useSyncExternalStore } from "react";
import { Pressable, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { selectAgentTurnPresentation, useSessionStore } from "@/stores/session-store";
import type { ComposerTextSource } from "./text-source";

/** The daemon keeps no longer suggestion, counted in characters; a longer value is not its own. */
const MAX_SUGGESTION_CHARS = 2000;
/** Ghost text is one line in place of the placeholder; accepting inserts the whole suggestion. */
const MAX_GHOST_CHARS = 160;

/** Only a bounded, non-blank string is a suggestion; anything else shows the usual placeholder. */
export function readPromptSuggestion(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  // Code points, as the daemon counts them: an emoji is one character, not two code units.
  return text.length > 0 && Array.from(text).length <= MAX_SUGGESTION_CHARS ? text : null;
}

/** What the empty input shows for `suggestion`: its first line, cut at a readable length. */
export function promptSuggestionGhost(suggestion: string): string {
  const line = suggestion.split("\n", 1)[0].trimEnd();
  const cut = line.length > MAX_GHOST_CHARS;
  const shown = cut ? line.slice(0, MAX_GHOST_CHARS).trimEnd() : line;
  return cut || line.length < suggestion.length ? `${shown}…` : shown;
}

/**
 * The prompt the provider predicted after the Agent's last turn, or null. The daemon clears it
 * when the next turn starts; while a turn or a submission is active it is hidden here already,
 * so the suggestion never flashes back into the input that was just sent. A suggestion kept
 * before the host setting was turned off stays on the Agent until its next turn, so the setting
 * hides it here; a host that does not report the setting shows what it kept.
 */
export function usePromptSuggestion(
  serverId: string,
  agentId: string,
  enabled: boolean,
): string | null {
  const config = useDaemonConfig(serverId).config;
  const raw = useSessionStore((state) => {
    const session = state.sessions[serverId];
    if (
      !enabled ||
      config?.promptSuggestions === false ||
      selectAgentTurnPresentation(session, agentId).isActive
    ) {
      return undefined;
    }
    const agent = session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
    if (agent?.provider && config?.providers?.[agent.provider]?.promptSuggestions === false) {
      return undefined;
    }
    return agent?.runtimeInfo?.extra?.promptSuggestion;
  });
  return useMemo(() => readPromptSuggestion(raw), [raw]);
}

/** A touch action for accepting ghost text while the draft is empty; desktop uses Tab. */
export function PromptSuggestionHint({
  text,
  suggestion,
  onAccept,
}: {
  text: ComposerTextSource;
  /** What accepting inserts; named in the label, since a placeholder is not always announced. */
  suggestion: string;
  onAccept: () => void;
}) {
  const { t } = useTranslation();
  const empty = useSyncExternalStore(
    text.subscribe,
    () => text.getSnapshot() === "",
    () => text.getSnapshot() === "",
  );
  if (!empty) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${t(
        "composer.promptSuggestion.use",
      )}: ${promptSuggestionGhost(suggestion)}`}
      onPress={onAccept}
      style={styles.hint}
      testID="composer-prompt-suggestion-hint"
    >
      <Text style={styles.label}>{t("composer.promptSuggestion.use")}</Text>
    </Pressable>
  );
}

/**
 * The desktop's way to say Tab takes the suggestion: a keycap after the ghost text. It carries
 * the key's own name in every language, and screen readers hear the suggestion as the placeholder.
 */
export function PromptSuggestionKeycap() {
  return (
    <View style={styles.keycap} testID="composer-prompt-suggestion-keycap">
      <Text style={styles.keycapLabel} selectable={false}>
        Tab
      </Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  hint: {
    alignSelf: "flex-start",
  },
  label: {
    color: theme.colors.foregroundMuted,
    fontSize: 12,
  },
  keycap: {
    marginLeft: theme.spacing[1.5],
    paddingHorizontal: theme.spacing[1],
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.surface3,
    borderRadius: theme.borderRadius.base,
  },
  keycapLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 16,
  },
}));
