<!--
	The organise grid: the pages as the collected changes make them, to pick (click, Shift, Ctrl/Cmd), drag
	to a new place, or move and delete with the keyboard. The dialog and the view's sidebar both show it; each
	says how an original page is drawn (`original`), since the sidebar has the view's thumbnails already.
-->
<script lang="ts">
	import type { Snippet } from 'svelte'
	import type { OrganiseState } from '../organise-state.svelte'
	import PageCanvas from './PageCanvas.svelte'

	interface Props {
		grid: OrganiseState
		/** Draws a page of the PDF itself: 1-based page on disk, and its extra turn. */
		original: Snippet<[number, number]>
		/** The grid's thumbnail box, in CSS pixels. */
		width?: number
		height?: number
	}

	let { grid, original, width = 110, height = 150 }: Props = $props()

	let dragging: number[] = []
	let dropAt = $state<number | null>(null)

	/** The grid's keys: Delete or Backspace removes the selected pages, Alt+←/→ moves them, Ctrl/Cmd+Z undoes. */
	function onkeydown(event: KeyboardEvent) {
		if (event.key === 'Delete' || event.key === 'Backspace') grid.remove()
		else if (event.key === 'ArrowLeft' && event.altKey) grid.nudge(-1)
		else if (event.key === 'ArrowRight' && event.altKey) grid.nudge(1)
		else if ((event.key === 'z' || event.key === 'Z') && (event.ctrlKey || event.metaKey)) grid.undo()
		else return
		event.preventDefault()
	}

	/** The drop place for a pointer over a page: before it, or after it when over its right half. */
	function dropPlace(event: DragEvent, position: number) {
		const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect()
		return event.clientX > bounds.left + bounds.width / 2 ? position + 1 : position
	}
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div class="oxidian-pdf-organise" role="listbox" aria-multiselectable="true" aria-label="Pages" tabindex="0" {onkeydown}>
	{#each grid.view.slots as slot, i (`${i}:${slot.kind}:${'index' in slot ? slot.index : ''}:${'step' in slot ? slot.step : ''}:${slot.turn ?? 0}`)}
		{@const position = i + 1}
		{@const source = slot.kind === 'inserted' ? grid.sources.get(slot.step) : undefined}
		<div
			class={['oxidian-pdf-organise-page', { 'is-selected': grid.selected.includes(position), 'is-drop-before': dropAt === position, 'is-drop-after': dropAt === position + 1 && position === grid.count }]}
			role="option"
			aria-selected={grid.selected.includes(position)}
			tabindex="-1"
			draggable="true"
			onclick={(event) => grid.pick(position, event.shiftKey ? 'range' : event.ctrlKey || event.metaKey ? 'toggle' : 'only')}
			onkeydown={(event) => event.key === ' ' && (event.preventDefault(), grid.pick(position, 'toggle'))}
			ondragstart={() => (dragging = grid.selected.includes(position) ? grid.chosen : [position])}
			ondragover={(event) => (event.preventDefault(), (dropAt = dropPlace(event, position)))}
			ondragleave={() => (dropAt = null)}
			ondrop={(event) => {
				event.preventDefault()
				grid.move(dragging, dropPlace(event, position))
				dropAt = null
				dragging = []
			}}
		>
			{#if slot.kind === 'original'}
				{@render original(slot.index + 1, slot.turn ?? 0)}
			{:else if slot.kind === 'inserted' && source}
				<PageCanvas doc={source.doc} page={slot.index + 1} {width} {height} turn={slot.turn ?? 0} />
			{:else}
				<div class="oxidian-pdf-organise-blank" style:width="{width}px" style:height="{height}px">Blank</div>
			{/if}
			<span class="oxidian-pdf-organise-number">{position}{slot.kind === 'original' && slot.index + 1 !== position ? ` (was ${slot.index + 1})` : slot.kind !== 'original' ? ' (new)' : ''}</span>
		</div>
	{/each}
</div>
