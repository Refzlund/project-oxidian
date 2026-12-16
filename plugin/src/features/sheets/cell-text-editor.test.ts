import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { settle, useTestDom, window } from '../maths-editor/test-dom'

/*
	A cell's editor (`cell-text-editor.ts`) as the cell's editor and the formula bar will use it: a real
	CodeMirror editor on happy-dom, keys dispatched on its element so its real handlers run, and real MathLive
	fields (the maths editor's test runtime) for the keys a maths field gives the sheet. What the sheet does
	with each report is the session's (`grid-input.ts`, `session.svelte.ts`), tested there.
*/

useTestDom()
const { EditorView } = await import('@codemirror/view')
const { redo, undo } = await import('@codemirror/commands')
const { cellMathsExtension, cellTextEditor, fieldKey, leavingField, textChange } = await import('./cell-text-editor')
const { cellBraceKey } = await import('./cell-braces')
const { fieldsOf, focusLeaves, hostsOf, pressInField, runtime, keyInField, sinkOf, typeInField } = await import('../maths-editor/test-editor')
const { latexSuggest, latexSuggestClass } = await import('../maths-editor/latex-dropdown')
const { functionsStartingWith } = await import('./engine/functions/registry')
const { spokenLatex } = await import('../maths-editor/name-speech')
type Extension = import('@codemirror/state').Extension
type CellTextEditor = import('./cell-text-editor').CellTextEditor
type CellTextHost = import('./cell-text-editor').CellTextHost
type View = InstanceType<typeof EditorView>
type Field = import('../maths-editor/test-editor').Field

const doc = window.document as unknown as Document
const body = () => doc.body as HTMLElement

/**
 * Every editor made by a test, and every element a test put on the page, taken off after it.
 * → GOTCHA: only those. The maths runtime keeps a field of its own on the page, which every test file shares
 *   (`runtime.carries` reads it): emptying the page broke the maths tests of every file run after this one.
 */
const made: CellTextEditor[] = []
const placed: Element[] = []
afterEach(() => {
	for (const editor of made.splice(0)) editor.destroy()
	for (const element of placed.splice(0)) element.remove()
})

/**
 * @description An editor holding `text`, and what it told the sheet. The sheet takes the keys in `takes`
 * (as `onEditorKeyDown` takes Enter and Tab) and pairs braces as a cell does (`cellBraceKey`).
 * @param maths - the maths it draws (`cellMathsExtension`); none by default
 */
function editorWith(text: string, takes: readonly string[] = ['Enter', 'Tab', 'Escape'], maths?: Extension) {
	const heard: string[] = []
	const host: CellTextHost = {
		edited: (now, from, to, change) => heard.push(`edited ${now} ${from}-${to} ${change}`),
		key(event) {
			if (!takes.includes(event.key)) return
			event.preventDefault()
			heard.push(`key ${event.key}`)
		},
		brace: (now, from, to, key) => cellBraceKey(now, from, to, key),
		focused: (caret) => heard.push(`focused ${caret}`),
		blurred: (active) => heard.push(`blurred ${active?.localName ?? 'nowhere'}`),
		commit: (then) => heard.push(`commit ${then}`),
		cancel: () => heard.push('cancel'),
		inField: (on) => heard.push(`inField ${on}`),
		leftField: () => heard.push('leftField')
	}
	const parent = doc.createElement('div')
	body().appendChild(parent)
	placed.push(parent)
	const editor = cellTextEditor(parent, { text, label: 'Edit B2', readOnly: false, host, maths })
	made.push(editor)
	return { editor, view: editor.view, heard }
}

/** Types `text` at the caret as CodeMirror does: its input handlers first, then plain typing. */
function type(view: View, text: string) {
	const { from, to } = view.state.selection.main
	const insert = () => view.state.update({ changes: { from, to, insert: text }, selection: { anchor: from + text.length }, userEvent: 'input.type' })
	for (const handler of view.state.facet(EditorView.inputHandler)) if (handler(view, from, to, text, insert)) return
	view.dispatch(insert())
}

/** A key pressed in the editor's text, through its real handlers; whether something took it. */
function key(view: View, name: string, modifiers: { shiftKey?: boolean; altKey?: boolean } = {}): boolean {
	const event = new window.KeyboardEvent('keydown', { key: name, code: name, bubbles: true, cancelable: true, ...modifiers })
	view.contentDOM.dispatchEvent(event as unknown as Event)
	return event.defaultPrevented
}

/** The editor's text with `|` at the caret (and `[` `]` round a selection). */
function shown(view: View): string {
	const text = view.state.doc.toString()
	const { anchor, head } = view.state.selection.main
	if (anchor === head) return `${text.slice(0, head)}|${text.slice(head)}`
	const [from, to] = anchor < head ? [anchor, head] : [head, anchor]
	return `${text.slice(0, from)}[${text.slice(from, to)}]${text.slice(to)}`
}

describe('the text', () => {
	test('holds the cell’s text, the caret at its end, labelled for a screen reader', () => {
		const { view } = editorWith('=SUM(A1:A3)')
		expect(shown(view)).toBe('=SUM(A1:A3)|')
		expect(view.contentDOM.getAttribute('aria-label')).toBe('Edit B2')
		expect(view.contentDOM.getAttribute('enterkeyhint')).toBe('done')
		expect(view.contentDOM.getAttribute('spellcheck')).toBe('false')
	})

	test('what is typed is told as typed; a deletion as a change; a caret move alone as neither', () => {
		const { view, heard } = editorWith('ab')
		type(view, 'c')
		key(view, 'Backspace')
		key(view, 'ArrowLeft')
		expect(heard).toEqual(['edited abc 3-3 typed', 'edited ab 2-2 changed', 'edited ab 1-1 null'])
	})

	// (So AutoComplete never finishes text an input method is still composing.)
	test('what an input method composes is a change, not typing', () => {
		const { view, heard } = editorWith('ab')
		view.dispatch({ changes: { from: 2, insert: 'あ' }, selection: { anchor: 3 }, userEvent: 'input.type.compose' })
		expect(heard).toEqual(['edited abあ 3-3 changed'])
	})

	test('references are coloured as the textarea’s mirror coloured them', () => {
		const { view } = editorWith('=A1+B2:B3')
		const coloured = [...view.contentDOM.querySelectorAll('.oxidian-sheet-ref-text')].map((mark) => `${mark.textContent} ${(mark as HTMLElement).style.color}`)
		expect(coloured).toEqual(['A1 var(--color-blue)', 'B2:B3 var(--color-red)'])
	})

	test('no colours in text', () => {
		const { view } = editorWith('A1 and B2')
		expect(view.contentDOM.querySelectorAll('.oxidian-sheet-ref-text').length).toBe(0)
	})

	test('read-only follows the sheet: no typing, and nothing a phone would raise its keyboard for', () => {
		const { editor, view } = editorWith('x')
		expect([view.state.readOnly, view.contentDOM.getAttribute('contenteditable')]).toEqual([false, 'true'])
		editor.setReadOnly(true)
		expect([view.state.readOnly, view.contentDOM.getAttribute('contenteditable')]).toEqual([true, 'false'])
	})

	test('read-only, Backspace in an empty `{{|}}` changes nothing (CodeMirror stops typing, not a key’s own change)', () => {
		const { editor, view } = editorWith('a {{}}')
		view.dispatch({ selection: { anchor: 4 } })
		editor.setReadOnly(true)
		key(view, 'Backspace')
		expect(shown(view)).toBe('a {{|}}')
	})

	test('the screen reader’s label follows the cell being typed in', () => {
		const { editor, view } = editorWith('x')
		editor.setLabel('Edit C3')
		expect(view.contentDOM.getAttribute('aria-label')).toBe('Edit C3')
	})

	test('Obsidian shows no tooltip of that label on hover, over the cell being typed in: the text opts out with `--no-tooltip` (mutant: no opt-out)', () => {
		const { editor, view } = editorWith('x')
		const noTooltip = () => window.getComputedStyle(view.contentDOM as never).getPropertyValue('--no-tooltip').trim()
		expect([view.contentDOM.getAttribute('aria-label'), noTooltip()]).toEqual(['Edit B2', 'true'])
		editor.setLabel('Edit C3')
		expect([view.contentDOM.getAttribute('aria-label'), noTooltip()]).toEqual(['Edit C3', 'true'])
	})

	// (A CSV from Windows keeps `\r\n` in a cell; CodeMirror holds every line break as `\n`.)
	test('a cell’s `\r\n` line breaks are held as `\n`, its caret within the text', () => {
		const { editor, view } = editorWith('a\r\nb')
		expect(shown(view)).toBe('a\nb|')
		editor.show('c\r\nd\re', 6, 6, false)
		expect(shown(view)).toBe('c\nd\ne|')
	})
})

describe('keys', () => {
	test('a key the sheet takes is the sheet’s alone: Enter commits, it types no line break', () => {
		const { view, heard } = editorWith('abc')
		expect(key(view, 'Enter')).toBe(true)
		expect(view.state.doc.toString()).toBe('abc')
		expect(heard).toEqual(['key Enter'])
	})

	test('a key the sheet leaves is the editor’s: ← moves the caret', () => {
		const { view, heard } = editorWith('abc')
		expect(key(view, 'ArrowLeft')).toBe(true)
		expect(shown(view)).toBe('ab|c')
		expect(heard).toEqual(['edited abc 2-2 null'])
	})

	test('Ctrl+Z undoes the typing in the editor', () => {
		const { view } = editorWith('ab')
		type(view, 'c')
		expect(undo(view)).toBe(true)
		expect(view.state.doc.toString()).toBe('ab')
	})
})

describe('braces, as a cell pairs them', () => {
	test('`{` typed after `{` closes the pair round the caret, as one change', () => {
		const { view, heard } = editorWith('a {')
		type(view, '{')
		expect(shown(view)).toBe('a {{|}}')
		expect(heard).toEqual(['edited a {{}} 4-4 typed'])
	})

	test('Backspace in an empty `{{|}}` takes both pairs', () => {
		const { view } = editorWith('a {{}}')
		view.dispatch({ selection: { anchor: 4 } })
		expect(key(view, 'Backspace')).toBe(true)
		expect(shown(view)).toBe('a |')
	})

	test('`}` steps over the `}` ahead', () => {
		const { view } = editorWith('{{$x}}')
		view.dispatch({ selection: { anchor: 4 } })
		type(view, '}')
		expect(shown(view)).toBe('{{$x}|}')
	})

	test('nothing pairs while an input method composes (its text isn’t typed yet)', () => {
		const { view } = editorWith('a {')
		Object.defineProperty(view, 'composing', { get: () => true, configurable: true })
		type(view, '{')
		expect(shown(view)).toBe('a {{|')
	})

	test('in text kept as text, a brace is only typed', () => {
		const { view } = editorWith("'a {")
		type(view, '{')
		expect(shown(view)).toBe("'a {{|")
	})
})

describe('changes from the session', () => {
	test('a pick (`apply`) is one undo step, told as a change, its selection where it says', () => {
		const { editor, view, heard } = editorWith('=SU')
		editor.apply({ from: 1, to: 3, insert: 'SUM(', caret: 5, caretEnd: 5 })
		expect(shown(view)).toBe('=SUM(|')
		expect(heard).toEqual(['edited =SUM( 5-5 changed'])
		undo(view)
		expect(view.state.doc.toString()).toBe('=SU')
	})

	test('a step over the caret alone changes no text', () => {
		const { editor, view } = editorWith('{{a}}')
		view.dispatch({ selection: { anchor: 3 } })
		editor.apply({ from: 4, to: 4, insert: '', caret: 4, caretEnd: 4 })
		expect(shown(view)).toBe('{{a}|}')
	})

	test('`show` while typing: the session’s text and selection, not told back, and undone by Ctrl+Z', () => {
		const { editor, view, heard } = editorWith('app')
		// AutoComplete: the rest of the entry, selected.
		editor.show('apple', 3, 5, true)
		expect(shown(view)).toBe('app[le]')
		expect(heard).toEqual([])
		undo(view)
		expect(view.state.doc.toString()).toBe('app')
	})

	test('a selection made backwards (Shift+←) is the session’s selection still: kept as it is', () => {
		const { editor, view } = editorWith('abc')
		view.dispatch({ selection: { anchor: 3, head: 1 } })
		const before = view.state
		editor.show('abc', 1, 3, true)
		expect(view.state).toBe(before)
	})

	test('`show` of what the editor holds already changes nothing', () => {
		const { editor, view } = editorWith('abc')
		const before = view.state
		editor.show('abc', 3, 3, true)
		expect(view.state).toBe(before)
	})

	test('`show` with no edit open (the bar following the active cell) starts afresh: nothing to undo into', () => {
		const { editor, view } = editorWith('A1’s text')
		type(view, '!')
		editor.show('B1’s text', 9, 9, false)
		expect(shown(view)).toBe('B1’s text|')
		expect(undo(view)).toBe(false)
		expect(view.state.readOnly).toBe(false)
	})

	// (An edit ended in the bar on the text it shows: the next edit there must not undo into this one.)
	test('`show` with no edit open forgets the history even when it shows that text already', () => {
		const { editor, view } = editorWith('ab')
		type(view, 'c')
		editor.show('abc', 3, 3, false)
		expect(shown(view)).toBe('abc|')
		expect(undo(view)).toBe(false)
	})

	test('`show` with no edit open forgets a redo left too', () => {
		const { editor, view } = editorWith('ab')
		type(view, 'c')
		undo(view)
		editor.show('ab', 2, 2, false)
		expect(redo(view)).toBe(false)
		expect(shown(view)).toBe('ab|')
	})

	// (Drawn maths in the bar would be made anew at every key typed in the cell otherwise.)
	test('`show` where nothing is typed, its history forgotten already: the text follows as a change, the rest kept', () => {
		const { editor, view } = editorWith('a\nb')
		const firstLine = view.contentDOM.querySelector('.cm-line')
		editor.show('a\nbc', 4, 4, false)
		expect(shown(view)).toBe('a\nbc|')
		expect(view.contentDOM.querySelector('.cm-line') === firstLine).toBe(true)
		expect(undo(view)).toBe(false)
	})

	// (Typed first, so the editor is made afresh: the history it had is forgotten.)
	test('`show` with no edit open keeps the editor read-only when the sheet is', () => {
		const { editor, view } = editorWith('a')
		type(view, 'b')
		editor.setReadOnly(true)
		editor.show('c', 1, 1, false)
		expect([shown(view), view.state.readOnly, view.contentDOM.getAttribute('contenteditable')]).toEqual(['c|', true, 'false'])
	})

	test('nothing is shown while an input method composes', () => {
		const { editor, view } = editorWith('ab')
		Object.defineProperty(view, 'composing', { get: () => true, configurable: true })
		editor.show('abX', 3, 3, true)
		expect(view.state.doc.toString()).toBe('ab')
	})

	test('a caret past the text’s end is kept to it', () => {
		const { editor, view } = editorWith('abc')
		editor.show('ab', 9, 9, true)
		expect(shown(view)).toBe('ab|')
	})
})

describe('the focus', () => {
	test('coming in is told with the caret', () => {
		const { view, heard } = editorWith('abc')
		view.contentDOM.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true }) as unknown as Event)
		expect(heard).toEqual(['focused 3'])
	})

	test('leaving is told once it has landed outside the editor, with where it landed', async () => {
		const { view, heard } = editorWith('abc')
		const outside = doc.createElement('input')
		body().appendChild(outside)
		placed.push(outside)
		outside.focus()
		heard.length = 0
		view.contentDOM.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, relatedTarget: outside as never }) as unknown as Event)
		expect(heard).toEqual([])
		await settle()
		expect(heard).toEqual(['blurred input'])
	})

	test('leaving for somewhere inside the editor (a maths field) is no leaving', async () => {
		const { view, heard } = editorWith('abc')
		const inside = doc.createElement('input')
		view.dom.appendChild(inside)
		inside.focus()
		heard.length = 0
		view.contentDOM.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, relatedTarget: inside as never }) as unknown as Event)
		await settle()
		expect(heard).toEqual([])
	})

	// Chrome blurs a focused element as it is taken off the page: never the user leaving.
	test('an editor taken off the page tells no leaving', async () => {
		const { view, heard } = editorWith('abc')
		view.contentDOM.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true }) as unknown as Event)
		view.dom.remove()
		await settle()
		expect(heard).toEqual([])
	})
})

describe('the keys of a maths field in the editor', () => {
	/**
	 * An editor with a focused maths field holding `latex` in its element, as a formula's field is, and what the
	 * editor told the sheet from then on (the focus coming in is told before).
	 */
	async function withField(latex: string) {
		const made = editorWith('a')
		const field = runtime.createField(doc, { display: false, phone: false }) as Field
		made.view.dom.appendChild(field)
		await settle()
		field.setValue(latex, { silenceNotifications: true, mode: 'math' })
		field.focus()
		made.heard.length = 0
		/** What the editor told the sheet the field did: commits, a cancel, leaving it (not the focus moving, which `focus` tests have). */
		const said = () => made.heard.filter((told) => /^(commit|cancel|leftField)/.test(told))
		return { ...made, field, said }
	}

	test('Enter commits; Shift+Enter commits going up; neither reaches the field', async () => {
		const { field, said } = await withField('x')
		const reached: string[] = []
		field.addEventListener('keydown', (event) => reached.push(event.key))
		await keyInField(field, 'Enter')
		await keyInField(field, 'Enter', { shiftKey: true })
		expect(said()).toEqual(['commit enter', 'commit shift-enter'])
		expect(reached).toEqual([])
	})

	test('Escape drops the edit', async () => {
		const { field, said } = await withField('x')
		await keyInField(field, 'Escape')
		expect(said()).toEqual(['cancel'])
	})

	test('in LaTeX entry, Enter and Escape are the field’s', async () => {
		const { field, said } = await withField('x')
		await typeInField(field, '\\fr')
		expect(field.mode).toBe('latex')
		await keyInField(field, 'Escape')
		expect(said()).toEqual([])
	})

	test('Tab goes through the boxes, and out of the last one commits and moves on', async () => {
		const { field, said } = await withField('\\frac{}{}')
		field.position = 0
		await keyInField(field, 'Tab')
		await keyInField(field, 'Tab')
		expect(said()).toEqual([])
		await keyInField(field, 'Tab')
		expect(said()).toEqual(['commit tab'])
	})

	test('Shift+Tab out of the first box commits and moves back', async () => {
		const { field, said } = await withField('x')
		field.position = 0
		await keyInField(field, 'Tab', { shiftKey: true })
		expect(said()).toEqual(['commit shift-tab'])
	})

	test('→ past the end leaves the field for the text beside it (the maths editor puts the caret there)', async () => {
		const { field, said } = await withField('x')
		const outs: string[] = []
		field.addEventListener('move-out', (event) => outs.push((event as CustomEvent<{ direction: string }>).detail.direction))
		field.position = field.lastOffset
		await keyInField(field, 'ArrowRight')
		expect(said()).toEqual(['leftField'])
		expect(outs).toEqual(['forward'])
	})

	test('↑ and ↓ stay in the formula: the maths editor never hears them leave', async () => {
		const { field, said } = await withField('x')
		const outs: string[] = []
		field.addEventListener('move-out', (event) => outs.push((event as CustomEvent<{ direction: string }>).detail.direction))
		await keyInField(field, 'ArrowUp')
		await keyInField(field, 'ArrowDown')
		expect(said()).toEqual([])
		expect(outs).toEqual([])
	})

	test('the maths keyboard’s ⏎ (MathLive’s `change`, the field focused) commits', async () => {
		const { field, said } = await withField('x')
		field.hasFocus = () => true
		field.dispatchEvent(new window.Event('change', { bubbles: true }) as unknown as Event)
		expect(said()).toEqual(['commit enter'])
	})

	test('a `change` as the field loses the focus is no commit (the blur decides)', async () => {
		const { field, said } = await withField('x')
		field.hasFocus = () => false
		field.dispatchEvent(new window.Event('change', { bubbles: true }) as unknown as Event)
		expect(said()).toEqual([])
	})

	test('the focus leaving a field for the editor’s text is the caret leaving the formula; for somewhere outside, it is not (mutant: a press beside it left it unsaid)', async () => {
		const { field, said, view } = await withField('x')
		field.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, composed: true, relatedTarget: view.contentDOM as never }) as unknown as Event)
		expect(said()).toEqual(['leftField'])
		const outside = doc.createElement('input')
		body().appendChild(outside)
		placed.push(outside)
		field.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, composed: true, relatedTarget: outside as never }) as unknown as Event)
		expect(said()).toEqual(['leftField'])
	})

	test('a field taking the focus, and losing it to the text, is told', async () => {
		const { field, heard, view } = await withField('x')
		field.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true, composed: true }) as unknown as Event)
		field.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, composed: true, relatedTarget: view.contentDOM as never }) as unknown as Event)
		expect(heard.filter((said) => said.startsWith('inField'))).toEqual(['inField true', 'inField false'])
	})
})

describe('maths among the text', () => {
	/** An editor holding `text` that draws a cell's maths, as the cell's editor does while the maths editor is on. */
	const withMaths = (text: string) => editorWith(text, ['Enter', 'Tab', 'Escape'], cellMathsExtension({ runtime, mathsKeyboard: () => false }))

	/** What the editor draws as maths: each formula as a screen reader hears it. */
	const drawn = (view: View) => hostsOf(view).map((host) => host.firstElementChild?.getAttribute('aria-label'))

	test('the owner’s three, `=$2+2$`, `$2+2$=` and `$2+2$ and text`, draw their formula as maths, the text as it is', () => {
		for (const text of ['=$2+2$', '$2+2$=', '$2+2$ and text']) {
			const { view } = withMaths(text)
			expect([text, drawn(view), view.state.doc.toString()]).toEqual([text, [spokenLatex(runtime, '2+2')], text])
		}
	})

	test('what the sheet reads as no maths is drawn as none: references, prices, text kept as text, maths across two `{{…}}`', () => {
		for (const text of ['=$A$1+$B$2', '$5 and $6', '\'$x$', '{{Budget:$x}} and {{Budget:$y}}']) {
			const { view } = withMaths(text)
			expect([text, hostsOf(view).length]).toEqual([text, 0])
		}
	})

	test('typed a key at a time, a formula is drawn as its closing `$` is typed, and stays drawn as the typing goes on', () => {
		const { view } = withMaths('')
		for (const key of '$2+2') type(view, key)
		expect(hostsOf(view).length).toBe(0)
		type(view, '$')
		expect(drawn(view)).toEqual([spokenLatex(runtime, '2+2')])
		for (const key of ' and') type(view, key)
		expect([view.state.doc.toString(), drawn(view)]).toEqual(['$2+2$ and', [spokenLatex(runtime, '2+2')]])
	})

	test('← enters a formula at its end; → out of its end puts the caret after it, the formula drawn again', async () => {
		const { view, heard } = withMaths('=$2+2$')
		view.focus()
		expect(key(view, 'ArrowLeft')).toBe(true)
		const [field] = fieldsOf(view)
		expect([field?.hasFocus(), field?.position === field?.lastOffset]).toEqual([true, true])
		await keyInField(field, 'ArrowRight')
		await focusLeaves(view, field)
		expect([shown(view), fieldsOf(view).length, drawn(view)]).toEqual(['=$2+2$|', 0, [spokenLatex(runtime, '2+2')]])
		expect(heard).toContain('leftField')
	})

	test('`$$` starts an empty formula, its field open, at the cell’s start and amid its text; typing fills it', async () => {
		for (const [text, started, filled] of [
			['', '${}$', '$x$'],
			['Total ', 'Total ${}$', 'Total $x$'],
			['=A1+', '=A1+${}$', '=A1+$x$']
		]) {
			const { view, heard } = withMaths(text)
			type(view, '$')
			type(view, '$')
			const [field] = fieldsOf(view)
			expect([text, view.state.doc.toString(), field?.hasFocus()]).toEqual([text, started, true])
			await typeInField(field, 'x')
			expect([text, view.state.doc.toString()]).toEqual([text, filled])
			expect(heard.at(-1)).toStartWith(`edited ${filled} `)
		}
	})

	test('`$$` stays as typed where no formula would be: after `\\$`, inside `{{…}}`, in text kept as text, read-only', () => {
		for (const [text, at] of [
			['Cost \\$', 7],
			['{{Budget:$}}', 10],
			['\'$', 2]
		] as const) {
			const { view } = withMaths(text)
			view.dispatch({ selection: { anchor: at } })
			type(view, '$')
			expect([text, view.state.doc.toString(), fieldsOf(view).length]).toEqual([text, text.slice(0, at) + '$' + text.slice(at), 0])
		}
		const { editor, view } = withMaths('$')
		editor.setReadOnly(true)
		type(view, '$')
		expect(view.state.doc.toString()).not.toContain('{}')
	})

	test('`$` typed over a selection, or while an input method composes, starts no formula', () => {
		const selected = withMaths('$ab')
		selected.view.dispatch({ selection: { anchor: 1, head: 3 } })
		type(selected.view, '$')
		expect([selected.view.state.doc.toString(), fieldsOf(selected.view).length]).toEqual(['$$', 0])
		const composing = withMaths('Total $')
		Object.defineProperty(composing.view, 'composing', { get: () => true, configurable: true })
		type(composing.view, '$')
		expect(composing.view.state.doc.toString()).toBe('Total $$')
	})

	test('`$` typed first into a new formula alone in the cell is the field’s: a cell has no lines for a display block', async () => {
		const { view } = withMaths('')
		type(view, '$')
		type(view, '$')
		await typeInField(fieldsOf(view)[0], '$')
		expect([view.state.doc.toString().includes('\n'), fieldsOf(view).length]).toEqual([false, 1])
	})

	// Obsidian's editor for one table cell loses text typed after a lone `$$…$$` (drawn as a block, the caret has
	// nowhere to go after it): a cell's formulas are drawn in the text, so the text goes where it is typed.
	test('text typed before or after a formula that is the whole cell is kept, `$…$` and `$$…$$` alike, the formula drawn in the text', () => {
		for (const formula of ['$x^2$', '$$x^2$$']) {
			for (const [at, typed, after] of [
				[formula.length, ' cm', `${formula} cm`],
				[0, 'A ', `A ${formula}`]
			] as const) {
				const { view } = withMaths(formula)
				expect([formula, hostsOf(view).map((host) => host.localName)]).toEqual([formula, ['span']])
				view.dispatch({ selection: { anchor: at } })
				for (const key of typed) type(view, key)
				expect([formula, view.state.doc.toString(), hostsOf(view).map((host) => host.localName)]).toEqual([formula, after, ['span']])
			}
		}
	})

	test('Enter in a formula’s field commits what the field holds; Ctrl+Z in it undoes in the editor’s history', async () => {
		const { view, heard } = withMaths('$x$')
		view.focus()
		key(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		await typeInField(field, '+1')
		expect(view.state.doc.toString()).toBe('$x+1$')
		await keyInField(field, 'z', { ctrlKey: true })
		expect(view.state.doc.toString()).toBe('$x$')
		await typeInField(fieldsOf(view)[0], '+2')
		await keyInField(fieldsOf(view)[0], 'Enter')
		expect([view.state.doc.toString(), heard.at(-1)]).toEqual(['$x+2$', 'commit enter'])
	})

	test('leaving a field for the text (as an edit ends) writes what it holds and closes it; going as the editor shows the next cell, it gives no focus back (mutant: the field kept the focus)', async () => {
		const { editor, view, heard } = withMaths('$x$')
		expect(editor.openFormula(null)).toBe(true)
		await typeInField(fieldsOf(view)[0], '+1')
		editor.leaveField()
		await settle()
		expect([view.state.doc.toString(), fieldsOf(view).length, doc.activeElement === view.contentDOM]).toEqual(['$x+1$', 0, true])
		const after = heard.length
		// (As the formula bar shows the next cell once the edit is over: its history forgotten, the formula gone.)
		editor.show('area', 0, 0, false)
		await settle()
		expect([view.state.doc.toString(), heard.slice(after)]).toEqual(['area', []])
	})

	test('a new formula left empty (`$$`, then the edit ends) leaves nothing (mutant: `${}$` kept)', async () => {
		const { editor, view } = withMaths('Total ')
		type(view, '$')
		type(view, '$')
		// (Premise: its field is open, with the focus.)
		expect(fieldsOf(view)[0]?.hasFocus()).toBe(true)
		editor.leaveField()
		expect(view.state.doc.toString()).toBe('Total ')
	})

	test('with no field of its own focused, leaving moves no focus', () => {
		const { editor } = withMaths('$x$ cm')
		const outside = doc.createElement('input')
		body().appendChild(outside)
		placed.push(outside)
		outside.focus()
		editor.leaveField()
		expect(doc.activeElement === outside).toBe(true)
	})

	test('a key an input method is composing with is the method’s: Enter in a field then commits nothing (mutant: composing ignored)', async () => {
		const { editor, view, heard } = withMaths('$x$')
		editor.openFormula(null)
		heard.length = 0
		const [field] = fieldsOf(view)
		// (MathLive leaves the keys alone from the method's `compositionstart` on.)
		sinkOf(field).dispatchEvent(new window.CompositionEvent('compositionstart') as unknown as Event)
		await keyInField(field, 'Enter', { isComposing: true })
		expect(heard.filter((said) => said.startsWith('commit'))).toEqual([])
	})

	test('the maths it draws follows the maths editor: none, then the maths editor’s, then none again', () => {
		const { editor, view } = editorWith('$x$ cm')
		expect(hostsOf(view).length).toBe(0)
		editor.setMaths(cellMathsExtension({ runtime, mathsKeyboard: () => false }))
		expect(hostsOf(view).length).toBe(1)
		// (Kept as the text is shown afresh: the formula bar following the active cell.)
		editor.show('$y$', 0, 0, false)
		type(view, '!')
		editor.show('$z$', 0, 0, false)
		expect(hostsOf(view).length).toBe(1)
		editor.setMaths([])
		expect(hostsOf(view).length).toBe(0)
	})

	test('a field holding only boxes, or a display formula, stays as written', async () => {
		const { editor, view } = withMaths('$\\frac{}{}$')
		editor.openFormula(null)
		await keyInField(fieldsOf(view)[0], 'Enter')
		expect(view.state.doc.toString()).toBe('$\\frac{}{}$')
	})

	test('opening the formula that is the whole text: at its end, or where a press landed across it; never in other text', () => {
		const { editor, view } = withMaths('$x+1$')
		expect(editor.openFormula(null)).toBe(true)
		const [field] = fieldsOf(view)
		expect([field.hasFocus(), field.position === field.lastOffset]).toEqual([true, true])
		for (const text of ['$x$ cm', '=$x$', 'x', '$x$ and $y$']) {
			const other = withMaths(text)
			expect([text, other.editor.openFormula(null), fieldsOf(other.view).length]).toEqual([text, false, 0])
		}
		expect(editorWith('$x$').editor.openFormula(null)).toBe(false)
	})

	test('a press asks for the caret across only, on the field’s middle line (the press was on the grid’s drawing)', () => {
		const asked: [number, number][] = []
		const stop = runtime.configureField((field) => {
			field.getOffsetFromPoint = (x: number, y: number) => {
				asked.push([x, y])
				return 1
			}
		})
		try {
			const { editor, view } = withMaths('$x+1$')
			const host = hostsOf(view)[0]
			host.getBoundingClientRect = () => ({ top: 100, left: 0, width: 50, height: 20, right: 50, bottom: 120, x: 0, y: 100, toJSON() {} }) as DOMRect
			expect(editor.openFormula({ x: 33, y: 9 })).toBe(true)
			expect([asked, fieldsOf(view)[0].position]).toEqual([[[33, 110]], 1])
		} finally {
			stop()
		}
	})

	test('without the maths editor (off, or a pop-out window) the text is all there is', () => {
		const { view } = editorWith('$x$ and $$y$$', ['Enter'], cellMathsExtension(null))
		expect(hostsOf(view).length).toBe(0)
		type(view, '$')
		type(view, '$')
		expect(view.state.doc.toString()).toBe('$x$ and $$y$$$$')
	})
})

describe('the LaTeX list in a cell’s field', () => {
	// Every field the plugin makes has the list (`index.ts`).
	let stop = () => {}
	beforeAll(() => {
		stop = runtime.configureField(latexSuggest({ runtime, functions: functionsStartingWith }))
	})
	afterAll(() => stop())
	afterEach(() => {
		for (const left of doc.body.querySelectorAll(`.${latexSuggestClass}`)) left.remove()
	})
	const dropdown = () => !!doc.body.querySelector(`.${latexSuggestClass}`)

	test('Enter picks from it without committing the cell; Escape closes it without dropping the edit; then Enter commits', async () => {
		const { editor, view, heard } = editorWith('$x$', ['Enter', 'Tab', 'Escape'], cellMathsExtension({ runtime, mathsKeyboard: () => false }))
		editor.openFormula(null)
		const [field] = fieldsOf(view)
		heard.length = 0
		await typeInField(field, '+\\fr')
		pressInField(field, 'Enter')
		await settle()
		expect([field.getValue('latex').includes('\\frac'), heard.filter((said) => said.startsWith('commit'))]).toEqual([true, []])
		pressInField(field, ' ', { ctrlKey: true })
		expect(dropdown()).toBe(true)
		pressInField(field, 'Escape')
		await settle()
		expect([dropdown(), field.mode, heard.filter((said) => said === 'cancel' || said.startsWith('commit'))]).toEqual([false, 'math', []])
		// (The cell's own Enter, once the list is closed: what the first check would have seen.)
		await keyInField(field, 'Enter')
		expect(heard.at(-1)).toBe('commit enter')
	})
})

describe('what a key in a field does (`fieldKey`, `leavingField`)', () => {
	const press = (name: string, held: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean } = {}) => ({ key: name, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...held })

	test.each([
		[press('Enter'), 'math', { commit: 'enter' }],
		[press('Enter', { shiftKey: true }), 'math', { commit: 'shift-enter' }],
		[press('Enter', { altKey: true }), 'math', null],
		[press('Enter', { ctrlKey: true }), 'math', null],
		[press('Escape'), 'math', 'cancel'],
		[press('Enter'), 'latex', null],
		[press('Escape'), 'latex', null],
		[press('z', { ctrlKey: true }), 'math', null],
		[press('Tab'), 'math', null]
	])('%p in %p', (event, mode, action) => {
		expect(fieldKey(event, mode as string)).toEqual(action as never)
	})

	test.each([
		[{ key: 'Tab', shiftKey: false }, 'forward', 'tab'],
		[{ key: 'Tab', shiftKey: true }, 'backward', 'shift-tab'],
		[{ key: 'ArrowRight', shiftKey: false }, 'forward', 'text'],
		[{ key: 'ArrowLeft', shiftKey: false }, 'backward', 'text'],
		[null, 'forward', 'text'],
		[null, 'backward', 'text'],
		[{ key: 'ArrowUp', shiftKey: false }, 'upward', 'stay'],
		[null, 'downward', 'stay']
	])('leaving by %p, %p', (pressed, direction, then) => {
		expect(leavingField(pressed, direction)).toBe(then as never)
	})
})

test('the one change between two texts (`textChange`)', () => {
	expect(textChange('=SU', '=SUM(', 5)).toEqual({ from: 3, to: 3, insert: 'M(', caret: 5, caretEnd: 5 })
	expect(textChange('See [[Bud', 'See [[Budget]]', 14)).toEqual({ from: 9, to: 9, insert: 'get]]', caret: 14, caretEnd: 14 })
	expect(textChange('=SU(1)', '=SUM(1)', 5)).toEqual({ from: 3, to: 3, insert: 'M', caret: 5, caretEnd: 5 })
	expect(textChange('abc', 'abc', 1)).toEqual({ from: 3, to: 3, insert: '', caret: 1, caretEnd: 1 })
	expect(textChange('abcd', 'ad', 1)).toEqual({ from: 1, to: 3, insert: '', caret: 1, caretEnd: 1 })
})
