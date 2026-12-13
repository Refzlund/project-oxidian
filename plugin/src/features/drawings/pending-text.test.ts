import { afterAll, describe, expect, mock, test } from 'bun:test'
import type { App } from 'obsidian'
import type OxidianPlugin from '../../main'
import { doc } from '../../testing/obsidian-dom'
import { installFunction, mathjsEvaluate } from '../math/job-function'
import type { Answer, Evaluation } from '../variables/evaluate'
import { scan } from '../variables/scan'
import type { VariablesService } from '../variables/service'
import type { DrawingValues } from './values'

/*
	A drawing text's calculation whose answer is still being worked out shows "working…" (or "gave up"
	with Try again) after its `=`, as in a note; one that asked and failed shows a muted "?" with its reason
	on hover, as in a note. Obsidian's Markdown renderer is stood in for by one that writes the text into a
	paragraph.
*/

mock.module('obsidian', () => ({
	Component: class {
		load() {}
		unload() {}
	},
	MarkdownRenderer: {
		render: async (_app: unknown, markdown: string, el: HTMLElement) => void el.appendChild(Object.assign(doc.createElement('p'), { textContent: markdown }))
	}
}))
const { renderDrawingText } = await import('./text')

// (So the text reads as a calculation: the scanner only takes functions that exist.)
afterAll(installFunction(mathjsEvaluate))

/** A text's values with each of its calculations answered `results` in order. */
function valuesFor(text: string, results: Answer['result'][]): DrawingValues {
	const placed = scan(text)
	const answers = placed.queries.map((query, i) => ({ query, result: results[i] }))
	return { texts: new Map([['t', placed]]), answers: new Map([['t', answers]]), at: 0, evaluation: {} as Evaluation }
}

/** The text as the drawing shows it, once the renderer has finished. */
async function shown(text: string, results: Answer['result'][]): Promise<string> {
	const on = { enabled: true }
	const plugin = { settings: { data: { variables: on, math: on } } } as unknown as OxidianPlugin
	const el = doc.createElement('div')
	renderDrawingText({} as App, plugin, { renderers: [] } as unknown as VariablesService, el, text, 't', 'Here.md', valuesFor(text, results))
	await Bun.sleep(0)
	return el.innerHTML
}

describe('a drawing text waiting for an answer', () => {
	test('shows "working…" after its `=`, then "gave up" with Try again', async () => {
		const text = 'Total: MATHJS.EVALUATE("x") ='
		expect(await shown(text, [{ error: 'Working on the answer…', job: { key: 'k', state: 'working' } }])).toBe(
			'<div class="oxidian-drawing-md-inner"><p>Total: MATHJS.EVALUATE("x") =<span class="oxidian-answer oxidian-answer--pending" aria-label="Working on the answer…"> working…</span></p></div>'
		)
		expect(await shown(text, [{ error: 'Gave up after 10 s.', job: { key: 'k', state: 'gave-up' } }])).toContain(
			'> gave up <button class="oxidian-try-again" type="button">Try again</button></span>'
		)
	})

	test('shows nothing in its first moments, as a note does', async () => {
		expect(await shown('MATHJS.EVALUATE("x") =', [{ error: 'Working on the answer…', job: { key: 'k', state: 'working', quiet: true } }])).toBe(
			'<div class="oxidian-drawing-md-inner"><p>MATHJS.EVALUATE("x") =</p></div>'
		)
	})
})

describe('a drawing text whose calculation asked and failed', () => {
	test('shows the muted "?" after its `=`, its reason on hover, as a note does', async () => {
		expect(await shown('Total: $nope + 1 =', [{ error: '$nope is not assigned above this line' }])).toBe(
			'<div class="oxidian-drawing-md-inner"><p>Total: $nope + 1 =<span class="oxidian-answer oxidian-answer--notice" aria-label="$nope is not assigned above this line"> ?</span></p></div>'
		)
	})

	test('shows nothing more for an answer, and nothing for a formula, which marks its own text', async () => {
		expect(await shown('1 + 1 =', [{ value: 2 }])).not.toContain('oxidian-answer--notice')
		expect(await shown('=1/0', [{ error: '#DIV/0!' }])).not.toContain('oxidian-answer--notice')
	})
})
