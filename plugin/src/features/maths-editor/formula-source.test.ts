import { describe, expect, test } from 'bun:test'
import { useTestDom } from './test-dom'

/*
	An editor's own formula source (`formula-state.ts`, `formulaSource`): what an editor whose text is not
	Markdown uses in place of a note's parser (a spreadsheet cell's). Every editor here has the stand-in for
	Obsidian's parser (`test-editor.ts`), so each test can tell the source's formulas from the parser's. Without
	a source, nothing of a note's editor changes: these tests say so, and the maths editor's whole suite runs
	without one.
*/

useTestDom()
const { Compartment } = await import('@codemirror/state')
const { editor, hostsOf, typeInNote } = await import('./test-editor')
const { blocksOf, drawnRange, formulaSource, formulasOf } = await import('./formula-state')
const { editsNote } = await import('./line-below-block')
type Formula = import('./formulas').Formula
type View = import('./test-editor').View

/** Where each of an editor's formulas is, as `[from, to]`. */
const spans = (view: View) => formulasOf(view.state).map((formula) => [formula.from, formula.to])

/** A source finding one formula, `$…$`, at every `$` pair it is told of: a stand-in for a sheet's rules. */
function sourceOf(read: (text: string) => Formula[]) {
	const asked: string[] = []
	return {
		asked,
		source: {
			formulas: (text: string) => {
				asked.push(text)
				return read(text)
			}
		}
	}
}

/** A table, as a note's text holds one, and a formula after it. (Its `|` come after the cursor's: `editor` takes the first for it.) */
const table = '| a | b |\n| - | - |\n| 1 | 2 |\n\n$x$'

describe('without a source (every note’s editor)', () => {
	test('the formulas are the syntax tree’s, and the tables and callouts are found in the text', () => {
		const view = editor(`|${table}`)
		expect(spans(view)).toEqual([[table.length - 3, table.length]])
		expect(blocksOf(view.state).map((block) => block.kind)).toEqual(['table'])
		view.destroy()
	})

	test('in an editor that holds no note (Obsidian’s for one table cell), the tables and callouts are still found in the text (mutant: none where no note is held)', () => {
		const view = editor(`|${table}`, { before: [editsNote.of(false)] })
		expect(blocksOf(view.state).map((block) => block.kind)).toEqual(['table'])
		view.destroy()
	})

	test('a display formula with its lines to itself is a block', () => {
		const view = editor('$$x$$|')
		const [formula] = formulasOf(view.state)
		expect(drawnRange(view.state.doc, formula).block).toBe(true)
		expect(hostsOf(view).map((host) => host.localName)).toEqual(['div'])
		view.destroy()
	})
})

describe('with a source', () => {
	test('the formulas are the source’s, never the syntax tree’s', () => {
		const { source } = sourceOf(() => [])
		const view = editor('a $x$ b|', { before: [formulaSource.of(source)] })
		expect(spans(view)).toEqual([])
		expect(hostsOf(view)).toEqual([])
		view.destroy()
	})

	test('read again from the source as the text changes, and drawn', () => {
		const { asked, source } = sourceOf((text) => (text.startsWith('=$x$') ? [{ from: 1, to: 4, innerFrom: 2, innerTo: 3, display: false }] : []))
		const view = editor('=$x|', { before: [formulaSource.of(source)] })
		expect(spans(view)).toEqual([])
		typeInNote(view, '$')
		expect(asked.at(-1)).toBe('=$x$')
		expect(spans(view)).toEqual([[1, 4]])
		expect(hostsOf(view)).toHaveLength(1)
		view.destroy()
	})

	test('not read again when only the selection moves', () => {
		const { asked, source } = sourceOf(() => [])
		const view = editor('abc|', { before: [formulaSource.of(source)] })
		const before = asked.length
		view.dispatch({ selection: { anchor: 1 } })
		expect(asked.length).toBe(before)
		view.destroy()
	})

	test('no tables or callouts, its text being read by the source’s rules and not as Markdown, whether or not it holds a note (mutant: read where it holds one)', () => {
		const { source } = sourceOf(() => [])
		for (const holdsNote of [true, false]) {
			const view = editor(`|${table}`, { before: [formulaSource.of(source), editsNote.of(holdsNote)] })
			expect(blocksOf(view.state)).toEqual([])
			view.destroy()
		}
	})

	test('a display formula it says is in the text is drawn there, never as a block, though it has its lines to itself', () => {
		const formula: Formula = { from: 0, to: 5, innerFrom: 2, innerTo: 3, display: true, inText: true }
		const view = editor('$$x$$|', { before: [formulaSource.of({ formulas: () => [formula] })] })
		expect(drawnRange(view.state.doc, formula)).toEqual({ from: 0, to: 5, block: false })
		expect(hostsOf(view).map((host) => [host.localName, host.classList.contains('is-display')])).toEqual([['span', true]])
		view.destroy()
	})

	test('given or taken away while the editor is open (a sheet’s editor, as the maths editor starts and stops), the formulas and blocks are read again from what it has now', () => {
		const source = new Compartment()
		const view = editor(`|${table}`, { before: [source.of([])] })
		view.dispatch({ effects: source.reconfigure(formulaSource.of({ formulas: () => [] })) })
		expect([spans(view), blocksOf(view.state)]).toEqual([[], []])
		view.dispatch({ effects: source.reconfigure([]) })
		expect([spans(view), blocksOf(view.state).map((block) => block.kind)]).toEqual([[[table.length - 3, table.length]], ['table']])
		view.destroy()
	})

	test('one it doesn’t say so of is a block, as a note’s is', () => {
		const formula: Formula = { from: 0, to: 5, innerFrom: 2, innerTo: 3, display: true }
		const view = editor('$$x$$|', { before: [formulaSource.of({ formulas: () => [formula] })] })
		expect(drawnRange(view.state.doc, formula).block).toBe(true)
		view.destroy()
	})
})
