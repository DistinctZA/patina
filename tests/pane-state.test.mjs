import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import { compileModule } from "svelte/compiler";
import ts from "typescript";

// Compile the real Svelte state with the installed compiler. Only the IPC
// boundary is mocked; selection, navigation and async ordering are unchanged.
const scratch = mkdtempSync(join(tmpdir(), "patina-ui-tests-"));
after(() => rmSync(scratch, { recursive: true, force: true }));
const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
const transpile = (source) => ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
}).outputText;
const resolvePackages = (source) => source.replace(/from (['"])(@[^'"]+|svelte\/[^'"]+)\1/g,
  (_, _quote, specifier) => `from ${JSON.stringify(import.meta.resolve(specifier))}`);
writeFileSync(join(scratch, "api.mjs"), resolvePackages(transpile(read("src/lib/api.ts"))));
const paneCode = compileModule(transpile(read("src/lib/pane-state.svelte.ts")), {
  filename: "pane-state.svelte.js", generate: "client",
}).js.code;
writeFileSync(join(scratch, "pane.mjs"), resolvePackages(paneCode).replace('"./api"', '"./api.mjs"'));
writeFileSync(join(scratch, "drop.mjs"), transpile(read("src/lib/drop.ts")).replace('"./api"', '"./api.mjs"'));
const { api, isApp, mediaOf, formatImageInfo } = await import(pathToFileURL(join(scratch, "api.mjs")));
const { createDropPlanner, dropLabel } = await import(pathToFileURL(join(scratch, "drop.mjs")));
const { PaneState } = await import(pathToFileURL(join(scratch, "pane.mjs")));
api.watchDir = async () => {};

// Exercise the page's actual Rename command without mounting a webview.
const pageScript = read("src/routes/+page.svelte").split('<script lang="ts">')[1].split("</script>")[0];
const parsed = ts.createSourceFile("page.ts", pageScript, ts.ScriptTarget.Latest, true);
const rename = parsed.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === "rename");
assert.ok(rename, "page contains the Rename command");
const renamePrompt = new Function("active", "api", `
  let batch = null, prompt = null;
  ${transpile(rename.getText(parsed))}
  rename();
  return { batch, prompt };
`);

const entry = (name) => ({ name, path: `/fixture/${name}`, isDir: false, isSymlink: false,
  isHidden: false, size: 1, modified: null, tags: [] });
const listing = (path, entries = []) => ({ path, parent: path.slice(0, path.lastIndexOf("/")) || "/",
  entries, available: null, device: 1 });
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const missing = "The item couldn't be found; it may have been moved or deleted";

test("image info shows the original pixel size and a reduced ratio", () => {
  assert.deepEqual(formatImageInfo(5120, 1440), { dimensions: "5120 × 1440 px", ratio: "32:9" });
  assert.deepEqual(formatImageInfo(900, 1600), { dimensions: "900 × 1600 px", ratio: "9:16" });
  assert.equal(formatImageInfo(0, 0), null);
});

test("hover and drop share the mixed-volume plan, independent of selection order", async () => {
  const planner = createDropPlanner();
  const target = { zone: "folder", path: "/dest", index: null };
  const external = "/Volumes/USB/photo", local = "/Pictures/scan";
  const calls = [];
  api.previewTransfer = async (paths, destination, mode) => {
    calls.push({ paths, destination, mode });
    if (mode === "copy") return { moves: [], copies: paths, destination };
    if (mode === "move") return { moves: paths, copies: [], destination };
    return { moves: [local], copies: [external], destination };
  };
  for (const paths of [[local, external], [external, local]]) {
    const payload = { kind: "files", paths };
    const hover = planner(payload, target, false, false);
    assert.equal(planner(payload, target, false, false), hover);
    assert.equal(dropLabel(await hover.preview), "Move 1, copy 1");
    assert.equal(dropLabel(await planner(payload, target, true, false).preview), "Copy");
    assert.equal(dropLabel(await planner(payload, target, false, true).preview), "Move");
  }
  assert.deepEqual(calls.map(c => c.mode), ["auto", "copy", "move", "auto", "copy", "move"]);
  assert.equal(dropLabel({ moves: [], copies: [] }), null);
  assert.equal(planner({ kind: "entries", entries: [entry("photo")] }, { ...target, path: "/fixture" }, false, false), null);
});

// Exercise the actual page shortcut and selection-to-IPC path. DOM stand-ins
// distinguish editable fields and native controls from the file pane.
class Element {
  constructor(tag = "DIV", isContentEditable = false) {
    this.tagName = tag;
    this.isContentEditable = isContentEditable;
  }
  closest(selectors) {
    return selectors.split(", ").includes(this.tagName.toLowerCase()) ? this : null;
  }
}
class Input extends Element {
  constructor(type = "text") { super("INPUT"); this.type = type; }
}
const pageFunction = (name) => {
  const fn = parsed.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === name);
  assert.ok(fn, `page contains ${name}`);
  return transpile(fn.getText(parsed));
};

// Use the actual menu builder and error handling, stopping at the native command.
function desktopPicture(pane, index, setWallpaper = assert.fail, showNote = assert.fail, showError = assert.fail) {
  const open = new Function("pane", "index", "api", "isApp", "mediaOf", "showNote", "showError", `
    let activeId, menu, busy;
    const other = { isFolder: true }, duplicate = () => {}, rename = () => {}, trash = () => {};
    const event = { preventDefault() {}, stopPropagation() {} };
    ${["run", "itemMenu", "openMenu"].map(pageFunction).join("\n")}
    openMenu(pane, event, index);
    return menu?.items.find(item => item.label === "Set Desktop Picture");
  `);
  return open(pane, index, { setWallpaper }, isApp, mediaOf, showNote, showError);
}

test("Set Desktop Picture is available only for one image and uses the right-clicked path", async () => {
  const pane = new PaneState("right");
  pane.all = [entry("notes.txt"), { ...entry("folder.jpg"), isDir: true }, entry("海 #1.HEIC"), entry("sky.png")];
  assert.equal(desktopPicture(pane, 0), undefined);
  assert.equal(desktopPicture(pane, 1), undefined);
  pane.moveCursor(2);
  pane.moveCursor(3, true);
  assert.equal(desktopPicture(pane, 2), undefined);
  assert.equal(pane.selected.size, 2);

  const calls = [], notes = [];
  pane.moveCursor(0);
  const item = desktopPicture(pane, 2, async path => calls.push(path), note => notes.push(note));
  assert.deepEqual(pane.targets(), [pane.all[2]]);
  pane.moveCursor(3); // Even if the cursor changes, the command still refers to the original image.
  await item.action();
  assert.deepEqual(calls, ["/fixture/海 #1.HEIC"]);
  assert.deepEqual(notes, ["Desktop picture updated"]);
});

test("Set Desktop Picture reports native errors without a success notice", async () => {
  const pane = new PaneState("left");
  pane.all = [entry("broken.png")];
  const errors = [];
  const item = desktopPicture(pane, 0, async () => { throw missing; }, assert.fail, err => errors.push(err));
  await item.action();
  assert.deepEqual(errors, [missing]);
});

const favoriteCommands = new Function("settings", "api", "showError", `
  let sidebarData = null, sidebarRequest = 0, settingsReady = true;
  let favoriteEdits = Promise.resolve(), saving = Promise.resolve();
  ${["loadSidebar", "saveSettings", "editFavorites", "insertFavorites", "addFavorites", "removeFavorite", "resetFavorites"].map(pageFunction).join("\n")}
  return { addFavorites, removeFavorite, resetFavorites, pending: () => favoriteEdits.then(() => saving),
    displayed: () => sidebarData?.favorites.map(f => f.path) };
`);

test("rapid Favourites edits keep both additions and display the newest sidebar response", async () => {
  const defaults = deferred(), requests = [], writes = [];
  const data = paths => ({ favorites: paths.map(path => ({ path })), volumes: [] });
  const ui = favoriteCommands({}, {
    sidebar: paths => {
      if (paths === null) return defaults.promise;
      const request = deferred();
      requests.push({ ...request, paths });
      return request.promise;
    },
    writeSettings: async settings => writes.push(settings.favorites),
  }, assert.fail);
  ui.addFavorites(["/B"], null);
  ui.addFavorites(["/C"], null);
  defaults.resolve(data(["/A"]));
  await ui.pending();
  assert.deepEqual(writes, [["/A", "/B"], ["/A", "/B", "/C"]]);
  requests[1].resolve(data(requests[1].paths));
  requests[0].resolve(data(requests[0].paths));
  await Promise.resolve();
  assert.deepEqual(ui.displayed(), ["/A", "/B", "/C"]);
});

test("Favourites edits retain offline paths and edits after Reset start from the defaults", async () => {
  const writes = [];
  const ui = favoriteCommands({ favorites: ["/offline", "/A", "/B"] }, {
    sidebar: async paths => ({ favorites: (paths ?? ["/default"]).filter(p => p !== "/offline").map(path => ({ path })) }),
    writeSettings: async settings => writes.push(settings.favorites),
  }, assert.fail);
  ui.addFavorites(["/B"], "/A");
  ui.removeFavorite("/A");
  ui.resetFavorites();
  ui.addFavorites(["/C"], null);
  await ui.pending();
  assert.deepEqual(writes, [["/offline", "/B", "/A"], ["/offline", "/B"], undefined, ["/default", "/C"]]);
});

test("Paste honors the native cut flag and the explicit Move command", async () => {
  const modes = [], written = [];
  let cut = false;
  const active = { isFolder: true, path: "/dest", targets: () => [entry("notes")] };
  const ipc = {
    clipboardCopy: async (paths, asCut) => written.push([paths, asCut]),
    clipboardPaste: async () => ({ paths: ["/fixture/notes"], cut }),
  };
  const commands = new Function("active", "api", "moveOrCopy", "showError", `
    const run = task => task(), itemsLabel = () => "notes", showNote = () => {};
    ${pageFunction("copyToClipboard")}
    ${pageFunction("paste")}
    return { copyToClipboard, paste };
  `)(active, ipc, (_paths, _dest, mode) => modes.push(mode), assert.fail);
  commands.copyToClipboard(active.targets(), true);
  commands.paste();
  cut = true;
  commands.paste();
  cut = false;
  commands.paste(true);
  await Promise.resolve();
  assert.deepEqual(written, [[["/fixture/notes"], true]]);
  assert.deepEqual(modes, ["copy", "move", "move"]);
});

test("a delayed cut-paste stays in its original destination after navigation", async () => {
  const clipboard = deferred(), calls = [];
  const pane = { path: "/first", isFolder: true };
  const paste = new Function("active", "api", "moveOrCopy", "showError", `
    ${pageFunction("paste")}
    return paste;
  `)(pane, { clipboardPaste: () => clipboard.promise }, (...args) => calls.push(args), assert.fail);
  paste();
  pane.path = "/other";
  clipboard.resolve({ paths: ["/fixture/doc"], cut: true });
  await clipboard.promise;
  assert.deepEqual(calls, [[["/fixture/doc"], "/first", "move"]]);
});

test("restoration preserves independent views and falls back only for an offline pane", async () => {
  const a = new PaneState("left"), b = new PaneState("right");
  const left = { path: "/Pictures", view: "gallery", sortBy: "modified", desc: true, showHidden: true };
  const right = { path: "/Volumes/Offline", view: "columns", sortBy: "size", desc: false, showHidden: false };
  const requests = [];
  api.listDir = async (...args) => {
    requests.push(args);
    if (args[0] === right.path) throw missing;
    return listing(args[0]);
  };
  await Promise.all([a.restore("/home", left), b.restore("/home", right)]);
  assert.deepEqual(a.session, left);
  assert.deepEqual(b.session, { ...right, path: "/home" });
  assert.deepEqual(requests, [["/Pictures", true, "modified", true], ["/Volumes/Offline", false, "size", false],
    ["/home", false, "size", false]]);
  assert.equal(b.canGoBack, false);
});

test("first launch and invalid saved preferences open Home with defaults", async () => {
  api.listDir = async path => listing(path);
  for (const saved of [undefined, { path: "bad", view: "unknown", sortBy: "invalid", showHidden: "no" }]) {
    const pane = new PaneState("left");
    await pane.restore("/home", saved);
    assert.deepEqual(pane.session, { path: "/home", view: "list", sortBy: "name", desc: false, showHidden: false });
  }
});

test("changes during a slow refresh trigger one follow-up for the same folder", async () => {
  const pane = new PaneState("right");
  pane.path = "/slow";
  const first = deferred(), second = deferred();
  let calls = 0;
  api.listDir = () => ++calls === 1 ? first.promise : second.promise;
  const loading = pane.refresh();
  await pane.refresh();
  await pane.refresh();
  first.resolve(listing("/slow"));
  await loading;
  assert.equal(calls, 2);
  second.resolve(listing("/slow", [entry("new")]));
  await second.promise;
  assert.equal(pane.current.name, "new");
});

test("a pending refresh for the previous folder does not re-read a new destination", async () => {
  const pane = new PaneState("right");
  pane.path = "/old";
  const next = deferred(), paths = [];
  api.listDir = path => { paths.push(path); return next.promise; };
  const loading = pane.load("/new");
  await pane.refresh();
  next.resolve(listing("/new"));
  await loading;
  assert.deepEqual(paths, ["/new"]);
});

const keyboard = new Function("active", "api", "run", "HTMLElement", "HTMLInputElement", "isApp", `
  const window = { innerHeight: 900 };
  let prompt = null, batch = null, menu = null, typed = "", typedTimer;
  ${pageFunction("quickLook")}
  ${pageFunction("onKey")}
  return onKey;
`);
function pressSpace(pane, overrides = {}) {
  const calls = [];
  const onKey = keyboard(pane, { quickLook: (...args) => calls.push(args) }, (task) => task(), Element, Input, isApp);
  const event = { key: " ", code: "Space", target: new Element(), metaKey: false,
    ctrlKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false,
    defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...overrides };
  onKey(event);
  return { calls, prevented: event.defaultPrevented };
}

test("Space on one file opens its position among the visible files in display order", () => {
  const pane = new PaneState("right");
  pane.all = [
    { ...entry("Photos folder"), isDir: true },
    { ...entry("Photos.app"), isDir: true },
    entry("Z photo.png"), entry("Notes.txt"), entry("M photo.jpg"), entry("A photo.png"),
  ];
  pane.setFilter("photo");
  pane.moveCursor(3);
  const paths = ["/fixture/Photos.app", "/fixture/Z photo.png", "/fixture/M photo.jpg", "/fixture/A photo.png"];
  assert.deepEqual(pressSpace(pane).calls, [[paths, 2]]);
  pane.clearSelection();
  assert.deepEqual(pressSpace(pane).calls, [[paths, 2]]);
  pane.moveCursor(0);
  assert.deepEqual(pressSpace(pane).calls, [[["/fixture/Photos folder", ...paths], 0]]);
});

test("Space browses an explicit selection and opens the remaining file after Command-deselect", () => {
  const pane = new PaneState("left");
  pane.all = [entry("A photo.png"), entry("B.txt"), entry("C.pdf")];
  pane.click(0, { metaKey: false, shiftKey: false });
  pane.click(2, { metaKey: true, shiftKey: false });
  assert.deepEqual(pressSpace(pane).calls, [[["/fixture/A photo.png", "/fixture/C.pdf"], 1]]);
  pane.click(2, { metaKey: true, shiftKey: false });
  assert.deepEqual(pressSpace(pane).calls, [[["/fixture/A photo.png", "/fixture/B.txt", "/fixture/C.pdf"], 0]]);
});

test("Space uses the cursor without a selection and safely handles an empty folder", () => {
  const pane = new PaneState("left");
  assert.deepEqual(pressSpace(pane), { calls: [], prevented: true });
  pane.all = [entry("写真.png")];
  assert.deepEqual(pressSpace(pane).calls, [[["/fixture/写真.png"], 0]]);
  assert.deepEqual(pressSpace(pane, { repeat: true }), { calls: [], prevented: true });
});

test("Space remains available to text fields, native controls and composition", () => {
  const pane = new PaneState("left");
  pane.all = [entry("A.txt")];
  for (const target of [new Input(), new Input("search"), new Input("checkbox"),
    new Element("TEXTAREA"), new Element("SELECT"), new Element("BUTTON"), new Element("DIV", true)]) {
    assert.deepEqual(pressSpace(pane, { target }), { calls: [], prevented: false });
  }
  for (const override of [{ metaKey: true }, { altKey: true }, { ctrlKey: true }, { isComposing: true }]) {
    assert.deepEqual(pressSpace(pane, override), { calls: [], prevented: false });
  }
  assert.deepEqual(pressSpace(pane, { defaultPrevented: true }), { calls: [], prevented: true });
});

test("Rename uses the remaining selection after Command-deselecting another file", async () => {
  const pane = new PaneState("left");
  pane.path = "/fixture";
  pane.all = [entry("A.txt"), entry("B.txt")];
  pane.click(0, { metaKey: false, shiftKey: false });
  pane.click(1, { metaKey: true, shiftKey: false });
  pane.click(1, { metaKey: true, shiftKey: false });
  const { prompt, batch } = renamePrompt(pane, api);
  assert.equal(batch, null);
  assert.equal(prompt.value, "A.txt");
  let renamed;
  api.rename = async (path, name) => { renamed = { path, name }; return `/fixture/${name}`; };
  api.listDir = async (path) => listing(path, [entry("New.txt"), entry("B.txt")]);
  await prompt.submit("New.txt");
  assert.deepEqual(renamed, { path: "/fixture/A.txt", name: "New.txt" });
});

test("Rename retains the cursor fallback and multiple-selection batch flow", () => {
  const pane = new PaneState("left");
  pane.all = [entry("A.txt"), entry("B.txt")];
  assert.equal(renamePrompt(pane, api).prompt.value, "A.txt");
  pane.selectAll();
  const result = renamePrompt(pane, api);
  assert.equal(result.prompt, null);
  assert.equal(result.batch.entries.length, 2);
});

test("a stale refresh failure cannot undo a completed navigation", async () => {
  const pane = new PaneState("left");
  pane.path = "/old";
  const old = deferred();
  const calls = [];
  api.listDir = (path) => { calls.push(path); return path === "/old" ? old.promise : Promise.resolve(listing(path)); };
  const refreshing = pane.refresh();
  await pane.load("/new/deep");
  old.reject(missing);
  await refreshing;
  assert.equal(pane.path, "/new/deep");
  assert.deepEqual(calls, ["/old", "/new/deep"]);
});

test("a stale failure cannot interrupt a navigation that is still loading", async () => {
  const pane = new PaneState("left");
  pane.path = "/old";
  const old = deferred(), next = deferred();
  api.listDir = (path) => path === "/old" ? old.promise : next.promise;
  const refreshing = pane.refresh();
  const navigating = pane.load("/new/deep");
  old.reject(missing);
  await refreshing;
  assert.equal(pane.loading, true);
  next.resolve(listing("/new/deep"));
  assert.equal(await navigating, true);
  assert.equal(pane.path, "/new/deep");
});

test("a current missing folder still recovers to its nearest existing parent", async () => {
  const pane = new PaneState("left");
  pane.path = "/parent/gone";
  api.listDir = (path) => path === "/parent/gone" ? Promise.reject(missing) : Promise.resolve(listing(path));
  await pane.refresh();
  assert.equal(pane.path, "/parent");
});

test("navigation supersedes a failed ancestor lookup during recovery", async () => {
  const pane = new PaneState("left");
  pane.path = "/parent/gone";
  const parent = deferred(), recovering = deferred();
  api.listDir = (path) => {
    if (path === "/parent/gone") return Promise.reject(missing);
    if (path === "/parent") { recovering.resolve(); return parent.promise; }
    return Promise.resolve(listing(path));
  };
  const refreshing = pane.refresh();
  await recovering.promise;
  await pane.load("/new/deep");
  parent.reject(missing);
  await refreshing;
  assert.equal(pane.path, "/new/deep");
});

test("a box previews without changing the Shift anchor and commits at the pointer end", () => {
  const pane = new PaneState("left");
  pane.all = [entry("A"), entry("B"), entry("C"), entry("D")];
  pane.moveCursor(0);
  const paths = new Set(["/fixture/B", "/fixture/C"]);
  pane.marquee = { folder: pane.path, paths };
  assert.deepEqual(pane.shownSelection, paths);
  assert.equal(pane.cursor, 0);
  assert.deepEqual(pressSpace(pane, { key: "Backspace", metaKey: true }), { calls: [], prevented: true });
  pane.marquee = null;
  pane.moveCursor(1, true);
  assert.deepEqual(pane.targets(), pane.all.slice(0, 2));
  pane.selectPaths(paths, 2);
  assert.equal(pane.cursor, 2);
  assert.deepEqual(pane.targets(), pane.all.slice(1, 3));
  pane.moveCursor(3, true);
  assert.deepEqual(pane.targets(), pane.all.slice(2));
});

test("a neighbouring column rechecks the selection and focuses a survivor if the last item vanished", async () => {
  const pane = new PaneState("left");
  const request = deferred();
  api.listDir = () => request.promise;
  const loaded = pane.load("/fixture", { select: new Set(["/fixture/B", "/fixture/C"]), focus: "/fixture/C" });
  assert.deepEqual(pressSpace(pane), { calls: [], prevented: true });
  request.resolve(listing("/fixture", [entry("A"), entry("B")]));
  assert.equal(await loaded, true);
  assert.equal(pane.cursor, 1);
  assert.deepEqual(pane.targets(), [entry("B")]);
  assert.equal(pane.loadingSelection, false);
});

test("an obsolete column selection cannot open an unrelated file or override later navigation", async () => {
  const pane = new PaneState("left");
  pane.path = "/original";
  api.listDir = async path => listing(path, [entry("unrelated")]);
  const opts = { select: new Set(["/fixture/removed"]), focus: "/fixture/removed" };
  await assert.rejects(pane.load("/fixture", opts), /no longer in this folder/);
  assert.equal(pane.path, "/original");
  assert.equal(pane.canGoBack, false);
  assert.equal(pane.loadingSelection, false);

  const stale = deferred();
  api.listDir = async path => path === "/fixture" ? stale.promise : listing(path);
  const load = pane.load("/fixture", opts);
  await pane.load("/new");
  stale.resolve(listing("/fixture", [entry("removed")]));
  assert.equal(await load, false);
  assert.equal(pane.path, "/new");
  assert.equal(pane.selected.size, 0);
});
