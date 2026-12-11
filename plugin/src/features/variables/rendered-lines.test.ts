import { describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { applyEdits, codeAnswerPlace, renderedLines } from './rendered-lines'

const window = new Window()
const doc = window.document as unknown as Document

/** A container holding `html`. */
function page(html: string): HTMLElement {
	const root = doc.createElement('div')
	root.innerHTML = html
	return root
}

/** A marker element showing where an edit put something. */
const marker = (text: string) => {
	const el = doc.createElement('b')
	el.textContent = text
	return el
}

describe('renderedLines', () => {
	test('a line runs across inline elements and ends at blocks, `<br>` and newlines', () => {
		const lines = renderedLines(page('<p>=2<em>3</em>4 x</p><ul><li>a<br>b</li></ul><p>c\nd</p>'), null)
		expect(lines.map((line) => line.text)).toEqual(['=234 x', 'a', 'b', 'c', 'd'])
	})

	test('skipped elements are left out and end the line, so nothing is read across them', () => {
		const lines = renderedLines(page('<p>2 + <code>1</code> 3 =</p><p>a<span class="math">x</span>b</p>'), 'code, .math')
		expect(lines.map((line) => line.text)).toEqual(['2 + ', ' 3 =', 'a', 'b'])
	})
})

describe('applyEdits', () => {
	test('puts elements in and wraps text across nodes, from the end back so every place stays right', () => {
		const root = page('<p>=2<em>3</em>4 = and 1 =</p>')
		const lines = renderedLines(root, null)
		const [line] = lines
		const wrap = () => doc.createElement('mark')
		applyEdits(lines, [
			{ line, from: 0, to: 4, wrap },
			{ line, at: 6, insert: marker('24') },
			{ line, at: 14, insert: marker('1') }
		])
		expect(root.innerHTML).toBe('<p><mark>=2</mark><em><mark>3</mark></em><mark>4</mark> =<b>24</b> and 1 =<b>1</b></p>')
	})

	test('edits in two lines of one text node', () => {
		const root = page('<p>a =\nb =</p>')
		const lines = renderedLines(root, null)
		applyEdits(lines, [
			{ line: lines[0], at: 3, insert: marker('1') },
			{ line: lines[1], at: 3, insert: marker('2') }
		])
		expect(root.innerHTML).toBe('<p>a =<b>1</b>\nb =<b>2</b></p>')
	})
})

describe('codeAnswerPlace', () => {
	const note = 'Text\n```\n2 + 2 =\n3 * 3 = \n```\n> ```\n> 1 + 1 =\n> ```'
	const at = (text: string) => note.indexOf(text) + text.length

	test("the answer's place in the rendered line that is its line", () => {
		expect(codeAnswerPlace('2 + 2 =', note, at('2 + 2 ='))).toBe(7)
		expect(codeAnswerPlace('3 * 3 = ', note, at('3 * 3 = '))).toBe(8)
		// A quote's markers are in the note but not in the code.
		expect(codeAnswerPlace('1 + 1 =', note, at('> 1 + 1 ='))).toBe(7)
	})

	test('null for a rendered line that is another one, or past the block’s end', () => {
		expect(codeAnswerPlace('3 * 3 = ', note, at('2 + 2 ='))).toBeNull()
		expect(codeAnswerPlace(undefined, note, at('2 + 2 ='))).toBeNull()
		expect(codeAnswerPlace('', note, at('2 + 2 ='))).toBeNull()
	})
})

describe('renderedLines keeping blank lines', () => {
	test('a code block’s lines keep their numbers', () => {
		const root = page('<code>a =\n\nb =\n</code>')
		expect(renderedLines(root, null, true).map((line) => line.text)).toEqual(['a =', '', 'b =', ''])
		expect(renderedLines(root, null).map((line) => line.text)).toEqual(['a =', 'b ='])
	})
})
