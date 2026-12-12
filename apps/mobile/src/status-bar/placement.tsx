import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useStatusBarMetrics } from "./metrics";

/**
 * Where the one status bar mounts.
 *
 * The bar sits at the bottom of the content area. By default the app shell puts it beneath the
 * content column. A workspace shell that lays an explorer panel beside its panes claims it
 * instead and renders it beneath the panes, so the panel runs to the window bottom.
 *
 * Exactly one place renders it whenever it is enabled: the shell renders it only while nothing
 * holds a claim, and among claimants only the latest renders it. Claims are taken and released
 * in layout effects, so the hand-over re-renders both places before the browser paints.
 */

/** A claimant's identity; each claimant holds one for its lifetime. */
type ClaimToken = object;

export type StatusBarOwner<T> = "none" | "content" | { claimant: T };

/** Desktop app chrome only: compact layouts never show the bar. */
export function resolveStatusBarEnabled(input: {
  isCompactLayout: boolean;
  chromeEnabled: boolean;
}): boolean {
  return !input.isCompactLayout && input.chromeEnabled;
}

/** The content column renders the bar unless a claim stands; the latest claim wins. */
export function resolveStatusBarOwner<T>(input: {
  enabled: boolean;
  claims: readonly T[];
}): StatusBarOwner<T> {
  if (!input.enabled) return "none";
  const latest = input.claims.at(-1);
  return latest === undefined ? "content" : { claimant: latest };
}

interface StatusBarClaims {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => readonly ClaimToken[];
  claim: (token: ClaimToken) => () => void;
}

function createStatusBarClaims(): StatusBarClaims {
  let claims: readonly ClaimToken[] = [];
  const listeners = new Set<() => void>();
  const publish = (next: readonly ClaimToken[]) => {
    claims = next;
    for (const listener of listeners) listener();
  };
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => claims,
    claim: (token) => {
      publish([...claims.filter((entry) => entry !== token), token]);
      return () => publish(claims.filter((entry) => entry !== token));
    },
  };
}

interface StatusBarPlacement {
  enabled: boolean;
  claims: StatusBarClaims;
}

const StatusBarPlacementContext = createContext<StatusBarPlacement | null>(null);

export function useStatusBarEnabled(): boolean {
  return useContext(StatusBarPlacementContext)?.enabled ?? false;
}

/** Space below the composer in addition to the inset already excluded from keyboard shift. */
export function useStatusBarClearance(): number {
  const { keyboardClearance } = useStatusBarMetrics();
  return useStatusBarEnabled() ? keyboardClearance : 0;
}

/** Held by the app shell: whether the bar shows at all, and who currently holds it. */
export function StatusBarPlacementProvider({
  enabled,
  children,
}: {
  enabled: boolean;
  children: ReactNode;
}) {
  const [claims] = useState(createStatusBarClaims);
  const value = useMemo(() => ({ enabled, claims }), [enabled, claims]);
  return (
    <StatusBarPlacementContext.Provider value={value}>
      {children}
    </StatusBarPlacementContext.Provider>
  );
}

function useStatusBarOwner(): StatusBarOwner<ClaimToken> {
  const placement = useContext(StatusBarPlacementContext);
  const claims = placement?.claims ?? null;
  const snapshot = useSyncExternalStore(
    claims?.subscribe ?? subscribeToNothing,
    claims?.getSnapshot ?? noClaims,
    claims?.getSnapshot ?? noClaims,
  );
  return resolveStatusBarOwner({ enabled: placement?.enabled ?? false, claims: snapshot });
}

/** The content column's bar: rendered while no workspace shell has claimed it. */
export function ContentStatusBarSlot({ children }: { children: ReactNode }) {
  return useStatusBarOwner() === "content" ? children : null;
}

/**
 * A workspace shell's bar: while `active`, it claims the bar from the content column and
 * renders it here. Inactive shells, such as retained workspaces off screen, leave it alone.
 */
export function ClaimedStatusBarSlot({
  active,
  children,
}: {
  active: boolean;
  children: ReactNode;
}) {
  const placement = useContext(StatusBarPlacementContext);
  const [token] = useState<ClaimToken>(() => ({}));
  const claims = placement?.claims ?? null;
  const claiming = active && (placement?.enabled ?? false);
  useLayoutEffect(() => {
    if (!claiming || !claims) return;
    return claims.claim(token);
  }, [claiming, claims, token]);
  const owner = useStatusBarOwner();
  return typeof owner === "object" && owner.claimant === token ? children : null;
}

const noClaims = (): readonly ClaimToken[] => EMPTY_CLAIMS;
const EMPTY_CLAIMS: readonly ClaimToken[] = [];
function subscribeToNothing(): () => void {
  return () => {};
}
