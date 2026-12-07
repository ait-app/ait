import type { EditingTextInputHandle, EditingTextInputProps } from "@/components/ui/text-input";
import type { TextSelection } from "./collapsed-links";

export interface LinkTextInputProps extends EditingTextInputProps {
  /** Fixed for a mounted editor: its text is either shown collapsed or it is not. */
  collapseLongUrls: boolean;
}

export interface LinkTextInputHandle extends EditingTextInputHandle {
  /**
   * The full text and caret as the editor has them now, read without publishing a pending edit.
   * Absent where the platform's input does not expose its caret.
   */
  getSnapshot?(): { text: string; selection: TextSelection };
}
