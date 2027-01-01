interface RowGeometry {
  id: string;
  top: number;
  height: number;
}

// A row must clear the reading line before the next row takes ownership.
const READING_POSITION_OFFSET_PX = 8;

// The virtualizer needs the offset the browser accepted. At a scroll boundary
// the requested correction can be clamped to the current position.
export function applyReadingAnchorCorrection(
  viewport: Pick<HTMLElement, "scrollTop">,
  correctedTop: number,
): number | null {
  const previousTop = viewport.scrollTop;
  if (Math.abs(correctedTop - previousTop) <= 0.5) return null;
  viewport.scrollTop = correctedTop;
  const appliedTop = viewport.scrollTop;
  return appliedTop === previousTop ? null : appliedTop;
}

// Content coordinates survive user scrolling. Layout commits replace the geometry;
// scroll events reuse it, without another DOM measurement pass.
//
// The row being read can leave the timeline while its content stays: an older page
// that extends a tool-call run gives the run's row a new id. The rows below then hold
// the reader. `rowExists` tells a row that has left from one that is only unmounted.
export function createReadingAnchor(rowExists: (id: string) => boolean = () => true) {
  // The row being read, then the rows below it, at the positions they had when the
  // reader was last placed.
  let held: readonly RowGeometry[] = [];
  let geometry: readonly RowGeometry[] = [];
  const readingRowIndex = (scrollTop: number) =>
    geometry.findIndex((row) => row.top + row.height > scrollTop + READING_POSITION_OFFSET_PX);
  const anchor = () => held.find((row) => rowExists(row.id));
  const project = (scrollTop: number, row: Pick<RowGeometry, "id" | "top"> | undefined) => {
    const from = anchor();
    return scrollTop + (from && row?.id === from.id ? row.top - from.top : 0);
  };
  return {
    getRowId: () => anchor()?.id ?? null,
    getReadingRowId: (scrollTop: number) =>
      (geometry[readingRowIndex(scrollTop)] ?? geometry.at(-1))?.id ?? null,
    project,
    reset() {
      held = [];
    },
    scroll(scrollTop: number) {
      const index = readingRowIndex(scrollTop);
      held = index < 0 ? [] : geometry.slice(index);
    },
    reconcile(scrollTop: number, rows: readonly RowGeometry[], userScrolled = false): number {
      geometry = rows;
      const from = anchor();
      const previousIndex = from ? rows.findIndex((row) => row.id === from.id) : -1;
      // The first virtualized commit can precede its mounted range. Keep the
      // pinned reader until it mounts, rather than adopting an unrelated row.
      if (from && previousIndex < 0 && !userScrolled) return scrollTop;
      const correctedTop = project(scrollTop, rows[previousIndex]);
      // A prepend can expose the bottom of an estimated row above the reader.
      // Do not transfer ownership to it until the user moves the reading position.
      const index =
        previousIndex >= 0 && !userScrolled ? previousIndex : readingRowIndex(correctedTop);
      held = index < 0 ? [] : rows.slice(index);
      return correctedTop;
    },
  };
}
