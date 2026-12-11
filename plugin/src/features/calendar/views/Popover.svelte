<!--
	A small panel floating over the calendar at a point (the click), kept inside the view. Closes on
	Escape, or on a press anywhere outside it.
-->
<script lang="ts">
	import type { Snippet } from 'svelte'

	interface Props {
		/** Where it was opened, relative to the view's top-left corner. */
		x: number
		y: number
		/** The view's size, to keep the panel inside it. */
		bounds: { width: number; height: number }
		label: string
		onclose: () => void
		children: Snippet
	}

	let { x, y, bounds, label, onclose, children }: Props = $props()
	// Named by a hidden span, not `aria-label`: Obsidian shows an aria-label as a tooltip over the whole panel.
	const labelId = $props.id()

	let panel: HTMLElement | undefined = $state()
	let size = $state({ width: 320, height: 200 })

	// Opens to the right of and below the point, flipping when that would leave the view.
	const left = $derived(Math.max(4, Math.min(x + 8 + size.width > bounds.width ? x - size.width - 8 : x + 8, bounds.width - size.width - 4)))
	const top = $derived(Math.max(4, Math.min(y, bounds.height - size.height - 4)))

	$effect(() => {
		if (!panel) return
		const observer = new ResizeObserver(() => {
			if (panel) size = { width: panel.offsetWidth, height: panel.offsetHeight }
		})
		observer.observe(panel)
		panel.focus({ preventScroll: true })
		const doc = panel.ownerDocument
		const outside = (e: PointerEvent) => {
			if (panel && !panel.contains(e.target as Node)) onclose()
		}
		const key = (e: KeyboardEvent) => {
			if (e.key === 'Escape') {
				e.preventDefault()
				onclose()
			}
		}
		doc.addEventListener('pointerdown', outside, true)
		doc.addEventListener('keydown', key, true)
		return () => {
			observer.disconnect()
			doc.removeEventListener('pointerdown', outside, true)
			doc.removeEventListener('keydown', key, true)
		}
	})
</script>

<div bind:this={panel} class="oxc-popover" role="dialog" aria-labelledby={labelId} tabindex="-1" style:left="{left}px" style:top="{top}px">
	<span id={labelId} class="oxc-sr-only">{label}</span>
	{@render children()}
</div>

<style>
	.oxc-popover {
		position: absolute;
		z-index: 30;
		width: min(340px, calc(100% - 8px));
		max-height: calc(100% - 8px);
		overflow: auto;
		padding: var(--size-4-3);
		background: var(--background-primary);
		border: 1px solid var(--background-modifier-border);
		border-radius: var(--radius-l);
		box-shadow: var(--shadow-l);
		outline: none;
	}
</style>
