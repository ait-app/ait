import type { EditingTextInputProps } from "@/components/ui/text-input";

export interface LinkTextInputProps extends EditingTextInputProps {
  /** Fixed for a mounted editor: its text is either prose, where a URL is a link, or it is not. */
  marksLinks: boolean;
  /** The colour of each URL's text, where the platform's input can mark one. */
  linkColor?: string;
  /** Painted behind each URL where the platform's input can mark one. */
  linkChipColor?: string;
}
