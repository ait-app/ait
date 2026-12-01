import { useMemo, useSyncExternalStore } from "react";
import { Pressable, Text } from "react-native";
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
  const shown = useDaemonConfig(serverId).config?.promptSuggestions !== false && enabled;
  const raw = useSessionStore((state) => {
    const session = state.sessions[serverId];
    if (!shown || selectAgentTurnPresentation(session, agentId).isActive) return undefined;
    return (session?.agents.get(agentId) ?? session?.agentDetails.get(agentId))?.runtimeInfo?.extra
      ?.promptSuggestion;
  });
  return useMemo(() => readPromptSuggestion(raw), [raw]);
}

/** While the draft is empty, the way to put the ghost text into it: Tab, or pressing this. */
export function PromptSuggestionHint({
  text,
  suggestion,
  showsKey,
  onAccept,
}: {
  text: ComposerTextSource;
  /** What accepting inserts; named in the label, since a placeholder is not always announced. */
  suggestion: string;
  /** Whether a keyboard is expected, so the hint names the key instead of the action. */
  showsKey: boolean;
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
      accessibilityLabel={`${t("composer.promptSuggestion.use")}: ${promptSuggestionGhost(suggestion)}`}
      onPress={onAccept}
      style={styles.hint}
      testID="composer-prompt-suggestion-hint"
    >
      <Text style={styles.label}>
        {showsKey ? t("composer.promptSuggestion.tabHint") : t("composer.promptSuggestion.use")}
      </Text>
    </Pressable>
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
}));
