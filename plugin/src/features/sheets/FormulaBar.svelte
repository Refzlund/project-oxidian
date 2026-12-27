<!--
	The formula bar above the grid: the name box (the active cell's address; type an address or a named
	range to go there) and the active cell's whole input, editable, its maths drawn as maths as the cell's
	editor draws it (`FormulaInput.svelte`, `math-cell.ts`). Hidden (View › Show formula bar, this device's choice:
	`SheetSession.formulaBarShown`), only its room is kept, so the toolbars after it stay at the right. Draws only.
-->
<script lang="ts">
	import Assist from './Assist.svelte'
	import FormulaInput from './FormulaInput.svelte'
	import type { GridInput } from './grid-input'
	import { goToName, nameBoxText } from './commands'
	import { typedEnd } from './typing-previews'
	import { typedEndInView } from './typed-end-in-view'

	let { input }: { input: GridInput } = $props()

	const session = $derived(input.session)
	const name = $derived(nameBoxText(session))
	let box: HTMLInputElement | undefined = $state()
	const label = "Formula bar: the active cell's content"

	function onNameKey(e: KeyboardEvent) {
		e.stopPropagation()
		if (e.key === 'Enter') {
			e.preventDefault()
			if (goToName(session, box?.value ?? '')) {
				input.view.reveal(session.selection.active)
				box?.closest('.oxidian-sheet')?.querySelector<HTMLElement>('.oxidian-sheet-grid')?.focus()
			} else session.host.notify(`Oxidian: “${box?.value ?? ''}” is neither a cell, a range nor a named range.`)
		} else if (e.key === 'Escape') {
			e.preventDefault()
			if (box) box.value = name
			box?.closest('.oxidian-sheet')?.querySelector<HTMLElement>('.oxidian-sheet-grid')?.focus()
		}
	}
</script>

{#if session.formulaBarShown}
	<div class="oxidian-sheet-formula">
		<input bind:this={box} class="oxidian-sheet-name-box" type="text" value={name} aria-label="Name box: the selected cell; type an address or a named range to go there" spellcheck="false" autocomplete="off" onkeydown={onNameKey} onfocus={(e) => e.currentTarget.select()} />
		<span class="oxidian-sheet-fx" aria-hidden="true">fx</span>
		<div class="oxidian-sheet-formula-field">
			<FormulaInput {session} {input} place="bar" {label} />
			{#if input.view.barTyping}
				{@const typing = input.view.barTyping}
				<!-- (Drawn over the bar, never put in it: an edit started here begins from the cell's own text.) -->
				<div class="oxidian-sheet-formula-peer" aria-hidden="true" style:--oxidian-sheet-peer-color={typing.color} {@attach typedEndInView(typedEnd(typing))}><span>{typedEnd(typing)}</span></div>
			{/if}
			{#if session.editing?.place === 'bar' && !session.editing.inField}
				<Assist assist={input.assist} choose={(fn) => input.complete(fn)} chooseLink={(link) => input.completeLink(link)} chooseBrace={(entry) => input.completeBrace(entry)} chooseEntry={(entry) => input.chooseEntry(entry)} />
			{/if}
		</div>
	</div>
{:else}
	<div class="oxidian-sheet-formula-gap" aria-hidden="true"></div>
{/if}

<style>
	/* What someone else is typing in this cell; a click goes through to the bar beneath. */
	.oxidian-sheet-formula-peer {
		position: absolute;
		inset: 0;
		z-index: 1;
		box-sizing: border-box;
		padding: 6px 0;
		overflow: hidden;
		direction: ltr;
		border: 1px solid var(--oxidian-sheet-peer-color);
		border-radius: var(--input-radius);
		background: var(--background-primary);
		color: var(--text-normal);
		/* (As the bar's own text, `.oxidian-sheet-input-box` in styles.css.) */
		font-family: var(--font-text);
		font-size: var(--font-ui-small);
		line-height: 1.4;
		font-style: italic;
		white-space: pre;
		pointer-events: none;
	}

	/* (A text that fits begins at the left; a longer one shows its end: `typed-end-in-view.ts`.) */
	.oxidian-sheet-formula-peer > span {
		display: inline-block;
		padding: 0 8px;
	}
</style>
