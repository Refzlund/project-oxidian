<!--
	"Split text to columns": the separator (guessed, or chosen, or typed), a preview of the first rows as
	they would split, and a warning when cells to the right would be written over. Draws and wires only;
	the split itself is `split-text.ts`.
-->
<script lang="ts">
	import { onMount } from 'svelte'
	import { columnName } from './address'
	import { namedSeparators, planSplit } from './split-text'

	interface Props {
		/** Each row's text to split, by sheet row. */
		texts: ReadonlyMap<number, string>
		/** The column split. */
		col: number
		/** The separator guessed from the texts. */
		detected: string
		/** Whether a cell holds something (for the overwrite warning). */
		filledAt: (row: number, col: number) => boolean
		/** Called with the separator chosen, or null to cancel. */
		finish: (separator: string | null) => void
	}

	let { texts, col, detected, filledAt, finish }: Props = $props()

	/** How many rows the preview shows. */
	const previewRows = 8

	// (The guess only seeds the choice: the dialog opens once per guess.)
	// svelte-ignore state_referenced_locally
	let choice = $state(detected)
	let custom = $state('')
	const separator = $derived(choice === 'custom' ? custom : choice)
	const plan = $derived(planSplit(texts, col, separator, filledAt))
	const preview = $derived(plan.rows.slice(0, previewRows))
	const lastCol = $derived(col + plan.width - 1)
	const columns = $derived(Array.from({ length: plan.width }, (_, i) => col + i))

	let select: HTMLSelectElement | undefined = $state()
	onMount(() => select?.focus())

	/** The separator's name in the list, `(detected)` after the guessed one. */
	const label = (text: string, name: string) => (text === detected ? `${name} (detected)` : name)
</script>

<div class="oxidian-sheet-dialog">
	<div class="setting-item">
		<div class="setting-item-info">
			<div class="setting-item-name">Separator</div>
			<div class="setting-item-description">Where each cell's text is cut. Text in "quotes" stays together.</div>
		</div>
		<div class="setting-item-control">
			<select class="dropdown" bind:this={select} bind:value={choice} aria-label="Separator">
				{#each namedSeparators as option (option.text)}
					<option value={option.text}>{label(option.text, option.label)}</option>
				{/each}
				<option value="custom">Custom…</option>
			</select>
			{#if choice === 'custom'}
				<input type="text" bind:value={custom} placeholder="e.g. |" aria-label="Custom separator" spellcheck="false" />
			{/if}
		</div>
	</div>

	<div class="oxidian-sheet-dialog-heading">Preview</div>
	<div class="oxidian-sheet-dialog-preview" role="region" aria-label="Preview of the split" tabindex="-1">
		<table>
			<thead>
				<tr>
					{#each columns as c (c)}<th scope="col">{columnName(c)}</th>{/each}
				</tr>
			</thead>
			<tbody>
				{#each preview as row (row.row)}
					<tr>
						{#each columns as c, i (c)}<td>{row.parts[i] ?? ''}</td>{/each}
					</tr>
				{/each}
			</tbody>
		</table>
		{#if plan.rows.length > previewRows}
			<div class="oxidian-sheet-dialog-note">and {plan.rows.length - previewRows} more row{plan.rows.length - previewRows === 1 ? '' : 's'}</div>
		{/if}
	</div>

	{#if plan.overwritten}
		<p class="oxidian-sheet-dialog-warning mod-warning" role="alert">
			{plan.overwritten} cell{plan.overwritten === 1 ? '' : 's'} in column{lastCol > col + 1 ? `s ${columnName(col + 1)}–${columnName(lastCol)}` : ` ${columnName(col + 1)}`} already hold{plan.overwritten === 1 ? 's' : ''} something and will be replaced.
		</p>
	{/if}

	<div class="modal-button-container">
		<button type="button" onclick={() => finish(null)}>Cancel</button>
		<button type="button" class={plan.overwritten ? 'mod-warning' : 'mod-cta'} disabled={!separator} onclick={() => finish(separator)}>
			{plan.overwritten ? 'Split and replace' : 'Split'}
		</button>
	</div>
</div>

<style>
	.oxidian-sheet-dialog-preview {
		max-height: 260px;
		overflow: auto;
		border: 1px solid var(--background-modifier-border);
		border-radius: var(--radius-s);
	}
	.oxidian-sheet-dialog-preview table {
		border-collapse: collapse;
		width: 100%;
		font-size: var(--font-ui-small);
	}
	.oxidian-sheet-dialog-preview th,
	.oxidian-sheet-dialog-preview td {
		border: 1px solid var(--background-modifier-border);
		padding: 2px 6px;
		text-align: start;
		white-space: pre;
	}
	.oxidian-sheet-dialog-preview th {
		background: var(--background-secondary);
		color: var(--text-muted);
		font-weight: var(--font-normal);
	}
	.oxidian-sheet-dialog-heading {
		margin: var(--size-4-3) 0 var(--size-4-1);
		color: var(--text-muted);
		font-size: var(--font-ui-small);
	}
	.oxidian-sheet-dialog-note {
		padding: 2px 6px;
		color: var(--text-faint);
		font-size: var(--font-ui-smaller);
	}
	.oxidian-sheet-dialog-warning {
		color: var(--text-error);
	}
	.setting-item-control input {
		width: 6em;
	}
</style>
