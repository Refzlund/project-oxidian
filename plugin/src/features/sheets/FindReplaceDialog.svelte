<!--
	Find and replace: what to find and what to put instead, where (this sheet or all), and how (match
	case, whole cell, also inside formulas, regular expressions). "Find next" selects the next match
	behind the dialog; "Replace" changes the selected match and moves on; "Replace all" is one undo step.
	Wires only: the search is `find-replace.ts`, the actions `cleanup-commands.ts`.
-->
<script lang="ts">
	import { onMount } from 'svelte'
	import { findMatches, findNext, replaceEverywhere, replaceNext, type FindRequest } from './cleanup-commands'
	import { findStatus } from './find-replace'
	import type { SheetSession } from './session.svelte'

	interface Props {
		session: SheetSession
		/** Closes the dialog. */
		finish: (result: null) => void
	}

	let { session, finish }: Props = $props()

	let request: FindRequest = $state({ query: '', matchCase: false, wholeCell: false, inFormulas: false, regex: false, allSheets: false })
	let replacement = $state('')
	/** What the last "Replace all" did, shown until the search changes. */
	let replaced: string | null = $state(null)

	const result = $derived.by(() => {
		void session.spreadsheet
		return findMatches(session, request)
	})
	const status = $derived.by(() => {
		if (replaced) return replaced
		if ('error' in result) return result.error
		return findStatus(result.found, { sheetId: session.sheetId, ...session.selection.active })
	})
	const canFind = $derived(!('error' in result) && result.found.length > 0)

	let findInput: HTMLInputElement | undefined = $state()
	onMount(() => findInput?.focus())

	/** The search changed: an earlier "Replace all" count no longer describes it. */
	const changed = () => (replaced = null)
	const next = () => {
		changed()
		findNext(session, request)
	}
	const replaceOne = () => {
		changed()
		replaceNext(session, request, replacement)
	}
	const replaceEvery = () => {
		const n = replaceEverywhere(session, request, replacement)
		replaced = n ? `Replaced in ${n} cell${n === 1 ? '' : 's'}.` : 'Nothing could be replaced.'
	}
	/** Enter in the find box finds the next match; in the replace box, replaces it. */
	const onKey = (e: KeyboardEvent, run: () => void) => {
		if (e.key !== 'Enter' || e.isComposing) return
		e.preventDefault()
		run()
	}
</script>

<div class="oxidian-sheet-dialog oxidian-sheet-find" role="search">
	<label class="oxidian-sheet-find-field">
		<span>Find</span>
		<input type="text" bind:this={findInput} bind:value={request.query} oninput={changed} onkeydown={(e) => onKey(e, next)} spellcheck="false" />
	</label>
	<label class="oxidian-sheet-find-field">
		<span>Replace with</span>
		<input type="text" bind:value={replacement} oninput={changed} onkeydown={(e) => onKey(e, replaceOne)} spellcheck="false" />
	</label>
	<label class="oxidian-sheet-find-field">
		<span>Search</span>
		<select class="dropdown" bind:value={request.allSheets} onchange={changed}>
			<option value={false}>This sheet</option>
			<option value={true}>All sheets</option>
		</select>
	</label>
	<div class="oxidian-sheet-find-options">
		<label><input type="checkbox" bind:checked={request.matchCase} onchange={changed} /> Match case</label>
		<label><input type="checkbox" bind:checked={request.wholeCell} onchange={changed} /> Match entire cell</label>
		<label><input type="checkbox" bind:checked={request.inFormulas} onchange={changed} /> Also search within formulas</label>
		<label><input type="checkbox" bind:checked={request.regex} onchange={changed} /> Use regular expressions</label>
	</div>
	<p class="oxidian-sheet-find-status" aria-live="polite">{status}</p>

	<div class="modal-button-container">
		<button type="button" onclick={() => finish(null)}>Done</button>
		<button type="button" disabled={!canFind} onclick={replaceEvery}>Replace all</button>
		<button type="button" disabled={!canFind} onclick={replaceOne}>Replace</button>
		<button type="button" class="mod-cta" disabled={!canFind} onclick={next}>Find next</button>
	</div>
</div>

<style>
	/* At the bottom and barely dimming, so the match "Find next" selects shows behind it (Obsidian centres a modal over the grid). */
	:global(.modal-container:has(.oxidian-sheet-find-modal)) {
		align-items: flex-end;
		padding-bottom: var(--size-4-6);
	}
	:global(.modal-container:has(.oxidian-sheet-find-modal) .modal-bg) {
		opacity: 0.1 !important;
	}
	.oxidian-sheet-find-field {
		display: grid;
		grid-template-columns: 8em minmax(0, 1fr);
		align-items: center;
		gap: var(--size-4-2);
		margin-bottom: var(--size-4-2);
	}
	.oxidian-sheet-find-field span {
		color: var(--text-muted);
	}
	.oxidian-sheet-find-options {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: var(--size-4-1) var(--size-4-3);
		margin-top: var(--size-4-3);
	}
	.oxidian-sheet-find-options label {
		display: flex;
		align-items: center;
		gap: var(--size-4-2);
	}
	.oxidian-sheet-find-status {
		min-height: 1.5em;
		color: var(--text-muted);
		font-size: var(--font-ui-small);
	}
</style>
