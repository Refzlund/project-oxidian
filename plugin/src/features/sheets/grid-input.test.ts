import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
import { compileRunes, type CompiledRunes } from '../../testing/rune-modules'
import { spreadsheetWith } from './engine/workbook-fixture'
import type { GridInput as Input } from './grid-input'
import type { SheetHost, SheetSession as Session } from './session.svelte'

/*
	The grid's pointer, on a real `SheetSession` (compiled for bun) and the real `GridInput`, over a stand-in
	grid of 100×24 cells (as `grid-comments.test.ts` lays it out). The typing help and fill buttons (rune
	modules this file doesn't grade) are stand-ins.
*/

mock.module('./editor-assist.svelte', () => ({ EditorAssist: class { links = []; braces = []; entries = []; suggestions = []; autoComplete() {} } }))
/** Whether each commit asked Flash Fill's preview for Shift's (upwards) answer. */
const acceptedWith: boolean[] = []
/** The format painter (a rune module this file doesn't grade) paints nothing when a press is released. */
mock.module('./format-painter.svelte', () => ({ FormatPainter: class {}, painterOf: () => ({ paint() {} }) }))
mock.module('./fill-ui.svelte', () => ({ fillUiFor: () => ({ accepted: (shift: boolean) => void acceptedWith.push(shift) }) }))

let runes: CompiledRunes
let SheetSession: typeof Session
let GridInput: typeof Input

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['session', 'markdown-cells'])
	SheetSession = (await runes.load<{ SheetSession: typeof Session }>('session')).SheetSession
	GridInput = (await import('./grid-input')).GridInput
})
afterAll(() => runes.remove())

/**
 * A session on a sheet holding `cells`, and the grid's input over a stand-in grid whose top-left cell starts at (46, 24),
 * or at (0, 0) when the sheet hides its headings.
 */
function open(cells: Record<string, string>, headings = true) {
	const session = new SheetSession({ openLink() {}, notify() {} } as unknown as SheetHost)
	session.load(spreadsheetWith(cells), true)
	session.hasFocus = () => true
	const left = headings ? 46 : 0
	const top = headings ? 24 : 0
	const scroller = {
		getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom: 600 }),
		clientWidth: 800,
		clientHeight: 600,
		setPointerCapture() {},
		/** Each `scrollBy(x, y)` the drag's scrolling made. */
		scrolled: [] as number[][],
		scrollBy(x: number, y: number) {
			this.scrolled.push([x, y])
		}
	}
	const view = {
		session,
		readonly: false,
		scroller,
		touch: false,
		layout: { headerWidth: left, headerHeight: top },
		hit: (x: number, y: number) => ({ region: x < left || y < top ? 'row' : 'cell', row: Math.floor((y - top) / 24), col: Math.floor((x - left) / 100) }),
		edgeAt: () => null,
		screenRect: (row: number, col: number) => ({ x: left + col * 100, y: top + row * 24, width: 100, height: 24 }),
		reveals: [] as unknown[],
		reveal(at: unknown) {
			this.reveals.push(at)
		}
	}
	const input = new GridInput(view as never, { read: async () => ({ text: '', html: null }), write: async () => {} })
	return { session, input, reveals: view.reveals, scroller }
}

describe('a drag near the grid’s top left', () => {
	/** The frames asked for, run one at a time by the test (the drag's scrolling asks for the next each frame). */
	let frames: (() => void)[] = []
	const real = { request: globalThis.requestAnimationFrame, cancel: globalThis.cancelAnimationFrame }
	beforeAll(() => {
		globalThis.requestAnimationFrame = ((step: () => void) => frames.push(step)) as never
		globalThis.cancelAnimationFrame = (() => {}) as never
	})
	afterAll(() => {
		globalThis.requestAnimationFrame = real.request
		globalThis.cancelAnimationFrame = real.cancel
	})

	/** A press on a cell and a drag to (x, y), then one frame of the drag's scrolling: the scrolls it made. */
	function dragTo(headings: boolean, x: number, y: number) {
		frames = []
		const { input, scroller } = open({ A1: '1' }, headings)
		const at = { clientX: 250, clientY: 100, button: 0, pointerType: 'mouse', pointerId: 1, target: null, preventDefault() {} }
		input.onPointerDown(at as unknown as PointerEvent)
		input.onPointerMove({ ...at, clientX: x, clientY: y } as unknown as PointerEvent)
		frames.shift()?.()
		input.onPointerUp({ ...at, clientX: x, clientY: y } as unknown as PointerEvent)
		return scroller.scrolled
	}

	test('over the row numbers and column letters, the grid scrolls back towards the first cell', () => {
		expect(dragTo(true, 10, 10)).toEqual([[-36, -14]])
	})

	test('with the headings hidden, resting on the first cells scrolls nothing: they are no edge (mutant: the letters’ 46 and 24 kept)', () => {
		expect(dragTo(false, 10, 10)).toEqual([])
	})
})

describe('a double-click on a cell', () => {
	test('edits it in place, with where it landed, for a maths field’s caret (mutant: the point not passed on)', () => {
		const { session, input } = open({ B2: '$x+1$' })
		input.onDoubleClick({ clientX: 180, clientY: 60, target: null } as unknown as MouseEvent)
		expect(session.editing).toMatchObject({ row: 1, col: 1, text: '$x+1$', mode: 'edit', press: { x: 180, y: 60 } })
	})

	test('on a cell of text, no field takes the press; moving the typing to the formula bar drops it, so no field there opens at it (mutant: a stale press kept)', () => {
		const { session, input } = open({ B2: 'abc' })
		input.onDoubleClick({ clientX: 180, clientY: 60, target: null } as unknown as MouseEvent)
		// (Premise: the edit opened with the press.)
		expect(session.editing?.press).toEqual({ x: 180, y: 60 })
		session.editIn('bar')
		expect(session.editing && 'press' in session.editing).toBe(false)
	})
})

describe('changes made to the text being typed, and keys in it', () => {
	/** An editor stand-in in `place`, recording each change made through it. */
	function editorIn(input: Input, place: 'cell' | 'bar') {
		const applied: unknown[] = []
		const forget = input.useEditor(place, { apply: (edit: unknown) => applied.push(edit) } as never)
		return { applied, forget }
	}

	test('go through the editor the edit is typed in, as an undo step of its own there', () => {
		const { session, input } = open({ B2: 'ab' })
		session.select({ row: 1, col: 1 })
		session.startEdit()
		const cell = editorIn(input, 'cell')
		const bar = editorIn(input, 'bar')
		input.typeText('\n')
		expect(cell.applied).toEqual([{ from: 2, to: 2, insert: '\n', caret: 3, caretEnd: 3 }])
		expect(bar.applied).toEqual([])
		// (The editor tells the session; the stand-in doesn't.)
		expect(session.editing?.text).toBe('ab')
	})

	test('typed over the selection, the caret after what was typed', () => {
		const { session, input } = open({ B2: 'abcd' })
		session.select({ row: 1, col: 1 })
		session.startEdit()
		session.updateEdit('abcd', 1, 3)
		const cell = editorIn(input, 'cell')
		input.typeText('=')
		expect(cell.applied).toEqual([{ from: 1, to: 3, insert: '=', caret: 2, caretEnd: 2 }])
	})

	test('with no editor on the page (a maths cell’s field), straight into the session', () => {
		const { session, input } = open({ B2: 'ab' })
		session.select({ row: 1, col: 1 })
		session.startEdit()
		input.typeText('c')
		expect(session.editing).toMatchObject({ text: 'abc', caret: 3, caretEnd: 3 })
	})

	test('an editor taken off the page is forgotten, but not one put in its place since', () => {
		const { session, input } = open({ B2: 'ab' })
		session.select({ row: 1, col: 1 })
		session.startEdit()
		const first = editorIn(input, 'cell')
		const second = editorIn(input, 'cell')
		first.forget()
		input.typeText('c')
		expect(second.applied).toHaveLength(1)
		second.forget()
		input.typeText('d')
		expect(session.editing?.text).toBe('abd')
	})

	test('a chosen function goes through the editor too', () => {
		const { session, input } = open({})
		session.startEdit({ text: '=SU' })
		const cell = editorIn(input, 'cell')
		input.complete('SUM')
		expect(cell.applied).toEqual([{ from: 3, to: 3, insert: 'M(', caret: 5, caretEnd: 5 }])
	})

	test('Alt+Enter in the editor types a line break; Enter and Tab commit and move on', () => {
		const { session, input } = open({ B2: 'ab' })
		session.select({ row: 1, col: 1 })
		session.startEdit()
		const cell = editorIn(input, 'cell')
		const key = (name: string, held: { altKey?: boolean; shiftKey?: boolean } = {}) => {
			const event = { key: name, altKey: false, shiftKey: false, ctrlKey: false, metaKey: false, isComposing: false, defaultPrevented: false, ...held, preventDefault() { this.defaultPrevented = true } }
			input.onEditorKeyDown(event as unknown as KeyboardEvent)
			return event.defaultPrevented
		}
		expect(key('Enter', { altKey: true })).toBe(true)
		expect(cell.applied).toEqual([{ from: 2, to: 2, insert: '\n', caret: 3, caretEnd: 3 }])
		acceptedWith.length = 0
		expect(key('Tab', { shiftKey: true })).toBe(true)
		expect(session.editing).toBeNull()
		expect(session.selection.active).toEqual({ row: 1, col: 0 })
		expect(acceptedWith).toEqual([true])
	})

	test('a commit from the editor (a maths field’s Enter) moves on and shows the cell moved to', () => {
		const { session, input, reveals } = open({ B2: 'ab' })
		session.select({ row: 1, col: 1 })
		session.startEdit()
		acceptedWith.length = 0
		input.commitTyping('enter')
		expect(session.selection.active).toEqual({ row: 2, col: 1 })
		expect(reveals).toEqual([{ row: 2, col: 1 }])
		expect(acceptedWith).toEqual([false])
	})
})

describe('a click on a link drawn in a cell', () => {
	// (A release stops the drag's scrolling by animation frame; bun has no frames.)
	beforeAll(() => {
		globalThis.cancelAnimationFrame ??= () => {}
	})

	/**
	 * A link element pointing at `href` (a note's `data-href`), in a document whose `elementFromPoint`
	 * answers `under()`, and the scroller element the captured `click` really reaches.
	 */
	function page(under: () => unknown) {
		const ownerDocument = { elementFromPoint: () => under() }
		const link = (href: string, tag = false) => {
			const element: Record<string, unknown> = {
				ownerDocument,
				textContent: href,
				classList: { contains: (name: string) => tag && name === 'tag' },
				getAttribute: (name: string) => (name === 'data-href' ? href : null),
				closest: (selector: string) => (selector === 'a' ? element : null)
			}
			return element
		}
		const scroller = { ownerDocument, closest: () => null }
		return { link, scroller }
	}

	/** The session, its input, and every `openLink(href, newTab)` the host was asked for. */
	function openWithLinks() {
		const opened = open({ B2: '[[Other File]]' })
		const calls: unknown[][] = []
		;(opened.session.host as { openLink: unknown }).openLink = (...args: unknown[]) => calls.push(args)
		return { ...opened, calls }
	}

	/** A mouse press at B2 (180, 60) on `target`, its release, and the `click` Chrome sends to `clickTarget`. */
	function clickAt(input: Input, target: unknown, clickTarget: unknown, keys: Partial<MouseEvent> = {}) {
		const at = { clientX: 180, clientY: 60, button: 0, pointerType: 'mouse', pointerId: 1, ...keys }
		input.onPointerDown({ ...at, target, preventDefault() {} } as unknown as PointerEvent)
		input.onPointerUp({ ...at, target: clickTarget } as unknown as PointerEvent)
		input.onClick({ ...at, target: clickTarget, preventDefault() {} } as unknown as MouseEvent)
	}

	/** Runs `body` with Obsidian's `Keymap.isModEvent` answering as `answer` does. */
	async function withModEvent(answer: (e: MouseEvent) => unknown, body: () => void) {
		const { Keymap } = (await import('obsidian')) as unknown as { Keymap: { isModEvent: unknown } }
		const before = Keymap.isModEvent
		Keymap.isModEvent = answer
		try {
			body()
		} finally {
			Keymap.isModEvent = before
		}
	}

	test('opens it, though the press captured the pointer and the click went to the scroller (mutant: only `e.target` looked at)', () => {
		const { input, calls } = openWithLinks()
		let under: unknown = null
		const { link, scroller } = page(() => under)
		const other = link('Other File')
		under = other
		clickAt(input, other, scroller)
		expect(calls).toEqual([['Other File', false]])
	})

	test('opens it where Obsidian says for the keys held: a new tab, a split (mutant: Ctrl/Cmd read as a yes or no)', async () => {
		const { input, calls } = openWithLinks()
		let under: unknown = null
		const { link, scroller } = page(() => under)
		under = link('Other File')
		await withModEvent(
			(e) => (e.ctrlKey ? (e.altKey ? 'split' : 'tab') : false),
			() => {
				clickAt(input, under, scroller, { ctrlKey: true })
				clickAt(input, under, scroller, { ctrlKey: true, altKey: true })
			}
		)
		expect(calls).toEqual([
			['Other File', 'tab'],
			['Other File', 'split']
		])
	})

	test('opens nothing when the press began on another link, or on no link at all (mutant: the link under the pointer always opened)', () => {
		const { input, calls } = openWithLinks()
		let under: unknown = null
		const { link, scroller } = page(() => under)
		under = link('Other File')
		clickAt(input, link('Third File'), scroller)
		clickAt(input, scroller, scroller)
		expect(calls).toEqual([])
	})

	test('a tag searches for it, never in a new tab', () => {
		const { input, calls } = openWithLinks()
		let under: unknown = null
		const { link, scroller } = page(() => under)
		under = link('#todo', true)
		clickAt(input, under, scroller, { ctrlKey: true })
		expect(calls).toEqual([['#todo', false]])
	})

	test('a middle click opens it where Obsidian says (a new tab); another button opens nothing', async () => {
		const { input, calls } = openWithLinks()
		const { link } = page(() => null)
		const other = link('Other File')
		await withModEvent(
			(e) => (e.button === 1 ? 'tab' : false),
			() => {
				input.onAuxClick({ button: 1, target: other, preventDefault() {} } as unknown as MouseEvent)
				input.onAuxClick({ button: 2, target: other, preventDefault() {} } as unknown as MouseEvent)
			}
		)
		expect(calls).toEqual([['Other File', 'tab']])
	})
})
