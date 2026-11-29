import {
  createContext,
  useContext,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import type { View } from "react-native";

const FloatingBoundaryContext = createContext<RefObject<View | null> | null>(null);

/**
 * Names the view a floating window keeps to when something is docked beside it. A window that
 * opens at the edge of the app would otherwise land on top of a docked sidebar; it opens at the
 * edge of this view instead. The view must stay measurable, so native callers set
 * `collapsable={false}` on it.
 */
export function FloatingBoundaryProvider({
  boundaryRef,
  children,
}: {
  boundaryRef: RefObject<View | null>;
  children: ReactNode;
}): ReactElement {
  return (
    <FloatingBoundaryContext.Provider value={boundaryRef}>
      {children}
    </FloatingBoundaryContext.Provider>
  );
}

/** The nearest boundary view, or null where nothing is docked beside the content. */
export function useFloatingBoundaryRef(): RefObject<View | null> | null {
  return useContext(FloatingBoundaryContext);
}
