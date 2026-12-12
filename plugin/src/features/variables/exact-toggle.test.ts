import { describe, expect, mock, test } from 'bun:test'
import type OxidianPlugin from '../../main'
import { exactToggle, registerExactToggle, type LineChange } from './exact-toggle'

/** A line with its change applied. */
const applied = (line: string, change: LineChange | null) => (change ? line.slice(0, change.from) + change.insert + line.slice(change.to) : null)

/** The line after toggling. */
const toggled = (line: string) => applied(line, exactToggle(line))

describe('turning an answer exact and back', () => {
	test("wraps the line's calculation in EXACTLY, and unwraps it", () => {
		expect(toggled('Half: 1/3 + 1/6 =')).toBe('Half: EXACTLY(1/3 + 1/6) =')
		expect(toggled('Half: EXACTLY(1/3 + 1/6) =')).toBe('Half: 1/3 + 1/6 =')
		expect(toggled('- 2 ^ 100 =   ')).toBe('- EXACTLY(2 ^ 100) =   ')
	})

	test('a calculation in a bold assignment, so the variable is exact too', () => {
		expect(toggled('**$h = 1/3 =**')).toBe('**$h = EXACTLY(1/3) =**')
	})

	test('only a whole EXACTLY(…) is unwrapped: one inside the calculation gets wrapped again', () => {
		expect(toggled('EXACTLY(1/3) + 1 =')).toBe('EXACTLY(EXACTLY(1/3) + 1) =')
	})

	test('no calculation asking for its answer, no change', () => {
		expect(exactToggle('1/3 + 1/6 = 0.5')).toBeNull()
		expect(exactToggle('Just prose')).toBeNull()
		expect(exactToggle('')).toBeNull()
	})
})

describe('the command', () => {
	/** Registers the command on a stand-in plugin and returns its check callback. */
	function command(mathOn = true) {
		const addCommand = mock((_: unknown) => {})
		registerExactToggle({ addCommand, settings: { data: { math: { enabled: mathOn } } } } as unknown as OxidianPlugin)
		const [[registered]] = addCommand.mock.calls as unknown as [[{ id: string; editorCheckCallback: (checking: boolean, editor: unknown) => boolean }]]
		return registered
	}

	/** An editor holding one line, the cursor on it. */
	function editor(line: string) {
		const state = { line }
		return {
			state,
			getCursor: () => ({ line: 0, ch: 0 }),
			getLine: () => state.line,
			replaceRange: (insert: string, from: { ch: number }, to: { ch: number }) => {
				state.line = state.line.slice(0, from.ch) + insert + state.line.slice(to.ch)
			}
		}
	}

	test('is offered on a calculation and toggles it', () => {
		const { id, editorCheckCallback } = command()
		expect(id).toBe('toggle-exact-answer')
		const on = editor('1/3 + 1/6 =')
		expect(editorCheckCallback(true, on)).toBe(true)
		expect(on.state.line).toBe('1/3 + 1/6 =')
		editorCheckCallback(false, on)
		expect(on.state.line).toBe('EXACTLY(1/3 + 1/6) =')
		editorCheckCallback(false, on)
		expect(on.state.line).toBe('1/3 + 1/6 =')
	})

	test('is not offered without a calculation, nor with inline maths off', () => {
		expect(command().editorCheckCallback(true, editor('prose'))).toBe(false)
		expect(command(false).editorCheckCallback(true, editor('1/3 ='))).toBe(false)
	})
})
