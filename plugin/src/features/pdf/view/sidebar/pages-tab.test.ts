import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { compileSvelte, type CompiledSvelte } from '../../../../testing/rune-modules'
import { useTestDom, window } from '../../../maths-editor/test-dom'
import { listDragType } from './list-drag'
import type { PageMover, PagePlace } from './registry.svelte'
import type { SidebarState } from './sidebar-state.svelte'

/*
	The Pages tab's dragging and Alt+Up/Down (`PagesTab.svelte`): the real component, compiled for bun and mounted
	on happy-dom, over a stand-in PDF and page mover.

	→ GOTCHA: happy-dom has no layout, so every row's box is empty: a drag at `clientY` -1 is over a row's upper
	  half, at 1 its lower.
*/

useTestDom()

/** A page label that is live Markdown in a note: an image fetched at once, a tag, a link and a note variable. */
const hostile = '![](https://attacker.example/t.png) #x [[Secret]] {{$a = 1}}'

let svelte: CompiledSvelte
let State: typeof SidebarState
/** The test DOM's IntersectionObserver, which the tab needs, set while these tests run. */
const before = (globalThis as Record<string, unknown>).IntersectionObserver
beforeAll(async () => {
	// Svelte's client runtime reads these of the page as it loads; the tab watches its rows with the observer.
	const page = window as unknown as Record<string, unknown>
	Object.assign(globalThis, { Text: page.Text, Comment: page.Comment, HTMLTemplateElement: page.HTMLTemplateElement, HTMLMediaElement: page.HTMLMediaElement, IntersectionObserver: page.IntersectionObserver })
	svelte = await compileSvelte(import.meta.dir, { components: ['PagesTab', 'PageThumb'], runes: ['sidebar-state'] })
	State = (await svelte.load<{ SidebarState: typeof SidebarState }>('sidebar-state')).SidebarState
	// (Compiling takes seconds while the whole suite loads: past bun's 5 s for a hook.)
}, 30_000)
afterAll(() => {
	svelte.remove()
	;(globalThis as Record<string, unknown>).IntersectionObserver = before
})

/**
 * The tab mounted over a PDF of four pages labelled `label`, the moves its page mover was asked for, and its rows.
 * @param withMover - false: the PDF tools aren't loaded, so nothing moves pages
 */
function mounted(withMover = true) {
	const doc = window.document as unknown as Document
	const target = doc.createElement('div')
	doc.body.appendChild(target)
	const moves: [number[], PagePlace][] = []
	const mover: PageMover = { move: (pages, place) => void moves.push([[...pages], place]) }
	const source = {
		linkpath: 'Paper.pdf',
		pageCount: 4,
		currentPage: 1,
		pageAspect: () => 1.4,
		pageLabel: () => hostile,
		thumbnailVersion: () => 1,
		goTo() {},
		addBookmark() {},
		registry: { pageMover: withMover ? mover : null, menuItems: [] }
	}
	const sidebar = new State(220)
	const unmount = svelte.mount('PagesTab', target, { source, sidebar, thumbnails: { latest: () => null, request: () => () => {} }, went() {} })
	const list = target.querySelector<HTMLElement>('[role="listbox"]')!
	/** The row of a page (1-based). */
	const row = (page: number) => target.querySelector<HTMLElement>(`[role="option"]:nth-child(${page})`)!
	return {
		list,
		row,
		moves,
		sidebar,
		unmount: () => {
			unmount()
			target.remove()
		}
	}
}

/** An empty drag store, as a browser hands one to `dragstart`. */
const transfer = () => new window.DataTransfer() as unknown as DataTransfer

/** A drag event of `type` carrying `data`, at `clientY` over its row (-1: the upper half, 1: the lower). */
function drag(type: string, data: DataTransfer, clientY = -1): Event {
	const event = new window.Event(type, { bubbles: true, cancelable: true }) as unknown as Event
	Object.defineProperties(event, { dataTransfer: { value: data }, clientY: { value: clientY } })
	return event
}

/** A key pressed in the list. */
const key = (keyName: string, altKey = true) => new window.KeyboardEvent('keydown', { key: keyName, altKey, bubbles: true, cancelable: true }) as unknown as Event

/** Lets the page mover's call, made a microtask later, arrive. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('dragging pages in the Pages tab', () => {
	test('a page dragged carries nothing a note would insert: no text at all, and its label nowhere (mutant: `text/plain`)', () => {
		const { row, unmount } = mounted()
		expect(row(2).getAttribute('draggable')).toBe('true')
		const data = transfer()
		row(2).dispatchEvent(drag('dragstart', data))
		expect([...data.types]).toEqual([listDragType])
		for (const type of ['text/plain', 'text', 'text/uri-list', 'text/html']) expect(data.getData(type)).toBe('')
		expect(data.getData(listDragType)).not.toContain('Secret')
		expect(data.getData(listDragType)).not.toContain('attacker')
		unmount()
	})

	test('dropped on a row’s upper half the pages go before its page; on its lower half, after it', async () => {
		const { row, moves, sidebar, unmount } = mounted()
		const first = transfer()
		row(3).dispatchEvent(drag('dragstart', first))
		const over = drag('dragover', first)
		row(1).dispatchEvent(over)
		expect(over.defaultPrevented).toBe(true)
		svelte.flush()
		expect(row(1).classList.contains('is-drop-before')).toBe(true)
		expect(row(3).classList.contains('is-dragging')).toBe(true)
		row(1).dispatchEvent(drag('drop', first))
		await settled()
		expect(moves).toEqual([[[3], { page: 1, after: false }]])
		// The selection is what moves, when the dragged page is in it.
		sidebar.selection = { pages: [1, 2], anchor: 1 }
		const second = transfer()
		row(2).dispatchEvent(drag('dragstart', second))
		row(4).dispatchEvent(drag('dragover', second, 1))
		svelte.flush()
		expect(row(4).classList.contains('is-drop-after')).toBe(true)
		row(4).dispatchEvent(drag('drop', second, 1))
		await settled()
		expect(moves[1]).toEqual([[1, 2], { page: 4, after: true }])
		// (Dropped: no line shows where pages would land.)
		svelte.flush()
		expect(row(4).classList.contains('is-drop-after')).toBe(false)
		unmount()
	})

	test('text or a file dragged over the list is refused, even after a drag of its own that never ended', async () => {
		const { row, moves, unmount } = mounted()
		// A drag whose row scrolled out of the list (no `dragend` from it), then a note's text dragged in.
		row(1).dispatchEvent(drag('dragstart', transfer()))
		const text = transfer()
		text.setData('text/plain', 'Notes.md')
		const over = drag('dragover', text)
		row(2).dispatchEvent(over)
		expect(over.defaultPrevented).toBe(false)
		row(2).dispatchEvent(drag('drop', text))
		await settled()
		expect(moves).toEqual([])
		unmount()
	})

	test('a drag ends with a drop anywhere, or with another drag starting: its pages no longer look dragged', () => {
		const { row, unmount } = mounted()
		const doc = window.document as unknown as Document
		row(2).dispatchEvent(drag('dragstart', transfer()))
		svelte.flush()
		expect(row(2).classList.contains('is-dragging')).toBe(true)
		doc.body.dispatchEvent(drag('drop', transfer()))
		svelte.flush()
		expect(row(2).classList.contains('is-dragging')).toBe(false)
		row(2).dispatchEvent(drag('dragstart', transfer()))
		doc.body.dispatchEvent(drag('dragstart', transfer()))
		svelte.flush()
		expect(row(2).classList.contains('is-dragging')).toBe(false)
		unmount()
	})

	test('pages dragged from another PDF’s sidebar move nothing in this one', async () => {
		const here = mounted()
		const there = mounted()
		const data = transfer()
		there.row(1).dispatchEvent(drag('dragstart', data))
		here.row(3).dispatchEvent(drag('drop', data))
		await settled()
		expect([here.moves, there.moves]).toEqual([[], []])
		here.unmount()
		there.unmount()
	})
})

describe('Alt+Up and Alt+Down in the Pages tab', () => {
	test('move the focused page before the page above, or after the page below; past the ends, nothing', async () => {
		const { list, moves, sidebar, unmount } = mounted()
		expect(list.getAttribute('aria-keyshortcuts')).toBe('Alt+ArrowUp Alt+ArrowDown')
		sidebar.focusPage = 2
		const down = key('ArrowDown')
		list.dispatchEvent(down)
		expect(down.defaultPrevented).toBe(true)
		list.dispatchEvent(key('ArrowUp'))
		sidebar.focusPage = 4
		list.dispatchEvent(key('ArrowDown'))
		await settled()
		expect(moves).toEqual([
			[[2], { page: 3, after: true }],
			[[2], { page: 1, after: false }]
		])
		unmount()
	})

	test('the selection moves together when the focused page is in it', async () => {
		const { list, moves, sidebar, unmount } = mounted()
		sidebar.selection = { pages: [3, 2], anchor: 2 }
		sidebar.focusPage = 3
		list.dispatchEvent(key('ArrowUp'))
		await settled()
		expect(moves).toEqual([[[2, 3], { page: 1, after: false }]])
		unmount()
	})
})

describe('without the PDF tools', () => {
	test('nothing moves pages: rows aren’t draggable, no Alt+arrow shortcuts are offered, and Alt+Down only moves the focus', async () => {
		const { list, row, sidebar, unmount } = mounted(false)
		expect(row(1).getAttribute('draggable')).toBe('false')
		expect(list.hasAttribute('aria-keyshortcuts')).toBe(false)
		sidebar.focusPage = 1
		list.dispatchEvent(key('ArrowDown'))
		expect(sidebar.focusPage).toBe(2)
		unmount()
	})
})
