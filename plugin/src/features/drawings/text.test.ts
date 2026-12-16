import { afterAll, describe, expect, mock, test } from 'bun:test'
import { doc } from '../../testing/obsidian-dom'

/*
	A drawing text box's answers typeset as in notes ([[Answers as rendered maths]]). Obsidian's Markdown
	renderer stands in as writing the Markdown as plain text, which is all `renderDrawingText` reads back.
*/

/** The menus opened, newest last: each entry's title and what clicking it does. */
const menus: { title: string; run: () => void }[][] = []

/** Obsidian's `Menu`: keeps its entries' plain titles and click handlers. */
class RecordingMenu {
	entries: { title: string; run: () => void }[] = []
	addItem(make: (item: unknown) => void) {
		const entry = { title: '', run: () => {} }
		const item = {
			setTitle: (title: string | DocumentFragment) => ((entry.title = typeof title === 'string' ? title : (title.firstChild?.textContent ?? '')), item),
			setIcon: () => item,
			setSection: () => item,
			onClick: (run: () => void) => ((entry.run = run), item)
		}
		make(item)
		this.entries.push(entry)
		return this
	}
	showAtPosition() {
		menus.push(this.entries)
		return this
	}
}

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
	},
	Menu: RecordingMenu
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
		expect(await drawn('EXACTLY(1/3 + 1/6) =', 'needed')).toBe('EXACTLY(1/3 + 1/6) =<span class="oxidian-answer"> <span class="math math-inline">\\dfrac{1}{2}</span></span>')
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

	test('a failed `=` formula marks its own text with the reason, as in a note; a calculation shows "?"', async () => {
		expect(await drawn('=$nope + 1', 'never')).toBe('<span class="oxidian-formula--error" aria-label="$nope is not assigned above this line">=$nope + 1</span>')
		expect(await drawn('=1/0', 'never')).toMatch(/^<span class="oxidian-formula--error" aria-label="[^"]+">=1\/0<\/span>$/)
		expect(await drawn('$nope + 1 =', 'never')).toBe('$nope + 1 =<span class="oxidian-answer oxidian-answer--notice" aria-label="$nope is not assigned above this line"> ?</span>')
		expect(await drawn('=SUM(1, 2)', 'never')).toBe('=SUM(1, 2)<span class="oxidian-answer"> = 3</span>')
	})
})

describe('an answer’s menu in a text box', () => {
	test('an edit goes into the box’s own text, at its own places (not the note’s), through the drawing', async () => {
		const { setAnswerMenuHost } = await import('../variables/answer-menu')
		let text = 'Intro\nHalf: 1/3 + 1/6 ='
		const box = { id: 'a', type: 'text' as const, x: 0, y: 0, w: 100, h: 20, text }
		const noteScan = scan(`# A note above\n\n${drawingBlock({ version: 1, elements: [box] })}`)
		const values = drawingValues(noteScan.drawings![0], evaluateNote(noteScan, { external: () => ({ error: 'none' }), isThisNote: () => false }))
		const plugin = { settings: { data: { variables: { enabled: true }, math: { enabled: true, typesetAnswers: 'never' } } } }
		setAnswerMenuHost({ app: {} as never, service: {} as never, enabled: () => true, commandId: (id) => id })
		const el = doc.body.appendChild(doc.createElement('div'))
		const edit = (change: (now: string) => string | null) => {
			text = change(text) ?? text
		}
		renderDrawingText({} as never, plugin as never, {} as never, el, text, 'a', 'Here.md', values, edit)
		await Bun.sleep(0)
		const answer = el.querySelector('.oxidian-answer')!
		answer.dispatchEvent(new (doc.defaultView as unknown as typeof globalThis).MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
		menus[menus.length - 1].find((entry) => entry.title === 'Show as a fraction')!.run()
		expect(text).toBe('Intro\nHalf: EXACTLY(1/3 + 1/6) =')
		setAnswerMenuHost(null)
		el.remove()
	})
})
