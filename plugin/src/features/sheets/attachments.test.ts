import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
import { compileSvelte, type CompiledSvelte } from '../../testing/rune-modules'
import { settle, useTestDom, window } from '../maths-editor/test-dom'

// The grid's input takes these rune modules as bun's uncompiled copies: stand-ins (`grid-comments.test.ts`).
mock.module('./editor-assist.svelte', () => ({ EditorAssist: class { autoComplete() {} } }))
mock.module('./fill-ui.svelte', () => ({ fillUiFor: () => ({}) }))
// (A selection made with the mouse is the format painter's to paint, when it is on: here it is off.)
mock.module('./format-painter.svelte', () => ({ painterOf: () => ({ paint() {} }) }))

/*
	A cell's text drawn from its rendered Markdown (`cellText`): what an element already shows is kept, so a
	press that selects the cell leaves the drawing under the pointer. A fresh copy took it from under the
	pointer, and Chrome then sends no `click` or `dblclick`: a double-click on a cell's drawn maths started no
	edit (the owner, 2026-12-16). First the attachment alone, then through the real `Pane.svelte` over a real
	`GridView` and `SheetSession` (compiled for bun), where the selection changing makes every cell's view again.

	→ GOTCHA: assert what a node is (`===` as a boolean), never the node: bun prints a failing assertion's value,
	  and printing a happy-dom node walks its whole graph.
*/

useTestDom()
const { cellText } = await import('./attachments')
const { spreadsheetWith } = await import('./engine/workbook-fixture')
const { parseRange } = await import('./address')
type MarkdownCells = import('./markdown-cells.svelte').MarkdownCells
type Session = import('./session.svelte').SheetSession
type Grid = import('./grid-view.svelte').GridView
type SheetHost = import('./session.svelte').SheetHost
type RenderedMarkdown = import('./session.svelte').RenderedMarkdown

const doc = window.document as unknown as Document

/** Markdown rendered as Obsidian would: `text` in a `div`, as a link for a `[[…]]`, as maths for a `$…$`. */
function rendered(text: string): HTMLElement {
	const el = doc.createElement('div')
	const link = /^\[\[(.+)\]\]$/.exec(text)?.[1]
	if (link) {
		const a = doc.createElement('a')
		a.className = 'internal-link'
		a.setAttribute('data-href', link)
		a.textContent = link
		el.append(a)
		return el
	}
	const maths = doc.createElement('span')
	maths.className = 'math'
	maths.textContent = text.replace(/^\$|\$$/g, '')
	el.append(maths)
	return el
}

describe('cellText', () => {
	/** A stand-in Markdown cache: each text rendered once, ready at once (or never, `ready` false). */
	function cache(ready = true) {
		const made = new Map<string, HTMLElement>()
		const markdown = {
			version: 0,
			get: (text: string) => {
				if (!ready) return null
				if (!made.has(text)) made.set(text, rendered(text))
				return made.get(text)!
			}
		} as unknown as MarkdownCells
		return { markdown, made }
	}

	test('drawn again with what it shows, as the grid does at every press, it keeps its nodes (mutant: a fresh copy each time)', () => {
		const { markdown } = cache()
		const el = doc.createElement('span')
		// (Each call a fresh attachment, as Svelte makes one each time the cell's view is made again.)
		cellText(markdown, '$x^2$')(el)
		const drawn = el.firstChild
		expect(el.textContent).toBe('x^2')
		cellText(markdown, '$x^2$')(el)
		expect(el.firstChild === drawn).toBe(true)
	})

	test('anything else replaces it: another text, a new rendering of the same, the text until it is rendered', () => {
		const { markdown, made } = cache()
		const el = doc.createElement('span')
		cellText(markdown, '$x$')(el)
		const first = el.firstChild
		cellText(markdown, '$y$')(el)
		expect([el.firstChild === first, el.textContent]).toEqual([false, 'y'])
		// (The cache emptied and the text rendered again: a new element to copy.)
		const second = el.firstChild
		made.delete('$y$')
		cellText(markdown, '$y$')(el)
		expect(el.firstChild === second).toBe(false)
		const waiting = cache(false)
		cellText(waiting.markdown, '$z$')(el)
		expect(el.textContent).toBe('$z$')
		cellText(waiting.markdown, '$z$', 'z')(el)
		expect(el.textContent).toBe('z')
	})
})

describe('a cell’s drawn maths in the grid', () => {
	let svelte: CompiledSvelte
	let SheetSession: new (host: SheetHost) => Session
	let GridView: new (session: Session) => Grid
	beforeAll(async () => {
		// Svelte's client runtime reads these of the page as it loads, beyond what the maths editor's tests need.
		Object.assign(globalThis, { Text: window.Text, Comment: window.Comment, HTMLTemplateElement: window.HTMLTemplateElement })
		svelte = await compileSvelte(import.meta.dir, {
			components: ['Pane', 'PeerPlaces'],
			runes: ['session', 'markdown-cells', 'floating-charts', 'grid-view', 'fill-ui']
		})
		SheetSession = (await svelte.load<{ SheetSession: typeof SheetSession }>('session')).SheetSession
		GridView = (await svelte.load<{ GridView: typeof GridView }>('grid-view')).GridView
	})
	afterAll(() => svelte.remove())

	test('stays put as a press selects its cell, and as the selection moves on (mutant: a fresh copy each time)', async () => {
		const renderMarkdown = (text: string): RenderedMarkdown => ({ el: rendered(text), done: Promise.resolve(), dispose() {} })
		const session = new SheetSession({ openLink() {}, notify() {}, renderMarkdown } as unknown as SheetHost)
		session.load(spreadsheetWith({ B2: '$1+1$', C2: 'text' }), true)
		const view = new GridView(session)
		view.viewport = { width: 1000, height: 600 }
		const page = doc.createElement('div')
		doc.body.appendChild(page)
		const unmount = svelte.mount('Pane', page, { view, pane: 'main' })
		// The rendering arrives (`MarkdownCells.version`), and the cell draws its copy.
		await settle()
		svelte.flush()
		const maths = () => page.querySelector('.oxidian-sheet-md .math')
		const drawn = maths()
		expect(drawn?.textContent).toBe('1+1')

		// (The press's own selection, as `GridInput.onPointerDown` makes it: a new one even for the same cell.)
		session.select(parseRange('B2')!.start)
		svelte.flush()
		expect(maths() === drawn).toBe(true)
		session.select(parseRange('C2')!.start)
		svelte.flush()
		expect(maths() === drawn).toBe(true)
		unmount()
		page.remove()
	})

	test('a rendered link opens on one click: the press selecting its cell leaves it under the pointer, so Chrome sends the click (mutant: a fresh copy each time)', async () => {
		const { GridInput } = await import('./grid-input')
		const opened: string[] = []
		const renderMarkdown = (text: string): RenderedMarkdown => ({ el: rendered(text), done: Promise.resolve(), dispose() {} })
		const session = new SheetSession({ openLink: (href: string) => opened.push(href), notify() {}, renderMarkdown } as unknown as SheetHost)
		session.load(spreadsheetWith({ A1: 'x', B2: '[[Budget]]' }), true)
		const view = new GridView(session)
		view.viewport = { width: 1000, height: 600 }
		// (The scroll area at the window's top left, as `#local` measures presses from it.)
		view.scroller = { getBoundingClientRect: () => ({ left: 0, top: 0 }), clientWidth: 1000, clientHeight: 600, setPointerCapture() {}, scrollTo() {} } as unknown as HTMLElement
		const input = new GridInput(view, { read: async () => ({ text: '', html: null }), write: async () => {} })
		const page = doc.createElement('div')
		doc.body.appendChild(page)
		const unmount = svelte.mount('Pane', page, { view, pane: 'main' })
		await settle()
		svelte.flush()
		const link = page.querySelector('.oxidian-sheet-md a')!
		expect(link.textContent).toBe('Budget')

		// A click with the mouse, as Chrome makes it: the press (which selects B2), the release, and the click
		// only if the element pressed is still on the page.
		const cell = view.screenRect(1, 1)
		const at = { clientX: cell.x + 5, clientY: cell.y + 5, pointerId: 1, pointerType: 'mouse', button: 0, shiftKey: false, ctrlKey: false, metaKey: false, target: link, preventDefault() {} }
		input.onPointerDown(at as unknown as PointerEvent)
		svelte.flush()
		input.onPointerUp(at as unknown as PointerEvent)
		svelte.flush()
		expect(session.selection.active).toEqual({ row: 1, col: 1 })
		if (link.isConnected) input.onClick(at as unknown as MouseEvent)
		expect(opened).toEqual(['Budget'])
		unmount()
		page.remove()
	})
})
