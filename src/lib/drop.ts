import { api, isApp, parentOf, type TransferMode, type TransferPreview } from "./api";
import type { DragPayload, DropTarget } from "./drag.svelte";

export function dropLabel({ moves, copies }: TransferPreview): string | null {
  if (moves.length && copies.length) return `Move ${moves.length}, copy ${copies.length}`;
  if (moves.length) return "Move";
  return copies.length ? "Copy" : null;
}

type Drop = {
  payload: DragPayload;
  paths: string[];
  dest: string;
  mode: TransferMode;
  preview: Promise<TransferPreview>;
};

/** Reuse the current hover's plan on mouseup, even if the disk is still responding. */
export function createDropPlanner() {
  let last: Drop | undefined;
  return (payload: DragPayload | null, target: DropTarget | null, alt: boolean, meta: boolean) => {
    const mode = alt ? "copy" : meta ? "move" : "auto";
    if (last && last.payload === payload && last.dest === target?.path && last.mode === mode) return last;
    last = undefined;
    if (!payload || !target || payload.kind === "favorite") return null;
    const dest = target.path;
    if (target.zone === "favorites" && dest == null) {
      // Finder supplies only paths, so check those for folders on drop.
      return payload.kind === "files" || payload.entries.some((e) => e.isDir && !isApp(e)) ? "add" : null;
    }
    if (!dest || dest.startsWith("tag:")) return null;
    const paths = payload.kind === "files" ? payload.paths : payload.entries.map((e) => e.path);
    if (!paths.length || paths.some((src) => dest === src || dest.startsWith(src + "/"))) return null;
    if (!alt && paths.every((src) => parentOf(src) === dest)) return null;
    last = { payload, paths, dest, mode, preview: api.previewTransfer(paths, dest, mode) };
    return last;
  };
}
