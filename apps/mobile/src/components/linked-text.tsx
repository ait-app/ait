import { Link } from "lucide-react-native";
import { memo, useCallback, useMemo } from "react";
import { Text, type StyleProp, type TextStyle } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { isWeb } from "@/constants/platform";
import { openExternalUrl } from "@/utils/open-external-url";
import {
  findLinks,
  MAX_FULL_URL_LENGTH,
  shortenUrl,
  URL_ELLIPSIS,
  URL_HEAD_LENGTH,
  URL_TAIL_LENGTH,
} from "@/utils/text-links";

interface LinkedTextProps {
  text: string;
  style: StyleProp<TextStyle>;
  dataSet?: Record<string, string>;
}

type Piece = { kind: "text"; text: string } | { kind: "link"; url: string };

function splitLinks(text: string): Piece[] {
  const pieces: Piece[] = [];
  let consumed = 0;
  for (const link of findLinks(text)) {
    if (link.start > consumed)
      pieces.push({ kind: "text", text: text.slice(consumed, link.start) });
    pieces.push({ kind: "link", url: text.slice(link.start, link.end) });
    consumed = link.end;
  }
  if (consumed < text.length) pieces.push({ kind: "text", text: text.slice(consumed) });
  return pieces;
}

/**
 * Text someone typed, with each URL shown as a chip that opens it, the way the composer marks it
 * while it is typed. A long URL is shown by its two ends.
 */
export const LinkedText = memo(function LinkedText({ text, style, dataSet }: LinkedTextProps) {
  const pieces = useMemo(() => splitLinks(text), [text]);
  return (
    <Text selectable style={style} dataSet={dataSet}>
      {pieces.map((piece, index) =>
        piece.kind === "text" ? piece.text : <LinkChip key={index} url={piece.url} />,
      )}
    </Text>
  );
});

const LinkChip = memo(function LinkChip({ url }: { url: string }) {
  const { theme } = useUnistyles();
  const open = useCallback(() => {
    // Ending a drag that selects text inside the chip is not a press on it.
    if (isWeb && !window.getSelection()?.isCollapsed) return;
    void openExternalUrl(url);
  }, [url]);
  const iconSize = Math.round(theme.fontSize.content * 0.85);
  return (
    <Text
      style={styles.chip}
      onPress={open}
      accessibilityRole="link"
      accessibilityLabel={url}
      dataSet={LINK_CHIP_DATASET}
    >
      {isWeb ? (
        <Link size={iconSize} color={theme.colors.accentBright} style={styles.icon} />
      ) : null}
      <UrlText url={url} />
    </Text>
  );
});

const LINK_CHIP_DATASET = { linkChip: "" } as const;

/**
 * The URL as the chip shows it. On web the hidden middle stays in the page at no width, so a
 * selection copies the URL whole; the ellipsis that stands for it cannot be selected.
 */
function UrlText({ url }: { url: string }) {
  if (url.length <= MAX_FULL_URL_LENGTH) return url;
  if (!isWeb) return shortenUrl(url);
  return (
    <>
      {url.slice(0, URL_HEAD_LENGTH)}
      <Text style={styles.hiddenMiddle}>{url.slice(URL_HEAD_LENGTH, -URL_TAIL_LENGTH)}</Text>
      <Text style={styles.ellipsis}>{URL_ELLIPSIS}</Text>
      {url.slice(-URL_TAIL_LENGTH)}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  chip: {
    color: theme.colors.accentBright,
    backgroundColor: theme.colors.linkChip,
    ...(isWeb
      ? ({
          // The same corners as the chips the composer draws.
          borderRadius: 4,
          paddingHorizontal: 4,
          paddingVertical: 1,
          cursor: "pointer",
          boxDecorationBreak: "clone",
          WebkitBoxDecorationBreak: "clone",
        } as object)
      : {}),
  },
  icon: {
    marginRight: 3,
    verticalAlign: "-0.125em",
  } as object,
  hiddenMiddle: {
    fontSize: 0,
  },
  ellipsis: isWeb ? { userSelect: "none" as const } : {},
}));
