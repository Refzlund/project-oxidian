<!--
	Other people's places on the tab shown, in one of the grid's panes (each pane draws them all and clips
	what falls outside it, as it does the outlines): a frame in their colour round each range they selected,
	a stronger one round their active cell, and their name on a tag at its top-right corner. Placed by
	`GridView.peerMarks` (`presence.ts`). Draws only, and only decoration: the tabs' dots name who is where.
-->
<script lang="ts">
	import type { PeerMark } from './presence'
	import { tagHeight } from './presence'

	let { marks }: { marks: readonly PeerMark[] } = $props()
</script>

{#each marks as mark (mark.key)}
	{#each mark.ranges as rect}
		<div
			class="oxidian-sheet-peer-range"
			aria-hidden="true"
			style:--oxidian-sheet-peer-color={mark.color}
			style:left={`${rect.x}px`}
			style:top={`${rect.y}px`}
			style:width={`${rect.width}px`}
			style:height={`${rect.height}px`}
		></div>
	{/each}
	{#if mark.active}
		<div
			class={['oxidian-sheet-peer-active', { 'is-editing': mark.editing }]}
			aria-hidden="true"
			style:--oxidian-sheet-peer-color={mark.color}
			style:left={`${mark.active.x}px`}
			style:top={`${mark.active.y}px`}
			style:width={`${mark.active.width}px`}
			style:height={`${mark.active.height}px`}
		></div>
	{/if}
	{#if mark.tag}
		<div
			class="oxidian-sheet-peer-tag"
			aria-hidden="true"
			style:background={mark.color}
			style:color={mark.ink}
			style:left={`${mark.tag.right}px`}
			style:top={`${mark.tag.top}px`}
			style:height={`${tagHeight}px`}
			style:line-height={`${tagHeight}px`}
		>
			{mark.editing ? `${mark.name} (typing)` : mark.name}
		</div>
	{/if}
{/each}

<style>
	/* Under this person's own selection (z-index 5), over the cells. */
	.oxidian-sheet-peer-range,
	.oxidian-sheet-peer-active {
		position: absolute;
		z-index: 4;
		box-sizing: border-box;
		pointer-events: none;
	}

	.oxidian-sheet-peer-range {
		border: 2px solid var(--oxidian-sheet-peer-color);
		background: color-mix(in srgb, var(--oxidian-sheet-peer-color) 10%, transparent);
	}

	.oxidian-sheet-peer-active {
		border: 3px solid var(--oxidian-sheet-peer-color);
	}

	/* Typing: the frame stays, a faint fill says the cell is being changed. */
	.oxidian-sheet-peer-active.is-editing {
		background: color-mix(in srgb, var(--oxidian-sheet-peer-color) 15%, transparent);
	}

	/* Its right edge on the cell's right edge (`left` is that edge), so it stays over the cell's column. */
	.oxidian-sheet-peer-tag {
		position: absolute;
		z-index: 6;
		transform: translateX(-100%);
		max-width: 160px;
		padding: 0 4px;
		overflow: hidden;
		border-radius: 2px 2px 0 2px;
		font-size: 11px;
		font-family: var(--font-interface);
		white-space: nowrap;
		text-overflow: ellipsis;
		pointer-events: none;
	}
</style>
