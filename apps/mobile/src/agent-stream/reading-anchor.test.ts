import { describe, expect, it } from "vitest";
import { applyReadingAnchorCorrection, createReadingAnchor } from "./reading-anchor";

describe("reading anchor", () => {
  const rows = [
    { id: "above", top: 0, height: 500 },
    { id: "reading", top: 500, height: 500 },
    { id: "below", top: 1000, height: 500 },
  ];

  it("reports only the scroll movement the browser accepts at a boundary", () => {
    let offset = 90;
    const viewport = {
      get scrollTop() {
        return offset;
      },
      set scrollTop(top: number) {
        offset = Math.min(top, 100);
      },
    };
    expect(applyReadingAnchorCorrection(viewport, 114)).toBe(100);
    expect(applyReadingAnchorCorrection(viewport, 124)).toBeNull();
    expect(applyReadingAnchorCorrection(viewport, 76)).toBe(76);
  });

  it("preserves wheel movement during an asynchronous prepend", () => {
    const anchor = createReadingAnchor();
    anchor.reconcile(600, rows);
    expect(
      anchor.reconcile(
        440,
        rows.map((row) => ({ id: row.id, height: row.height, top: row.top + 2000 })),
      ),
    ).toBe(2440);
    expect(
      anchor.reconcile(
        2280,
        rows.map((row) => ({ id: row.id, height: row.height, top: row.top + 2000 })),
      ),
    ).toBe(2280);
  });

  it("ignores growth below the reader and compensates growth above", () => {
    const anchor = createReadingAnchor();
    anchor.reconcile(600, rows);
    expect(anchor.reconcile(600, [rows[0]!, rows[1]!, { ...rows[2]!, height: 2000 }])).toBe(600);
    expect(
      anchor.reconcile(600, [
        { ...rows[0]!, height: 1000 },
        { ...rows[1]!, top: 1000 },
        { ...rows[2]!, top: 1500 },
      ]),
    ).toBe(1100);
  });

  it("leaves expansion of the row being read in place", () => {
    const anchor = createReadingAnchor();
    anchor.reconcile(600, rows);
    expect(
      anchor.reconcile(600, [rows[0]!, { ...rows[1]!, height: 1000 }, { ...rows[2]!, top: 1500 }]),
    ).toBe(600);
  });

  it("keeps the existing reader through prepend measurements until the user scrolls", () => {
    const anchor = createReadingAnchor();
    anchor.reconcile(0, [{ id: "reading", top: 48, height: 100 }]);
    const prepended = [
      { id: "new", top: 2000, height: 57 },
      { id: "reading", top: 2057, height: 100 },
    ];
    expect(anchor.reconcile(0, prepended)).toBe(2009);
    expect(anchor.getRowId()).toBe("reading");
    const measured = [
      { id: "new", top: 2000, height: 100 },
      { id: "reading", top: 2100, height: 100 },
    ];
    expect(anchor.reconcile(2009, measured)).toBe(2052);
    expect(anchor.getRowId()).toBe("reading");
    expect(anchor.reconcile(2000, measured, true)).toBe(2000);
    expect(anchor.getRowId()).toBe("new");
  });

  it("retains the reader while the virtualizer initializes its mounted range", () => {
    const anchor = createReadingAnchor();
    anchor.reconcile(600, rows);
    anchor.reconcile(600, [rows[2]!]);
    expect(anchor.getRowId()).toBe("reading");
    expect(
      anchor.reconcile(
        600,
        rows.map((row) => ({ ...row, top: row.top + 2000 })),
      ),
    ).toBe(2600);
  });

  describe("when the row being read leaves the timeline", () => {
    // The reader is at the top of the loaded history, on a tool-call run. An older page
    // adds the run's earlier calls, and the run's row takes the id of its new first call.
    const loaded = [
      { id: "run-from-call-20", top: 48, height: 40 },
      { id: "answer", top: 88, height: 900 },
      { id: "prompt", top: 988, height: 60 },
    ];
    const prepended = [
      { id: "older-answer", top: 48, height: 1000 },
      { id: "run-from-call-1", top: 1048, height: 40 },
      { id: "answer", top: 1088, height: 900 },
      { id: "prompt", top: 1988, height: 60 },
    ];

    it("holds the reader by the row below it", () => {
      let timeline = loaded;
      const anchor = createReadingAnchor((id) => timeline.some((row) => row.id === id));
      anchor.reconcile(0, loaded);
      anchor.scroll(0);
      expect(anchor.getRowId()).toBe("run-from-call-20");

      timeline = prepended;
      expect(anchor.getRowId()).toBe("answer");
      expect(anchor.project(0, { id: "answer", top: 1088 })).toBe(1000);
      expect(anchor.reconcile(0, prepended)).toBe(1000);
      expect(anchor.getRowId()).toBe("answer");
    });

    it("waits for the row below it to mount", () => {
      let timeline = loaded;
      const anchor = createReadingAnchor((id) => timeline.some((row) => row.id === id));
      anchor.reconcile(0, loaded);

      timeline = prepended;
      expect(anchor.reconcile(0, [prepended[0]!])).toBe(0);
      expect(anchor.reconcile(0, prepended)).toBe(1000);
    });

    it("adopts the row at the reading line once every row it held has left", () => {
      let timeline = loaded;
      const anchor = createReadingAnchor((id) => timeline.some((row) => row.id === id));
      anchor.reconcile(0, loaded);

      const replaced = [
        { id: "other-prompt", top: 48, height: 60 },
        { id: "other-answer", top: 108, height: 900 },
      ];
      timeline = replaced;
      expect(anchor.getRowId()).toBeNull();
      expect(anchor.reconcile(0, replaced)).toBe(0);
      expect(anchor.getRowId()).toBe("other-prompt");
    });
  });

  it("projects a prepend range without consuming the correction before layout commits", () => {
    const anchor = createReadingAnchor();
    anchor.reconcile(600, rows);
    expect(anchor.project(440, { id: "reading", top: 2500 })).toBe(2440);
    expect(anchor.project(440, { id: "reading", top: 2500 })).toBe(2440);
    expect(
      anchor.reconcile(
        440,
        rows.map((row) => ({ ...row, top: row.top + 2000 })),
        true,
      ),
    ).toBe(2440);
    expect(anchor.getRowId()).toBe("above");
  });

  it("repicks from user movement before applying a simultaneous layout correction", () => {
    const anchor = createReadingAnchor();
    anchor.reconcile(600, rows);
    anchor.scroll(440);
    expect(anchor.getRowId()).toBe("above");
    expect(
      anchor.reconcile(
        440,
        rows.map((row) => ({ ...row, top: row.top + 2000 })),
      ),
    ).toBe(2440);
    expect(anchor.getRowId()).toBe("above");
  });

  it("releases the old reading position for explicit navigation", () => {
    const anchor = createReadingAnchor();
    anchor.reconcile(600, rows);
    anchor.reset();
    expect(anchor.getRowId()).toBeNull();
    expect(
      anchor.reconcile(
        0,
        rows.map((row) => ({ id: row.id, height: row.height, top: row.top + 2000 })),
      ),
    ).toBe(0);
  });
});
