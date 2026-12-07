import type { TextSelection } from "./collapsed-links";

const HISTORY_LIMIT = 100;
/** Each step holds the whole text, so a very large draft keeps fewer of them. */
const HISTORY_CHARACTER_LIMIT = 2_000_000;

export interface EditState {
  text: string;
  selection: TextSelection;
}

/** Typing or deleting one character at a time, each edit next to the one before, is one step. */
interface EditRun {
  kind: "insert" | "delete";
  caret: number;
}

export interface EditHistory {
  undo: EditState[];
  redo: EditState[];
  run: EditRun | null;
}

export function createEditHistory(): EditHistory {
  return { undo: [], redo: [], run: null };
}

export function clearEditHistory(history: EditHistory): void {
  history.undo = [];
  history.redo = [];
  history.run = null;
}

/**
 * A one-character insertion or deletion at the caret the edit left behind. The caret says where:
 * typing `b` before another `b` gives the same text as typing it after.
 */
function describeSingleCharacterEdit(before: EditState, after: EditState): EditRun | null {
  const caret = after.selection.start;
  if (after.selection.end !== caret) return null;
  if (after.text.length === before.text.length + 1) {
    const at = caret - 1;
    if (at < 0 || after.text[at] === "\n") return null;
    const isInsertion =
      after.text.slice(0, at) === before.text.slice(0, at) &&
      after.text.slice(caret) === before.text.slice(at);
    return isInsertion ? { kind: "insert", caret } : null;
  }
  if (after.text.length === before.text.length - 1) {
    const isDeletion =
      after.text.slice(0, caret) === before.text.slice(0, caret) &&
      after.text.slice(caret) === before.text.slice(caret + 1);
    return isDeletion ? { kind: "delete", caret } : null;
  }
  return null;
}

function isSameRun(run: EditRun | null, next: EditRun): boolean {
  if (!run || run.kind !== next.kind) return false;
  if (next.kind === "insert") return next.caret === run.caret + 1;
  // Backspace moves the caret back; forward delete leaves it where it was.
  return next.caret === run.caret - 1 || next.caret === run.caret;
}

/** Records the step from `before` to `after`, so that undo returns to `before`. */
export function recordEdit(history: EditHistory, before: EditState, after: EditState): void {
  if (before.text === after.text) return;
  const run = describeSingleCharacterEdit(before, after);
  history.redo = [];
  if (!run || !isSameRun(history.run, run)) {
    history.undo.push(before);
    let size = history.undo.reduce((total, state) => total + state.text.length, 0);
    // The step just taken always stays, however large its text.
    while (
      history.undo.length > 1 &&
      (history.undo.length > HISTORY_LIMIT || size > HISTORY_CHARACTER_LIMIT)
    ) {
      size -= history.undo.shift()?.text.length ?? 0;
    }
  }
  history.run = run;
}

export function undoEdit(history: EditHistory, current: EditState): EditState | null {
  const previous = history.undo.pop();
  if (!previous) return null;
  history.redo.push(current);
  history.run = null;
  return previous;
}

export function redoEdit(history: EditHistory, current: EditState): EditState | null {
  const next = history.redo.pop();
  if (!next) return null;
  history.undo.push(current);
  history.run = null;
  return next;
}
