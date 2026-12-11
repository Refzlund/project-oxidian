<!--
	The formula bar above the grid: the name box (the active cell's address; type an address or a named
	range to go there) and the active cell's whole input, editable. Draws only.
-->
<script lang="ts">
	import Assist from './Assist.svelte'
	import FormulaInput from './FormulaInput.svelte'
	import type { GridInput } from './grid-input'
	import { goToName, nameBoxText } from './commands'

	let { input }: { input: GridInput } = $props()

	const session = $derived(input.session)
	const name = $derived(nameBoxText(session))
	let box: HTMLInputElement | undefined = $state()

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

<div class="oxidian-sheet-formula">
	<input bind:this={box} class="oxidian-sheet-name-box" type="text" value={name} aria-label="Name box: the selected cell; type an address or a named range to go there" spellcheck="false" autocomplete="off" onkeydown={onNameKey} onfocus={(e) => e.currentTarget.select()} />
	<span class="oxidian-sheet-fx" aria-hidden="true">fx</span>
	<div class="oxidian-sheet-formula-field">
		<FormulaInput {session} place="bar" label="Formula bar: the active cell's content" onkeydown={(e) => input.onEditorKeyDown(e)} onbeforeinput={(e) => input.onEditorBeforeInput(e)} />
		{#if session.editing?.place === 'bar'}
			<Assist assist={input.assist} choose={(fn) => input.complete(fn, null)} chooseLink={(link) => input.completeLink(link, null)} chooseBrace={(entry) => input.completeBrace(entry, null)} chooseEntry={(entry) => input.chooseEntry(entry, null)} />
		{/if}
	</div>
</div>
