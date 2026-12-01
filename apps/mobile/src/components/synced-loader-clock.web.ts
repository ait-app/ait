import { useLayoutEffect } from "react";
import { type SharedValue, useSharedValue } from "react-native-reanimated";
import {
  getSyncedLoaderStep,
  SYNCED_LOADER_DOT_COUNT,
  SYNCED_LOADER_DURATION_MS,
} from "@/components/synced-loader-state";

const steps = new Set<SharedValue<number>>();
let timer: ReturnType<typeof setTimeout> | undefined;

function cancelTick(): void {
  clearTimeout(timer);
  timer = undefined;
}

function tick(): void {
  cancelTick();
  if (steps.size === 0 || document.visibilityState === "hidden") return;

  const now = Date.now();
  const nextStep = getSyncedLoaderStep(now);
  for (const step of steps) step.value = nextStep;

  // Six discrete frames per cycle need six wakeups, not a 60/120 Hz RAF loop.
  // Re-anchor after throttling instead of drifting with setInterval.
  const elapsed = now % SYNCED_LOADER_DURATION_MS;
  const nextBoundary = ((nextStep + 1) * SYNCED_LOADER_DURATION_MS) / SYNCED_LOADER_DOT_COUNT;
  timer = setTimeout(tick, Math.ceil(nextBoundary - elapsed));
}

export function useSyncedLoaderStep(active: boolean, reduceMotion: boolean): SharedValue<number> {
  const step = useSharedValue(reduceMotion ? 0 : getSyncedLoaderStep(Date.now()));

  useLayoutEffect(() => {
    if (reduceMotion) {
      step.value = 0;
      return;
    }
    if (!active) return;

    steps.add(step);
    if (steps.size === 1) {
      document.addEventListener("visibilitychange", tick);
      tick();
    } else {
      step.value = getSyncedLoaderStep(Date.now());
    }
    return () => {
      steps.delete(step);
      if (steps.size === 0) {
        cancelTick();
        document.removeEventListener("visibilitychange", tick);
      }
    };
  }, [active, reduceMotion, step]);

  return step;
}
