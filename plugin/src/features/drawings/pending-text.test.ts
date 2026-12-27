import { afterAll, describe, expect, mock, test } from 'bun:test'
import type { App } from 'obsidian'
import type OxidianPlugin from '../../main'
import { doc } from '../../testing/obsidian-dom'
import { obsidianStandIns } from '../../testing/obsidian-stand-ins'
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

/** How the stand-in renderer draws a text's Markdown into its paragraph: as plain text, unless a test says otherwise. */
let draw = (markdown: string, p: HTMLElement) => void (p.textContent = markdown)

mock.module('obsidian', () => ({
	...obsidianStandIns,
	Component: class {
		load() {}
		unload() {}
	},
	MarkdownRenderer: {
		render: async (_app: unknown, markdown: string, el: HTMLElement) => {
			const p = el.appendChild(doc.createElement('p'))
			draw(markdown, p)
		}
	}
}))
const { plainDrawingText, renderDrawingText } = await import('./text')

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
	return shownWith(text, results, (markdown, p) => void (p.textContent = markdown))
}

/** As `shown`, with the Markdown drawn into its paragraph by `render`, as Obsidian might draw it. */
async function shownWith(text: string, results: Answer['result'][], render: typeof draw): Promise<string> {
	draw = render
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

	test('shows nothing more for an answer', async () => {
		expect(await shown('1 + 1 =', [{ value: 2 }])).not.toContain('oxidian-answer--notice')
	})
})

describe('a drawing text whose `=` formula failed', () => {
	test('marks the formula\'s own text, its reason on hover, as a note does, with no "?"', async () => {
		expect(await shown('Price: =$nope + 1', [{ error: '$nope is not assigned above this line' }])).toBe(
			'<div class="oxidian-drawing-md-inner"><p>Price: <span class="oxidian-formula--error" aria-label="$nope is not assigned above this line">=$nope + 1</span></p></div>'
		)
	})

	test('marks it whole when the Markdown renderer split its text into several elements', async () => {
		const el = await shownWith('=$a*2*3', [{ error: '#DIV/0!' }], (markdown, p) => {
			// (As Obsidian draws `*2*`: an italic between two text nodes.)
			const [before, italic, after] = markdown.split('*')
			p.append(before, Object.assign(doc.createElement('em'), { textContent: italic }), after)
		})
		expect(el).toBe('<div class="oxidian-drawing-md-inner"><p><span class="oxidian-formula--error" aria-label="#DIV/0!">=$a<em>2</em>3</span></p></div>')
	})

	test('marks nothing for a formula that answered, or one still being worked out', async () => {
		expect(await shown('=SUM(1, 2)', [{ value: 3 }])).toBe(
			'<div class="oxidian-drawing-md-inner"><p>=SUM(1, 2)<span class="oxidian-answer"> = 3</span></p></div>'
		)
		expect(await shown('=MATHJS.EVALUATE("x")', [{ error: 'Working on the answer…', job: { key: 'k', state: 'working', quiet: true } }])).toBe(
			'<div class="oxidian-drawing-md-inner"><p>=MATHJS.EVALUATE("x")</p></div>'
		)
	})
})

describe('a drawing text as plain text', () => {
	/** The text with its `{{…}}` worth `value`, its bold marks taken away. */
	const plain = (text: string, value: unknown) => {
		const on = { enabled: true }
		const plugin = { settings: { data: { variables: on, math: on } } } as unknown as OxidianPlugin
		const values = { ...valuesFor(text, []), evaluation: { resolve: () => ({ value }) } as unknown as Evaluation }
		return plainDrawingText(plugin, { renderers: [] } as unknown as VariablesService, text, 't', 'Here.md', values, (markdown) => markdown.replaceAll('**', ''))
	}

	test('a range stands on lines of its own between the words around it', () => {
		const rows = [[1, 2], [3, 4]]
		expect(plain('**Cells** {{Budget:A1:B2}} end', rows)).toBe('Cells \n1, 2\n3, 4\n end')
		expect(plain('Cells\n{{Budget:A1:B2}}\nend', rows)).toBe('Cells\n1, 2\n3, 4\nend')
		expect(plain('{{Budget:A1:B2}}', rows)).toBe('1, 2\n3, 4')
	})

	test('a value’s own marks stay', () => {
		expect(plain('**Is {{x}}**', '**$&**')).toBe('Is **$&**')
	})
})
