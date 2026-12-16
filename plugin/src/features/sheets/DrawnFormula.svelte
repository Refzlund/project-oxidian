<!--
	A cell's formula drawn as maths where no maths field is (`math-cell.ts`, `drawnFormula`): the formula
	bar's for a cell holding one, and the cell's editor's or the bar's, whichever hasn't the typing, while
	it goes on in the other's field, drawn again as it changes. A press anywhere in the box it is put in (or
	Enter, Space) moves the typing here (`onopen`), the focus kept where it is until the field that replaces
	this one takes it, the caret where the press landed. A screen reader hears the formula in its label
	(`spokenLatex`, as a note's drawn formula is heard), a button's label standing for its content.
-->
<script lang="ts">
	import { spokenLatex } from '../maths-editor/name-speech'
	import type { StartedMathsEditor } from '../maths-editor/started-editor'
	import { pressOnScrollbar } from './math-cell'
	import type { PressPoint } from './session.svelte'

	let {
		maths,
		latex,
		label,
		onopen
	}: {
		maths: StartedMathsEditor
		/** The formula, as between the cell's dollars (`''`: an empty maths edit). */
		latex: string
		label: string
		/** Moves the typing here, into a maths field, the caret where `press` landed (null: a key, the caret at the end). */
		onopen: (press: PressPoint | null) => void
	} = $props()

	const spoken = $derived(spokenLatex(maths.runtime, latex))

	/**
	 * @description Draws the formula into the element, again whenever it changes (MathLive's static drawing,
	 * as the grid's cells draw typed maths while the maths editor is on).
	 * @param formula - the formula's LaTeX
	 */
	function drawn(formula: string) {
		return (element: HTMLElement) => {
			element.replaceChildren(maths.runtime.renderStatic(element.ownerDocument, formula, false))
		}
	}

	/** Enter or Space: as a press. Kept from the grid, whose keys these aren't. */
	function onkeydown(event: KeyboardEvent) {
		if (event.key !== 'Enter' && event.key !== ' ') return
		event.preventDefault()
		event.stopPropagation()
		onopen(null)
	}

	/**
	 * @description Takes a press of the main button anywhere in the box the drawing is put in (the cell's
	 * editor, the formula bar's box, whose padding is round it), not onto the box, which can't take the focus:
	 * the browser would move it to the grid, or out of the sheet from the bar, which ended a cell's edit. Nor
	 * onto the drawing, which the field replaces at once: the field takes the focus itself. A press on the box's
	 * own scrollbar (a long formula in the bar) is the scrollbar's (`pressOnScrollbar`).
	 * @param element - the drawing
	 * @returns what stops listening
	 */
	function pressesAround(element: HTMLElement) {
		const around = element.parentElement ?? element
		const onpress = (event: MouseEvent) => {
			if (event.button !== 0 || pressOnScrollbar(around, event)) return
			event.preventDefault()
			onopen({ x: event.clientX, y: event.clientY })
		}
		around.addEventListener('mousedown', onpress)
		return () => around.removeEventListener('mousedown', onpress)
	}
</script>

<span
	class="oxidian-maths oxidian-sheet-maths is-drawn"
	role="button"
	tabindex="0"
	aria-label={spoken ? `${label}: ${spoken}` : label}
	{onkeydown}
	{@attach drawn(latex)}
	{@attach pressesAround}
></span>

<style>
	.oxidian-sheet-maths {
		display: block;
		box-sizing: border-box;
		min-height: 100%;
		padding: 2px 4px;
	}
</style>
