<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import { listen } from "@tauri-apps/api/event";
  import { getCurrentWebview } from "@tauri-apps/api/webview";
  import {
    ChevronLeft,
    ChevronRight,
    Columns3,
    Copy,
    Eye,
    EyeOff,
    FolderInput,
    FolderPlus,
    GalleryHorizontalEnd,
    LayoutGrid,
    List,
    PanelLeft,
    PanelRight,
    PencilLine,
    RefreshCw,
    Search,
    Trash,
    X,
  } from "@lucide/svelte";
  import { api, basename, isApp, mediaOf, parentOf, type Entry, type Settings, type SidebarData, type TransferMode, type TransferPreview } from "$lib/api";
  import BatchRename from "$lib/BatchRename.svelte";
  import ContextMenu, { type MenuItem } from "$lib/ContextMenu.svelte";
  import TransferPanel from "$lib/TransferPanel.svelte";
  import { isCancelled, transfers, type JobProgress } from "$lib/transfers.svelte";
  import {
    drag,
    dropHere,
    endDrag,
    hover,
    setDropHandler,
    setLeaveWindowHandler,
    currentTarget,
  } from "$lib/drag.svelte";
  import { createDropPlanner, dropLabel } from "$lib/drop";
  import { PaneState, type View } from "$lib/pane-state.svelte";
  import Pane from "$lib/Pane.svelte";
  import Preview from "$lib/Preview.svelte";
  import FileIcon from "$lib/FileIcon.svelte";
  import Sidebar from "$lib/Sidebar.svelte";
  import Divider from "$lib/Divider.svelte";

  const left = new PaneState("left", showError);
  const right = new PaneState("right", showError);
  const panes = { left, right };

  let activeId = $state<"left" | "right">("left");
  const active = $derived(panes[activeId]);
  const other = $derived(activeId === "left" ? right : left);

  let home = $state("");
  let sidebarData = $state<SidebarData | null>(null);
  let settings = $state<Settings>({});
  /** False until saved settings are read, so nothing overwrites them on startup. */
  let settingsReady = $state(false);
  // Panel sizes, dragged with the dividers and saved when a drag ends. Until
  // it's dragged, the preview keeps sizing itself to the window.
  const SIDEBAR_WIDTH = 210;
  let sidebarWidth = $state(SIDEBAR_WIDTH);
  let previewWidth = $state<number | null>(null);
  let split = $state(0.5);
  let bodyEl = $state<HTMLElement>();
  let panesEl = $state<HTMLElement>();
  // Capped by the window too, so a smaller window never squeezes the panes out.
  const sidebarCss = $derived(`min(${sidebarWidth}px, 30vw)`);
  const previewCss = $derived(previewWidth ? `min(${previewWidth}px, 50vw)` : "clamp(280px, 24vw, 440px)");
  const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

  function saveSizes() {
    saveSettings({ ...settings, sidebarWidth, previewWidth: previewWidth ?? undefined, split });
  }

  let showSidebar = $state(true);
  let showPreview = $state(true);
  let searchInput = $state<HTMLInputElement>();

  type Prompt = {
    title: string;
    action: string;
    value: string;
    submit: (value: string) => Promise<void>;
    /** Select all of the text, rather than a file name without its extension. */
    selectAll?: boolean;
  };
  let prompt = $state<Prompt | null>(null);
  let toast = $state<string | null>(null);
  let busy = $state(false);
  let toastTimer: ReturnType<typeof setTimeout>;

  function showToast(message: string, ms: number) {
    toast = message;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toast = null), ms);
  }

  function showError(err: unknown) {
    showToast(String(err), 5000);
  }
  const showNote = (message: string) => showToast(message, 2500);

  async function run(task: () => Promise<unknown>) {
    busy = true;
    try {
      await task();
    } catch (err) {
      showError(err);
    } finally {
      busy = false;
    }
  }

  async function refreshBoth() {
    await Promise.all([left.refresh(), right.refresh()]);
  }

  // ── Commands ───────────────────────────────────────────────────────────

  function transfer(kind: "copy" | "move", targets = active.targets(), dest = other.isFolder ? other.path : null) {
    const paths = targets.map((e) => e.path);
    if (!paths.length) return;
    if (!dest) return showError("Open a folder in the other pane first.");
    moveOrCopy(paths, dest, kind);
  }

  function trash(targets = active.targets()) {
    const paths = targets.map((e) => e.path);
    if (paths.length) run(() => api.moveToTrash(paths).then(refreshBoth));
  }

  /** A copy or move ended badly: say so (unless it was cancelled), then refresh. */
  function jobFailed(err: unknown) {
    if (isCancelled(err)) showNote("Cancelled");
    else showError(err);
    refreshBoth().catch(showError);
  }

  /**
   * Copies or moves files into a folder as a job: long ones show progress
   * with a Cancel button, and the rest of the app stays usable meanwhile.
   */
  function moveOrCopy(paths: string[], dest: string, mode: TransferMode, expected?: TransferPreview) {
    if (!paths.length) return;
    const verb = mode === "copy" || expected?.moves.length === 0 ? "Copying" : expected?.copies.length ? "Transferring" : "Moving";
    transfers
      .run(verb, (id) => api.transfer(id, paths, dest, mode, expected))
      .then(refreshBoth, jobFailed);
  }

  const itemsLabel = (entries: Entry[]) => (entries.length === 1 ? `“${entries[0].name}”` : `${entries.length} items`);

  /** Puts files on the system clipboard, so they paste in Finder too. */
  function copyToClipboard(entries = active.targets(), asCut = false) {
    if (!entries.length) return;
    const paths = entries.map((e) => e.path);
    run(() =>
      api.clipboardCopy(paths, asCut).then(() => {
        showNote(asCut ? `Cut ${itemsLabel(entries)}: paste to move` : `Copied ${itemsLabel(entries)}`);
      }),
    );
  }

  /** Pastes files copied here or in Finder into the active pane; ⌥, or a cut, moves them. */
  function paste(move = false, dest = active.path) {
    if (!dest || dest.startsWith("tag:")) return showError("Open a folder to paste into.");
    api
      .clipboardPaste()
      .then(({ paths, cut }) => {
        if (!paths.length) return showNote("Nothing to paste");
        return moveOrCopy(paths, dest, move || cut ? "move" : "copy");
      })
      .catch(showError);
  }

  function duplicate(targets = active.targets()) {
    const paths = targets.map((e) => e.path);
    if (!paths.length) return;
    transfers.run("Duplicating", (id) => api.duplicate(id, paths)).then(refreshBoth, jobFailed);
  }

  /** Copy Path: one path per line, as text, through the Mac's own clipboard. */
  function copyPaths(paths: string[]) {
    if (!paths.length) return;
    api
      .clipboardCopyText(paths.join("\n"))
      .then(() => showNote(paths.length === 1 ? "Copied path" : `Copied ${paths.length} paths`))
      .catch(showError);
  }

  function newFolder() {
    const pane = active;
    if (!pane.isFolder) return showError("Open a folder first.");
    prompt = {
      title: "New folder",
      action: "Create",
      value: "untitled folder",
      submit: async (name) => {
        const created = await api.createFolder(pane.path, name);
        await pane.load(pane.path, { focus: created });
        pane.moveCursor(pane.cursor);
      },
    };
  }

  /** Batch rename: the items being renamed, and the pane they're in. */
  let batch = $state<{ pane: PaneState; entries: Entry[]; existing: Set<string> } | null>(null);

  async function applyBatch(renames: [string, string][]) {
    const pane = batch!.pane;
    await api.renameMany(renames);
    await pane.refresh();
    // Keep the renamed items selected under their new names.
    pane.selectPaths(new Set(renames.map(([from, name]) => parentOf(from) + "/" + name)));
  }

  /** F2: one item gets a quick rename; several open Batch Rename. */
  function rename(pane = active, targets = pane.targets()) {
    if (targets.length > 1) {
      batch = { pane, entries: targets, existing: new Set(pane.all.map((e) => e.path.toLowerCase())) };
      return;
    }
    const entry = targets[0];
    if (!entry) return;
    prompt = {
      title: `Rename “${entry.name}”`,
      action: "Rename",
      value: entry.name,
      submit: async (name) => {
        const renamed = await api.rename(entry.path, name);
        await pane.load(pane.path, { focus: renamed, keep: true });
        pane.moveCursor(pane.cursor);
      },
    };
  }

  function openLocation(location: string) {
    run(() => active.load(location));
  }

  async function submitPrompt(e: SubmitEvent) {
    e.preventDefault();
    if (!prompt) return;
    const { submit, value } = prompt;
    try {
      await submit(value);
      prompt = null;
    } catch (err) {
      showError(err);
    }
  }

  /** Focuses the dialog input and selects the name without its extension. */
  function selectName(input: HTMLInputElement) {
    tick().then(() => {
      input.focus();
      const dot = prompt?.selectAll ? -1 : input.value.lastIndexOf(".");
      input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
    });
  }

  /** Jumps the active pane to a typed or pasted path (⇧⌘G, like Finder). */
  function goToFolder() {
    const pane = active;
    prompt = {
      title: "Go to folder",
      action: "Go",
      value: pane.isFolder ? pane.path : home,
      selectAll: true,
      submit: async (value) => {
        let path = value.trim().replace(/^~(?=\/|$)/, home);
        // "Documents" or "../Other" are relative to the folder you're in.
        if (!path.startsWith("/")) path = `${pane.isFolder ? pane.path : home}/${path}`;
        await pane.load(path.length > 1 ? path.replace(/\/+$/, "") : path);
      },
    };
  }

  function appMouseDown(e: MouseEvent) {
    const target = e.target as Element;
    // Buttons don't take keyboard focus from the panes.
    if (target.closest("button")) e.preventDefault();
    // Clicking anywhere but text drops a text selection (say, in the
    // preview), so ⌘C goes back to copying files.
    if (!target.closest("pre, input, textarea, select, dd")) window.getSelection()?.removeAllRanges();
  }

  function searchKey(e: KeyboardEvent) {
    if (e.key === "Escape") {
      active.setFilter("");
      searchInput?.blur();
    } else if (e.key === "Enter" || e.key === "ArrowDown") {
      // Hand the keyboard back to the list, keeping the filter.
      e.preventDefault();
      searchInput?.blur();
      active.moveCursor(0);
    }
  }

  // ── Keyboard ───────────────────────────────────────────────────────────

  let typed = "";
  let typedTimer: ReturnType<typeof setTimeout>;

  function keyboardMenu(pane: PaneState, e: KeyboardEvent) {
    const root = document.querySelector(`[data-pane="${pane.id}"]`);
    if (!root) return;
    const current = pane.current;
    const useCursor = current && (!pane.selected.size || pane.selected.has(current.path));
    const index = useCursor ? pane.cursor : pane.entries.findIndex((entry) => pane.selected.has(entry.path));
    const anchor = root.querySelector(useCursor ? ".cursor" : ".selected") ?? root;
    const rect = anchor.getBoundingClientRect();
    openMenu(pane, e, index === -1 ? null : index, rect.left + 20, rect.top + Math.min(rect.height, 50));
  }

  function quickLook(pane = active, targets = pane.targets()) {
    if (!targets.length) return;
    const cursorPath = pane.current?.path;
    const start = targets.find((entry) => entry.path === cursorPath) ?? targets[0];
    // A single item can browse the visible files in pane order. Include a
    // folder when opened directly. Multiple selected items form their own list.
    const items = targets.length === 1
      ? pane.entries.filter((entry) => !entry.isDir || isApp(entry) || entry.path === start.path)
      : targets;
    const paths = items.map((entry) => entry.path);
    const index = paths.indexOf(start.path);
    if (index < 0) return showError("This item is no longer in the folder.");
    run(() => api.quickLook(paths, index));
  }

  function onKey(e: KeyboardEvent) {
    if (e.isComposing || e.defaultPrevented) return;
    if (prompt) {
      if (e.key === "Escape") prompt = null;
      return;
    }
    if (batch) {
      if (e.key === "Escape") batch = null;
      return;
    }
    if (menu) return;
    // Let text fields have their keys; checkboxes (permissions) shouldn't
    // swallow the shortcuts after being clicked.
    if (e.target instanceof HTMLInputElement && e.target.type !== "checkbox") return;
    if (e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.closest("textarea, select"))) return;

    const pane = active;
    // A selection in progress mustn't send file commands to the old selection.
    if (pane.marquee || pane.loadingSelection) {
      e.preventDefault();
      return;
    }
    const grid = pane.view === "grid";
    const columns = pane.view === "columns";
    const sideways = grid || pane.view === "gallery";
    const step = grid ? pane.columns : 1;
    const page = Math.max(1, Math.floor((window.innerHeight - 200) / (grid ? 132 : 26)) - 1) * step;
    const cmd = e.metaKey;

    const handled = (() => {
      switch (true) {
        case e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey):
          if (!e.repeat) keyboardMenu(pane, e);
          return true;
        case e.key === " " && !cmd && !e.ctrlKey && !e.altKey && !e.shiftKey:
          // Native controls keep their normal Space action. A held key must
          // not reopen the panel when Quick Look closes on Space.
          if (e.target instanceof HTMLElement && e.target.closest("button, input, [role='slider']")) return false;
          if (!e.repeat) quickLook(pane);
          return true;
        case e.key === "Tab":
          activeId = activeId === "left" ? "right" : "left";
          return true;
        case e.key === "ArrowDown" && cmd:
        case e.key === "Enter":
          run(async () => pane.open());
          return true;
        case e.key === "ArrowUp" && cmd:
        case e.key === "Backspace" && !cmd:
          run(async () => pane.goUp());
          return true;
        case e.key === "[" && cmd:
          run(async () => pane.goBack());
          return true;
        case e.key === "]" && cmd:
          run(async () => pane.goForward());
          return true;
        case e.key === "ArrowDown":
          pane.moveCursor(pane.cursor + step, e.shiftKey);
          return true;
        case e.key === "ArrowUp":
          pane.moveCursor(pane.cursor - step, e.shiftKey);
          return true;
        // Columns: right opens the folder, left goes back to its parent.
        case e.key === "ArrowRight" && columns:
          if (pane.current?.isDir && !isApp(pane.current)) run(async () => pane.open());
          return true;
        case e.key === "ArrowLeft" && columns:
          run(async () => pane.goUp());
          return true;
        case e.key === "ArrowRight" && sideways:
          pane.moveCursor(pane.cursor + 1, e.shiftKey);
          return true;
        case e.key === "ArrowLeft" && sideways:
          pane.moveCursor(pane.cursor - 1, e.shiftKey);
          return true;
        case e.key === "PageDown":
          pane.moveCursor(pane.cursor + page, e.shiftKey);
          return true;
        case e.key === "PageUp":
          pane.moveCursor(pane.cursor - page, e.shiftKey);
          return true;
        case e.key === "Home":
          pane.moveCursor(0, e.shiftKey);
          return true;
        case e.key === "End":
          pane.moveCursor(pane.entries.length - 1, e.shiftKey);
          return true;
        case e.key === "F5":
          transfer("copy");
          return true;
        case e.key === "F6":
          transfer("move");
          return true;
        case e.key === "F2":
          rename();
          return true;
        case e.key === "F7":
        case e.key.toLowerCase() === "n" && cmd && e.shiftKey:
          newFolder();
          return true;
        case e.code === "KeyG" && cmd && e.shiftKey:
          goToFolder();
          return true;
        case e.key === "F8":
        case e.key === "Backspace" && cmd:
          trash();
          return true;
        // Shift and Option change e.key on a Mac (⇧. is ">", ⌥R is "®"), so
        // these match the physical key instead.
        case e.code === "Period" && cmd && e.shiftKey:
          run(() => pane.toggleHidden());
          return true;
        case e.code === "KeyR" && cmd && e.altKey:
          if (pane.current) run(() => api.revealInFinder(pane.current!.path));
          return true;
        case e.code === "KeyR" && cmd:
          run(refreshBoth);
          return true;
        case e.code === "KeyP" && cmd && e.shiftKey:
          showPreview = !showPreview;
          return true;
        case e.code === "KeyS" && cmd && e.ctrlKey:
          showSidebar = !showSidebar;
          return true;
        case /^[1-4]$/.test(e.key) && cmd:
          pane.view = VIEWS[Number(e.key) - 1].view;
          return true;
        case e.key === "f" && cmd:
          searchInput?.focus();
          return true;
        case e.key === "a" && cmd:
          pane.selectAll();
          return true;
        // ⌥⌘C, as in Finder: the selection's paths, or this folder's.
        case e.code === "KeyC" && cmd && e.altKey && !e.shiftKey: {
          const targets = pane.targets();
          copyPaths(targets.length ? targets.map((t) => t.path) : pane.isFolder ? [pane.path] : []);
          return true;
        }
        case e.code === "KeyX" && cmd && !e.shiftKey && !e.altKey:
          // Cutting text in a field keeps working.
          if (window.getSelection()?.toString()) return false;
          copyToClipboard(pane.targets(), true);
          return true;
        // ⌘C/⌘V use the physical key: ⌥ changes e.key ("√" for ⌥V).
        case e.code === "KeyC" && cmd && !e.shiftKey && !e.altKey:
          // Copying text selected in the preview keeps working.
          if (window.getSelection()?.toString()) return false;
          copyToClipboard();
          return true;
        case e.code === "KeyV" && cmd && !e.shiftKey:
          paste(e.altKey);
          return true;
        case e.code === "KeyD" && cmd:
          duplicate();
          return true;
        case e.key === "Escape":
          if (pane.filter) pane.setFilter("");
          else pane.clearSelection();
          return true;
        case e.key.length === 1 && !cmd && !e.ctrlKey && !e.altKey:
          // Type the start of a name to jump to it.
          clearTimeout(typedTimer);
          typed += e.key;
          typedTimer = setTimeout(() => (typed = ""), 800);
          pane.jumpTo(typed);
          return true;
        default:
          return false;
      }
    })();

    if (handled) e.preventDefault();
  }

  // ── Startup ────────────────────────────────────────────────────────────

  let sidebarRequest = 0;
  async function loadSidebar() {
    const request = ++sidebarRequest;
    try {
      const data = await api.sidebar(settings.favorites ?? null);
      if (request === sidebarRequest) sidebarData = data;
    } catch (err) {
      if (request === sidebarRequest) showError(err);
    }
  }

  // Saves go out one at a time, in order, so a quick run of changes can't
  // finish out of order and leave an older version on disk.
  let saving: Promise<unknown> = Promise.resolve();
  function saveSettings(next: Settings) {
    settings = next;
    if (!settingsReady) return;
    saving = saving.then(() => api.writeSettings(next)).catch(showError);
  }

  // Observe pane preferences only. Reading unrelated settings here would
  // feed each settings write back into this effect.
  $effect(() => {
    if (!settingsReady || !left.path || !right.path) return;
    const session = { active: activeId, left: left.session, right: right.session };
    untrack(() => saveSettings({ ...settings, session }));
  });

  // Start each edit from the latest saved order, including unplugged drives.
  // Only the first edit of the default list needs to ask macOS for its paths.
  let favoriteEdits: Promise<void> = Promise.resolve();
  function editFavorites(edit?: (paths: string[]) => string[] | Promise<string[]>) {
    favoriteEdits = favoriteEdits.then(async () => {
      if (edit) {
        const paths = settings.favorites ?? (await api.sidebar(null)).favorites.map((f) => f.path);
        const favorites = await edit(paths);
        saveSettings({ ...settings, favorites });
      } else {
        const { favorites: _, ...rest } = settings;
        saveSettings(rest);
      }
      void loadSidebar();
    }).catch(showError);
  }

  function insertFavorites(list: string[], paths: string[], before: string | null) {
    const adding = new Set(paths);
    const anchor = before == null ? -1 : list.indexOf(before);
    const at = anchor < 0 ? list.length : anchor;
    const keep = (path: string) => !adding.has(path);
    return [...list.slice(0, at).filter(keep), ...adding, ...list.slice(at).filter(keep)];
  }

  function addFavorites(paths: string[], before: string | null) {
    editFavorites((list) => insertFavorites(list, paths, before));
  }

  /** Folders among files dropped from Finder, which supplies only paths. */
  async function droppedFolders(paths: string[]) {
    const checked = await Promise.all(
      paths.map((p) =>
        api
          .details(p)
          .then((d) => (d.items != null && !p.endsWith(".app") ? p : null))
          .catch(() => null),
      ),
    );
    const folders = checked.filter((p): p is string => p != null);
    if (!folders.length) throw "Only folders can be added to Favourites.";
    return folders;
  }

  function removeFavorite(path: string) {
    editFavorites((paths) => paths.filter((p) => p !== path));
  }

  function resetFavorites() {
    editFavorites();
  }

  /** Shows or hides a whole sidebar section (from its right-click menu). */
  function showSection(name: string) {
    const hidden = settings.hiddenSections ?? [];
    saveSettings({
      ...settings,
      hiddenSections: hidden.includes(name) ? hidden.filter((n) => n !== name) : [...hidden, name],
    });
  }

  /** Puts a folder at the top of Recents, unless the sidebar already lists it. */
  function remember(path: string) {
    if (!settingsReady || !path || path.startsWith("tag:")) return;
    const pinned = [...(sidebarData?.favorites ?? []), ...(sidebarData?.volumes ?? [])];
    if (pinned.some((p) => p.path === path)) return;
    const recents = settings.recents ?? [];
    if (recents[0] === path) return;
    saveSettings({ ...settings, recents: [path, ...recents.filter((p) => p !== path)].slice(0, 8) });
  }

  // A folder counts as visited once you stay in it for a moment, so the ones
  // you pass through on the way somewhere don't fill up Recents.
  const rememberTimers: Record<string, ReturnType<typeof setTimeout>> = {};
  function rememberSoon(pane: PaneState) {
    const path = pane.path;
    clearTimeout(rememberTimers[pane.id]);
    rememberTimers[pane.id] = setTimeout(() => pane.path === path && remember(path), 1500);
  }

  $effect(() => {
    void left.path;
    untrack(() => rememberSoon(left));
  });
  $effect(() => {
    void right.path;
    untrack(() => rememberSoon(right));
  });

  function toggleSection(name: string) {
    const collapsed = settings.collapsed ?? [];
    saveSettings({
      ...settings,
      collapsed: collapsed.includes(name) ? collapsed.filter((n) => n !== name) : [...collapsed, name],
    });
  }

  // ── Drag and drop ──────────────────────────────────────────────────────

  const planDrop = createDropPlanner();
  $effect(() => {
    const drop = planDrop(drag.payload, currentTarget(), drag.alt, drag.meta);
    if (!drop || drop === "add") {
      drag.verdict = drop ? "+ Favourites" : null;
      return;
    }
    let current = true;
    drag.verdict = "Checking…";
    drop.preview.then(
      (plan) => { if (current) drag.verdict = dropLabel(plan); },
      () => { if (current) drag.verdict = null; },
    );
    return () => { current = false; };
  });

  setDropHandler((payload, target, { alt, meta }) => {
    const before = target.index == null ? null : sidebarData?.favorites[target.index]?.path ?? null;
    if (payload.kind === "favorite") {
      if (target.zone === "favorites") {
        editFavorites((list) => list.includes(payload.path) ? insertFavorites(list, [payload.path], before) : list);
      }
      return;
    }
    const drop = planDrop(payload, target, alt, meta);
    if (!drop) {
      if (target.zone === "favorites" && target.path == null) showError("Only folders can be added to Favourites.");
      return;
    }
    if (drop === "add") {
      if (payload.kind === "entries") {
        const paths = payload.entries.filter((e) => e.isDir && !isApp(e)).map((e) => e.path);
        addFavorites(paths, before);
      } else if (payload.kind === "files") {
        editFavorites(async (list) => insertFavorites(list, await droppedFolders(payload.paths), before));
      }
      return;
    }
    drop.preview.then((plan) => {
      if (plan.moves.length || plan.copies.length) moveOrCopy(drop.paths, drop.dest, drop.mode, plan);
    }).catch(showError);
  });

  // Dragging past the window's edge hands the files to macOS, so they can be
  // dropped into Finder, Mail or any app. Copies unless ⌘ is held.
  setLeaveWindowHandler((payload, { meta }) => {
    if (payload.kind === "entries") api.dragOut(payload.entries.map((e) => e.path), meta).catch(showError);
  });

  // Spring-loaded folders: hold a drag over a folder and it opens, so you can
  // drop deeper. Sidebar folders open in the active pane.
  $effect(() => {
    const { overPath: path, overSpring, overPane } = drag;
    const kind = drag.payload?.kind;
    if (!path || !overSpring || (kind !== "entries" && kind !== "files")) return;
    const pane = overPane === "left" || overPane === "right" ? panes[overPane] : active;
    const timer = setTimeout(() => {
      if (pane.path !== path) pane.load(path).catch(showError);
    }, 900);
    return () => clearTimeout(timer);
  });

  // ── Right-click menus ─────────────────────────────────────────────────

  type Menu = {
    x: number;
    y: number;
    items: MenuItem[];
    source?: { pane: PaneState; folder: string; targets: Entry[] };
  };
  let menu = $state.raw<Menu | null>(null);

  // A refresh may reorder rows while the menu is open. Keep it only
  // while the original folder and every file still appear in the pane.
  function dismissStaleMenu() {
    const source = menu?.source;
    if (!source) return;
    const { pane, folder, targets } = source;
    if (pane.path !== folder) {
      menu = null;
      return;
    }
    if (!targets.length) return;
    const missing = new Set(targets.map((entry) => entry.path));
    for (const entry of pane.entries) {
      missing.delete(entry.path);
      if (!missing.size) return;
    }
    menu = null;
  }
  $effect(dismissStaleMenu);

  function openMenu(
    pane: PaneState,
    e: MouseEvent | KeyboardEvent,
    index: number | null,
    x = "clientX" in e ? e.clientX : 0,
    y = "clientY" in e ? e.clientY : 0,
  ) {
    e.preventDefault();
    e.stopPropagation();
    // File rows and image previews share the same right-click selection rules.
    if (index != null) {
      const entry = pane.entries[index];
      if (!entry) return;
      if (!pane.selected.has(entry.path)) pane.moveCursor(index);
    }
    activeId = pane.id as "left" | "right";
    const targets = index == null ? [] : pane.targets();
    menu = {
      x, y,
      source: { pane, folder: pane.path, targets },
      items: index == null ? spaceMenu(pane) : itemMenu(pane, targets),
    };
  }

  /** For the selected files and folders. */
  function itemMenu(pane: PaneState, targets: Entry[]): MenuItem[] {
    // A watcher can refresh either pane while this menu is open. Never
    // substitute the file that happens to occupy the old cursor position.
    const folder = pane.path;
    const dest = other.isFolder ? other.path : null;
    const one = targets.length === 1 ? targets[0] : null;
    const folders = targets.filter((t) => t.isDir && !isApp(t));
    const openAll = () => (one ? run(async () => pane.open(one)) : targets.forEach((t) => !t.isDir && api.openPath(t.path)));
    return [
      { label: "Open", shortcut: "⌘↓", action: openAll },
      { label: "Quick Look", shortcut: "Space", action: () => quickLook(pane, targets) },
      ...(one && mediaOf(one) === "image" ? [{
        label: "Set Desktop Picture",
        action: () => run(async () => {
          await api.setWallpaper(one.path);
          showNote("Desktop picture updated");
        }),
      }] : []),
      { label: "Show in Finder", shortcut: "⌥⌘R", action: () => run(() => api.revealInFinder(targets[0].path)) },
      "separator",
      { label: one ? "Cut" : `Cut ${targets.length} Items`, shortcut: "⌘X", action: () => copyToClipboard(targets, true) },
      { label: one ? "Copy" : `Copy ${targets.length} Items`, shortcut: "⌘C", action: () => copyToClipboard(targets) },
      { label: "Paste", shortcut: "⌘V", disabled: !pane.isFolder, action: () => paste(false, folder) },
      { label: "Duplicate", shortcut: "⌘D", action: () => duplicate(targets) },
      "separator",
      { label: "Copy to Other Pane", shortcut: "F5", disabled: !dest, action: () => transfer("copy", targets, dest) },
      { label: "Move to Other Pane", shortcut: "F6", disabled: !dest, action: () => transfer("move", targets, dest) },
      "separator",
      { label: one ? "Rename…" : `Rename ${targets.length} Items…`, shortcut: "F2", action: () => rename(pane, targets) },
      { label: "Add to Favourites", disabled: !folders.length, action: () => addFavorites(folders.map((f) => f.path), null) },
      { label: one ? "Copy Path" : "Copy Paths", shortcut: "⌥⌘C", action: () => copyPaths(targets.map((t) => t.path)) },
      "separator",
      { label: "Move to Bin", shortcut: "⌘⌫", danger: true, action: () => trash(targets) },
    ];
  }

  /** For empty space in a pane. */
  function spaceMenu(pane: PaneState): MenuItem[] {
    const folder = pane.path;
    return [
      { label: "New Folder", shortcut: "⇧⌘N", disabled: !pane.isFolder, action: newFolder },
      { label: "Paste", shortcut: "⌘V", disabled: !pane.isFolder, action: () => paste(false, folder) },
      { label: "Copy Folder Path", disabled: !pane.isFolder, action: () => copyPaths([folder]) },
      "separator",
      { heading: "View" },
      ...VIEWS.map((v) => ({
        label: v.label,
        shortcut: v.key,
        checked: pane.view === v.view,
        action: () => (pane.view = v.view),
      })),
      "separator",
      { label: "Show Hidden Files", shortcut: "⇧⌘.", checked: pane.showHidden, action: () => run(() => pane.toggleHidden()) },
      { label: "Refresh", shortcut: "⌘R", action: () => run(refreshBoth) },
    ];
  }

  const VIEWS: { view: View; label: string; key: string }[] = [
    { view: "grid", label: "Icons", key: "⌘1" },
    { view: "list", label: "List", key: "⌘2" },
    { view: "columns", label: "Columns", key: "⌘3" },
    { view: "gallery", label: "Gallery", key: "⌘4" },
  ];
  const VIEW_ICONS = { grid: LayoutGrid, list: List, columns: Columns3, gallery: GalleryHorizontalEnd };

  onMount(() => {
    // Refresh a pane shortly after its folder changes on disk; bursts of
    // events (e.g. a big copy) collapse into one reload.
    const timers: Record<string, ReturnType<typeof setTimeout>> = {};
    const unlistenDir = listen<{ pane: "left" | "right"; path: string }>("dir-changed", ({ payload }) => {
      const pane = panes[payload.pane];
      if (!pane || pane.path !== payload.path) return;
      clearTimeout(timers[payload.pane]);
      timers[payload.pane] = setTimeout(() => {
        // Skip if the user has since moved on, so a refresh of the old folder
        // can't override their navigation.
        if (pane.path !== payload.path) return;
        pane.refresh().catch(showError);
      }, 150);
    });
    // Files dragged in from Finder or another app. On macOS wry reports the
    // position in points (the page's own units) even though it's typed as a
    // PhysicalPosition; elsewhere it's in device pixels.
    const dropScale = navigator.userAgent.includes("Mac") ? 1 : devicePixelRatio;
    const unlistenDrop = getCurrentWebview().onDragDropEvent(({ payload: e }) => {
      if (e.type === "leave") return endDrag();
      const x = e.position.x / dropScale;
      const y = e.position.y / dropScale;
      if (e.type === "enter") drag.payload = { kind: "files", paths: e.paths };
      hover(x, y);
      if (e.type === "drop") {
        if (!drag.payload) drag.payload = { kind: "files", paths: e.paths };
        dropHere();
        endDrag();
      }
    });
    const unlistenProgress = listen<JobProgress>("transfer-progress", ({ payload }) => transfers.update(payload));
    // After a drag out (files may have moved), refresh.
    const unlistenDragOut = listen<boolean>("drag-out-done", ({ payload: dropped }) => {
      if (dropped) refreshBoth().catch(showError);
    });
    const unlistenVolumes = listen("volumes-changed", () => {
      clearTimeout(timers.volumes);
      timers.volumes = setTimeout(loadSidebar, 500);
    });

    favoriteEdits = api
      .readSettings()
      .then((saved) => {
        settings = saved;
        sidebarWidth = saved.sidebarWidth ?? SIDEBAR_WIDTH;
        previewWidth = saved.previewWidth ?? null;
        split = saved.split ?? 0.5;
        toolbar = tidyToolbar(saved.toolbar);
        activeId = saved.session?.active === "right" ? "right" : "left";
        settingsReady = true;
      })
      .catch(showError)
      .finally(() => { void loadSidebar(); });
    Promise.all([api.homeDir(), favoriteEdits])
      .then(([h]) => {
        home = h;
        return Promise.all([left.restore(h, settings.session?.left), right.restore(h, settings.session?.right)]);
      })
      .catch(showError);

    return () => {
      unlistenDir.then((fn) => fn());
      unlistenVolumes.then((fn) => fn());
      unlistenDrop.then((fn) => fn());
      unlistenDragOut.then((fn) => fn());
      unlistenProgress.then((fn) => fn());
      for (const timer of [...Object.values(timers), ...Object.values(rememberTimers)]) clearTimeout(timer);
    };
  });

  const hasTargets = $derived(active.selected.size > 0 || !!active.current);

  // ── Toolbar ───────────────────────────────────────────────────────────
  // The buttons right of the title, in the user's order: drag one sideways
  // to move it. "|" starts a new group.

  type Tool = { title: string; icon: typeof RefreshCw; size?: number; on?: boolean; off?: boolean; action: () => void };

  const DEFAULT_TOOLBAR = [
    ...VIEWS.map((v) => v.view),
    "|",
    "sidebar",
    "preview",
    "hidden",
    "|",
    "refresh",
    "copy",
    "move",
    "new-folder",
    "rename",
    "trash",
  ];

  const tools: Record<string, Tool> = $derived({
    ...Object.fromEntries(
      VIEWS.map((v) => [
        v.view,
        { title: `${v.label} (${v.key})`, icon: VIEW_ICONS[v.view], on: active.view === v.view, action: () => (active.view = v.view) },
      ]),
    ),
    sidebar: { title: "Sidebar (⌃⌘S)", icon: PanelLeft, on: showSidebar, action: () => (showSidebar = !showSidebar) },
    preview: { title: "Preview (⌘⇧P)", icon: PanelRight, on: showPreview, action: () => (showPreview = !showPreview) },
    hidden: {
      title: "Hidden files (⌘⇧.)",
      icon: active.showHidden ? Eye : EyeOff,
      on: active.showHidden,
      action: () => run(() => active.toggleHidden()),
    },
    refresh: { title: "Refresh (⌘R)", icon: RefreshCw, size: 15, action: () => run(refreshBoth) },
    copy: { title: "Copy to other pane (F5)", icon: Copy, off: busy || !hasTargets, action: () => transfer("copy") },
    move: { title: "Move to other pane (F6)", icon: FolderInput, off: busy || !hasTargets, action: () => transfer("move") },
    "new-folder": { title: "New folder (F7)", icon: FolderPlus, off: busy, action: newFolder },
    rename: { title: "Rename (F2)", icon: PencilLine, off: busy || !active.current, action: rename },
    trash: { title: "Move to Bin (⌘⌫)", icon: Trash, off: busy || !hasTargets, action: trash },
  });

  /** Known buttons only, any missing (new in an update) added at the end, and no empty groups. */
  function tidyToolbar(order: string[] | undefined): string[] {
    const known = DEFAULT_TOOLBAR.filter((t) => t !== "|");
    const out: string[] = [];
    for (const t of order ?? DEFAULT_TOOLBAR) {
      if (t === "|" ? out.length > 0 && out.at(-1) !== "|" : known.includes(t) && !out.includes(t)) out.push(t);
    }
    for (const t of known) if (!out.includes(t)) out.push(t);
    while (out.at(-1) === "|") out.pop();
    return out;
  }

  let toolbar = $state(tidyToolbar(undefined));
  let toolsEl = $state<HTMLElement>();
  /** The button being dragged, if any. */
  let toolDrag = $state<string | null>(null);
  const toolGroups = $derived(toolbar.join(" ").split(" | ").map((g) => g.split(" ").filter(Boolean)));

  /** Dragging a button sideways moves it; a plain click still clicks it. */
  function startToolDrag(e: MouseEvent, id: string) {
    if (e.button !== 0 || !toolsEl) return;
    const before = toolbar;
    // Where everything sits now. The new place is worked out against this,
    // so buttons don't jitter as they shift to make room.
    const groups = [...toolsEl.querySelectorAll<HTMLElement>(".group")].map((g) => g.getBoundingClientRect());
    let g = 0;
    const centres = before.map((t) => {
      if (t === "|") return (groups[g].right + groups[++g].left) / 2;
      const box = toolsEl!.querySelector(`[data-tool="${t}"]`)!.getBoundingClientRect();
      return (box.left + box.right) / 2;
    });
    const rest = before.filter((t) => t !== id);
    const restCentres = centres.filter((_, i) => before[i] !== id);

    const move = (ev: MouseEvent) => {
      if (!toolDrag) {
        if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 5) return;
        toolDrag = id;
        document.body.classList.add("moving-tool");
      }
      const at = restCentres.filter((x) => x < ev.clientX).length;
      toolbar = [...rest.slice(0, at), id, ...rest.slice(at)];
    };
    const finish = (keep: boolean) => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      window.removeEventListener("keydown", key, true);
      if (!toolDrag) return;
      toolDrag = null;
      document.body.classList.remove("moving-tool");
      toolbar = keep ? tidyToolbar(toolbar) : before;
      if (keep) saveSettings({ ...settings, toolbar });
      // The release would otherwise click whatever button is under it.
      const swallow = (ev: Event) => ev.stopPropagation();
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallow, true), 0);
    };
    const up = () => finish(true);
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape" || !toolDrag) return;
      ev.stopPropagation();
      finish(false);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    window.addEventListener("keydown", key, true);
  }

  function toolbarMenu(e: MouseEvent) {
    e.preventDefault();
    menu = {
      x: e.clientX,
      y: e.clientY,
      items: [
        { heading: "Drag buttons to move them" },
        {
          label: "Reset Toolbar",
          disabled: settings.toolbar == null,
          action: () => {
            toolbar = tidyToolbar(undefined);
            saveSettings({ ...settings, toolbar: undefined });
          },
        },
      ],
    };
  }
</script>

<!-- The webview's own menu (Reload, Inspect…) isn't useful here; text keeps it
     for copy and paste. -->
<svelte:window
  onkeydown={onKey}
  oncontextmenu={(e) => !(e.target as Element).closest("input, textarea, pre") && e.preventDefault()}
/>
<svelte:head><title>Patina — {active.title}</title></svelte:head>

<!-- Clicking a button keeps keyboard focus on the panes (no focus ring, and
     Return still opens the selected file). -->
<div
  class="app"
  class:no-sidebar={!showSidebar}
  style:grid-template-columns={showSidebar ? `${sidebarCss} minmax(0, 1fr)` : undefined}
  role="presentation"
  onmousedown={appMouseDown}
>
  {#if showSidebar}
    <Sidebar
      data={sidebarData}
      current={active.path}
      collapsed={settings.collapsed ?? []}
      hidden={settings.hiddenSections ?? []}
      recents={settings.recents ?? []}
      customFavorites={settings.favorites != null}
      onopen={openLocation}
      ontoggle={toggleSection}
      onremove={removeFavorite}
      onshow={showSection}
      onresetfavorites={resetFavorites}
      onclearrecents={() => saveSettings({ ...settings, recents: [] })}
      onmenu={(e, items) => (menu = { x: e.clientX, y: e.clientY, items })}
    />
    <Divider
      left={sidebarCss}
      label="Resize the sidebar"
      onmove={(x) => (sidebarWidth = clamp(Math.round(x), 160, 400))}
      ondone={saveSizes}
      onreset={() => ((sidebarWidth = SIDEBAR_WIDTH), saveSizes())}
    />
  {/if}

  <div class="main">
    <header class="toolbar" data-tauri-drag-region>
      <div class="group">
        <button onclick={() => run(async () => active.goBack())} disabled={!active.canGoBack} title="Back (⌘[)">
          <ChevronLeft size={17} />
        </button>
        <button onclick={() => run(async () => active.goForward())} disabled={!active.canGoForward} title="Forward (⌘])">
          <ChevronRight size={17} />
        </button>
      </div>
      <h1 data-tauri-drag-region>{active.title}</h1>

      <span class="flex" data-tauri-drag-region></span>

      <div class="tools" bind:this={toolsEl} role="toolbar" tabindex="-1" oncontextmenu={toolbarMenu}>
        {#each toolGroups as group, g (g)}
          {#if group.length}
            <div class="group">
              {#each group as id (id)}
                {@const t = tools[id]}
                {@const Icon = t.icon}
                <!-- Dimmed rather than disabled, so it can still be dragged. -->
                <button
                  data-tool={id}
                  class:on={t.on}
                  class:off={t.off}
                  class:lifted={toolDrag === id}
                  aria-disabled={t.off}
                  title={t.title}
                  onmousedown={(e) => startToolDrag(e, id)}
                  onclick={() => !t.off && t.action()}
                >
                  <Icon size={t.size ?? 16} />
                </button>
              {/each}
            </div>
          {/if}
        {/each}
      </div>

      <label class="search">
        <Search size={14} />
        <input
          bind:this={searchInput}
          value={active.filter}
          oninput={(e) => active.setFilter(e.currentTarget.value)}
          onkeydown={searchKey}
          placeholder="Search"
          spellcheck="false"
          autocomplete="off"
        />
        {#if active.filter}
          <button class="clear" onclick={() => active.setFilter("")} title="Clear"><X size={12} /></button>
        {/if}
      </label>
    </header>

    <div
      class="body"
      class:with-preview={showPreview}
      style:grid-template-columns={showPreview ? `minmax(0, 1fr) ${previewCss}` : undefined}
      bind:this={bodyEl}
    >
      <div class="panes" style:grid-template-columns="{split * 1000}fr {(1 - split) * 1000}fr" bind:this={panesEl}>
        <Pane
          pane={left}
          {home}
          active={activeId === "left"}
          onactivate={() => (activeId = "left")}
          oncontext={(e, i) => openMenu(left, e, i)}
        />
        <Pane
          pane={right}
          {home}
          active={activeId === "right"}
          onactivate={() => (activeId = "right")}
          oncontext={(e, i) => openMenu(right, e, i)}
        />
        <Divider
          left="{split * 100}%"
          label="Resize the panes"
          onmove={(x) => {
            const box = panesEl!.getBoundingClientRect();
            const min = Math.min(0.45, 220 / box.width);
            split = clamp((x - box.left) / box.width, min, 1 - min);
          }}
          ondone={saveSizes}
          onreset={() => ((split = 0.5), saveSizes())}
        />
      </div>
      {#if showPreview}
        <Divider
          left="calc(100% - {previewCss})"
          label="Resize the preview"
          onmove={(x) => {
            const box = bodyEl!.getBoundingClientRect();
            previewWidth = clamp(Math.round(box.right - x), 240, Math.max(240, Math.min(800, box.width - 440)));
          }}
          ondone={saveSizes}
          onreset={() => ((previewWidth = null), saveSizes())}
        />
        <Preview
          entry={active.current}
          onimagecontext={(e) => openMenu(active, e, active.cursor)}
          fields={settings.previewFields}
          onfields={(previewFields) => saveSettings({ ...settings, previewFields })}
          onerror={showError}
        />
      {/if}
    </div>
  </div>

  {#if drag.payload}
    {@const p = drag.payload}
    {@const label =
      p.kind === "favorite"
        ? (sidebarData?.favorites.find((place) => place.path === p.path)?.name ?? basename(p.path))
        : p.kind === "files"
          ? p.paths.length === 1
            ? basename(p.paths[0])
            : `${p.paths.length} items`
          : p.entries.length === 1
            ? p.entries[0].name
            : `${p.entries.length} items`}
    <div
      class="ghost"
      class:refused={p.kind !== "favorite" && !!drag.over && !drag.verdict}
      style:left="{drag.x + 14}px"
      style:top="{drag.y + 10}px"
    >
      {#if p.kind === "entries"}<FileIcon entry={p.entries[0]} size={16} />{/if}
      <span>{label}</span>
      {#if drag.verdict}
        <em class="verb">{drag.verdict}</em>
      {/if}
    </div>
  {/if}

  <TransferPanel />

  {#if batch}
    <BatchRename entries={batch.entries} existing={batch.existing} onclose={() => (batch = null)} onapply={applyBatch} />
  {/if}

  {#if menu}
    {#key menu}
      <ContextMenu x={menu.x} y={menu.y} items={menu.items} onclose={() => (menu = null)} />
    {/key}
  {/if}

  {#if toast}
    <div class="toast" role="alert">{toast}</div>
  {/if}

  {#if prompt}
    <div
      class="backdrop"
      role="presentation"
      onmousedown={(e) => e.target === e.currentTarget && (prompt = null)}
    >
      <form class="dialog" onsubmit={submitPrompt}>
        <h2>{prompt.title}</h2>
        <input bind:value={prompt.value} use:selectName spellcheck="false" autocomplete="off" />
        <div class="actions">
          <button type="button" onclick={() => (prompt = null)}>Cancel</button>
          <button type="submit" class="primary" disabled={!prompt.value.trim()}>{prompt.action}</button>
        </div>
      </form>
    </div>
  {/if}
</div>

<style>
  /* Slate greys with a darker inset sidebar; purple sidebar icons, orange accents. */
  :global(:root) {
    --bg: #36373c;
    --pane: #36373c;
    --sidebar: #2b2c30;
    --panel: #313236;
    --well: #2a2b2f;
    --border: #2a2b2f;
    --line: #45464b;
    --text: #f2f2f3;
    --muted: #c3c4c8;
    --faint: #8f9095;
    --hover: rgba(255, 255, 255, 0.06);
    --stripe: rgba(255, 255, 255, 0.015);
    --selection: #4c4d53;
    --selection-muted: #414247;
    --cursor: rgba(255, 255, 255, 0.16);
    --cursor-label: #2f6fe4;
    --cursor-label-text: #ffffff;
    --active-bar: #f2a33a;
    --accent: #f2a33a;
    --sidebar-icon: #b48cff;
    --blue: #2f6fe4;
    --folder: #5ab0f5;
    --file: #e4e5e8;
    --button: #2b2c30;
    --button-hover: #3a3b40;
    --button-on: #4c4d53;
    color-scheme: dark;
  }

  :global(html, body) {
    margin: 0;
    height: 100%;
    overflow: hidden;
    background: var(--bg);
    color: var(--text);
    font: 13px/1.3 -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif;
    -webkit-user-select: none;
    user-select: none;
    cursor: default;
  }
  :global(button) {
    font: inherit;
    color: inherit;
    background: none;
    border: 0;
    padding: 0;
    cursor: default;
  }
  :global(::-webkit-scrollbar) {
    width: 10px;
    height: 10px;
  }
  :global(button:focus) {
    outline: none;
  }
  /* Rows and tiles take focus when clicked; the cursor highlight already
     shows where you are, so the browser's focus ring would be a second one. */
  :global([tabindex="-1"]:focus) {
    outline: none;
  }
  :global(::-webkit-scrollbar-thumb) {
    background: #55565c;
    border-radius: 5px;
    border: 2px solid transparent;
    background-clip: padding-box;
  }

  .app {
    position: relative;
    display: grid;
    grid-template-columns: 210px minmax(0, 1fr);
    height: 100vh;
  }
  .app.no-sidebar {
    grid-template-columns: minmax(0, 1fr);
  }

  .main {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
  }

  .toolbar {
    flex: none;
    display: flex;
    align-items: center;
    gap: 8px;
    height: 52px;
    padding: 0 12px;
    background: var(--bg);
  }
  /* The window's traffic lights sit here when the sidebar is hidden. */
  .no-sidebar .toolbar {
    padding-left: 84px;
  }
  .toolbar h1 {
    margin: 0 4px;
    min-width: 0;
    font-size: 14px;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .flex {
    flex: 1;
    align-self: stretch;
  }
  .group {
    flex: none;
    display: flex;
    gap: 2px;
    padding: 3px;
    border-radius: 9px;
    background: var(--button);
    border: 1px solid var(--border);
  }
  .group button {
    display: grid;
    place-items: center;
    width: 30px;
    height: 26px;
    border-radius: 6px;
    color: var(--muted);
  }
  .group button:hover:not(:disabled) {
    background: var(--button-hover);
    color: var(--text);
  }
  .group button.on {
    background: var(--button-on);
    color: var(--text);
  }
  .group button:disabled,
  .group button.off {
    opacity: 0.35;
  }
  .group button.off:hover {
    background: none;
    color: var(--muted);
  }
  .tools {
    flex: none;
    display: flex;
    gap: 8px;
  }
  /* The button being moved, and the cursor while it is. */
  .group button.lifted {
    background: var(--button-on);
    color: var(--text);
    opacity: 1;
    box-shadow: 0 0 0 1px var(--accent);
  }
  :global(body.moving-tool),
  :global(body.moving-tool *) {
    cursor: grabbing !important;
  }

  .search {
    flex: 0 1 220px;
    min-width: 120px;
    display: flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 10px;
    border-radius: 9px;
    background: var(--button);
    border: 1px solid var(--border);
    color: var(--faint);
  }
  .search:focus-within {
    border-color: var(--line);
  }
  .search input {
    flex: 1;
    min-width: 0;
    border: 0;
    outline: none;
    background: none;
    color: var(--text);
    font: inherit;
  }
  .search .clear {
    display: grid;
    place-items: center;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: var(--button-on);
    color: var(--text);
  }

  .body {
    position: relative;
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
  }
  .body.with-preview {
    /* The preview panel widens on bigger windows. */
    grid-template-columns: minmax(0, 1fr) clamp(280px, 24vw, 440px);
  }
  .panes {
    position: relative;
    min-height: 0;
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 1px;
    background: var(--border);
  }

  .ghost {
    position: fixed;
    z-index: 50;
    display: flex;
    align-items: center;
    gap: 6px;
    max-width: 260px;
    padding: 4px 10px;
    border-radius: 7px;
    background: var(--panel);
    border: 1px solid var(--line);
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
    font-size: 12px;
    pointer-events: none;
  }
  .ghost span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ghost.refused {
    opacity: 0.55;
  }
  .ghost .verb {
    flex: none;
    padding: 1px 6px;
    border-radius: 4px;
    background: var(--blue);
    color: #fff;
    font-style: normal;
    font-size: 11px;
    font-weight: 600;
  }
  /* While a divider is dragged: its cursor everywhere, and nothing else reacts. */
  :global(body.resizing),
  :global(body.resizing *) {
    cursor: col-resize !important;
    -webkit-user-select: none !important;
    user-select: none !important;
  }
  :global(body.resizing iframe),
  :global(body.resizing video) {
    pointer-events: none;
  }

  :global(body.dragging),
  :global(body.dragging *) {
    cursor: grabbing !important;
  }

  .toast {
    position: fixed;
    left: 50%;
    bottom: 24px;
    transform: translateX(-50%);
    max-width: min(560px, 90vw);
    padding: 9px 14px;
    border-radius: 8px;
    background: var(--panel);
    border: 1px solid var(--line);
    color: var(--text);
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.5);
  }

  .backdrop {
    position: fixed;
    inset: 0;
    display: grid;
    place-items: start center;
    padding-top: 18vh;
    background: rgba(0, 0, 0, 0.45);
  }
  .dialog {
    width: min(380px, 90vw);
    padding: 16px;
    border-radius: 12px;
    background: var(--panel);
    border: 1px solid var(--line);
    box-shadow: 0 20px 50px rgba(0, 0, 0, 0.6);
  }
  .dialog h2 {
    margin: 0 0 10px;
    font-size: 13px;
    font-weight: 600;
  }
  .dialog input {
    width: 100%;
    box-sizing: border-box;
    padding: 7px 9px;
    border-radius: 7px;
    border: 1px solid var(--border);
    background: var(--well);
    color: var(--text);
    font: inherit;
    outline: none;
    -webkit-user-select: text;
    user-select: text;
  }
  .dialog input:focus {
    border-color: var(--blue);
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 14px;
  }
  .actions button {
    padding: 5px 12px;
    border-radius: 7px;
    background: var(--button);
    border: 1px solid var(--border);
  }
  .actions .primary {
    background: var(--blue);
    border-color: var(--blue);
    color: #fff;
    font-weight: 500;
  }
  .actions .primary:disabled {
    opacity: 0.5;
  }
</style>
