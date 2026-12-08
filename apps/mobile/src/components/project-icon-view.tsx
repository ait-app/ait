import { useMemo } from "react";
import { type StyleProp, Text, type TextStyle, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { ProjectIconImage } from "@/components/project-icon-image";

/**
 * Corner radius of the *generated* project icon — the neutral square with a monogram — as a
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

/**
 * A project's icon: its chosen image, or a neutral square carrying its monogram.
 *
 * The square is deliberately not coloured per project. Colour in this UI reports state, and a
 * hashed hue next to a status dot reads as one; the monogram is what tells projects apart.
 *
 * Geometry lives here, not at the call site. It used to be five copies of the same
 * width/height/radius/centering block, which is how the radius drifted apart in the first
 * place — pass a `size` and the shape follows.
 */

export function ProjectIconView({
  iconDataUri,
  initial,
  size,
  textStyle,
}: {
  iconDataUri: string | null;
  /** The fallback's text, normally `projectMonogram(name)`. */
  initial: string;
  /** Identifies the project to callers; the fallback no longer derives anything from it. */
  projectViewKey: string;
  size: number;
  textStyle: StyleProp<TextStyle>;
}) {
  // The uploaded image is sized but never clipped — see projectIconRadius.
  const box = useMemo(() => ({ width: size, height: size }), [size]);
  const fallbackStyles = useMemo(
    () => [box, { borderRadius: projectIconRadius(size) }, styles.fallback],
    [box, size],
  );
  // The caller sizes the text; the tile owns its colour.
  const textStyles = useMemo(
    () => [styles.fallbackWeight, textStyle, styles.fallbackColor],
    [textStyle],
  );

  const fallback = useMemo(
    () => (
      <View style={fallbackStyles}>
        <Text style={textStyles}>{initial}</Text>
      </View>
    ),
    [fallbackStyles, initial, textStyles],
  );

  return iconDataUri ? (
    <ProjectIconImage dataUri={iconDataUri} fallback={fallback} style={box} />
  ) : (
    fallback
  );
}

const styles = StyleSheet.create((theme) => ({
  fallback: {
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.surface2,
  },
  fallbackWeight: {
    fontWeight: theme.fontWeight.semibold,
  },
  fallbackColor: {
    color: theme.colors.foregroundMuted,
  },
}));
