import type { DrawingElement } from '../../drawings/model'
import type { Annotation } from '../core/types'

/*
	──────────────────────────────
	   Marks a view hides
	──────────────────────────────
	What extensions hide in a PDF view (`PdfViewContext.hide`: the display menu's *Show* toggles), as tests over
	the companion note's marks and the editor's elements. The editor asks through `DrawingHost.hides`, and clicks
	on the pages through the highlighter (`pdf-view.ts`): nothing hidden is drawn by the editor, picked, selected
	or erased, so nothing acts on what can't be seen.

	→ KEY: the tests are `$state`: adding or removing one shows the editor's elements again at once. A test
	  whose answer changes for another reason must read `$state` itself, or be given again.
*/

/** A mark a view may hide: one of the companion note's annotations, or an editor element (its ink). */
export type HideableMark = Annotation | DrawingElement

/** An extension's test: true for the marks it hides now. */
export type HideTest = (mark: HideableMark) => boolean

/** The tests a view's extensions hide marks with. */
export class HiddenMarks {
	#tests: readonly HideTest[] = $state.raw([])

	/**
	 * Hides what a test says until the returned function is called.
	 * @returns its removal (calling it twice removes it once)
	 */
	add(test: HideTest): () => void {
		this.#tests = [...this.#tests, test]
		return () => {
			this.#tests = this.#tests.filter((each) => each !== test)
		}
	}

	/** Whether any test hides a mark now. */
	hides(mark: HideableMark): boolean {
		return this.#tests.some((test) => test(mark))
	}
}
