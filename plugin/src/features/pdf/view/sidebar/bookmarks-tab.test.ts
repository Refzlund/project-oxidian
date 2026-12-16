import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { compileComponent, type CompiledComponent } from '../../../../testing/rune-modules'
import { useTestDom, window } from '../../../maths-editor/test-dom'
import { listDragType } from './list-drag'
import type { SidebarBookmark } from './source'

/*
	Dragging bookmarks in the Bookmarks tab (`BookmarksTab.svelte`): the real component, compiled for bun and
	mounted on happy-dom. A bookmark's name starts as the PDF's own outline heading, so it is the PDF's text.

	→ GOTCHA: happy-dom has no layout, so every row's box is empty: a drag at `clientY` -1 is over a row's upper
	  half, at 1 its lower.
*/

useTestDom()

/** A bookmark name that is live Markdown in a note: an image fetched at once, a tag, a link and a note variable. */
const hostile = '![](https://attacker.example/t.png) #x [[Secret]] {{$a = 1}}'

/** What the component takes. */
type Props = { source: unknown; went: () => void }

let component: CompiledComponent<Props>
beforeAll(async () => {
	// Svelte's client runtime reads these of the page as it loads.
	const page = window as unknown as Record<string, unknown>
	Object.assign(globalThis, { Text: page.Text, Comment: page.Comment, HTMLTemplateElement: page.HTMLTemplateElement, HTMLMediaElement: page.HTMLMediaElement })
	component = await compileComponent<Props>(import.meta.dir, 'BookmarksTab')
	// (Compiling takes seconds while the whole suite loads: past bun's 5 s for a hook.)
}, 30_000)
afterAll(() => component.remove())

/** The tab mounted over three bookmarks (the first named `hostile`), the orders it stored, and its rows. */
function mounted() {
	const doc = window.document as unknown as Document
	const target = doc.createElement('div')
	doc.body.appendChild(target)
	const orders: string[][] = []
	const bookmarks: SidebarBookmark[] = [
		{ id: 'a', name: hostile, page: 1 },
		{ id: 'b', name: 'Results', page: 2 },
		{ id: 'c', name: 'Appendix', page: 3 }
	]
	const source = {
		bookmarks,
		pageLabel: () => undefined,
		goTo() {},
		addBookmark() {},
		renameBookmark() {},
		removeBookmark() {},
		reorderBookmarks: (ids: readonly string[]) => void orders.push([...ids])
	}
	const unmount = component.mount(target, { source, went() {} })
	const rows = [...target.querySelectorAll<HTMLElement>('li')]
	return {
		rows,
		orders,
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

describe('dragging bookmarks', () => {
	test('a bookmark dragged carries nothing a note would insert: no text at all, and its name nowhere (mutant: `text/plain`)', () => {
		const { rows, unmount } = mounted()
		const data = transfer()
		rows[0].dispatchEvent(drag('dragstart', data))
		expect([...data.types]).toEqual([listDragType])
		for (const type of ['text/plain', 'text', 'text/uri-list', 'text/html']) expect(data.getData(type)).toBe('')
		expect(data.getData(listDragType)).not.toContain('Secret')
		expect(data.getData(listDragType)).not.toContain('attacker')
		unmount()
	})

	test('dropped on a row’s lower half, the bookmark goes after it', () => {
		const { rows, orders, unmount } = mounted()
		const data = transfer()
		rows[0].dispatchEvent(drag('dragstart', data))
		const over = drag('dragover', data, 1)
		rows[2].dispatchEvent(over)
		expect(over.defaultPrevented).toBe(true)
		rows[2].dispatchEvent(drag('drop', data, 1))
		expect(orders).toEqual([['b', 'c', 'a']])
		unmount()
	})

	test('a bookmark dragged from another view’s sidebar, even of the same PDF, moves nothing in this one', () => {
		const here = mounted()
		const there = mounted()
		const data = transfer()
		there.rows[0].dispatchEvent(drag('dragstart', data))
		here.rows[2].dispatchEvent(drag('drop', data, 1))
		expect([here.orders, there.orders]).toEqual([[], []])
		here.unmount()
		there.unmount()
	})

	test('text dragged over the list is refused, even while a drag of its own is under way', () => {
		const { rows, orders, unmount } = mounted()
		rows[0].dispatchEvent(drag('dragstart', transfer()))
		const text = transfer()
		text.setData('text/plain', 'Notes.md')
		const over = drag('dragover', text, 1)
		rows[2].dispatchEvent(over)
		expect(over.defaultPrevented).toBe(false)
		rows[2].dispatchEvent(drag('drop', text, 1))
		expect(orders).toEqual([])
		unmount()
	})
})
