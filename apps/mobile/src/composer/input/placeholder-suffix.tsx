import type { ReactNode } from "react";

export interface PlaceholderSuffixProps {
  /** The editor's textarea, whose placeholder the suffix follows. */
  textArea: HTMLElement | null;
  /** What the textarea shows as its placeholder now. */
  placeholder: string;
  /** Decorative: hidden from screen readers and from the pointer. */
  children: ReactNode;
}

/** A native input draws its placeholder where the app cannot find its last character. */
export function PlaceholderSuffix(_props: PlaceholderSuffixProps): null {
  return null;
}
