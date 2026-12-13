import type { Theme } from "@/styles/theme";
import type { EditingTextInputProps } from "@/components/ui/text-input";

export interface LinkTextInputProps extends EditingTextInputProps {
  /** Enable the highlight layer for chat drafts, including links and Markdown. */
  marksLinks: boolean;
  /** The colour of each URL's text, where the platform's input can mark one. */
  linkColor?: string;
  /** Painted behind each URL where the platform's input can mark one. */
  linkChipColor?: string;
  syntaxColors?: Theme["colors"]["syntax"];
}
