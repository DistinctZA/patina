import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";

// Exercise the actual Svelte handlers at their IPC and DOM boundaries.
function handlers(path, names) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8").split('<script lang="ts">')[1].split("</script>")[0];
  const script = ts.createSourceFile("component.ts", source, ts.ScriptTarget.Latest, true);
  const functions = script.statements.filter((s) => ts.isFunctionDeclaration(s) && names.includes(s.name?.text));
  assert.equal(functions.length, names.length);
  return ts.transpileModule(functions.map((f) => f.getText(script)).join("\n"), {
    compilerOptions: { target: ts.ScriptTarget.ESNext },
  }).outputText;
}

test("a menu keeps the original files and destinations across pane refreshes", () => {
  const original = { path: "/src/original", name: "original" };
  const replacement = { path: "/src/next", name: "next" };
  const pane = { isFolder: true, path: "/src", current: original, targets() { return [this.current]; } };
  const other = { isFolder: true, path: "/dest" };
  const calls = [];
  const commands = new Function("active", "other", "calls", `
    const mediaOf = () => null, run = task => task(), refreshBoth = () => {}, jobFailed = () => {};
    const api = {
      moveToTrash: async paths => calls.push(["trash", paths]),
      duplicate: async (id, paths) => calls.push(["duplicate", paths]),
      quickLook: (paths, index) => calls.push(["preview", paths[index]]),
    };
    const transfers = { run: (label, task) => task(1) };
    const moveOrCopy = (paths, dest, mode) => calls.push([mode, paths, dest]);
    const paste = (move, dest) => calls.push(["paste", dest]);
    let prompt, batch;
    ${handlers("../src/routes/+page.svelte", ["itemMenu", "trash", "transfer", "duplicate", "rename", "quickLook"])}
    const items = itemMenu(active, active.targets());
    return { choose: label => items.find(item => item.label === label).action(), renamePrompt: () => prompt };
  `)(pane, other, calls);

  pane.current = replacement;
  pane.entries = [replacement, original];
  pane.path = "/elsewhere";
  other.path = "/changed";
  for (const label of ["Quick Look", "Duplicate", "Move to Bin", "Copy to Other Pane", "Move to Other Pane", "Paste", "Rename…"]) {
    commands.choose(label);
  }
  assert.equal(commands.renamePrompt().value, "original");
  assert.deepEqual(calls, [
    ["preview", original.path],
    ["duplicate", [original.path]],
    ["trash", [original.path]],
    ["copy", [original.path], "/dest"],
    ["move", [original.path], "/dest"],
    ["paste", "/src"],
  ]);
});

test("a watcher can reorder files, but removing a target or changing folders dismisses the menu", () => {
  const a = { path: "/src/a" }, b = { path: "/src/b" }, c = { path: "/src/c" };
  const pane = { id: "left", path: "/src", entries: [a, b, c], selected: new Set([a.path, b.path]), targets: () => [a, b] };
  const popup = new Function("pane", `
    let menu, activeId;
    const itemMenu = () => [], spaceMenu = () => [];
    ${handlers("../src/routes/+page.svelte", ["openMenu", "dismissStaleMenu"])}
    const event = { preventDefault() {}, stopPropagation() {} };
    return {
      open: i => openMenu(pane, event, i, 80, 100),
      visible() { dismissStaleMenu(); return !!menu; },
    };
  `)(pane);
  popup.open(0);
  pane.entries = [c, b, a];
  assert.equal(popup.visible(), true);
  pane.entries = [c, a];
  assert.equal(popup.visible(), false);
  popup.open(null);
  assert.equal(popup.visible(), true);
  pane.path = "/elsewhere";
  assert.equal(popup.visible(), false);
});

test("keyboard navigation skips disabled commands, wraps, activates and restores focus", () => {
  const document = {};
  class Element {
    isConnected = true;
    focus() { document.activeElement = this; }
  }
  class Button extends Element {
    constructor(disabled = false) { super(); this.disabled = disabled; }
    click() { this.clicked = true; }
  }
  const previous = new Element();
  previous.focus();
  const first = new Button(), last = new Button();
  const buttons = [new Button(true), first, new Button(true), last];
  const menu = {
    contains: el => buttons.includes(el),
    querySelectorAll: selector => buttons.filter(button => selector !== "button:enabled" || !button.disabled),
    querySelector(selector) { return this.querySelectorAll(selector)[0]; },
  };
  const navigate = new Function("menu", "document", "HTMLElement", "HTMLButtonElement", `
    ${handlers("../src/lib/ContextMenu.svelte", ["focusMenu", "navigate"])}
    const onclose = focusMenu();
    return navigate;
  `)(menu, document, Element, Button);
  const press = key => navigate({ key, target: document.activeElement, preventDefault() {} });
  assert.equal(document.activeElement, first);
  press("ArrowDown");
  assert.equal(document.activeElement, last);
  press("ArrowDown");
  assert.equal(document.activeElement, first);
  press("ArrowUp");
  assert.equal(document.activeElement, last);
  press("Enter");
  assert.equal(last.clicked, true);
  press("Escape");
  assert.equal(document.activeElement, previous);
});
