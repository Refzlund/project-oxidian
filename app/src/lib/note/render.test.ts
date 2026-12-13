import { describe, expect, test } from 'bun:test'
import { tasks as serverTasks } from '../../../../server/src/core/widgets'
import { inlineRuns, plainPreview, renderNote, type Block } from './render'
import { addTaskText, tasks, toggleTaskText } from './tasks'

const text = (blocks: Block[]) => blocks.map((b) => ('runs' in b ? b.runs.map((r) => r.text).join('') : b.kind))

describe('a note is shown as text, never as markup', () => {
	test('HTML in a note stays literal text in the runs', () => {
		const runs = inlineRuns('<img src=x onerror=alert(1)> **<b>bold</b>** & <script>alert(2)</script>')
		expect(runs.map((r) => r.text).join('')).toBe('<img src=x onerror=alert(1)> <b>bold</b> & <script>alert(2)</script>')
		expect(runs.find((r) => r.bold)?.text).toBe('<b>bold</b>')
		// Runs carry only text and style flags: nothing that could be interpreted as HTML.
		for (const run of runs) for (const key of Object.keys(run)) expect(['text', 'bold', 'italic', 'code', 'strike', 'mark', 'link']).toContain(key)
	})

	test('a link shows its text, never its address', () => {
		expect(inlineRuns('see [the docs](javascript:alert(1)) and [[Holiday plans|the holidays]] and [[Work#Keys]]')).toEqual([
			{ text: 'see ' },
			{ text: 'the docs', link: true },
			{ text: ' and ' },
			{ text: 'the holidays', link: true },
			{ text: ' and ' },
			{ text: 'Work#Keys', link: true }
		])
	})

	test('emphasis, code, strike and highlight', () => {
		expect(inlineRuns('*a* _b_ `c*d*` ~~e~~ ==f== snake_case_word')).toEqual([
			{ text: 'a', italic: true },
			{ text: ' ' },
			{ text: 'b', italic: true },
			{ text: ' ' },
			{ text: 'c*d*', code: true },
			{ text: ' ' },
			{ text: 'e', strike: true },
			{ text: ' ' },
			{ text: 'f', mark: true },
			{ text: ' snake_case_word' }
		])
	})
})

describe('blocks', () => {
	const note = '---\nStart: 2026-12-10\nTags: [a]\n---\n# Groceries\n\nBuy **soon**\nplease\n- [ ] Milk\n  - [x] Rye bread\n- Coffee\n1. [ ] Passport\n> [!note] Keys in the box\n\n```js\n- [ ] not a task\n```\n```oxidian-drawing\n{"version":1}\n```\n---\n'
	const blocks = renderNote(note)

	test('frontmatter is skipped; headings, paragraphs, lists, quotes, code and drawings are read', () => {
		expect(blocks.map((b) => b.kind)).toEqual(['heading', 'paragraph', 'item', 'item', 'item', 'item', 'quote', 'code', 'drawing', 'rule'])
		expect(text(blocks).slice(0, 7)).toEqual(['Groceries', 'Buy soon please', 'Milk', 'Rye bread', 'Coffee', 'Passport', 'Keys in the box'])
	})

	test('to-dos are numbered exactly as the server counts them', () => {
		const items = blocks.filter((b): b is Extract<Block, { kind: 'item' }> => b.kind === 'item')
		expect(items.map((b) => b.task?.index ?? null)).toEqual([0, 1, null, 2])
		expect(items.map((b) => b.depth)).toEqual([0, 1, 0, 0])
		expect(tasks(note).map((t) => [t.done, t.text])).toEqual(serverTasks(note).map((t) => [t.done, t.text]))
		expect(tasks(note).map((t) => t.mark)).toEqual(serverTasks(note).map((t) => t.mark))
	})

	test('ticking and adding change the text as the server would', () => {
		const ticked = toggleTaskText(note, 0, true)!
		expect(tasks(ticked)[0].done).toBe(true)
		expect(toggleTaskText(note, 9, true)).toBeNull()
		const added = addTaskText('# List\n- [ ] a\n- [ ] b\nfooter', 'c')
		expect(added).toBe('# List\n- [ ] a\n- [ ] b\n- [ ] c\nfooter')
		expect(addTaskText('', 'x')).toBe('- [ ] x\n')
		expect(addTaskText('Plain', 'x')).toBe('Plain\n- [ ] x\n')
	})

	test('a preview is plain words', () => {
		expect(plainPreview('# Hi\n- [ ] **milk**\n', 100)).toBe('Hi · milk')
	})
})

describe("Oxidian's hidden parts", () => {
	const commentsSection = ['<!-- oxidian-comments', '{"id":"k3a9x2m1","type":"thread","by":"p","name":"A","at":"1"}', '-->'].join('\n')
	const formatSection = ['<!-- oxidian-format', 'o-1: red', '-->'].join('\n')

	test('the comments and format sections are hidden, in either order, and text after one still shows', () => {
		for (const tail of [[commentsSection, formatSection], [formatSection, commentsSection]]) {
			const note = ['Some text', '', ...tail.flatMap((s) => [s, ''])].join('\n')
			expect(text(renderNote(note))).toEqual(['Some text'])
		}
		expect(text(renderNote(['a', '', formatSection, '', 'more'].join('\n')))).toEqual(['a', 'more'])
	})

	test('an unclosed comment hides the rest of the note, as it would render', () => {
		expect(text(renderNote('a\n\n<!-- oxidian-comments\n{"id":"x"}'))).toEqual(['a'])
	})

	test('formatting marks and comment anchors are taken off their text; an escaped tag stays', () => {
		expect(inlineRuns('The <oc-k3a9x2m1>figures <o-2>**rose**</o-2></oc-k3a9x2m1> in March')).toEqual([
			{ text: 'The figures ' },
			{ text: 'rose', bold: true },
			{ text: ' in March' }
		])
		expect(inlineRuns('\\<o-1>x')).toEqual([{ text: '\\<o-1>x' }])
	})
})
