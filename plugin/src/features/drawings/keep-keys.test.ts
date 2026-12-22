import { afterEach, describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { keepKeys } from './keep-keys'

/*
	Keys that would reach nobody, handed to the editor (`keep-keys.ts`), on a page of its own: a view with a header, a
	sidebar and the editor in it, and another pane beside it.
*/

const window = new Window()
const doc = window.document as unknown as Document
let stop: (() => void) | null = null
afterEach(() => {
	stop?.()
	doc.body.replaceChildren()
})

function setup(options: { active?: boolean } = {}) {
	doc.body.innerHTML = `
		<div id="view"><input id="name"><button id="thumb"></button>
			<div id="root" tabindex="-1"><button id="undo"></button><div class="oxidian-drawing-overlay"><div id="card" tabindex="-1"><button id="next"></button><textarea id="reply"></textarea></div></div></div>
		</div>
		<div id="other"><button id="elsewhere"></button></div>`
	const el = (id: string) => doc.getElementById(id)!
	const root = el('root')
	const heard: string[] = []
	root.addEventListener('keydown', (e) => {
		heard.push(e.key)
		if (e.key === 't') e.preventDefault()
	})
	// (A comment card keeps its keys.)
	el('card').addEventListener('keydown', (e) => e.stopPropagation())
	const state = { active: options.active ?? true }
	stop = keepKeys(root, { activeView: () => (state.active ? el('view') : null) })
	/** Presses a key where the focus is; whether something used it. */
	const press = (key: string, init: KeyboardEventInit = {}) => {
		const e = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...(init as object) }) as unknown as KeyboardEvent
		;(doc.activeElement ?? doc.body).dispatchEvent(e)
		return e.defaultPrevented
	}
	const point = (id: string) => el(id).dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true }) as unknown as Event)
	return { el, root, heard, state, press, point }
}

describe('nothing has the focus', () => {
	test('the active view’s editor gets the key once, with what it did with it, and the focus', () => {
		const { root, heard, press } = setup()
		expect(doc.activeElement).toBe(doc.body)
		expect(press('t')).toBe(true)
		expect(heard).toEqual(['t'])
		expect(doc.activeElement).toBe(root)
		press('x')
		expect(heard).toEqual(['t', 'x'])
	})

	test('a view that isn’t the active one gets nothing', () => {
		const { heard, press } = setup({ active: false })
		press('t')
		expect(heard).toEqual([])
		expect(doc.activeElement).toBe(doc.body)
	})

	test('an editor in a note: its keys after what had the focus in it is gone, until something outside it is pressed', () => {
		const { el, heard, press, point, root } = setup({ active: false })
		el('undo').focus()
		el('undo').remove()
		expect(doc.activeElement).not.toBe(root)
		press('t')
		expect(heard).toEqual(['t'])
		root.blur()
		point('other')
		press('t')
		expect(heard).toEqual(['t'])
	})

	test('a chord gives the focus back without running twice (Obsidian has asked its shortcuts already); a modifier alone too', () => {
		const { root, heard, press } = setup()
		press('Control', { ctrlKey: true })
		expect(doc.activeElement).toBe(root)
		root.blur()
		press('z', { ctrlKey: true })
		expect(doc.activeElement).toBe(root)
		expect(heard).toEqual([])
	})

	test('nothing while a menu, a modal or a list of suggestions is open, nor for a key something used, nor Tab', () => {
		const { heard, press } = setup()
		for (const cls of ['menu', 'modal-container', 'suggestion-container', 'prompt']) {
			const open = doc.createElement('div')
			open.className = cls
			doc.body.appendChild(open)
			press('t')
			open.remove()
		}
		const use = (e: Event) => e.preventDefault()
		doc.addEventListener('keydown', use)
		press('t')
		doc.removeEventListener('keydown', use)
		press('Tab')
		expect(heard).toEqual([])
	})
})

describe('another tab or pane, gone to from the keyboard: nothing is pressed or focused', () => {
	/** Two leaves, an editor in each (in a view of its own, or in a note), the first one having had the focus last. */
	function leaves(kind: 'view' | 'note') {
		doc.body.innerHTML = '<div class="workspace-leaf mod-active"><div id="a" tabindex="-1"></div></div><div class="workspace-leaf"><div id="b" tabindex="-1"></div></div>'
		const heard: string[] = []
		const stops = ['a', 'b'].map((id) => {
			const root = doc.getElementById(id)!
			root.addEventListener('keydown', (e) => {
				heard.push(`${id} ${e.key}`)
				e.preventDefault()
			})
			const leaf = root.closest<HTMLElement>('.workspace-leaf')!
			return keepKeys(root, { activeView: () => (kind === 'view' && leaf.classList.contains('mod-active') ? leaf : null) })
		})
		stop = () => stops.forEach((off) => off())
		const a = doc.getElementById('a')!
		a.focus()
		/** Ctrl+Tab: the focus dropped, the other leaf made the active one. */
		const go = () => {
			;(doc.activeElement as HTMLElement).blur()
			for (const leaf of doc.querySelectorAll('.workspace-leaf')) leaf.classList.toggle('mod-active')
		}
		const press = (key: string) => (doc.activeElement ?? doc.body).dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }) as unknown as Event)
		return { a, heard, go, press }
	}

	test('from one drawing to another: the one gone to gets the keys, the one left none', () => {
		const { heard, go, press } = leaves('view')
		go()
		press('Delete')
		press('t')
		expect(heard).toEqual(['b Delete', 'b t'])
	})

	test('from a note whose drawing was being edited: that drawing gets nothing, until its note is come back to', () => {
		const { heard, go, press } = leaves('note')
		go()
		press('Delete')
		expect(heard).toEqual([])
		go()
		press('t')
		expect(heard).toEqual(['a t'])
	})

	test('nor does one no longer on screen, its note still the active one (Reading view)', () => {
		const { a, heard, press } = leaves('note')
		a.blur()
		a.getClientRects = () => [] as unknown as DOMRectList
		press('Delete')
		expect(heard).toEqual([])
	})
})

test('moved to a pop-out window, the editor gets the keys lost there, and none from the window it left', () => {
	doc.body.innerHTML = '<div id="view"><div id="root" tabindex="-1"></div></div>'
	const moved = doc.getElementById('view')!
	const root = doc.getElementById('root')!
	const heard: string[] = []
	root.addEventListener('keydown', (e) => heard.push(e.key))
	stop = keepKeys(root, { activeView: () => moved })
	const popOut = new Window()
	const there = popOut.document as unknown as Document
	there.body.appendChild(there.adoptNode(moved))
	expect(root.ownerDocument).toBe(there)
	root.dispatchEvent(new popOut.PointerEvent('pointerover', { bubbles: true }) as unknown as Event)
	const press = (page: Window, key: string) => (page.document.body as unknown as Element).dispatchEvent(new page.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }) as unknown as Event)
	press(window, 'x')
	press(popOut, 't')
	expect(heard).toEqual(['t'])
})

describe('something else has the focus', () => {
	test('a comment card’s button: letters pick tools, once; the button’s own keys stay its', () => {
		const { el, heard, press } = setup()
		for (const id of ['next', 'card']) {
			el(id).focus()
			press('t')
			for (const key of ['Enter', ' ', 'Tab', 'Escape', 'ArrowDown', 'Delete']) press(key)
		}
		expect(heard).toEqual(['t', 't'])
	})

	test('a button of the view beside the editor (the page sidebar’s): likewise', () => {
		const { el, heard, press } = setup()
		el('thumb').focus()
		press('t')
		press('Enter')
		press('t', { ctrlKey: true })
		expect(heard).toEqual(['t'])
	})

	test('a field, or another pane: never', () => {
		const { el, heard, press } = setup()
		for (const id of ['name', 'reply', 'elsewhere']) {
			el(id).focus()
			press('t')
			expect(doc.activeElement).toBe(el(id))
		}
		expect(heard).toEqual([])
	})

	test('a key on the editor itself, or its own buttons, is heard once', () => {
		const { el, root, heard, press } = setup()
		root.focus()
		press('t')
		el('undo').focus()
		press('t')
		expect(heard).toEqual(['t', 't'])
	})
})
