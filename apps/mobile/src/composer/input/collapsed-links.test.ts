import { describe, expect, it } from "vitest";
import {
  applyDisplayChange,
  collapseLongUrls,
  findDisplayLinks,
  toDisplayOffset,
  toDisplaySelection,
  toTextOffset,
  toTextSelection,
} from "./collapsed-links";

const HEAD = "https://example.com/reports/2026";
const MIDDLE = "/quarter-4/regional/sales-by-team";
const TAIL = "/summary.html#q4";
const URL = `${HEAD}${MIDDLE}${TAIL}`;
const SHORT = `${HEAD}…${TAIL}`;

describe("collapseLongUrls", () => {
  it("keeps text without a long URL as it is", () => {
    const text = "see https://example.com/a and http://example.com/b";
    expect(collapseLongUrls(text)).toEqual({ text, display: text, hidden: [] });
  });

  it("leaves a URL of 64 characters whole and collapses one of 65", () => {
    const atLimit = `https://example.com/${"a".repeat(44)}`;
    expect(atLimit).toHaveLength(64);
    expect(collapseLongUrls(atLimit).display).toBe(atLimit);
    const display = collapseLongUrls(`${atLimit}b`).display;
    expect(display).toBe(`${atLimit.slice(0, 32)}…${"a".repeat(15)}b`);
  });

  it("shows the first 32 and last 16 characters of each long URL", () => {
    const view = collapseLongUrls(`compare ${URL} with ${URL}?v=2 please`);
    expect(view.display).toBe(`compare ${SHORT} with ${HEAD}…mary.html#q4?v=2 please`);
    expect(view.hidden).toEqual([
      { index: 40, content: MIDDLE },
      { index: 95, content: `${MIDDLE}/sum` },
    ]);
  });

  it("ends a URL at the first character that is not ASCII URL text", () => {
    expect(collapseLongUrls(`看${URL}这个页面`).display).toBe(`看${SHORT}这个页面`);
    expect(collapseLongUrls(`<${URL}>`).display).toBe(`<${SHORT}>`);
  });

  it("matches the scheme in any case", () => {
    expect(collapseLongUrls(URL.replace("https", "HTTPS")).display).toBe(
      SHORT.replace("https", "HTTPS"),
    );
  });
});

describe("offsets", () => {
  const view = collapseLongUrls(`a ${URL} b ${URL} c`);
  const firstEllipsis = 2 + HEAD.length;
  const secondEllipsis = firstEllipsis + 1 + TAIL.length + 3 + HEAD.length;

  it("maps a display caret to the full text on either side of each ellipsis", () => {
    expect(toTextOffset(view, 0)).toBe(0);
    expect(toTextOffset(view, firstEllipsis)).toBe(firstEllipsis);
    expect(toTextOffset(view, firstEllipsis + 1)).toBe(firstEllipsis + MIDDLE.length);
    expect(toTextOffset(view, secondEllipsis + 1)).toBe(secondEllipsis + 2 * MIDDLE.length - 1);
    expect(toTextOffset(view, view.display.length)).toBe(view.text.length);
  });

  it("maps a full-text caret back, and a caret in a hidden middle to its nearer side", () => {
    for (const offset of [0, firstEllipsis, firstEllipsis + 1, secondEllipsis + 1]) {
      expect(toDisplayOffset(view, toTextOffset(view, offset))).toBe(offset);
    }
    expect(toDisplayOffset(view, view.text.length)).toBe(view.display.length);
    expect(toDisplayOffset(view, firstEllipsis + 3)).toBe(firstEllipsis);
    expect(toDisplayOffset(view, firstEllipsis + MIDDLE.length - 3)).toBe(firstEllipsis + 1);
  });

  it("maps both ends of a selection", () => {
    const display = { start: 2, end: 2 + SHORT.length };
    const text = { start: 2, end: 2 + URL.length };
    expect(toTextSelection(view, display)).toEqual(text);
    expect(toDisplaySelection(view, text)).toEqual(display);
  });
});

describe("applyDisplayChange", () => {
  const view = collapseLongUrls(`read ${URL} now`);

  it("returns the same view when the display did not change", () => {
    expect(applyDisplayChange(view, view.display)).toBe(view);
  });

  it("keeps the hidden middle when text is typed before or after the URL", () => {
    expect(applyDisplayChange(view, `please read ${SHORT} now`).text).toBe(
      `please read ${URL} now`,
    );
    expect(applyDisplayChange(view, `read ${SHORT} right now`).text).toBe(`read ${URL} right now`);
  });

  it("applies an edit in the visible head or tail to the URL itself", () => {
    const tailEdit = applyDisplayChange(view, `read ${SHORT}-v2 now`);
    expect(tailEdit.text).toBe(`read ${URL}-v2 now`);
    const headEdit = applyDisplayChange(view, `read ${SHORT.replace("example", "sample")} now`);
    expect(headEdit.text).toBe(`read ${URL.replace("example", "sample")} now`);
    // The editor still holds what was typed; the caller decides when to show it collapsed again.
    expect(tailEdit.display).toBe(`read ${SHORT}-v2 now`);
    expect(collapseLongUrls(tailEdit.text).display).not.toBe(tailEdit.display);
  });

  it("removes the hidden middle with its ellipsis", () => {
    expect(applyDisplayChange(view, "read  now").text).toBe("read  now");
    expect(applyDisplayChange(view, `read ${HEAD}${TAIL} now`).text).toBe(
      `read ${HEAD}${TAIL} now`,
    );
    expect(applyDisplayChange(view, "").text).toBe("");
  });

  it("keeps each URL's own middle when one of two is removed", () => {
    const other = URL.replace("quarter-4", "quarter-3");
    const both = collapseLongUrls(`${URL} ${other}`);
    expect(both.display).toBe(`${SHORT} ${SHORT}`);
    expect(applyDisplayChange(both, SHORT).text).toBe(URL);
    expect(applyDisplayChange(both, ` ${SHORT}`).text).toBe(` ${other}`);
  });

  it("uses the caret to tell which of two URLs that look the same was removed", () => {
    const other = URL.replace("quarter-4", "quarter-3");
    const both = collapseLongUrls(`${URL} ${other}`);
    // Either removal leaves one short form on screen.
    expect(applyDisplayChange(both, SHORT, 0).text).toBe(other);
    expect(applyDisplayChange(both, SHORT, SHORT.length).text).toBe(URL);
    expect(applyDisplayChange(both, SHORT).text).toBe(URL);

    const three = collapseLongUrls(`${URL} ${other} ${URL}`);
    expect(applyDisplayChange(three, `${SHORT} ${SHORT}`, SHORT.length + 1).text).toBe(
      `${URL} ${URL}`,
    );
  });

  it("ignores a caret that is not where the edit ended", () => {
    // A correction made elsewhere while the caret stays at the end of the text.
    expect(applyDisplayChange(view, `Read ${SHORT} now`, `Read ${SHORT} now`.length).text).toBe(
      `Read ${URL} now`,
    );
    expect(applyDisplayChange(view, `read ${SHORT} now!`, 0).text).toBe(`read ${URL} now!`);
    const repeated = applyDisplayChange(collapseLongUrls("aaa"), "aaaa", 1);
    expect(repeated.text).toBe("aaaa");
  });

  it("keeps the hidden middle when an edit moves or re-cases its ellipsis", () => {
    // Transposing the characters around the caret, just after and just before the ellipsis.
    const after = applyDisplayChange(view, `read ${HEAD}/…summary.html#q4 now`);
    expect(after.text).toBe(`read ${HEAD}/${MIDDLE}summary.html#q4 now`);
    const before = applyDisplayChange(view, `read ${HEAD.slice(0, -1)}…6${TAIL} now`);
    expect(before.text).toBe(`read ${HEAD.slice(0, -1)}${MIDDLE}6${TAIL} now`);

    const upper = applyDisplayChange(collapseLongUrls(URL), SHORT.toUpperCase());
    expect(upper.text).toBe(`${HEAD.toUpperCase()}${MIDDLE}${TAIL.toUpperCase()}`);

    const other = URL.replace("quarter-4", "quarter-3");
    const both = collapseLongUrls(`${URL} ${other}`);
    expect(applyDisplayChange(both, `${SHORT} ${SHORT}`.toUpperCase()).text).toBe(
      `${HEAD.toUpperCase()}${MIDDLE}${TAIL.toUpperCase()} ${HEAD.toUpperCase()}${MIDDLE.replace("4", "3")}${TAIL.toUpperCase()}`,
    );
  });

  it("keeps a typed ellipsis plain and the URL whole when both are re-cased", () => {
    const typed = collapseLongUrls(`wait… see ${URL}`);
    expect(applyDisplayChange(typed, `WAIT… SEE ${SHORT.toUpperCase()}`).text).toBe(
      `WAIT… SEE ${HEAD.toUpperCase()}${MIDDLE}${TAIL.toUpperCase()}`,
    );
  });

  it("keeps the hidden middle when re-casing changes the length of the text", () => {
    const german = collapseLongUrls(`Straße ${URL}`);
    expect(applyDisplayChange(german, `STRASSE ${SHORT.toUpperCase()}`).text).toBe(
      `STRASSE ${HEAD.toUpperCase()}${MIDDLE}${TAIL.toUpperCase()}`,
    );
    const turkish = collapseLongUrls(`İ ${URL}`);
    expect(applyDisplayChange(turkish, `${"İ".toLowerCase()} ${SHORT}`).text).toBe(
      `${"İ".toLowerCase()} ${URL}`,
    );
  });

  it("does not give a hidden middle to an ellipsis in text that replaced the URL", () => {
    const pasted = applyDisplayChange(view, "wait… what");
    expect(pasted.text).toBe("wait… what");
    expect(pasted.hidden).toEqual([]);
    const sameLength = `x${"…".padEnd(SHORT.length - 1, "y")}`;
    expect(applyDisplayChange(collapseLongUrls(URL), sameLength).text).toBe(sameLength);
  });

  it("treats an ellipsis the edit put in as a plain character", () => {
    const pasted = applyDisplayChange(collapseLongUrls("a"), `a ${SHORT}`);
    expect(pasted.text).toBe(`a ${SHORT}`);
    expect(pasted.hidden).toEqual([]);
  });

  it("moves hidden text after the edit along with its ellipsis", () => {
    const next = applyDisplayChange(view, `go read ${SHORT} now`);
    expect(next.hidden).toEqual([{ index: 8 + HEAD.length, content: MIDDLE }]);
    expect(toTextOffset(next, next.display.length)).toBe(next.text.length);
  });
});

describe("findDisplayLinks", () => {
  it("marks a collapsed URL from its head to its tail, ellipsis included", () => {
    const view = collapseLongUrls(`read ${URL}, then https://a.io/b.`);
    const links = findDisplayLinks(view);
    expect(links.map((link) => view.display.slice(link.start, link.end))).toEqual([
      SHORT,
      "https://a.io/b",
    ]);
  });

  it("marks nothing in text without a URL", () => {
    expect(findDisplayLinks(collapseLongUrls("no links here"))).toEqual([]);
  });
});
