<!--
	A cell's formula drawn as maths where no maths field is (`math-cell.ts`, `drawnFormula`): the formula
	bar's for a cell holding one, and the cell's editor's or the bar's, whichever hasn't the typing, while
	it goes on in the other's field, drawn again as it changes. A press (or Enter, Space) moves the typing
	here (`onopen`), the focus kept where it is until the field that replaces this one takes it. A screen
	reader hears the formula in its label (`spokenFormula`), a button's label standing for its content.
-->
<script lang="ts">
	import type { StartedMathsEditor } from '../maths-editor/started-editor'
	import { spokenFormula } from './math-cell'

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
		/** Moves the typing here, into a maths field. */
		onopen: () => void
	} = $props()

	const spoken = $derived(spokenFormula(maths, latex))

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
		onopen()
	}
</script>

<span
	class="oxidian-maths oxidian-sheet-maths is-drawn"
	role="button"
	tabindex="0"
	aria-label={spoken ? `${label}: ${spoken}` : label}
	onmousedown={(event) => {
		// (Not onto the drawing, which the field replaces at once: the field takes the focus itself.)
		event.preventDefault()
		onopen()
	}}
	{onkeydown}
	{@attach drawn(latex)}
></span>

<style>
	.oxidian-sheet-maths {
		display: block;
		box-sizing: border-box;
		min-height: 100%;
		padding: 2px 4px;
	}
</style>
