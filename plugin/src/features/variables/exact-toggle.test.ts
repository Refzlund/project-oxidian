import { describe, expect, mock, test } from 'bun:test'
import type OxidianPlugin from '../../main'
import { exactToggle, formulaExactToggle, registerExactToggle, toggleExactLatex, type LineChange } from './exact-toggle'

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

	test('a formula asking for its answer: its LaTeX wrapped in \\operatorname{EXACTLY}\\left(…\\right), and back', () => {
		expect(toggled('Half: $\\frac13 + \\frac16$ =')).toBe('Half: $\\operatorname{EXACTLY}\\left(\\frac13 + \\frac16\\right)$ =')
		expect(toggled('Half: $\\operatorname{EXACTLY}\\left(\\frac13 + \\frac16\\right)$ =')).toBe('Half: $\\frac13 + \\frac16$ =')
		expect(toggled('$$\\frac13$$ =')).toBe('$$\\operatorname{EXACTLY}\\left(\\frac13\\right)$$ =')
		// With its own `=`, which stays where it is.
		expect(toggled('$\\frac13 =$')).toBe('$\\operatorname{EXACTLY}\\left(\\frac13\\right) =$')
		// Every spelling of a whole EXACTLY(…) the reader takes comes off; one of two parts doesn't.
		expect(toggled('$EXACTLY(\\frac13)$ =')).toBe('$\\frac13$ =')
		expect(toggled('$\\mathrm{EXACTLY}\\left(\\frac13\\right)$ =')).toBe('$\\frac13$ =')
		expect(toggled('$EXACTLY(\\frac13) + EXACTLY(1)$ =')).toBe('$\\operatorname{EXACTLY}\\left(EXACTLY(\\frac13) + EXACTLY(1)\\right)$ =')
	})

	test('a calculation with a formula inside is wrapped as a calculation', () => {
		expect(toggled('$\\frac13$ + 1 =')).toBe('EXACTLY($\\frac13$ + 1) =')
		expect(toggled('EXACTLY($\\frac12*\\frac13$) =')).toBe('$\\frac12*\\frac13$ =')
		// One asking with its formula's own `=`: the `=` moves out, as writing the answer moves it.
		expect(toggled('Total: 1 + $\\frac13=$')).toBe('Total: EXACTLY(1 + $\\frac13$) =')
		expect(toggled('**$a = 1**')).toBeNull()
	})

	test('the pure edits the answer menu calls', () => {
		expect(toggleExactLatex('\\frac13')).toBe('\\operatorname{EXACTLY}\\left(\\frac13\\right)')
		expect(toggleExactLatex(toggleExactLatex(' x^2 '))).toBe(' x^2 ')
		expect(formulaExactToggle('2 + 2 =')).toBeNull()
		expect(formulaExactToggle('$\\frac13$ =')).toEqual({ from: 1, to: 8, insert: '\\operatorname{EXACTLY}\\left(\\frac13\\right)' })
	})

	test('no calculation asking for its answer, no change', () => {
		expect(exactToggle('$E=mc^2$')).toBeNull()
		expect(exactToggle('$\\frac13$ = 0.33')).toBeNull()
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
