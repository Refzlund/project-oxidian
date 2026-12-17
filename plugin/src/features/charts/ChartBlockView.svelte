<!--
	An `oxidian-chart` block in a note: the chart, as wide as the note, with a pencil button; while it's
	edited in place, a live preview beside (wide) or above (narrow) the chart editor, with Cancel and Done.
	The state is `chart-block.svelte.ts`'s; gestures and saving are `chart-block.ts`'s.

	→ KEY: this file only draws.
-->
<script lang="ts">
	import { setIcon } from 'obsidian'
	import Chart from './Chart.svelte'
	import ChartEditor from './ChartEditor.svelte'
	import type { ChartBlockState } from './chart-block.svelte'
	import type { ChartDefinition } from './definition'
	import type { PointInfo } from './interaction'
	import type { ColorHost } from '../../shared/color-tabs'
	import { columnName } from '../sheets/address'

	interface Props {
		block: ChartBlockState
		/** The pencil button: start editing in place. */
		onEdit: () => void
		/** The editor changed the chart (shown at once, saved on Done). */
		onChange: (next: ChartDefinition) => void
		/** Save and stop editing. */
		onDone: () => void
		/** Stop editing without saving. */
		onCancel: () => void
		/** A point was clicked or chosen with Enter (not tapped, which shows its values): its cell, if the data is a sheet's. */
		onPoint?: (info: PointInfo, newTab: boolean) => void
		/** The colour tabs' memory, for the series colours (`shared/color-tabs.ts`). */
		colors?: ColorHost
	}

	let { block, onEdit, onChange, onDone, onCancel, onPoint, colors }: Props = $props()

	const data = $derived(block.data)
	const table = $derived(data && 'table' in data ? data.table : null)
	const problems = $derived(data && 'problems' in data ? data.problems : [])
	const error = $derived('error' in block.saved && !block.editing ? block.saved.error : data && 'error' in data ? data.error : null)

	/** An Obsidian icon drawn into a button. */
	const icon = (name: string) => (el: HTMLElement) => setIcon(el, name)
	/** A cell's address in the data, as `B3`. */
	const cellName = (row: number, column: number) => `${columnName(column)}${row + 1}`
	/** How the last press on the chart was made: a touch only shows values; Ctrl/Cmd asks for a new tab. */
	let press = { touch: false, newTab: false }
	/** The chart's own `onPoint`, passed on unless the point was tapped. */
	const pointChosen = (info: PointInfo) => {
		if (!press.touch) onPoint?.(info, press.newTab)
	}
</script>

{#snippet chart()}
	<!-- svelte-ignore a11y_no_static_element_interactions (only notes how the chart's own press was made) -->
	<div
		class="oxidian-chart-block-chart"
		bind:clientWidth={block.width}
		onpointerdowncapture={(e) => (press = { touch: e.pointerType === 'touch', newTab: e.ctrlKey || e.metaKey })}
		onkeydowncapture={(e) => (press = { touch: false, newTab: e.ctrlKey || e.metaKey })}
	>
		{#if error !== null}
			<div class="oxidian-chart-block-error" role="alert" style:min-height={`${Math.min(block.size.height, 120)}px`}>{error}</div>
		{:else if block.shown && table}
			<Chart
				definition={block.shown}
				{table}
				width={block.size.width}
				height={block.size.height}
				mode={block.picture ? 'picture' : 'interactive'}
				onPoint={onPoint && !block.editing ? pointChosen : undefined}
			/>
		{/if}
	</div>
	{#if problems.length}
		<div class="oxidian-chart-block-problems">
			{problems.length === 1 ? "A cell couldn't be worked out" : `${problems.length} cells couldn't be worked out`}:
			{#each problems.slice(0, 3) as p, i (i)}
				<span><strong>{cellName(p.row, p.column)}</strong> {p.message}{i < Math.min(problems.length, 3) - 1 ? '; ' : ''}</span>
			{/each}{problems.length > 3 ? '…' : ''}
		</div>
	{/if}
{/snippet}

<div class={['oxidian-chart-block', { 'is-editing': block.editing }]}>
	{#if block.editing && block.draft}
		<div class="oxidian-chart-block-edit">
			<div class="oxidian-chart-block-preview">{@render chart()}</div>
			<div class="oxidian-chart-block-panel">
				<ChartEditor
					definition={block.draft}
					{onChange}
					columns={block.columns}
					numericColumns={block.numeric}
					sources={{ range: true, tables: block.tables, rows: true }}
					showHeight
					{colors}
				/>
			</div>
			<div class="oxidian-chart-block-done">
				<button type="button" onclick={onCancel}>Cancel</button>
				<button type="button" class="mod-cta" onclick={onDone}>Done</button>
			</div>
		</div>
	{:else}
		{@render chart()}
		{#if !block.picture}
			<div class="oxidian-chart-block-actions">
				<button type="button" class="clickable-icon" aria-label="Edit chart" onclick={onEdit} {@attach icon('lucide-pencil')}></button>
			</div>
		{/if}
	{/if}
</div>
