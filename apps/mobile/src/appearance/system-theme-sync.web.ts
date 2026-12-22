import { UnistylesRuntime } from "react-native-unistyles";

const HIDDEN_CHECK_INTERVAL_MS = 1000;

/** Reconcile retained React theme snapshots with the browser's current system palette. */
export function subscribeToSystemTheme(): () => void {
  const media = window.matchMedia("(prefers-color-scheme: dark)");

  let publishedTheme = UnistylesRuntime.themeName;
  let hiddenCheck: ReturnType<typeof setInterval> | null = null;

  const publish = () => {
    if (!UnistylesRuntime.hasAdaptiveThemes) return;
    const themeName = UnistylesRuntime.themeName;
    if (!themeName) return;
    publishedTheme = themeName;

    // CSS media queries can switch while a retained React tree misses the theme notification.
    // Re-publish even when the name matches the last visible palette: consumers may have
    // received only part of a hidden-page round trip and retained the intermediate theme.
    // A normal theme notification has already supplied this same object, so React bails out.
    UnistylesRuntime.updateTheme(themeName, (theme) => theme);
  };

  const synchronize = () => {
    if (document.visibilityState !== "hidden") publish();
  };

  // A hidden page holds media-query events until its next frame, while the live query already
  // reports the new palette: whatever renders meanwhile disagrees with what is mounted. Poll so
  // the page is consistent before it is shown again.
  const watchWhileHidden = () => {
    if (hiddenCheck !== null) clearInterval(hiddenCheck);
    hiddenCheck = null;
    if (document.visibilityState !== "hidden") return;
    hiddenCheck = setInterval(() => {
      if (UnistylesRuntime.themeName !== publishedTheme) publish();
    }, HIDDEN_CHECK_INTERVAL_MS);
  };
  const handleVisibilityChange = () => {
    synchronize();
    watchWhileHidden();
  };
  watchWhileHidden();

  media.addEventListener("change", synchronize);
  document.addEventListener("visibilitychange", handleVisibilityChange);
  window.addEventListener("focus", synchronize);
  window.addEventListener("pageshow", synchronize);

  return () => {
    if (hiddenCheck !== null) clearInterval(hiddenCheck);
    media.removeEventListener("change", synchronize);
    document.removeEventListener("visibilitychange", handleVisibilityChange);
    window.removeEventListener("focus", synchronize);
    window.removeEventListener("pageshow", synchronize);
  };
}
