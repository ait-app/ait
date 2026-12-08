import { useMemo } from "react";
import { type StyleProp, Text, type TextStyle, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { ProjectIconImage } from "@/components/project-icon-image";
import {
  deriveIdentityColorName,
  type IdentityColorName,
  identityForeground,
  identityTileTint,
} from "@/styles/identity-colors";

/**
 * Corner radius of the *generated* project icon — the tinted square with a monogram — as a
 * fraction of the box, so it reads as the same shape at 16pt in the sidebar and 40pt in the edit
 * sheet. Fixed tokens did not give that: the radius scale is coarse at the bottom, so small icons
 * landed on 2pt and looked square while large ones were visibly rounder.
 *
 * This is ours to shape. A **user-uploaded icon is never rounded** — it is someone's mark, and
 * clipping its corners distorts branding we don't own. A square logo stays square, a round one is
 * already round.
 */
const RADIUS_RATIO = 0.25;

export function projectIconRadius(size: number): number {
  return Math.round(size * RADIUS_RATIO);
}

/** Below this size the tile is too small for two letters, so it shows only the first. */
const TWO_CHARACTER_MIN_SIZE = 24;

/**
 * A project's icon: its chosen image, or a tinted square carrying its monogram.
 *
 * The square's hue is derived from the project, so projects can be told apart by colour as well
 * as by letter. It is kept quiet — a low-alpha tint behind a letter in the same hue, never a
 * solid fill — so it does not compete with the status dots that sit beside and on top of it.
 * Below 24pt only the first character is shown; two letters are unreadable at 12-16pt.
 *
 * Geometry lives here, not at the call site. It used to be five copies of the same
 * width/height/radius/centering block, which is how the radius drifted apart in the first
 * place — pass a `size` and the shape follows.
 */

export function ProjectIconView({
  iconDataUri,
  initial,
  projectViewKey,
  size,
  textStyle,
}: {
  iconDataUri: string | null;
  /** The fallback's text, normally `projectMonogram(name)`; trimmed to one character when small. */
  initial: string;
  /** Stable key the fallback's hue is derived from. */
  projectViewKey: string;
  size: number;
  textStyle: StyleProp<TextStyle>;
}) {
  // The uploaded image is sized but never clipped — see projectIconRadius.
  const box = useMemo(() => ({ width: size, height: size }), [size]);
  const colorName = useMemo(() => deriveIdentityColorName(projectViewKey), [projectViewKey]);
  const shown = size < TWO_CHARACTER_MIN_SIZE ? (Array.from(initial)[0] ?? "") : initial;
  const fallbackStyles = useMemo(
    () => [box, { borderRadius: projectIconRadius(size) }, styles.fallback(colorName)],
    [box, size, colorName],
  );
  // The caller sizes the text; the tile owns its colour.
  const textStyles = useMemo(
    () => [styles.fallbackWeight, textStyle, styles.fallbackColor(colorName)],
    [textStyle, colorName],
  );

  const fallback = useMemo(
    () => (
      <View style={fallbackStyles}>
        <Text style={textStyles}>{shown}</Text>
      </View>
    ),
    [fallbackStyles, shown, textStyles],
  );

  return iconDataUri ? (
    <ProjectIconImage dataUri={iconDataUri} fallback={fallback} style={box} />
  ) : (
    fallback
  );
}

const styles = StyleSheet.create((theme) => ({
  fallback: (colorName: IdentityColorName) => ({
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: identityTileTint(colorName),
  }),
  fallbackWeight: {
    fontWeight: theme.fontWeight.semibold,
  },
  fallbackColor: (colorName: IdentityColorName) => ({
    color: identityForeground(colorName, theme.colorScheme),
  }),
}));
