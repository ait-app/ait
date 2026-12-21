import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { Dimensions, View, type Role, type StyleProp, type ViewStyle } from "react-native";
import { FadeIn, FadeOut } from "react-native-reanimated";
import { StyleSheet } from "react-native-unistyles";
import {
  getOverlayRoot,
  OverlayLayerProvider,
  useOverlayLayer,
  useWebOverlayRegistration,
} from "@/lib/overlay-root";
import { FloatingSurface } from "@/components/ui/floating";
import { isWeb } from "@/constants/platform";
import { useHoverSafeZone } from "@/hooks/use-hover-safe-zone";
import {
  computePosition,
  measureElement,
  type Alignment,
  type Placement,
  type Rect,
  type Size,
} from "./menu/menu-anchor";

const CLOSE_GRACE_MS = 100;

interface HoverCardContextValue {
  open: boolean;
  layer: number;
  setTriggerRef: (node: View | null) => void;
  triggerRef: RefObject<View | null>;
  contentRef: RefObject<View | null>;
  /** Opens from the pointer: after the card's delay, when it has one. */
  pointerEntered: () => void;
  scheduleClose: () => void;
}

interface HoverCardProps {
  /**
   * How long the pointer rests on the trigger before the card opens. Keyboard focus never waits.
   * Zero suits a control you aim at; text the pointer only crosses on its way elsewhere wants a
   * pause, or every link it passes flashes a card.
   */
  openDelayMs?: number;
  /** Open immediately on click, even when the trigger still has focus after Escape. */
  openOnClick?: boolean;
  /** Asked each time the card is about to open. Returning false leaves it closed. */
  canOpen?: () => boolean;
  children: ReactNode;
}

const HoverCardContext = createContext<HoverCardContextValue | null>(null);

/**
 * A card that opens while the pointer is on its trigger and stays open while the pointer crosses
 * onto it, so its content can be pressed. Hover only exists on web; elsewhere the trigger renders
 * alone and the content never mounts.
 *
 * ```tsx
 * <HoverCard>
 *   <HoverCardTrigger>{trigger}</HoverCardTrigger>
 *   <HoverCardContent placement="top">{details}</HoverCardContent>
 * </HoverCard>
 * ```
 */
export function HoverCard({ children, ...props }: HoverCardProps): ReactNode {
  if (!isWeb) return children;
  return <WebHoverCard {...props}>{children}</WebHoverCard>;
}

function WebHoverCard({
  openDelayMs = 0,
  openOnClick,
  canOpen,
  children,
}: HoverCardProps): ReactElement {
  const layer = useOverlayLayer("floating");
  const triggerRef = useRef<View>(null);
  const contentRef = useRef<View>(null);
  const [open, setOpen] = useState(false);
  const graceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const canOpenRef = useRef(canOpen);
  canOpenRef.current = canOpen;
  // Read when focus arrives: by focusout the element losing focus no longer matches :focus-visible.
  const keyboardFocusedRef = useRef(false);

  const clearGraceTimer = useCallback(() => {
    if (graceTimerRef.current) {
      clearTimeout(graceTimerRef.current);
      graceTimerRef.current = null;
    }
  }, []);

  const focusInside = useCallback(() => {
    const active = document.activeElement;
    return [triggerRef.current, contentRef.current].some((view) =>
      (view as unknown as HTMLElement | null)?.contains(active),
    );
  }, []);

  // Keyboard focus keeps the card open for keyboard users; the focus a pointer click leaves
  // behind on the trigger or a button in the card does not outlast the pointer leaving.
  const keyboardFocusInside = useCallback(() => {
    return focusInside() && document.activeElement?.matches(":focus-visible") === true;
  }, [focusInside]);

  const clearOpenTimer = useCallback(() => {
    if (openTimerRef.current) {
      clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
  }, []);

  const scheduleClose = useCallback(() => {
    // A pointer that left before the delay ran out never opens the card.
    clearOpenTimer();
    if (keyboardFocusInside()) return;
    if (graceTimerRef.current) return;
    graceTimerRef.current = setTimeout(() => {
      graceTimerRef.current = null;
      if (keyboardFocusInside()) return;
      setOpen(false);
    }, CLOSE_GRACE_MS);
  }, [clearOpenTimer, keyboardFocusInside]);

  const openNow = useCallback(() => {
    clearOpenTimer();
    clearGraceTimer();
    if (canOpenRef.current && !canOpenRef.current()) return;
    setOpen(true);
  }, [clearGraceTimer, clearOpenTimer]);

  const pointerEntered = useCallback(() => {
    if (openDelayMs <= 0 || open) {
      openNow();
      return;
    }
    if (openTimerRef.current) return;
    openTimerRef.current = setTimeout(() => {
      openTimerRef.current = null;
      openNow();
    }, openDelayMs);
  }, [open, openDelayMs, openNow]);

  const keyPressed = useCallback(
    (event: KeyboardEvent): boolean => {
      const trigger = triggerRef.current as unknown as HTMLElement | null;
      if (!trigger) return false;
      if (event.key === "Escape" && open) {
        event.preventDefault();
        if (focusInside()) trigger.focus();
        clearGraceTimer();
        setOpen(false);
        return true;
      } else if (
        focusInside() &&
        event.target === trigger &&
        ["ArrowDown", "Enter", " "].includes(event.key)
      ) {
        event.preventDefault();
        openNow();
        requestAnimationFrame(() => {
          (contentRef.current as unknown as HTMLElement | null)
            ?.querySelector<HTMLElement>(
              'button, [role="button"][tabindex="0"], a[href], input, [tabindex="0"]',
            )
            ?.focus();
        });
        return true;
      }
      return false;
    },
    [clearGraceTimer, focusInside, open, openNow],
  );

  const setOverlayScope = useWebOverlayRegistration({
    active: open,
    layer,
    onKeyDown: keyPressed,
    manageFocus: false,
  });
  const setTriggerRef = useCallback(
    (node: View | null) => {
      triggerRef.current = node;
      setOverlayScope(node);
    },
    [setOverlayScope],
  );

  useEffect(() => {
    const trigger = triggerRef.current as unknown as HTMLElement | null;
    if (!trigger) return;
    const close = () => {
      clearOpenTimer();
      clearGraceTimer();
      setOpen(false);
    };
    const focusEntered = (event: FocusEvent) => {
      const target = event.target as Element;
      keyboardFocusedRef.current = target.matches(":focus-visible");
      if (trigger.contains(target)) {
        openNow();
      } else if ((contentRef.current as unknown as HTMLElement | null)?.contains(target)) {
        clearGraceTimer();
      }
    };
    // Only keyboard focus keeps the card open, so only losing keyboard focus closes it. A button
    // that disables itself on press drops pointer focus while the pointer is still on the card.
    const focusLeft = (event: FocusEvent) => {
      const next = event.relatedTarget as Node | null;
      if (
        keyboardFocusedRef.current &&
        !trigger.contains(next) &&
        !(contentRef.current as unknown as HTMLElement | null)?.contains(next)
      ) {
        scheduleClose();
      }
    };
    const activateClosedTrigger = (event: KeyboardEvent) => {
      if (
        !open &&
        !event.defaultPrevented &&
        !event.isComposing &&
        ["ArrowDown", "Enter", " "].includes(event.key)
      )
        keyPressed(event);
    };
    const scrolled = (event: Event) => {
      if (!(contentRef.current as unknown as HTMLElement | null)?.contains(event.target as Node))
        close();
    };
    document.addEventListener("focusin", focusEntered);
    document.addEventListener("focusout", focusLeft);
    trigger.addEventListener("keydown", activateClosedTrigger);
    if (openOnClick) trigger.addEventListener("click", openNow);
    document.addEventListener("scroll", scrolled, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("focusin", focusEntered);
      document.removeEventListener("focusout", focusLeft);
      trigger.removeEventListener("keydown", activateClosedTrigger);
      if (openOnClick) trigger.removeEventListener("click", openNow);
      document.removeEventListener("scroll", scrolled, true);
      window.removeEventListener("resize", close);
    };
  }, [clearGraceTimer, clearOpenTimer, keyPressed, open, openNow, openOnClick, scheduleClose]);

  // While open, the safe zone covers trigger + content + the bridge between
  // them. Close only fires when the pointer leaves the safe zone; re-entering
  // it (including the bridge) cancels the pending close.
  useHoverSafeZone({
    enabled: open,
    triggerRef,
    contentRef,
    onEnterSafeZone: clearGraceTimer,
    onLeaveSafeZone: scheduleClose,
  });

  useEffect(
    () => () => {
      clearGraceTimer();
      clearOpenTimer();
    },
    [clearGraceTimer, clearOpenTimer],
  );

  const value = useMemo<HoverCardContextValue>(
    () => ({ open, layer, setTriggerRef, triggerRef, contentRef, pointerEntered, scheduleClose }),
    [open, layer, setTriggerRef, pointerEntered, scheduleClose],
  );

  return (
    <OverlayLayerProvider layer={layer}>
      <HoverCardContext.Provider value={value}>{children}</HoverCardContext.Provider>
    </OverlayLayerProvider>
  );
}

export function HoverCardTrigger({
  children,
  focusable = false,
  accessibilityLabel,
}: {
  children: ReactNode;
  focusable?: boolean;
  accessibilityLabel?: string;
}): ReactNode {
  const ctx = useContext(HoverCardContext);
  if (!ctx) return children;
  return (
    <View
      ref={ctx.setTriggerRef}
      tabIndex={focusable ? 0 : undefined}
      accessibilityRole={focusable ? "button" : undefined}
      accessibilityLabel={accessibilityLabel}
      collapsable={false}
      onPointerEnter={ctx.pointerEntered}
      onPointerLeave={ctx.scheduleClose}
    >
      {children}
    </View>
  );
}

export interface HoverCardTriggerElementProps {
  ref: (node: Element | null) => void;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
}

/**
 * The trigger wiring for an element `HoverCardTrigger` cannot wrap. Its `View` is a block, which
 * is invalid inside a paragraph, so a link in running text spreads these props onto its own inline
 * element instead. Null outside a `HoverCard` and wherever hover does not exist.
 */
export function useHoverCardTriggerProps(): HoverCardTriggerElementProps | null {
  const ctx = useContext(HoverCardContext);
  const setTriggerRef = ctx?.setTriggerRef;
  const pointerEntered = ctx?.pointerEntered;
  const scheduleClose = ctx?.scheduleClose;
  return useMemo(() => {
    if (!setTriggerRef || !pointerEntered || !scheduleClose) return null;
    return {
      // The card only ever reads the trigger as a DOM element: its box, what it contains.
      ref: (node) => setTriggerRef(node as unknown as View | null),
      onPointerEnter: pointerEntered,
      onPointerLeave: scheduleClose,
    };
  }, [setTriggerRef, pointerEntered, scheduleClose]);
}

/** A trigger from `useHoverCardTriggerProps` is a bare element with no `measureInWindow`. */
function measureTrigger(trigger: View): Promise<Rect> {
  if (typeof trigger.measureInWindow === "function") return measureElement(trigger);
  const { left, top, width, height } = (trigger as unknown as Element).getBoundingClientRect();
  return Promise.resolve({ x: left, y: top, width, height });
}

interface HoverCardContentProps {
  placement: Placement;
  /** Where the card sits along the trigger's edge. Defaults to centered. */
  align?: Alignment;
  offset?: number;
  /** Layered over the default popover surface. */
  style?: StyleProp<ViewStyle>;
  role?: Role;
  accessibilityLabel?: string;
  testID?: string;
  /** Mounted only while the card is open, so whatever it fetches runs only then. */
  children: ReactNode;
}

function stopPropagation(event: { stopPropagation: () => void }): void {
  event.stopPropagation();
}

// A React portal still bubbles events to the trigger's ancestors, and on web a press arrives as a
// click. The card is its own surface: pressing it must not press the row, message or disclosure
// its trigger happens to sit in.
const cardPressBoundary = { onClick: stopPropagation, onContextMenu: stopPropagation };

/**
 * Where an open hover card is drawn. Hover cards exist only on web, and there the overlay root is
 * the one plane above the Workspace browser: the app's own tree, portal hosts included, paints
 * below the browser, so a card that reaches into the browser pane would be hidden by the page.
 */
export function HoverCardPortal({
  layer,
  children,
}: {
  layer: number;
  children: ReactNode;
}): ReactElement {
  return createPortal(
    <View
      {...cardPressBoundary}
      pointerEvents="box-none"
      style={[styles.portalOverlay, { zIndex: layer }]}
    >
      {children}
    </View>,
    getOverlayRoot(),
  );
}

export function HoverCardContent(props: HoverCardContentProps): ReactElement | null {
  const ctx = useContext(HoverCardContext);
  if (!ctx?.open) return null;
  return (
    <HoverCardSurface
      {...props}
      layer={ctx.layer}
      triggerRef={ctx.triggerRef}
      contentRef={ctx.contentRef}
    />
  );
}

function HoverCardSurface({
  layer,
  triggerRef,
  contentRef,
  placement,
  align = "center",
  offset = 4,
  style,
  role,
  accessibilityLabel,
  testID,
  children,
}: HoverCardContentProps & {
  layer: number;
  triggerRef: RefObject<View | null>;
  contentRef: RefObject<View | null>;
}): ReactElement {
  const [triggerRect, setTriggerRect] = useState<Rect | null>(null);
  const [contentSize, setContentSize] = useState<Size | null>(null);
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!triggerRef.current) return;
    let cancelled = false;
    void measureTrigger(triggerRef.current).then((rect) => {
      if (!cancelled) setTriggerRect(rect);
      return undefined;
    });
    return () => {
      cancelled = true;
    };
  }, [triggerRef]);

  useEffect(() => {
    if (!triggerRect || !contentSize) return;
    const { width, height } = Dimensions.get("window");
    const { x, y } = computePosition({
      triggerRect,
      contentSize,
      displayArea: { x: 0, y: 0, width, height },
      placement,
      alignment: align,
      offset,
    });
    setPosition({ x, y });
  }, [align, contentSize, offset, placement, triggerRect]);

  const handleLayout = useCallback(
    (event: { nativeEvent: { layout: { width: number; height: number } } }) => {
      const { width, height } = event.nativeEvent.layout;
      setContentSize({ width, height });
    },
    [],
  );

  const frameStyle = useMemo(
    () => ({
      position: "absolute" as const,
      top: position?.y ?? -9999,
      left: position?.x ?? -9999,
    }),
    [position?.x, position?.y],
  );
  const surfaceStyle = useMemo(() => [styles.surface, style], [style]);

  return (
    <HoverCardPortal layer={layer}>
      <FloatingSurface
        ref={contentRef}
        entering={FadeIn.duration(80)}
        exiting={FadeOut.duration(80)}
        collapsable={false}
        onLayout={handleLayout}
        role={role}
        accessibilityLabel={accessibilityLabel}
        testID={testID}
        style={surfaceStyle}
        frameStyle={frameStyle}
      >
        {children}
      </FloatingSurface>
    </HoverCardPortal>
  );
}

const styles = StyleSheet.create((theme) => ({
  portalOverlay: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  surface: {
    backgroundColor: theme.colors.popover,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.borderAccent,
    borderRadius: theme.borderRadius.xl,
    ...theme.shadow.md,
    zIndex: 1000,
  },
}));
