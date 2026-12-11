<!--
	"Remove duplicates": whether the data has a header row, and which columns a row must match on to be
	a duplicate (all of them at first). Draws and wires only; the removal is `remove-duplicates.ts`.
-->
<script lang="ts">
	import { onMount } from 'svelte'
	import { columnName } from './address'
	import type { DuplicateChoice } from './remove-duplicates'

	interface Props {
		/** The range's columns, as sheet columns. */
		columns: readonly number[]
		/** Whether the first row looks like a header (the box's first state). */
		header: boolean
		/** A column's first-row text, shown as its name while the first row is a header. */
		names: (col: number) => string
		/** Called with the choice, or null to cancel. */
		finish: (choice: DuplicateChoice | null) => void
	}

	let { columns, header, names, finish }: Props = $props()

	// (The props only seed the choices: the dialog opens afresh each time.)
	// svelte-ignore state_referenced_locally
	let hasHeader = $state(header)
	// svelte-ignore state_referenced_locally
	let picked = $state(new Set(columns))
	const chosen = $derived(columns.filter((col) => picked.has(col)))
	let first: HTMLInputElement | undefined = $state()
	onMount(() => first?.focus())

	/** Ticks or unticks one column. */
	const toggle = (col: number, on: boolean) => {
		const next = new Set(picked)
		if (on) next.add(col)
		else next.delete(col)
		picked = next
	}
	/** A column's label: its letter, and its header text when the first row is one. */
	const label = (col: number) => {
		const name = hasHeader ? names(col) : ''
		return name ? `Column ${columnName(col)}: ${name}` : `Column ${columnName(col)}`
	}
</script>

<div class="oxidian-sheet-dialog">
	<label class="oxidian-sheet-dialog-check">
		<input type="checkbox" bind:this={first} bind:checked={hasHeader} />
		The data has a header row
	</label>

	<fieldset class="oxidian-sheet-dialog-columns">
		<legend>Compare these columns</legend>
		<div class="oxidian-sheet-dialog-row">
			<button type="button" class="mod-muted" onclick={() => (picked = new Set(columns))}>Select all</button>
			<button type="button" class="mod-muted" onclick={() => (picked = new Set())}>Clear</button>
		</div>
		{#each columns as col (col)}
			<label class="oxidian-sheet-dialog-check">
				<input type="checkbox" checked={picked.has(col)} onchange={(e) => toggle(col, e.currentTarget.checked)} />
				{label(col)}
			</label>
		{/each}
	</fieldset>
	<p class="oxidian-sheet-dialog-note">Rows match when the chosen columns show the same text, ignoring case. The first of each is kept.</p>

	<div class="modal-button-container">
		<button type="button" onclick={() => finish(null)}>Cancel</button>
		<button type="button" class="mod-cta" disabled={!chosen.length} onclick={() => finish({ header: hasHeader, columns: chosen })}>Remove duplicates</button>
	</div>
</div>

<style>
	.oxidian-sheet-dialog-check {
		display: flex;
		align-items: center;
		gap: var(--size-4-2);
		padding: var(--size-4-1) 0;
	}
	.oxidian-sheet-dialog-columns {
		margin: var(--size-4-3) 0 0;
		padding: var(--size-4-2) var(--size-4-3);
		max-height: 280px;
		overflow: auto;
		border: 1px solid var(--background-modifier-border);
		border-radius: var(--radius-s);
	}
	.oxidian-sheet-dialog-columns legend {
		padding: 0 var(--size-4-1);
		color: var(--text-muted);
		font-size: var(--font-ui-small);
	}
	.oxidian-sheet-dialog-row {
		display: flex;
		gap: var(--size-4-2);
		margin-bottom: var(--size-4-1);
	}
	.oxidian-sheet-dialog-note {
		color: var(--text-muted);
		font-size: var(--font-ui-small);
	}
</style>
