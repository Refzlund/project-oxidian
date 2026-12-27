<!--
	Other people's places on the tab shown, in one of the grid's panes (each pane draws them all and clips
	what falls outside it, as it does the outlines): a frame in their colour round each range they selected,
	a stronger one round their active cell, and their name on a tag at its top-right corner. Placed by
	`GridView.peerMarks` (`presence.ts`). And what they are typing, over its cell inside their frame and slanted, as it is
	not in the sheet yet (`GridView.typingMarks`). Draws only, and only decoration: the tabs' dots name who is where.
-->
<script lang="ts">
	import type { TypingMark } from './grid-view.svelte'
	import type { PeerMark } from './presence'
	import { tagHeight } from './presence'
	import { typedEnd } from './typing-previews'
	import { typedEndInView } from './typed-end-in-view'

	let { marks, typing = [] }: { marks: readonly PeerMark[]; typing?: readonly TypingMark[] } = $props()
</script>

{#each typing as mark (mark.key)}
	<!-- (Plain text, whatever is typed: a formula or Markdown is shown as its letters.) -->
	<div
		class="oxidian-sheet-peer-typing"
		aria-hidden="true"
		style:--oxidian-sheet-peer-color={mark.color}
		style:left={`${mark.rect.x}px`}
		style:top={`${mark.rect.y}px`}
		style:width={`${mark.rect.width}px`}
		style:height={`${mark.rect.height}px`}
		{@attach typedEndInView(typedEnd(mark), mark.rect.width)}
	><span>{typedEnd(mark)}</span></div>
{/each}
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

	/*
		Over the cell's own text (its background hides it), under their frame, which comes after it and has their colour:
		the text has the theme's own, as a person may pick any (yellow on white can't be read). It begins at the left, as in
		the cell; one wider than the cell is scrolled to its end, where they are typing (`typed-end-in-view.ts`).
	*/
	.oxidian-sheet-peer-typing {
		position: absolute;
		z-index: 4;
		box-sizing: border-box;
		padding: 3px 0;
		overflow: hidden;
		direction: ltr;
		background: var(--background-primary);
		color: var(--text-normal);
		font-style: italic;
		white-space: pre;
		pointer-events: none;
	}

	/* (The room at its sides is its own, so scrolled to its end it has that too.) */
	.oxidian-sheet-peer-typing > span {
		display: inline-block;
		padding: 0 4px;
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
