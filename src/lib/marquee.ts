import type { Entry } from "./api";

export type Layout =
  | { kind: "rows"; height: number; top: number }
  | { kind: "grid"; stepX: number; stepY: number; columns: number; left: number; top: number; width: number; height: number }
  | { kind: "strip"; stepX: number; left: number; top: number; width: number; height: number };

type Point = { x: number; y: number };
export type Box = { left: number; top: number; width: number; height: number };

/** Work in content coordinates, including items virtualised out of the DOM. */
export function selectionIn(layout: Layout, entries: Entry[], keep: Set<string>, start: Point, end: Point) {
  const left = Math.min(start.x, end.x);
  const top = Math.min(start.y, end.y);
  const right = Math.max(start.x, end.x);
  const bottom = Math.max(start.y, end.y);
  const box = { left, top, width: right - left, height: bottom - top };
  const paths = new Set(keep);
  let focus = -1;
  let nearest = Infinity;

  // A single row in the filmstrip, a single column in lists. Gaps between
  // tiles are useful places to start a box and shouldn't count as hits.
  const rows = layout.kind === "rows";
  const columns = layout.kind === "grid" ? layout.columns : rows ? 1 : Math.max(1, entries.length);
  const stepY = layout.kind === "grid" ? layout.stepY : layout.height;
  const firstRow = Math.max(0, Math.floor((top - layout.top) / stepY));
  const lastRow = Math.min(Math.ceil(entries.length / columns) - 1, Math.floor((bottom - layout.top) / stepY));
  const firstCol = rows ? 0 : Math.max(0, Math.floor((left - layout.left) / layout.stepX));
  const lastCol = rows ? 0 : Math.min(columns - 1, Math.floor((right - layout.left) / layout.stepX));

  for (let r = firstRow; r <= lastRow; r++) {
    const y = layout.top + r * stepY;
    if (y + layout.height <= top) continue;
    for (let c = firstCol; c <= lastCol; c++) {
      const i = r * columns + c;
      if (i >= entries.length) break;
      const x = rows ? 0 : layout.left + c * layout.stepX;
      if (!rows && x + layout.width <= left) continue;
      paths.add(entries[i].path);
      // Finish at the pointer end, so cursor following doesn't undo scrolling.
      const distance = Math.abs(y + layout.height / 2 - end.y) + (rows ? 0 : Math.abs(x + layout.width / 2 - end.x));
      if (distance < nearest) {
        focus = i;
        nearest = distance;
      }
    }
  }
  return { box, paths, focus };
}

type Options = {
  layout: Layout;
  entries: Entry[];
  selected: Set<string>;
  pick: (index: number, e: MouseEvent, draggable: boolean) => void;
  preview: (box: Box | null, paths: Set<string> | null) => void;
  commit: (paths: Set<string>, focus: number) => void;
};

/** Decide between a file drag and a selection before either changes the pane. */
export function listenForSelection(view: HTMLElement, options: Options) {
  const { layout, entries, selected, pick, preview, commit } = options;
  let cancel: (() => void) | undefined;

  function down(e: MouseEvent) {
    if (e.button !== 0 || e.ctrlKey) return;
    cancel?.();
    const bounds = view.getBoundingClientRect();
    const left = bounds.left + view.clientLeft;
    const top = bounds.top + view.clientTop;
    const width = view.clientWidth;
    const height = view.clientHeight;
    // Leave native scrollbars alone.
    if (e.clientX < left || e.clientX >= left + width || e.clientY < top || e.clientY >= top + height) return;

    const target = e.target as Element;
    const item = target.closest<HTMLElement>("[data-select-index]");
    const index = item ? Number(item.dataset.selectIndex) : -1;
    if (index >= 0 && target.closest("[data-file-handle]")) {
      pick(index, e, true);
      return;
    }

    e.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur();
    const point = (ev: MouseEvent) => ({
      x: Math.max(0, Math.min(width, ev.clientX - left)) + view.scrollLeft,
      y: Math.max(0, Math.min(height, ev.clientY - top)) + view.scrollTop,
    });
    const start = point(e);
    const keep = e.metaKey || e.shiftKey ? selected : new Set<string>();
    let pointer = e;
    let drawing = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    const listeners = new AbortController();
    const { signal } = listeners;
    const stop = () => {
      listeners.abort();
      clearInterval(timer);
      if (drawing) preview(null, null);
      cancel = undefined;
    };
    cancel = stop;

    const draw = () => {
      if (!drawing) return;
      const { box, paths } = selectionIn(layout, entries, keep, start, point(pointer));
      preview(box, paths);
    };
    const scroll = () => {
      const horizontal = layout.kind === "strip";
      const offset = horizontal ? pointer.clientX - left : pointer.clientY - top;
      const length = horizontal ? width : height;
      const step = offset < 20 ? -14 : offset > length - 20 ? 14 : 0;
      if (!step) return;
      if (horizontal) view.scrollLeft += step;
      else view.scrollTop += step;
    };
    window.addEventListener("mousemove", (ev) => {
      pointer = ev;
      if (!drawing) {
        if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 5) return;
        drawing = true;
        timer = setInterval(scroll, 30);
      }
      draw();
    }, { signal });
    view.addEventListener("scroll", draw, { signal });
    window.addEventListener("mouseup", (ev) => {
      if (ev.button !== 0) return;
      stop();
      if (drawing) {
        const { paths, focus } = selectionIn(layout, entries, keep, start, point(ev));
        commit(paths, focus);
      } else if (index >= 0) pick(index, e, false);
      else if (!e.metaKey && !e.shiftKey) commit(new Set(), -1);
    }, { signal });
    window.addEventListener("keydown", (ev) => {
      if (ev.key !== "Escape") return;
      ev.stopPropagation();
      ev.preventDefault();
      stop();
    }, { capture: true, signal });
    window.addEventListener("blur", stop, { signal });
  }

  view.addEventListener("mousedown", down);
  return () => {
    cancel?.();
    view.removeEventListener("mousedown", down);
  };
}
