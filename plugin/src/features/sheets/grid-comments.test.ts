import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
import { compileRunes, type CompiledRunes } from '../../testing/rune-modules'
import type { Point } from '../comments/host'
import type { CellPosition } from './address'
import type { CellCommenting } from './comment-host'
import { spreadsheetWith } from './engine/workbook-fixture'
import type { GridInput as Input } from './grid-input'
import type { SheetHost, SheetSession as Session } from './session.svelte'

/*
	The grid's comment keys and the Comment tool, on a real `SheetSession` (compiled for bun) and the real
	`GridInput`, over a stand-in grid of 100×24 cells. The typing help and fill buttons (rune modules this
	file doesn't grade) are stand-ins.
*/

mock.module('./editor-assist.svelte', () => ({ EditorAssist: class { autoComplete() {} } }))
mock.module('./fill-ui.svelte', () => ({ fillUiFor: () => ({}) }))

let runes: CompiledRunes
let SheetSession: typeof Session
let GridInput: typeof Input
let registerShortcuts: (scope: unknown, session: Session, obsidian: unknown) => void

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['session', 'markdown-cells'])
	const module = await runes.load<{ SheetSession: typeof Session; registerShortcuts: typeof registerShortcuts }>('session')
	SheetSession = module.SheetSession
	registerShortcuts = module.registerShortcuts
	GridInput = (await import('./grid-input')).GridInput
})
afterAll(() => runes.remove())

/** A session with a comments host recording what it was asked, and the grid's input over a stand-in grid. */
function open(withComments = true) {
	const asked = { comments: [] as { at: CellPosition; inCell: Point | null }[], toggles: 0 }
	const comments = {
		commentAt: (at: CellPosition, inCell: Point | null) => void asked.comments.push({ at, inCell }),
		toggle: () => void asked.toggles++,
		picking: false,
		cancelPick() {}
	} as unknown as CellCommenting
	const host = { openLink() {}, notify() {}, ...(withComments && { comments }) } as unknown as SheetHost
	const session = new SheetSession(host)
	session.load(spreadsheetWith({ A1: '1' }), true)
	session.hasFocus = () => true
	const scroller = { getBoundingClientRect: () => ({ left: 0, top: 0 }), clientWidth: 800, clientHeight: 600, setPointerCapture() {} }
	const view = {
		session,
		readonly: false,
		scroller,
		touch: false,
		hit: (x: number, y: number) => ({ region: x < 46 || y < 24 ? 'row' : 'cell', row: Math.floor((y - 24) / 24), col: Math.floor((x - 46) / 100) }),
		screenRect: (row: number, col: number) => ({ x: 46 + col * 100, y: 24 + row * 24, width: 100, height: 24 }),
		reveal() {},
		pageRows: () => 20
	}
	const input = new GridInput(view as never, { read: async () => ({ text: '', html: null }), write: async () => {} })
	return { session, input, asked }
}

/** A key event on the grid. */
function key(k: string, options: { shift?: boolean; code?: string; target?: unknown } = {}) {
	let prevented = false
	return {
		key: k,
		code: options.code ?? '',
		shiftKey: !!options.shift,
		ctrlKey: false,
		metaKey: false,
		altKey: false,
		isComposing: false,
		get defaultPrevented() {
			return prevented
		},
		target: options.target ?? null,
		preventDefault: () => void (prevented = true)
	} as unknown as KeyboardEvent
}

describe('Shift+F2 comments on the cell; F2 still edits it (mutant: Shift+F2 handled as F2, or not registered)', () => {
	test('F2 starts editing the active cell and comments on nothing', () => {
		const { session, input, asked } = open()
		expect(input.handleShortcut('F2', false, false)).toBe(true)
		expect(session.editing).not.toBeNull()
		expect(asked.comments).toEqual([])
	})

	test('Shift+F2 opens a comment on the whole active cell and doesn’t edit it', () => {
		const { session, input, asked } = open()
		session.select({ row: 2, col: 1 })
		expect(input.handleShortcut('F2', true, false)).toBe(true)
		expect(session.editing).toBeNull()
		expect(asked.comments).toEqual([{ at: { row: 2, col: 1 }, inCell: null }])
	})

	test('Shift+F2 while typing finishes the typing first', () => {
		const { session, input, asked } = open()
		session.startEdit({ text: 'x' })
		input.handleShortcut('F2', true, false)
		expect(session.editing).toBeNull()
		expect(session.cellAt(0, 0)?.input).toBe('x')
		expect(asked.comments).toHaveLength(1)
	})

	test('without comments here, Shift+F2 is F2', () => {
		const { session, input } = open(false)
		expect(input.handleShortcut('F2', true, false)).toBe(true)
		expect(session.editing).not.toBeNull()
	})

	test('with the Comments setting off, Shift+F2 is F2 and comments on nothing (mutant: taken, doing nothing)', () => {
		const { session, input, asked } = open()
		session.options = { ...session.options, comments: false }
		expect(input.handleShortcut('F2', true, false)).toBe(true)
		expect(session.editing).not.toBeNull()
		expect(asked.comments).toEqual([])
	})

	test('with the Comments setting off, the sheet offers no comments host to its buttons and menus', () => {
		const { session } = open()
		expect(session.commenting).toBe(session.host.comments)
		session.options = { ...session.options, comments: false }
		expect(session.commenting).toBeUndefined()
	})

	test('the view’s scope takes Shift+F2 apart from F2', () => {
		const { session } = open()
		const registered: { modifiers: string[]; key: string; run: (e: unknown, c: unknown) => unknown }[] = []
		const scope = { register: (modifiers: string[], key: string, run: (e: unknown, c: unknown) => unknown) => registered.push({ modifiers, key, run }) }
		const calls: [string, boolean][] = []
		session.handleShortcut = (k, shift) => (calls.push([k, shift]), true)
		registerShortcuts(scope, session, { handleKey: () => true })
		const f2 = registered.filter((r) => r.key === 'F2')
		expect(f2.map((r) => r.modifiers)).toEqual([[], ['Shift']])
		f2[1].run({}, {})
		expect(calls).toEqual([['F2', true]])
	})
})

describe('a capital C still types into a cell; keys in a card never reach the cells', () => {
	test('Shift+C starts typing a C, with comments on (no toggle key in sheets)', () => {
		const { session, input, asked } = open()
		input.onKeyDown(key('C', { shift: true, code: 'KeyC' }))
		expect(asked.toggles).toBe(0)
		expect(session.editing?.text).toBe('C')
	})

	test('without comments a capital C starts typing as before', () => {
		const { session, input } = open(false)
		input.onKeyDown(key('C', { shift: true, code: 'KeyC' }))
		expect(session.editing?.text).toBe('C')
	})

	test('keys typed in a comment’s card never reach the cells', () => {
		const { session, input, asked } = open()
		const card = { closest: (selector: string) => (selector.includes('.oxidian-comments-card') ? {} : null) }
		input.onKeyDown(key('C', { shift: true, code: 'KeyC', target: card }))
		input.onKeyDown(key('x', { target: card }))
		input.onKeyDown(key('Delete', { target: card }))
		expect(asked.toggles).toBe(0)
		expect(session.editing).toBeNull()
		expect(session.cellAt(0, 0)?.input).toBe('1')
	})
})

describe('the Comment tool (mutant: the click selects instead, or the point is measured from the scroll area)', () => {
	/** A press of the left button at a point of the scroll area. */
	const press = (x: number, y: number) => ({ clientX: x, clientY: y, button: 0, pointerType: 'mouse', pointerId: 1, target: null, preventDefault() {}, shiftKey: false, ctrlKey: false, metaKey: false }) as unknown as PointerEvent

	test('armed, a click places a comment at its point in the cell and disarms', () => {
		const { session, input, asked } = open()
		session.commentTool = true
		input.onPointerDown(press(46 + 100 + 30, 24 + 48 + 5))
		expect(asked.comments).toEqual([{ at: { row: 2, col: 1 }, inCell: { x: 30, y: 5 } }])
		expect(session.selection.active).toEqual({ row: 2, col: 1 })
	})

	test('Escape disarms it', () => {
		const { session, input } = open()
		session.commentTool = true
		input.onKeyDown(key('Escape'))
		expect(session.commentTool).toBe(false)
	})
})
