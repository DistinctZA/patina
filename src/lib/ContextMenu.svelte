<script module lang="ts">
  export type MenuItem =
    | { label: string; action: () => void; shortcut?: string; disabled?: boolean; checked?: boolean; danger?: boolean }
    | { heading: string }
    | "separator";
</script>

<script lang="ts">
  import { Check } from "@lucide/svelte";
  import { onMount } from "svelte";

  let { x, y, items, onclose }: { x: number; y: number; items: MenuItem[]; onclose: () => void } = $props();

  let menu = $state<HTMLDivElement>();
  let left = $state(0);
  let top = $state(0);

  // Open at the pointer, nudged back inside the window near its edges.
  $effect(() => {
    if (!menu) return;
    const { width, height } = menu.getBoundingClientRect();
    left = Math.max(6, Math.min(x, window.innerWidth - width - 6));
    top = Math.max(6, Math.min(y, window.innerHeight - height - 6));
  });

  const hasTicks = $derived(items.some((i) => typeof i === "object" && "checked" in i));

  // Keep focus inside the popup. A menu with no enabled commands (e.g.
  // Reset Toolbar on the default layout) still needs to handle Escape.
  function focusMenu() {
    const previous = document.activeElement;
    const root = menu!;
    (root.querySelector<HTMLButtonElement>("button:enabled") ?? root).focus({ preventScroll: true });
    return () => {
      // Don't take focus back from a new dialog or an outside click.
      if (document.activeElement !== document.body && !root.contains(document.activeElement)) return;
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }
  onMount(focusMenu);

  function navigate(e: KeyboardEvent) {
    if (!menu || e.isComposing) return;
    if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      onclose();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (!e.repeat && e.target instanceof HTMLButtonElement) e.target.click();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const buttons = Array.from(menu.querySelectorAll<HTMLButtonElement>("button:enabled"));
    if (!buttons.length) return;
    const i = buttons.findIndex((button) => button === document.activeElement);
    if (e.key === "Home") buttons[0].focus();
    else if (e.key === "End") buttons[buttons.length - 1].focus();
    else if (e.key === "ArrowUp") buttons[i <= 0 ? buttons.length - 1 : i - 1].focus();
    else buttons[(i + 1) % buttons.length].focus();
  }

  function choose(item: Extract<MenuItem, { label: string }>) {
    if (item.disabled) return;
    onclose();
    item.action();
  }
</script>

<svelte:window
  onmousedown={(e) => !menu?.contains(e.target as Node) && onclose()}
  onblur={onclose}
/>

<div class="menu" role="menu" tabindex="-1" onkeydown={navigate} bind:this={menu} style:left="{left}px" style:top="{top}px">
  {#each items as item, i (i)}
    {#if item === "separator"}
      <hr />
    {:else if "heading" in item}
      <p>{item.heading}</p>
    {:else}
      <button
        role={"checked" in item ? "menuitemcheckbox" : "menuitem"}
        aria-checked={"checked" in item ? item.checked : undefined}
        class:danger={item.danger}
        disabled={item.disabled}
        tabindex="-1"
        onpointermove={(e) => e.currentTarget.focus({ preventScroll: true })}
        onclick={() => choose(item)}
      >
        {#if hasTicks}<span class="tick">{#if item.checked}<Check size={13} />{/if}</span>{/if}
        <span class="label">{item.label}</span>
        {#if item.shortcut}<kbd>{item.shortcut}</kbd>{/if}
      </button>
    {/if}
  {/each}
</div>

<style>
  .menu {
    position: fixed;
    z-index: 70;
    min-width: 210px;
    max-height: calc(100vh - 12px);
    overflow-y: auto;
    padding: 5px;
    border-radius: 9px;
    background: var(--panel);
    border: 1px solid var(--line);
    box-shadow: 0 12px 30px rgba(0, 0, 0, 0.5);
  }
  p {
    margin: 3px 8px 5px;
    font-size: 11px;
    font-weight: 600;
    color: var(--faint);
  }
  button {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    padding: 4px 8px;
    border-radius: 5px;
    font-size: 13px;
    text-align: left;
  }
  button:focus {
    background: var(--blue);
    color: #fff;
  }
  button:focus kbd {
    color: rgba(255, 255, 255, 0.8);
  }
  button.danger:focus {
    background: #c9483a;
  }
  button:disabled {
    color: var(--faint);
  }
  .label {
    flex: 1;
  }
  .tick {
    display: grid;
    width: 14px;
  }
  kbd {
    font: 11px -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
    color: var(--faint);
  }
  hr {
    margin: 5px 4px;
    border: 0;
    border-top: 1px solid var(--line);
  }
</style>
