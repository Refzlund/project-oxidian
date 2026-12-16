import { describe, expect, test } from 'bun:test'
import { doc } from '../../../testing/obsidian-dom'
import { domPoint, extendedByWords, runPoint, trimmedEnds, wordEdge, WordSelection, type DomPoint } from './word-select'

/*
	A double-click selects the word and never the space after it (Arthur, 2026-12-16: "When double-clicking it
	also selects the following space"), and a Shift-click after it still extends by words. Chrome's own selection
	is stood in for by setting the document's selection as Chrome leaves it (measured in Obsidian 1.15: a
	double-click on "importance" selects "importance ", and once the selection is set from script a Shift-click
	on the "h" of "The" leaves "he ").
*/

/**
 * The pages' layer as the page layer builds it: one text layer, a span per run (numbered as Obsidian numbers
 * them), runs laid out on their glyphs (`perLetter`) holding an element per character as `render/text-fit.ts`
 * does.
 */
function pages(runs: string[], perLetter = false): HTMLElement {
	const root = doc.createElement('div')
	root.className = 'oxidian-pdf-pages'
	const layer = root.appendChild(doc.createElement('div'))
	layer.className = 'oxidian-pdf-text'
	runs.forEach((str, idx) => {
		const span = layer.appendChild(doc.createElement('span'))
		span.setAttribute('data-idx', String(idx))
		if (!perLetter) span.textContent = str
		else
			for (const ch of str) {
				const letter = span.appendChild(doc.createElement('span'))
				letter.className = 'oxidian-pdf-char'
				letter.textContent = ch
			}
		layer.appendChild(doc.createElement('br'))
	})
	// (A page's badge: text outside the runs, never part of a word.)
	root.appendChild(doc.createElement('div')).textContent = '2'
	doc.body.replaceChildren(root)
	return root
}

/** The DOM place of a character offset in a run (`data-idx`). */
const at = (root: Element, run: number, offset: number): DomPoint => domPoint({ run: root.querySelector(`span[data-idx="${run}"]`)!, offset })

/** Selects from one place to another (anchor, then focus), as Chrome leaves a selection. */
function select(anchor: DomPoint, focus: DomPoint): Selection {
	const selection = doc.getSelection()!
	selection.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset)
	return selection
}

/** A double-click as the view hears it: the press, its release counting two clicks, then the selection settled. */
function doubleClick(words: WordSelection, root: Element, anchor: DomPoint, focus: DomPoint): string {
	words.pressed({ shiftKey: false })
	words.released({ detail: 2 })
	const selection = select(anchor, focus)
	words.settle(selection, root)
	return selection.toString()
}

/** A Shift-click as the view hears it, after Chrome moved the selection's focus to `focus` (by characters). */
function shiftClick(words: WordSelection, root: Element, focus: DomPoint): string {
	const selection = doc.getSelection()!
	words.pressed({ shiftKey: true })
	words.released({ detail: 1 })
	selection.setBaseAndExtent(selection.anchorNode!, selection.anchorOffset, focus.node, focus.offset)
	words.settle(selection, root)
	return selection.toString()
}

const sentence = 'The importance of being earnest is a test sentence.'

describe('a double-click selects the word alone', () => {
	for (const perLetter of [false, true]) {
		const laid = perLetter ? 'a span per character' : 'a run as PDF.js writes it'
		test(`the space Chrome adds after it is left out (${laid})`, () => {
			const root = pages([sentence], perLetter)
			const words = new WordSelection()
			// "importance " as Chrome selects it.
			expect(doubleClick(words, root, at(root, 0, 4), at(root, 0, 15))).toBe('importance')
			// A space before it too, and a space run of its own after it (a run per word, as some PDFs have).
			const runs = pages(['Continue', ' ', 'Shopping'], perLetter)
			expect(doubleClick(words, runs, at(runs, 0, 0), at(runs, 1, 1))).toBe('Continue')
			expect(doubleClick(words, runs, at(runs, 1, 0), at(runs, 2, 8))).toBe('Shopping')
		})
	}

	test('a word with nothing to trim keeps the selection Chrome made (its own extension by words goes on working)', () => {
		const root = pages([sentence])
		const words = new WordSelection()
		const selection = select(at(root, 0, 42), at(root, 0, 51))
		const [node, offset] = [selection.focusNode, selection.focusOffset]
		words.pressed({ shiftKey: false })
		words.released({ detail: 2 })
		let set = 0
		const real = selection.setBaseAndExtent.bind(selection)
		selection.setBaseAndExtent = (...args: Parameters<Selection['setBaseAndExtent']>) => {
			set++
			real(...args)
		}
		words.settle(selection, root)
		expect(set).toBe(0)
		expect([selection.focusNode, selection.focusOffset]).toEqual([node, offset])
		expect(selection.toString()).toBe('sentence.')
	})

	test('a triple-click’s line is trimmed only when it has whitespace at its ends', () => {
		const root = pages(['  Chapter 1: Theme test ', sentence])
		const words = new WordSelection()
		words.pressed({ shiftKey: false })
		words.released({ detail: 3 })
		const selection = select(at(root, 0, 0), at(root, 1, 0))
		words.settle(selection, root)
		expect(selection.toString()).toBe('Chapter 1: Theme test')
	})

	test('a single click or a drag is left as it is, spaces and all', () => {
		const root = pages([sentence])
		const words = new WordSelection()
		words.pressed({ shiftKey: false })
		words.released({ detail: 1 })
		const selection = select(at(root, 0, 4), at(root, 0, 15))
		words.settle(selection, root)
		expect(selection.toString()).toBe('importance ')
	})
})

describe('a Shift-click after a double-click extends the selection by words, as Chrome does', () => {
	for (const perLetter of [false, true]) {
		const laid = perLetter ? 'a span per character' : 'a run as PDF.js writes it'
		test(`forward to the end of the word clicked, back to the start of it, keeping the word picked (${laid})`, () => {
			const root = pages([sentence], perLetter)
			const words = new WordSelection()
			doubleClick(words, root, at(root, 0, 4), at(root, 0, 15))
			// The "t" of "test" clicked: Chrome (by characters, the selection having been set) leaves "importance … a t".
			expect(shiftClick(words, root, at(root, 0, 38))).toBe('importance of being earnest is a test')
			// The "h" of "The" clicked: Chrome leaves "he ", dropping the word; snapped, "The importance".
			expect(shiftClick(words, root, at(root, 0, 1))).toBe('The importance')
			const selection = doc.getSelection()!
			// Anchored at the far end of the word picked, so the next Shift-click extends from it.
			expect(runPoint(selection.anchorNode!, selection.anchorOffset)?.offset).toBe(14)
			// Clicked inside the word picked: the word.
			expect(shiftClick(words, root, at(root, 0, 7))).toBe('importance')
		})
	}

	test('a Shift-click in the space between words ends at the word before it, never on the space', () => {
		const root = pages([sentence])
		const words = new WordSelection()
		doubleClick(words, root, at(root, 0, 4), at(root, 0, 15))
		expect(shiftClick(words, root, at(root, 0, 24))).toBe('importance of being')
	})

	test('a Shift-click into the next run reaches the end of the word there', () => {
		const root = pages(['Continue', ' ', 'Shopping now'], true)
		const words = new WordSelection()
		doubleClick(words, root, at(root, 0, 0), at(root, 1, 1))
		expect(shiftClick(words, root, at(root, 2, 3))).toBe('Continue Shopping')
	})

	test('after a plain click the words picked are forgotten: a Shift-click is the browser’s', () => {
		const root = pages([sentence])
		const words = new WordSelection()
		doubleClick(words, root, at(root, 0, 4), at(root, 0, 15))
		words.pressed({ shiftKey: false })
		words.released({ detail: 1 })
		select(at(root, 0, 4), at(root, 0, 7))
		words.settle(doc.getSelection()!, root)
		expect(shiftClick(words, root, at(root, 0, 38))).toBe('importance of being earnest is a t')
	})

	test('words picked on a page scrolled out of view since (its runs dropped): the Shift-click is the browser’s, and nothing throws', () => {
		const root = pages(['On page two', 'and on page six'])
		const words = new WordSelection()
		doubleClick(words, root, at(root, 0, 3), at(root, 0, 8))
		// (`page-layer.ts` drops a page's text as the page leaves the view, and makes new runs when it comes back.)
		root.querySelector('span[data-idx="0"]')!.remove()
		const selection = doc.getSelection()!
		select(at(root, 1, 0), at(root, 1, 2))
		words.pressed({ shiftKey: true })
		words.released({ detail: 1 })
		selection.setBaseAndExtent(selection.anchorNode!, selection.anchorOffset, at(root, 1, 9).node, 9)
		expect(() => words.settle(selection, root)).not.toThrow()
		expect(selection.toString()).toBe('and on pa')
		// (Forgotten: a later Shift-click is the browser's too.)
		selection.setBaseAndExtent(selection.anchorNode!, selection.anchorOffset, at(root, 1, 5).node, 5)
		words.settle(selection, root)
		expect(selection.toString()).toBe('and o')
	})
})

describe('the pieces', () => {
	test('a place in a run is counted in the run’s whole text, a span per character or not', () => {
		const root = pages(['Hello world'], true)
		// (The place after the "w", in its letter: the same place as before the "o".)
		const point = at(root, 0, 7)
		expect([point.node.textContent, point.offset]).toEqual(['w', 1])
		expect(runPoint(point.node, point.offset)?.offset).toBe(7)
		expect(runPoint(point.node.parentNode!.nextSibling!.firstChild!, 0)?.offset).toBe(7)
		// Past the last character: the end of the last.
		expect(runPoint(at(root, 0, 11).node, at(root, 0, 11).offset)?.offset).toBe(11)
		// Outside the runs there is no place in one.
		expect(runPoint(root, 0)).toBeNull()
	})

	test('a word’s edges, by the word holding the character after (start) or before (end) the place', () => {
		expect(wordEdge(sentence, 6, 'start')).toBe(4)
		expect(wordEdge(sentence, 6, 'end')).toBe(14)
		expect(wordEdge(sentence, 4, 'start')).toBe(4)
		expect(wordEdge(sentence, 14, 'end')).toBe(14)
		// A space or punctuation is no word: the place stays.
		expect(wordEdge(sentence, 15, 'end')).toBe(15)
		expect(wordEdge(sentence, 50, 'start')).toBe(50)
		// Accented letters and an apostrophe stay inside their words.
		expect(wordEdge('l’été arrive', 2, 'end')).toBe(5)
	})

	test('trimming: whitespace at both ends goes, across runs; all whitespace is nothing; text outside the runs counts for nothing', () => {
		const root = pages(['a ', ' ', ' word '])
		const range = doc.createRange()
		range.setStart(at(root, 0, 1).node, 1)
		range.setEnd(at(root, 2, 6).node, 6)
		const trimmed = trimmedEnds(range, root)!
		expect([runPoint(trimmed.start.node, trimmed.start.offset)?.offset, runPoint(trimmed.end.node, trimmed.end.offset)?.offset]).toEqual([1, 5])
		range.setEnd(at(root, 1, 1).node, 1)
		expect(trimmedEnds(range, root)).toBeNull()
	})

	test('extending: null when the click isn’t in a run', () => {
		const root = pages([sentence])
		const picked = { start: at(root, 0, 4), end: at(root, 0, 14) }
		expect(extendedByWords(picked, { node: root, offset: 0 })).toBeNull()
	})
})
