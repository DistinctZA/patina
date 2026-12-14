<script lang="ts">
  import type { Entry } from "./api";
  import { startDrag } from "./drag.svelte";
  import { listenForSelection, type Box, type Layout } from "./marquee";
  import type { PaneState } from "./pane-state.svelte";

  let { pane, viewport, layout, entries, path }: {
    pane: PaneState;
    viewport: HTMLElement | undefined;
    layout: Layout;
    entries: Entry[];
    path: string;
  } = $props();

  let box = $state.raw<Box | null>(null);

  function commit(paths: Set<string>, focus: number) {
    if (path === pane.path) pane.selectPaths(paths, focus);
    else if (paths.size) {
      // Defer navigating to another column until the selection is complete.
      pane.load(path, { focus: entries[focus]?.path, select: paths }).catch(pane.reportError);
    }
  }

  function pick(index: number, e: MouseEvent, draggable: boolean) {
    if (path !== pane.path) {
      const entry = entries[index];
      commit(new Set([entry.path]), index);
      if (draggable) startDrag(e, () => ({ kind: "entries", entries: [entry] }));
    } else if (draggable) {
      pane.press(index, e);
      startDrag(e, () => ({ kind: "entries", entries: pane.targets() }));
    } else {
      pane.click(index, e);
    }
  }

  // Changing the folder, filter, layout or view tears down any pending drag.
  $effect(() => {
    if (!viewport) return;
    const folder = path;
    return listenForSelection(viewport, {
      layout, entries, pick, commit,
      selected: folder === pane.path ? pane.selected : new Set(),
      preview: (rect, paths) => {
        box = rect;
        pane.marquee = paths ? { folder, paths } : null;
      },
    });
  });
</script>

{#if box}
  <div
    class="marquee"
    style:left="{box.left}px"
    style:top="{box.top}px"
    style:width="{box.width}px"
    style:height="{box.height}px"
  ></div>
{/if}

<style>
  .marquee {
    position: absolute;
    z-index: 1;
    outline: 1px solid #68a2ff;
    outline-offset: -1px;
    border-radius: 2px;
    background: rgba(63, 138, 255, 0.2);
    pointer-events: none;
  }
</style>
