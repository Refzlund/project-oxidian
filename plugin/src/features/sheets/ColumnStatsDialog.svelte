<!--
	"Column stats": a column's figures and its most common values, each with a bar for its share of the
	cells holding something. Draws only; the figures are `stats.ts`' `columnStats`.
-->
<script lang="ts">
	import { onMount } from 'svelte'
	import { formatCellValue } from './number-format'
	import type { ColumnStats } from './stats'

	interface Props {
		stats: ColumnStats
		/** The cells counted, as A1 text (`B2:B40`). */
		rows: string
		/** Closes the dialog. */
		finish: (result: null) => void
	}

	let { stats, rows, finish }: Props = $props()

	/** A number as the sheet writes one, rounded off float noise (`0.1 + 0.2` shows 0.3). */
	const number = (n: number | null) => (n === null ? '–' : formatCellValue(Number(n.toPrecision(15)), undefined))
	const figures = $derived([
		{ label: 'Count', value: String(stats.count), hint: 'cells holding something' },
		{ label: 'Blank', value: String(stats.blanks), hint: 'empty cells' },
		{ label: 'Unique', value: String(stats.unique), hint: 'different values' },
		{ label: 'Sum', value: stats.numbers ? number(stats.sum) : '–', hint: `of ${stats.numbers} number${stats.numbers === 1 ? '' : 's'}` },
		{ label: 'Average', value: number(stats.average), hint: '' },
		{ label: 'Minimum', value: number(stats.min), hint: '' },
		{ label: 'Maximum', value: number(stats.max), hint: '' }
	])
	let close: HTMLButtonElement | undefined = $state()
	onMount(() => close?.focus())
</script>

<div class="oxidian-sheet-dialog">
	<p class="oxidian-sheet-stats-range">{rows}</p>
	<dl class="oxidian-sheet-stats">
		{#each figures as figure (figure.label)}
			<div>
				<dt>{figure.label}</dt>
				<dd>{figure.value}{#if figure.hint}<span>{figure.hint}</span>{/if}</dd>
			</div>
		{/each}
	</dl>

	{#if stats.top.length}
		<h3 class="oxidian-sheet-stats-heading">Most common</h3>
		<ol class="oxidian-sheet-stats-top">
			{#each stats.top as common, i (i)}
				<li>
					<span class="oxidian-sheet-stats-text">{common.text}</span>
					<span class="oxidian-sheet-stats-bar" aria-hidden="true"><span style:width={`${(100 * common.count) / Math.max(1, stats.count)}%`}></span></span>
					<span class="oxidian-sheet-stats-count">{common.count}</span>
				</li>
			{/each}
		</ol>
	{/if}

	<div class="modal-button-container">
		<button type="button" class="mod-cta" bind:this={close} onclick={() => finish(null)}>Done</button>
	</div>
</div>

<style>
	.oxidian-sheet-stats-range {
		margin-top: 0;
		color: var(--text-muted);
		font-size: var(--font-ui-small);
	}
	.oxidian-sheet-stats {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(120px, 1fr));
		gap: var(--size-4-2);
		margin: 0;
	}
	.oxidian-sheet-stats div {
		padding: var(--size-4-2);
		border-radius: var(--radius-s);
		background: var(--background-secondary);
	}
	.oxidian-sheet-stats dt {
		color: var(--text-muted);
		font-size: var(--font-ui-smaller);
	}
	.oxidian-sheet-stats dd {
		margin: 0;
		font-size: var(--font-ui-large);
		font-variant-numeric: tabular-nums;
		overflow-wrap: anywhere;
	}
	.oxidian-sheet-stats dd span {
		display: block;
		color: var(--text-faint);
		font-size: var(--font-ui-smaller);
	}
	.oxidian-sheet-stats-heading {
		margin: var(--size-4-4) 0 var(--size-4-2);
		font-size: var(--font-ui-medium);
	}
	.oxidian-sheet-stats-top {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.oxidian-sheet-stats-top li {
		display: grid;
		grid-template-columns: minmax(0, 2fr) minmax(0, 3fr) auto;
		align-items: center;
		gap: var(--size-4-2);
		padding: 2px 0;
	}
	.oxidian-sheet-stats-text {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.oxidian-sheet-stats-bar {
		height: 8px;
		border-radius: 4px;
		background: var(--background-modifier-border);
		overflow: hidden;
	}
	.oxidian-sheet-stats-bar span {
		display: block;
		height: 100%;
		background: var(--interactive-accent);
	}
	.oxidian-sheet-stats-count {
		color: var(--text-muted);
		font-variant-numeric: tabular-nums;
	}
</style>
