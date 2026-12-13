<script lang="ts">
	import type { PaneComments } from '../pane.svelte'
	import Pin from './Pin.svelte'

	/**
	 * A pane's pins, in the host's content layer: on their spots (drawings, sheets), or stacked in a narrow
	 * gutter's margin. A whole-cell sheet comment shows a corner triangle in the cell's top-right instead.
	 * Cards open as pop-overs (`Popover`, in the pane layer).
	 */
	interface Props {
		pane: PaneComments
	}

	let { pane }: Props = $props()

	const ctx = $derived(pane.ctx)
</script>

{#if pane.shown}
	{#each pane.placed as placed (placed.id)}
		{#if placed.thread}
			{@const first = placed.thread.messages[0]}
			{@const box = placed.anchor?.look === 'cell' ? placed.anchor.box : undefined}
			<Pin
				x={box ? box.x + box.w - 10 : placed.x}
				y={box ? box.y : placed.y}
				cell={!!box}
				starter={ctx.look(first?.by ?? placed.thread.by, first?.name ?? placed.thread.name)}
				replies={Math.max(0, placed.thread.messages.length - 1)}
				unread={placed.unread}
				resolved={placed.thread.resolved}
				active={placed.id === pane.open}
				onopen={(pointer) => pane.pinPressed(placed.id, pointer)}
				onhover={(inside) => pane.setHover(inside ? placed.id : null)}
				ondrop={pane.host.movePin && !box ? () => pane.dropPin(placed.id) : undefined}
				ondragmove={pane.host.movePin && !box ? (dx, dy) => pane.dragPin(placed.id, dx, dy) : undefined}
				ondragcancel={pane.cancelDrag}
			/>
		{/if}
	{/each}
{/if}
