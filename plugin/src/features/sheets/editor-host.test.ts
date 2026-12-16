import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { compileRunes, type CompiledRunes } from '../../testing/rune-modules'
import { spreadsheetWith } from './engine/workbook-fixture'
import type { EditorHostInput } from './editor-host'
import type { SheetHost, SheetSession as Session } from './session.svelte'

/*
	What a cell's editor tells the sheet (`editor-host.ts`), on a real `SheetSession` (compiled for bun): each
	report and what the session makes of it. The editor's side of each report is `cell-text-editor.test.ts`'s.
*/

let runes: CompiledRunes
let SheetSession: typeof Session
let editorHost: typeof import('./editor-host').editorHost
let heldInMathsField: typeof import('./math-cell').heldInMathsField

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['session', 'markdown-cells'])
	SheetSession = (await runes.load<{ SheetSession: typeof Session }>('session')).SheetSession
	editorHost = (await import('./editor-host')).editorHost
	heldInMathsField = (await import('./math-cell')).heldInMathsField
})
afterAll(() => runes.remove())

/**
 * A session on a sheet holding `cells` (B2 active), the host of its editor in `place`, and what reached the
 * grid's input. The sheet has the focus until `leaveSheet`.
 */
function hosted(cells: Record<string, string>, place: 'cell' | 'bar' = 'cell') {
	const session = new SheetSession({ openLink() {}, notify() {} } as unknown as SheetHost)
	session.load(spreadsheetWith(cells), true)
	session.select({ row: 1, col: 1 })
	let focused = true
	session.hasFocus = () => focused
	const heard: string[] = []
	const input: EditorHostInput = {
		session,
		assist: { autoComplete: (inputType) => heard.push(`autoComplete ${inputType}`) },
		onEditorKeyDown: (event) => heard.push(`key ${event.key}`),
		commitTyping: (then) => heard.push(`commit ${then}`)
	}
	return { session, host: editorHost(input, place), heard, leaveSheet: () => (focused = false) }
}

describe('what is typed', () => {
	test('reaches the session with the caret, and AutoComplete may finish it in the cell’s editor', () => {
		const { session, host, heard } = hosted({})
		session.startEdit({ text: 'a' })
		host.edited('ab', 2, 2, 'typed')
		expect(session.editing).toMatchObject({ text: 'ab', caret: 2, caretEnd: 2 })
		expect(heard).toEqual(['autoComplete insertText'])
	})

	test('a change of another kind takes AutoComplete’s offer away; a caret move alone leaves it', () => {
		const { session, host, heard } = hosted({})
		session.startEdit({ text: 'ab' })
		host.edited('a', 1, 1, 'changed')
		host.edited('a', 0, 0, null)
		expect(session.editing).toMatchObject({ text: 'a', caret: 0 })
		expect(heard).toEqual(['autoComplete '])
	})

	test('typed in the formula bar, no AutoComplete (as with the textarea, it was the cell’s editor’s)', () => {
		const { session, host, heard } = hosted({}, 'bar')
		session.startEdit({ text: 'a', place: 'bar' })
		host.edited('ab', 2, 2, 'typed')
		expect(session.editing?.text).toBe('ab')
		expect(heard).toEqual([])
	})

	test('with no edit open, nothing starts one, nor is anything finished (a press in the bar starts it with the focus)', () => {
		const { session, host, heard } = hosted({ B2: 'x' })
		host.edited('xy', 2, 2, 'typed')
		expect(session.editing).toBeNull()
		expect(heard).toEqual([])
	})
})

describe('the focus', () => {
	test('coming into the bar with nothing typed starts editing the active cell there, at the caret', () => {
		const { session, host } = hosted({ B2: 'hello' }, 'bar')
		host.focused(2)
		expect(session.editing).toMatchObject({ row: 1, col: 1, text: 'hello', place: 'bar', caret: 2, mode: 'edit' })
	})

	test('coming into the bar while the cell is typed in moves the typing there, what was typed with it', () => {
		const { session, host } = hosted({ B2: 'hello' }, 'bar')
		session.startEdit()
		session.updateEdit('hello!', 6)
		host.focused(0)
		expect(session.editing).toMatchObject({ place: 'bar', text: 'hello!', caret: 6 })
	})

	test('leaving the sheet ends the typing, the cell keeping what was typed', () => {
		const { session, host, leaveSheet } = hosted({ B2: 'x' })
		session.startEdit({ text: 'typed' })
		leaveSheet()
		host.blurred(null)
		expect(session.editing).toBeNull()
		expect(session.inputText(1, 1)).toBe('typed')
	})

	test('leaving for the sheet’s own places (the bar, the grid while picking) keeps it', () => {
		const { session, host } = hosted({ B2: 'x' })
		session.startEdit({ text: 'typed' })
		host.blurred(null)
		expect(session.editing?.text).toBe('typed')
	})

	test('leaving for the maths palette’s popover keeps it: its pick goes into the edit', () => {
		const { session, host, leaveSheet } = hosted({ B2: 'x' })
		session.startEdit({ text: 'typed' })
		leaveSheet()
		const popover = { closest: (selector: string) => (selector.includes('palette') ? {} : null) } as unknown as Element
		host.blurred(popover)
		expect(session.editing?.text).toBe('typed')
	})
})

describe('a maths field in the editor', () => {
	test('commits as the grid’s input commits Enter and Tab; Escape drops what was typed', () => {
		const { session, host, heard } = hosted({ B2: 'x' })
		host.commit('tab')
		expect(heard).toEqual(['commit tab'])
		session.startEdit({ text: 'typed' })
		host.cancel()
		expect(session.editing).toBeNull()
		expect(session.inputText(1, 1)).toBe('x')
	})

	test('while it has the focus, no cell is picked into the formula and no look is put round the input', () => {
		const { session, host } = hosted({ B2: 'x' })
		session.startEdit({ text: '=1+' })
		expect(session.isPointing()).toBe(true)
		host.inField(true)
		expect(session.isPointing()).toBe(false)
		expect(session.pick({ row: 2, col: 2 })).toBe(false)
		expect(session.editing?.text).toBe('=1+')
		expect(heldInMathsField(session.editing, 'b', false)).toBe(true)
		host.inField(false)
		expect(session.isPointing()).toBe(true)
		expect(heldInMathsField(session.editing, 'b', false)).toBe(false)
	})

	test('the caret leaving it for the text moves the caret with the arrows from then on, as after F2', () => {
		const { session, host } = hosted({ B2: 'x' })
		session.startEdit({ text: '$x$' })
		expect(session.editing?.mode).toBe('enter')
		host.leftField()
		expect(session.editing?.mode).toBe('edit')
	})
})

describe('keys and braces', () => {
	test('a key in the text is the grid’s input’s', () => {
		const { host, heard } = hosted({})
		host.key({ key: 'Enter' } as KeyboardEvent)
		expect(heard).toEqual(['key Enter'])
	})

	test('braces pair as in a cell', () => {
		const { host } = hosted({})
		expect(host.brace('a {', 3, 3, '{')).toMatchObject({ insert: '{}}' })
		expect(host.brace("'a {", 4, 4, '{')).toBeNull()
	})
})

describe('a cell whose text holds `\\r\\n` (a CSV from Windows)', () => {
	test('is typed with `\\n`, as the editor holds it; left unchanged, the cell keeps its own', () => {
		const { session } = hosted({ B2: 'a\r\nb' })
		session.startEdit()
		expect([session.editing?.text, session.editing?.original]).toEqual(['a\nb', 'a\nb'])
		session.commitEdit(null)
		expect(session.inputText(1, 1)).toBe('a\r\nb')
	})

	test('changed, it is written as typed', () => {
		const { session, host } = hosted({ B2: 'a\r\nb' })
		session.startEdit()
		host.edited('a\nbc', 4, 4, 'typed')
		session.commitEdit(null)
		expect(session.inputText(1, 1)).toBe('a\nbc')
	})
})
