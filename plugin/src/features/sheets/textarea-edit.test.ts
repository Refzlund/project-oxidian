import { describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { applyTextareaEdit, pairBraceOnInput, textChange } from './textarea-edit'

/*
	The cell editor's brace pairing through real DOM events: a textarea wired as `grid-input.ts` wires
	its `onEditorBeforeInput` (`pairBraceOnInput` on `beforeinput`).
*/

/** A textarea holding `marked` with the caret at its `|`, paired on `beforeinput` as the cell editor is. */
function editor(marked: string) {
	const document = new Window().document
	const textarea = document.createElement('textarea') as unknown as HTMLTextAreaElement
	document.body.appendChild(textarea as never)
	textarea.value = marked.replace('|', '')
	textarea.setSelectionRange(marked.indexOf('|'), marked.indexOf('|'))
	// (What `grid-input.ts` `onEditorBeforeInput` does, apart from telling the session.)
	textarea.addEventListener('beforeinput', (e) => void pairBraceOnInput(e as InputEvent, textarea))
	const view = document.defaultView as unknown as typeof globalThis
	return {
		textarea,
		/** A key typed as the browser sends it: keydown with the keys held, then `beforeinput` with what it types. Returns whether the input was taken. */
		type(data: string, held: { ctrlKey?: boolean; altKey?: boolean } = {}, composing = false) {
			textarea.dispatchEvent(new view.KeyboardEvent('keydown', { key: data, ...held, cancelable: true, bubbles: true }))
			const input = new view.InputEvent('beforeinput', { inputType: 'insertText', data, isComposing: composing, cancelable: true, bubbles: true })
			textarea.dispatchEvent(input)
			return input.defaultPrevented
		},
		/** Backspace as a phone sends it (no usable keydown): `beforeinput` deleting backwards. */
		backspace() {
			const input = new view.InputEvent('beforeinput', { inputType: 'deleteContentBackward', cancelable: true, bubbles: true })
			textarea.dispatchEvent(input)
			return input.defaultPrevented
		},
		/** The text with `|` at the caret. */
		get shown() {
			return `${textarea.value.slice(0, textarea.selectionStart)}|${textarea.value.slice(textarea.selectionEnd)}`
		}
	}
}

describe('braces typed in a cell editor', () => {
	test('`{` typed with AltGr (Ctrl+Alt on Windows, as on a Danish keyboard) pairs like any other', () => {
		const field = editor('Total: {|')
		expect(field.type('{', { ctrlKey: true, altKey: true })).toBe(true)
		expect(field.shown).toBe('Total: {{|}}')
	})

	test('`}` with AltGr steps over the `}` ahead', () => {
		const field = editor('{{$x|}}')
		expect(field.type('}', { ctrlKey: true, altKey: true })).toBe(true)
		expect(field.shown).toBe('{{$x}|}')
	})

	test('Backspace in `{{|}}` takes both pairs, as phones send it too', () => {
		const field = editor('a {{|}}')
		expect(field.backspace()).toBe(true)
		expect(field.shown).toBe('a |')
	})

	test('nothing pairs while an input method composes (its text isn’t typed yet)', () => {
		const field = editor('{|')
		expect(field.type('{', {}, true)).toBe(false)
		expect(field.shown).toBe('{|')
	})

	test('the editor’s own change, typed in through the browser, is not taken for typing to pair', () => {
		const field = editor('{|')
		const document = field.textarea.ownerDocument as unknown as Document & { execCommand: Document['execCommand'] }
		// As the browser does: `execCommand('insertText')` sends `beforeinput` with the text, then (not cancelled) types it.
		document.execCommand = (_command: string, _ui?: boolean, value?: string) => {
			const view = document.defaultView as unknown as typeof globalThis
			const input = new view.InputEvent('beforeinput', { inputType: 'insertText', data: value ?? '', cancelable: true, bubbles: true })
			if (field.textarea.dispatchEvent(input)) field.textarea.setRangeText(value ?? '', field.textarea.selectionStart, field.textarea.selectionEnd, 'end')
			return true
		}
		applyTextareaEdit(field.textarea, { from: 1, to: 1, insert: '{', caret: 2, caretEnd: 2 })
		expect(field.shown).toBe('{{|')
	})

	test('other typing goes ahead untouched, as does everything in a cell kept as text', () => {
		expect(editor('{|').type('a')).toBe(false)
		expect(editor("'{|").type('{')).toBe(false)
	})
})

describe('a change made as typing would', () => {
	test('the text changes where the edit says, and the caret or selection goes where it says', () => {
		const field = editor('x|')
		applyTextareaEdit(field.textarea, { from: 0, to: 1, insert: '{x}', caret: 1, caretEnd: 2 })
		expect(field.textarea.value).toBe('{x}')
		expect([field.textarea.selectionStart, field.textarea.selectionEnd]).toEqual([1, 2])
	})

	test('a step over the caret alone changes no text', () => {
		const field = editor('{{a|}}')
		applyTextareaEdit(field.textarea, { from: 4, to: 4, insert: '', caret: 4, caretEnd: 4 })
		expect(field.shown).toBe('{{a}|}')
	})
})

test('the one change between two texts', () => {
	expect(textChange('=SU', '=SUM(', 5)).toEqual({ from: 3, to: 3, insert: 'M(', caret: 5, caretEnd: 5 })
	expect(textChange('See [[Bud', 'See [[Budget]]', 14)).toEqual({ from: 9, to: 9, insert: 'get]]', caret: 14, caretEnd: 14 })
	expect(textChange('=SU(1)', '=SUM(1)', 5)).toEqual({ from: 3, to: 3, insert: 'M', caret: 5, caretEnd: 5 })
	expect(textChange('abc', 'abc', 1)).toEqual({ from: 3, to: 3, insert: '', caret: 1, caretEnd: 1 })
})
