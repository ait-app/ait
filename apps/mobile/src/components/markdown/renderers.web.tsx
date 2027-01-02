import { Text } from "react-native";
import {
  forwardRef,
  useCallback,
  useMemo,
  useState,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from "react";
import type {
  CodeBlockRendererProps,
  LinkRendererProps,
  MarkdownRenderers,
} from "react-native-enriched-markdown";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useAssistantFileLinkEnvironment, useFileLink } from "@/assistant-file-links";
import { HoverCard, HoverCardContent, useHoverCardTriggerProps } from "@/components/ui/hover-card";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import {
  ForgeLinkCard,
  ForgeLinkStateIcon,
  isForgeReferenceLink,
  useForgeLinkLookup,
  useForgeLinkTarget,
  type ForgeLinkTarget,
} from "@/git/forge-link-card";
import { HighlightedCodeBlock } from "@/components/highlighted-code-block";
import type { Theme } from "@/styles/theme";
import { MermaidFence } from "./fence/mermaid";
import { markdownLinkSource } from "./source";

// The library styles inline code with `direction: ltr; unicode-bidi: embed`. Chromium then gives
// no line break between closing CJK punctuation and the code after it, so "`a`、`b`、`c`" is one
// unbreakable run that overflows the pane. The embedding only changes how code sits next to
// right-to-left text, and an inline style can be overridden from a style sheet only this way.
const INLINE_CODE_WRAP_STYLE_ID = "ait-markdown-inline-code-wrap";
if (typeof document !== "undefined" && !document.getElementById(INLINE_CODE_WRAP_STYLE_ID)) {
  const style = document.createElement("style");
  style.id = INLINE_CODE_WRAP_STYLE_ID;
  style.textContent = ".enrm-text code { unicode-bidi: normal !important; }";
  document.head.append(style);
}

const ThemedCodeBlock = withUnistyles(HighlightedCodeBlock);
const codeStyle = (theme: Theme) => ({
  inheritedStyles: {
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.code,
  },
  textStyle: { backgroundColor: theme.colors.surface2, padding: 12, borderRadius: 8 },
});
function WebCodeBlock({ code, language }: CodeBlockRendererProps) {
  if (language?.toLowerCase() === "mermaid") return <MermaidFence code={code} />;
  return <ThemedCodeBlock code={code} language={language} uniProps={codeStyle} />;
}

// The library styles links inline, so a stylesheet :hover rule cannot underline them.
const LINK_HOVER_STYLE = { textDecoration: "underline" } as const;

function WebLink(props: LinkRendererProps) {
  const { serverId, workspaceRoot } = useAssistantFileLinkEnvironment();
  // Only links shaped like an issue or change request look anything up: each one watches the
  // workspace's status and, once it resolves, asks the forge, which is not worth paying for on
  // every link in a message.
  if (serverId && workspaceRoot && isForgeReferenceLink(props.link.url)) {
    return <ForgeReferenceLink {...props} serverId={serverId} cwd={workspaceRoot} />;
  }
  return <MarkdownLink {...props} />;
}

function MarkdownLink({
  link,
  anchorProps,
  children,
  leading,
}: LinkRendererProps & { leading?: ReactNode }) {
  const { tooltipPath, onHoverIn } = useFileLink(markdownLinkSource(link.url, link.sourceType));
  const [hovered, setHovered] = useState(false);
  const handleMouseEnter = useCallback(() => setHovered(true), []);
  const handleMouseLeave = useCallback(() => setHovered(false), []);
  const anchorStyle = useMemo(
    () => ({
      ...anchorProps.style,
      overflowWrap: "anywhere" as const,
      ...(hovered ? LINK_HOVER_STYLE : null),
    }),
    [anchorProps.style, hovered],
  );
  return (
    <Tooltip delayDuration={400}>
      <TooltipTrigger asChild onHoverIn={onHoverIn}>
        <InlineLinkTrigger>
          <a
            {...anchorProps}
            data-paseo-markdown-unwrap={
              link.sourceType === "inline-code" || link.sourceType === "text" ? "true" : undefined
            }
            style={anchorStyle}
            onMouseEnter={handleMouseEnter}
            onMouseLeave={handleMouseLeave}
          >
            {leading}
            {children}
          </a>
        </InlineLinkTrigger>
      </TooltipTrigger>
      {tooltipPath ? (
        <TooltipContent side="top" align="start" maxWidth={520}>
          <Text selectable={false} style={styles.tooltipPath}>
            {tooltipPath}
          </Text>
        </TooltipContent>
      ) : null}
    </Tooltip>
  );
}

/**
 * A link to an issue or change request. When it belongs to the workspace's repository, whatever
 * its text says, it carries the item's state in front of its text and shows what it points at
 * while the pointer rests on it. A link to another repository stays an ordinary link: forge
 * search only reaches the workspace's own.
 */
function ForgeReferenceLink({
  serverId,
  cwd,
  ...props
}: LinkRendererProps & { serverId: string; cwd: string }): ReactElement {
  const target = useForgeLinkTarget(props.link.url, { serverId, cwd });
  return target ? <ResolvedForgeLink {...props} target={target} /> : <MarkdownLink {...props} />;
}

/** Long enough that a pointer crossing the text on its way elsewhere opens nothing. */
const FORGE_LINK_CARD_DELAY_MS = 350;
const FORGE_LINK_ICON_SIZE = 14;

function ResolvedForgeLink({
  target,
  ...props
}: LinkRendererProps & { target: ForgeLinkTarget }): ReactElement {
  const { details } = useForgeLinkLookup(target);
  const icon = (
    <span
      style={FORGE_LINK_ICON_STYLE}
      data-testid="forge-link-state-icon"
      data-state={details?.state ?? "unknown"}
    >
      <ForgeLinkStateIcon
        kind={target.forgeRef.kind}
        details={details}
        size={FORGE_LINK_ICON_SIZE}
      />
    </span>
  );
  return (
    <HoverCard openDelayMs={FORGE_LINK_CARD_DELAY_MS}>
      <ForgeLinkHoverTrigger>
        <MarkdownLink {...props} leading={icon} />
      </ForgeLinkHoverTrigger>
      <HoverCardContent placement="bottom" align="start" offset={6} testID="forge-link-hover-card">
        <ForgeLinkCard {...target} />
      </HoverCardContent>
    </HoverCard>
  );
}

// Sits on the text's baseline like a glyph; its margin keeps the hover underline off the gap.
const FORGE_LINK_ICON_STYLE = {
  display: "inline-flex",
  verticalAlign: "-2px",
  marginRight: 3,
} as const;

// `HoverCardTrigger` renders a View, and a div is invalid inside the library's prose paragraphs.
function ForgeLinkHoverTrigger({ children }: { children: ReactNode }): ReactElement {
  const triggerProps = useHoverCardTriggerProps();
  return <span {...triggerProps}>{children}</span>;
}
// TooltipTrigger also supplies native Pressable handlers; forward only DOM events.
// A View renders a div, which is invalid inside the library's prose paragraphs.
// Its press handler closes the tooltip: a click opens the file in another tab, which hides
// this message without a mouseleave, so without it the tooltip would stay on screen.
// It runs in the capture phase so the anchor's own click handling cannot keep it from closing.
type InlineLinkTriggerProps = ComponentProps<"span"> & { onPress?: (event: unknown) => void };
const InlineLinkTrigger = forwardRef<HTMLSpanElement, InlineLinkTriggerProps>(
  function InlineLinkTrigger(
    { children, onMouseEnter, onMouseLeave, onFocus, onBlur, onPress },
    ref,
  ) {
    return (
      <span
        ref={ref}
        onMouseEnter={onMouseEnter}
        onMouseLeave={onMouseLeave}
        onFocus={onFocus}
        onBlur={onBlur}
        onClickCapture={onPress}
      >
        {children}
      </span>
    );
  },
);
const styles = StyleSheet.create((theme) => ({
  tooltipPath: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.normal,
  },
}));

export const WEB_RENDERERS: MarkdownRenderers = { codeBlock: WebCodeBlock, link: WebLink };

const githubCodeStyle = (theme: Theme) => ({
  ...codeStyle(theme),
  inheritedStyles: { ...codeStyle(theme).inheritedStyles, fontSize: 12, lineHeight: 18 },
  diffColors: { added: theme.colors.statusSuccess, removed: theme.colors.statusDanger },
});
function GithubCodeBlock({ code, language }: CodeBlockRendererProps) {
  if (language?.toLowerCase() === "mermaid") return <MermaidFence code={code} />;
  return <ThemedCodeBlock code={code} language={language} uniProps={githubCodeStyle} />;
}
export const GITHUB_RENDERERS: MarkdownRenderers = { ...WEB_RENDERERS, codeBlock: GithubCodeBlock };
