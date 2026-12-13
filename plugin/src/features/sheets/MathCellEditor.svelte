<!--
	The cell editor's maths field (`math-cell.ts`): a cell holding one formula, edited as maths. Puts the
	field on the page and passes what it tells on to the session; the keys are the field's own.
-->
<script lang="ts">
	import { onMount } from 'svelte'
	import type { StartedMathsEditor } from '../maths-editor/started-editor'
	import { cellFormula, cellPalette, mathCellField, sessionCallbacks } from './math-cell'
	import type { CommitKey } from './selection'
	import type { SheetSession } from './session.svelte'

	let {
		session,
		maths,
		label,
		oncommit
	}: {
		session: SheetSession
		maths: StartedMathsEditor
		label: string
		/** Enter or Tab (out of the last box): commits, and moves on as the key says. */
		oncommit: (then: CommitKey) => void
	} = $props()

	let box: HTMLElement | undefined = $state()

	onMount(() => {
		if (!box) return
		const doc = box.ownerDocument
		const field = mathCellField(maths, doc, cellFormula(session.editing?.text ?? '') ?? '', sessionCallbacks(session, oncommit, doc))
		field.setAttribute('aria-label', label)
		box.append(field)
		const stopPalette = cellPalette(maths, field, session.takePick())
		return () => {
			stopPalette()
			field.remove()
		}
	})
</script>

<span bind:this={box} class="oxidian-maths oxidian-sheet-maths"></span>

<style>
	.oxidian-sheet-maths {
		display: block;
		box-sizing: border-box;
		min-height: 100%;
		padding: 2px 4px;
	}
</style>
