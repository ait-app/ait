import { describe, expect, it } from "vitest";
import {
  clearEditHistory,
  createEditHistory,
  recordEdit,
  redoEdit,
  undoEdit,
  type EditHistory,
  type EditState,
} from "./edit-history";

function at(text: string, caret = text.length): EditState {
  return { text, selection: { start: caret, end: caret } };
}

type Step = string | readonly [text: string, caret: number];

/** Records each step as an edit of the one before it, the caret at the end unless given. */
function edit(history: EditHistory, steps: readonly Step[]): EditState {
  const states = steps.map((step) => (typeof step === "string" ? at(step) : at(step[0], step[1])));
  for (let index = 1; index < states.length; index += 1) {
    recordEdit(history, states[index - 1], states[index]);
  }
  return states[states.length - 1];
}

describe("edit history", () => {
  it("undoes a run of typed characters in one step and redoes it", () => {
    const history = createEditHistory();
    const typed = edit(history, ["", "h", "hi", "hi!"]);
    const undone = undoEdit(history, typed);
    expect(undone).toEqual(at(""));
    expect(redoEdit(history, at(""))).toEqual(typed);
    expect(undoEdit(history, typed)).toEqual(at(""));
    expect(undoEdit(history, at(""))).toBeNull();
  });

  it("starts a new step at a newline, a paste and a caret move", () => {
    const history = createEditHistory();
    const state = edit(history, [
      "",
      "a",
      "ab",
      "ab\n",
      "ab\nc",
      "ab\nc pasted text",
      "ab\nc pasted text!",
    ]);
    expect(undoEdit(history, state)?.text).toBe("ab\nc pasted text");
    expect(undoEdit(history, at("ab\nc pasted text"))?.text).toBe("ab\nc");
    expect(undoEdit(history, at("ab\nc"))?.text).toBe("ab\n");
    expect(undoEdit(history, at("ab\n"))?.text).toBe("ab");
    expect(undoEdit(history, at("ab"))?.text).toBe("");

    const moved = createEditHistory();
    edit(moved, ["", "a", "ab", ["xab", 1]]);
    expect(undoEdit(moved, at("xab"))?.text).toBe("ab");
  });

  it("undoes a run of backspaces or forward deletes in one step", () => {
    const backspaces = createEditHistory();
    edit(backspaces, ["abcd", "abc", "ab", "a"]);
    expect(undoEdit(backspaces, at("a"))?.text).toBe("abcd");

    const forward = createEditHistory();
    edit(forward, [
      ["abcd", 0],
      ["bcd", 0],
      ["cd", 0],
    ]);
    expect(undoEdit(forward, at("cd"))?.text).toBe("abcd");
  });

  it("separates typing from deleting and deletions that are apart", () => {
    const history = createEditHistory();
    edit(history, ["", "a", "ab", "a", "ax"]);
    expect(undoEdit(history, at("ax"))?.text).toBe("a");
    expect(undoEdit(history, at("a"))?.text).toBe("ab");
    expect(undoEdit(history, at("ab"))?.text).toBe("");

    const apart = createEditHistory();
    edit(apart, ["abcdef", "abcde", ["bcde", 0]]);
    expect(undoEdit(apart, at("bcde"))?.text).toBe("abcde");
  });

  it("follows the caret where the typed character equals its neighbour", () => {
    const run = createEditHistory();
    edit(run, [
      ["ab", 1],
      ["abb", 2],
      ["abcb", 3],
    ]);
    expect(undoEdit(run, at("abcb"))?.text).toBe("ab");

    const apart = createEditHistory();
    edit(apart, [
      ["ba", 0],
      ["bba", 1],
      ["bbxa", 3],
    ]);
    expect(undoEdit(apart, at("bbxa"))?.text).toBe("bba");
  });

  it("makes its own step of an edit that is not at the caret or leaves a selection", () => {
    const history = createEditHistory();
    recordEdit(history, at("ab"), at("abc", 0));
    recordEdit(history, at("abc", 0), { text: "abcd", selection: { start: 0, end: 4 } });
    recordEdit(history, at("abcd"), at("abc", 1));
    expect(undoEdit(history, at("abc"))?.text).toBe("abcd");
    expect(undoEdit(history, at("abcd"))?.text).toBe("abc");
    expect(undoEdit(history, at("abc"))?.text).toBe("ab");
  });

  it("restores the caret the edit started from", () => {
    const history = createEditHistory();
    recordEdit(history, at("hello world", 5), at("hello, world", 6));
    expect(undoEdit(history, at("hello, world", 6))).toEqual(at("hello world", 5));
  });

  it("ignores a change that leaves the text as it was", () => {
    const history = createEditHistory();
    recordEdit(history, at("same", 1), at("same", 3));
    expect(undoEdit(history, at("same"))).toBeNull();
  });

  it("drops redo once a new edit is made", () => {
    const history = createEditHistory();
    edit(history, ["", "one two"]);
    expect(undoEdit(history, at("one two"))?.text).toBe("");
    recordEdit(history, at(""), at("three four"));
    expect(redoEdit(history, at("three four"))).toBeNull();
  });

  it("keeps the newest 100 steps", () => {
    const history = createEditHistory();
    const texts = Array.from({ length: 103 }, (_, index) => `paste ${index} `.repeat(index));
    let state = edit(history, texts);
    let steps = 0;
    for (let previous = undoEdit(history, state); previous; previous = undoEdit(history, state)) {
      state = previous;
      steps += 1;
    }
    expect(steps).toBe(100);
    expect(state.text).toBe(texts[2]);
  });

  it("keeps fewer steps of a very large text", () => {
    const history = createEditHistory();
    const large = "x".repeat(900_000);
    const state = edit(history, [large, `${large} one`, `${large} one two`, `${large} one two 3`]);
    expect(undoEdit(history, state)?.text).toBe(`${large} one two`);
    expect(undoEdit(history, at(`${large} one two`))?.text).toBe(`${large} one`);
    expect(undoEdit(history, at(`${large} one`))).toBeNull();

    const huge = "x".repeat(2_100_000);
    edit(history, [huge, `${huge} one`, `${huge} one two`]);
    expect(undoEdit(history, at(`${huge} one two`))?.text).toBe(`${huge} one`);
    expect(undoEdit(history, at(`${huge} one`))).toBeNull();
  });

  it("forgets everything when cleared", () => {
    const history = createEditHistory();
    edit(history, ["", "one two"]);
    undoEdit(history, at("one two"));
    edit(history, ["", "a", "ab"]);
    clearEditHistory(history);
    expect(undoEdit(history, at("ab"))).toBeNull();
    expect(redoEdit(history, at("ab"))).toBeNull();
    // A cleared run does not swallow the next typed character.
    recordEdit(history, at("ab"), at("abc"));
    expect(undoEdit(history, at("abc"))?.text).toBe("ab");
  });
});
