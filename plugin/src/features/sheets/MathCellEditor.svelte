<!--
	The cell editor's maths field (`math-cell.ts`): a cell holding one formula, edited as maths. Puts the
	field on the page and passes what it tells on to the session; the keys are the field's own. A press
	anywhere in the box it is put in (the cell's editor, the formula bar's box) beside the field is
	`pressBesideField`'s, but for one on the box's own scrollbar: the box is the element around this one,
	since that is where the press lands.
-->
<script lang="ts">
	import { onMount } from 'svelte'
	import type { StartedMathsEditor } from '../maths-editor/started-editor'
	import { cellFormula, cellPalette, mathCellField, pressBesideField, pressOnScrollbar, sessionCallbacks } from './math-cell'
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
		const callbacks = sessionCallbacks(session, oncommit, doc)
		const field = mathCellField(maths, doc, cellFormula(session.editing?.text ?? '') ?? '', callbacks, session.takePress())
		field.setAttribute('aria-label', label)
		box.append(field)
		const stopPalette = cellPalette(maths, field, session.takePick())
		const around = box.parentElement ?? box
		const onpress = (event: MouseEvent) => {
			if (!pressOnScrollbar(around, event)) pressBesideField(field, event, callbacks)
		}
		around.addEventListener('mousedown', onpress)
		return () => {
			around.removeEventListener('mousedown', onpress)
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
