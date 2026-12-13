import { afterAll, describe, expect, mock, test } from 'bun:test'
import { doc } from '../../testing/obsidian-dom'

/*
	A drawing text box's answers typeset as in notes ([[Answers as rendered maths]]). Obsidian's Markdown
	renderer stands in as writing the Markdown as plain text, which is all `renderDrawingText` reads back.
*/

const obsidian = await import('obsidian')
mock.module('obsidian', () => ({
	...obsidian,
	Component: class {
		load() {}
		unload() {}
	},
	MarkdownRenderer: {
		render: async (_app: unknown, markdown: string, el: HTMLElement) => {
			el.textContent = markdown
		}
	}
}))
const { drawingBlock } = await import('./format')
const { renderDrawingText } = await import('./text')
const { drawingValues } = await import('./values')
const { evaluateNote } = await import('../variables/evaluate')
const { scan } = await import('../variables/scan')

// MathJax stands in loaded: `renderMath` draws a `.math` span holding the LaTeX.
const withMathJax = globalThis as { MathJax?: unknown }
withMathJax.MathJax = { tex2chtml: () => null }
afterAll(() => {
	delete withMathJax.MathJax
})

/** A text box holding `text`, drawn as a drawing shows it, with the setting at `mode`. */
async function drawn(text: string, mode: 'needed' | 'never'): Promise<string> {
	const box = { id: 'a', type: 'text' as const, x: 0, y: 0, w: 100, h: 20, text }
	const noteScan = scan(drawingBlock({ version: 1, elements: [box] }))
	const values = drawingValues(noteScan.drawings![0], evaluateNote(noteScan, { external: () => ({ error: 'none' }), isThisNote: () => false }))
	const plugin = { settings: { data: { variables: { enabled: true }, math: { enabled: true, typesetAnswers: mode } } } }
	const el = doc.createElement('div')
	renderDrawingText({} as never, plugin as never, {} as never, el, text, 'a', 'Here.md', values)
	await Bun.sleep(0)
	return el.querySelector('.oxidian-drawing-md-inner')?.innerHTML ?? ''
}

describe('drawing text boxes', () => {
	test('a fraction answer is typeset, as the setting says', async () => {
		expect(await drawn('EXACTLY(1/3 + 1/6) =', 'needed')).toBe('EXACTLY(1/3 + 1/6) =<span class="oxidian-answer"> <span class="math math-inline">\\frac{1}{2}</span></span>')
		expect(await drawn('EXACTLY(1/3 + 1/6) =', 'never')).toBe('EXACTLY(1/3 + 1/6) =<span class="oxidian-answer"> 1/2</span>')
	})

	// The editor draws a text again into the same element whenever its text or values change (`DrawingHost.renderText`):
	// a renderer whose cleanup left what it drew showed each paragraph once per redraw (the PDF view's did).
	test('drawn again after its cleanup, a text shows once', async () => {
		const plugin = { settings: { data: { variables: { enabled: true }, math: { enabled: true, typesetAnswers: 'never' } } } }
		const el = doc.createElement('div')
		const draw = () => renderDrawingText({} as never, plugin as never, {} as never, el, 'Just words', 'a', 'Here.md', null)
		let cleanup = draw()
		for (let i = 0; i < 3; i++) {
			cleanup()
			cleanup = draw()
		}
		await Bun.sleep(0)
		expect(el.textContent).toBe('Just words')
		cleanup()
		expect(el.textContent).toBe('')
	})
})
