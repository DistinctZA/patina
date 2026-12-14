import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../src/lib/marquee.ts", import.meta.url), "utf8");
const js = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
}).outputText;
const { selectionIn, listenForSelection } = await import("data:text/javascript," + encodeURIComponent(js));
const entries = Array.from({ length: 2000 }, (_, i) => ({ path: "/" + i }));
const rows = { kind: "rows", height: 26, top: 0 };
const grid = { kind: "grid", stepX: 124, stepY: 132, columns: 3, left: 18, top: 8, width: 112, height: 124 };
const strip = { kind: "strip", stepX: 86, top: 8, left: 8, width: 76, height: 72 };

test("a vertical sweep in a scrolled list selects every crossed row and ends near the pointer", () => {
  const a = { x: 320, y: 26001 }, b = { x: 320, y: 26079 };
  const keep = new Set(["/0"]);
  const down = selectionIn(rows, entries, keep, a, b);
  assert.deepEqual([...down.paths], ["/0", "/1000", "/1001", "/1002", "/1003"]);
  assert.equal(down.focus, 1003);
  const up = selectionIn(rows, entries, keep, b, a);
  assert.deepEqual(up.paths, down.paths);
  assert.equal(up.focus, 1000);
  assert.deepEqual(keep, new Set(["/0"]));
});

test("column padding and empty space below the final item don't select extra rows", () => {
  const layout = { kind: "rows", height: 24, top: 4 };
  const sweep = (y1, y2) => selectionIn(layout, entries.slice(0, 4), new Set(), { x: 110, y: y1 }, { x: 130, y: y2 });
  assert.equal(sweep(0, 3).paths.size, 0);
  assert.deepEqual([...sweep(160, 53).paths], ["/2", "/3"]);
  assert.equal(sweep(100, 150).paths.size, 0);
});

test("a grid box respects gaps, the last partial row and reverse drags", () => {
  const sweep = (x1, y1, x2, y2) =>
    selectionIn(grid, entries.slice(0, 8), new Set(), { x: x1, y: y1 }, { x: x2, y: y2 });
  assert.equal(sweep(131, 10, 141, 380).paths.size, 0);
  assert.equal(sweep(5, 133, 370, 139).paths.size, 0);
  const result = sweep(336, 350, 135, 25);
  assert.deepEqual([...result.paths], ["/1", "/2", "/4", "/5", "/7"]);
  assert.equal(result.focus, 1);
  assert.deepEqual(result.box, { left: 135, top: 25, width: 201, height: 325 });
});

test("a horizontal sweep across the filmstrip can start in a thumbnail gap", () => {
  const hit = selectionIn(strip, entries, new Set(), { x: 89, y: 44 }, { x: 300, y: 44 });
  assert.deepEqual([...hit.paths], ["/1", "/2", "/3"]);
  assert.equal(hit.focus, 3);
  assert.equal(selectionIn(strip, [], new Set(), { x: 0, y: 1 }, { x: 200, y: 70 }).paths.size, 0);
});

// Exercise the same event listeners used by the webview, with an offset
// viewport, an item under the pointer and no dependency on a browser runner.
function fixture(t) {
  const win = globalThis.window = new EventTarget();
  globalThis.document = { activeElement: null };
  let item = true, handle = false;
  const view = Object.assign(new EventTarget(), {
    clientLeft: 0, clientTop: 0, clientWidth: 400, clientHeight: 300, scrollTop: 0, scrollLeft: 0,
    getBoundingClientRect: () => ({ left: 50, top: 10 }),
    closest: (selector) => selector === "[data-select-index]" ? item && { dataset: { selectIndex: "1" } } : handle,
  });
  const previews = [], commits = [], picks = [];
  const destroy = listenForSelection(view, {
    layout: rows, entries, selected: new Set(["/7"]),
    pick: (index, e, draggable) => picks.push([index, draggable]),
    preview: (_, paths) => previews.push(paths && [...paths]),
    commit: (paths, focus) => commits.push([[...paths], focus]),
  });
  t.after(() => {
    destroy();
    delete globalThis.window;
    delete globalThis.document;
  });
  const send = (type, props = {}) => {
    const event = Object.assign(new Event(type, { cancelable: true }), { button: 0, clientX: 150, clientY: 40 }, props);
    (type === "mousedown" || type === "scroll" ? view : win).dispatchEvent(event);
    return event;
  };
  return { view, picks, previews, commits, send, destroy, file: () => handle = true, blank: () => item = false };
}

test("a click selects the row, a filename starts a file drag and a blank click clears", (t) => {
  const { send, picks, commits, file, blank } = fixture(t);
  send("mousedown");
  send("mousemove", { clientX: 153 });
  send("mouseup");
  file();
  send("mousedown");
  send("mousemove", { clientY: 170 });
  send("mouseup");
  blank();
  send("mousedown");
  send("mouseup");
  assert.deepEqual(picks, [[1, false], [1, true]]);
  assert.deepEqual(commits, [[[], -1]]);
});

test("scrolling expands the preview and shrinking the box keeps only the original selection and new hits", (t) => {
  const { send, view, previews, commits, picks } = fixture(t);
  send("mousedown", { metaKey: true });
  send("mousemove", { clientY: 90 });
  assert.deepEqual(previews.at(-1), ["/7", "/1", "/2", "/3"]);
  view.scrollTop = 52;
  send("scroll");
  assert.deepEqual(previews.at(-1), ["/7", "/1", "/2", "/3", "/4", "/5"]);
  send("mouseup", { clientY: 26 });
  assert.deepEqual(commits, [[["/7", "/1", "/2"], 2]]);
  assert.equal(previews.at(-1), null);
  assert.deepEqual(picks, []);
});

test("Escape, blur and view teardown each cancel a pending selection without committing it", (t) => {
  const { send, previews, commits, destroy } = fixture(t);
  for (const cancel of ["Escape", "blur", "destroy"]) {
    send("mousedown", { shiftKey: true });
    send("mousemove", { clientY: 90 });
    assert.deepEqual(previews.at(-1), ["/7", "/1", "/2", "/3"]);
    if (cancel === "Escape") assert.ok(send("keydown", { key: "Escape" }).defaultPrevented);
    else if (cancel === "blur") send("blur");
    else destroy();
    assert.equal(previews.at(-1), null);
    send("mousemove", { clientY: 120 });
    send("mouseup");
    assert.equal(previews.at(-1), null);
  }
  assert.deepEqual(commits, []);
});

test("context clicks and scrollbar presses don't start a box or file drag", (t) => {
  const { send, previews, commits, picks } = fixture(t);
  for (const props of [{ button: 2 }, { ctrlKey: true }, { clientX: 450 }, { clientY: 310 }]) {
    assert.equal(send("mousedown", props).defaultPrevented, false);
    send("mousemove", { clientY: 90 });
    send("mouseup");
  }
  assert.deepEqual([previews, commits, picks], [[], [], []]);
});
