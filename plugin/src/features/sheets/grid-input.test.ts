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

mock.module('./editor-assist.svelte', () => ({ EditorAssist: class { autoComplete() {} } }))
mock.module('./fill-ui.svelte', () => ({ fillUiFor: () => ({}) }))

let runes: CompiledRunes
let SheetSession: typeof Session
let GridInput: typeof Input

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['session', 'markdown-cells'])
	SheetSession = (await runes.load<{ SheetSession: typeof Session }>('session')).SheetSession
	GridInput = (await import('./grid-input')).GridInput
})
afterAll(() => runes.remove())

/** A session on a sheet holding `cells`, and the grid's input over a stand-in grid whose top-left cell starts at (46, 24). */
function open(cells: Record<string, string>) {
	const session = new SheetSession({ openLink() {}, notify() {} } as unknown as SheetHost)
	session.load(spreadsheetWith(cells), true)
	session.hasFocus = () => true
	const scroller = { getBoundingClientRect: () => ({ left: 0, top: 0 }), clientWidth: 800, clientHeight: 600, setPointerCapture() {} }
	const view = {
		session,
		readonly: false,
		scroller,
		touch: false,
		hit: (x: number, y: number) => ({ region: x < 46 || y < 24 ? 'row' : 'cell', row: Math.floor((y - 24) / 24), col: Math.floor((x - 46) / 100) }),
		edgeAt: () => null,
		screenRect: (row: number, col: number) => ({ x: 46 + col * 100, y: 24 + row * 24, width: 100, height: 24 }),
		reveal() {}
	}
	const input = new GridInput(view as never, { read: async () => ({ text: '', html: null }), write: async () => {} })
	return { session, input }
}

describe('a double-click on a cell', () => {
	test('edits it in place, with where it landed, for a maths field’s caret (mutant: the point not passed on)', () => {
		const { session, input } = open({ B2: '$x+1$' })
		input.onDoubleClick({ clientX: 180, clientY: 60, target: null } as unknown as MouseEvent)
		expect(session.editing).toMatchObject({ row: 1, col: 1, text: '$x+1$', mode: 'edit', press: { x: 180, y: 60 } })
	})

	test('on a cell of text, no field takes the press; moving the typing to the formula bar drops it, so no field there opens at it (mutant: a stale press kept)', () => {
		const { session, input } = open({ B2: 'abc' })
		input.onDoubleClick({ clientX: 180, clientY: 60, target: null } as unknown as MouseEvent)
		session.editIn('bar')
		expect(session.editing && 'press' in session.editing).toBe(false)
		// A move made by a press carries its own.
		session.editIn('cell', { x: 5, y: 6 })
		expect(session.editing?.press).toEqual({ x: 5, y: 6 })
	})
})
