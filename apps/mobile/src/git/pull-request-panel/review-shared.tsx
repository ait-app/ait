import { CODE_SURFACE_DATASET } from "@/styles/code-surface";
import { useState } from "react";
import { Image, Pressable, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import {
  CircleUserRound,
  Copy,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  GitMerge,
} from "lucide-react-native";
import * as Clipboard from "expo-clipboard";
import { useToast } from "@/contexts/toast-context";
import { displayInitial } from "@/utils/display-initial";
import { parseHexColor, themeColorWithAlpha } from "@/utils/color";
import type { PrState } from "@/git/pr-status";
import { deriveAvatarColor } from "./data";
import { ui, useGithubText } from "./review-ui";

export function Avatar({
  login,
  uri,
  size = 36,
}: {
  login?: string;
  uri?: string | null;
  size?: number;
}) {
  const { theme } = useUnistyles();
  const [failed, setFailed] = useState("");
  const source =
    uri ||
    (login && /^[a-z\d][a-z\d-]*$/i.test(login)
      ? "https://github.com/" + login + ".png?size=80"
      : "");
  return (
    <View
      accessibilityLabel={login}
      style={[
        s.avatar,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: login ? deriveAvatarColor(login) : theme.colors.surface2,
        },
      ]}
    >
      {source && failed !== source ? (
        <Image
          source={{ uri: source }}
          onError={() => setFailed(source)}
          style={{ width: size, height: size }}
        />
      ) : login ? (
        <Text style={[ui.initial, { fontSize: Math.round(size * 0.46) }]}>
          {displayInitial(login)}
        </Text>
      ) : (
        <CircleUserRound color={theme.colors.foregroundMuted} size={size - 4} />
      )}
    </View>
  );
}

export function Label({ name, color }: { name: string; color?: string }) {
  const rgb = color && /^[a-f0-9]{6}$/i.test(color) ? parseHexColor("#" + color) : null;
  const [r, g, b] = (rgb ?? []).map((channel) => {
    const x = channel / 255;
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  });
  const light = r * 0.2126 + g * 0.7152 + b * 0.0722 > 0.179;
  return (
    <Text
      numberOfLines={1}
      style={[s.label, rgb && { backgroundColor: "#" + color, color: light ? "#000" : "#fff" }]}
    >
      {name}
    </Text>
  );
}

export function StateBadge({ state, label }: { state: PrState; label: string }) {
  const {
    theme: { colors },
  } = useUnistyles();
  const Icon = {
    open: GitPullRequest,
    draft: GitPullRequestDraft,
    merged: GitMerge,
    closed: GitPullRequestClosed,
  }[state];
  const backgroundColor = {
    open: colors.statusSuccess,
    draft: colors.foregroundExtraMuted,
    closed: colors.statusDanger,
    merged: colors.statusMerged,
  }[state];
  return (
    <View style={[s.badge, { backgroundColor }]}>
      <Icon size={15} color="#fff" />
      <Text style={s.white} testID="pr-pane-state">
        {label}
      </Text>
    </View>
  );
}

export function DiffStat({
  added,
  removed,
  small = false,
}: {
  added: number;
  removed: number;
  small?: boolean;
}) {
  const {
    theme: { colors },
  } = useUnistyles();
  const n = added + removed;
  const green = n
    ? Math.max(added ? 1 : 0, Math.min(removed ? 4 : 5, Math.round((added * 5) / n)))
    : 0;
  const red = n ? 5 - green : 0;
  return (
    <View style={[ui.row, s.stat]}>
      <Text style={[ui.success, s.number]}>+{added}</Text>
      <Text style={[ui.danger, s.number]}>−{removed}</Text>
      {!small ? (
        <View style={[ui.row, s.blocks]}>
          {Array.from({ length: 5 }, (_, i) => (
            <View
              key={i}
              style={[
                s.block,
                {
                  backgroundColor:
                    i < green
                      ? colors.statusSuccess
                      : i < green + red
                        ? colors.statusDanger
                        : colors.borderAccent,
                },
              ]}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}
export function CopyValue({
  label,
  value,
  branch,
}: {
  label: string;
  value: string;
  branch?: string;
}) {
  const { theme } = useUnistyles();
  const toast = useToast();
  const tr = useGithubText();
  const copy = async () => {
    try {
      if (await Clipboard.setStringAsync(value)) {
        toast.show(tr("Copied", "已复制"), { variant: "success" });
        return;
      }
    } catch {
      /* Web clipboard can be unavailable. */
    }
    toast.error(tr("Copy failed", "复制失败"));
  };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label + " " + value}
      onPress={() => void copy()}
      style={({ hovered }) => [branch ? s.branch : s.icon, hovered && ui.active]}
    >
      {branch ? (
        <Text dataSet={CODE_SURFACE_DATASET} numberOfLines={1} style={[ui.mono, s.branchText]}>
          {branch}
        </Text>
      ) : (
        <Copy size={14} color={theme.colors.foregroundMuted} />
      )}
    </Pressable>
  );
}
const s = StyleSheet.create((theme) => ({
  avatar: { alignItems: "center", justifyContent: "center", overflow: "hidden", flexShrink: 0 },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 11,
    height: 29,
    gap: 5,
    borderRadius: 99,
  },
  white: { color: "#fff", fontSize: 13, fontWeight: "600" },
  label: {
    fontSize: 12,
    fontWeight: "500",
    color: theme.colors.foreground,
    backgroundColor: theme.colors.surface2,
    paddingHorizontal: 9,
    lineHeight: 20,
    borderRadius: 30,
    flexShrink: 1,
    maxWidth: "100%",
  },
  stat: { gap: 4, flexShrink: 0 },
  number: { fontSize: 12, fontWeight: "600" },
  blocks: { gap: 2, marginLeft: 3 },
  block: { width: 8, height: 8, borderRadius: 1 },
  icon: { padding: 4, borderRadius: 5 },
  branch: {
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 6,
    backgroundColor: themeColorWithAlpha(theme.colors.statusDotRunning, 0.13),
    maxWidth: "100%",
    flexShrink: 1,
  },
  branchText: { color: theme.colors.statusDotRunning },
}));
