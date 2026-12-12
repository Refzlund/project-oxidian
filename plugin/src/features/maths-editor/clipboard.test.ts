import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { settle, useTestDom, window } from './test-dom'

/*
	Copy and paste in a real MathLive field, and in a note's field through the editor. The clipboard is
	happy-dom's: a copy, cut or paste event dispatched on the field's hidden input, where a browser has it.
*/

useTestDom()
const { configureClipboard, copiedText, imageOfField, pastedMaths } = await import('./clipboard')
const { body, editor, fieldsOf, keyInField, keyInNote, pressInField, runtime, sinkOf, typeInField } = await import('./test-editor')
type Field = import('./test-editor').Field

/** The fields a test made, taken off the page after it. */
const made: Field[] = []
afterEach(() => {
	for (const field of made.splice(0)) field.remove()
})

/** A field with copy and paste set up, on the page, holding `latex`. */
async function fieldWith(latex: string, options: { display?: boolean; readOnly?: boolean } = {}): Promise<Field> {
	const field = runtime.createField(window.document as unknown as Document, { display: !!options.display, phone: false, readOnly: options.readOnly })
	configureClipboard(runtime)(field)
	body().appendChild(field)
	made.push(field)
	await settle()
	field.setValue(latex)
	return field
}

/** A clipboard holding `data` (type → text). */
function clipboardOf(data: Record<string, string> = {}): DataTransfer {
	const clipboard = new window.DataTransfer() as unknown as DataTransfer
	for (const [type, text] of Object.entries(data)) clipboard.setData(type, text)
	return clipboard
}

/** A copy, cut or paste on the field, as a browser dispatches it; returns the clipboard. */
function clipboardEvent(field: Field, type: 'copy' | 'cut' | 'paste', clipboard = clipboardOf()): DataTransfer {
	const event = new window.ClipboardEvent(type, { clipboardData: clipboard as never, bubbles: true, cancelable: true, composed: true })
	sinkOf(field).dispatchEvent(event as unknown as Event)
	return clipboard
}

/** The text a copy from the field gives. */
const copied = (field: Field) => clipboardEvent(field, 'copy').getData('text/plain')

/** What pasting `data` into a field holding `latex` (the caret at its end) leaves in it. */
async function pasted(data: Record<string, string>, latex = ''): Promise<string> {
	const field = await fieldWith(latex)
	clipboardEvent(field, 'paste', clipboardOf(data))
	return field.getValue('latex')
}

/** A parser of the test page. */
const parser = () => new window.DOMParser() as unknown as DOMParser

describe('copying', () => {
	test('the text is the note’s spelling: `$…$` around the LaTeX, boxes as empty groups', () => {
		expect(copiedText('x^2', false)).toBe('$x^2$')
		expect(copiedText('\\frac{\\placeholder{}}{2}', false)).toBe('$\\frac{}{2}$')
		expect(copiedText('', false)).toBe('${}$')
		expect(copiedText(' a ', false)).toBe('$a$')
		expect(copiedText('a', true)).toBe('$$a$$')
	})

	test('a field’s copy has that text, with its macros as written; MathLive’s own formats stay', async () => {
		const field = await fieldWith('x^2+\\frac{a}{b}\\iff y')
		const clipboard = clipboardEvent(field, 'copy')
		expect(clipboard.getData('text/plain')).toBe('$x^2+\\frac{a}{b}\\iff y$')
		expect(clipboard.types).toContain('application/x-latex')
		expect(clipboard.types).toContain('application/json+mathlive')
	})

	test('the whole of a display formula is `$$…$$`; a part of it is `$…$`', async () => {
		const field = await fieldWith('a+b', { display: true })
		expect(copied(field)).toBe('$$a+b$$')
		field.selection = { ranges: [[0, 1]] }
		expect(copied(field)).toBe('$a$')
	})

	test('a part of an inline formula', async () => {
		const field = await fieldWith('a+\\frac{1}{2}')
		field.selection = { ranges: [[1, field.lastOffset]] }
		expect(copied(field)).toBe('$+\\frac{1}{2}$')
	})

	test('still so after the field is mounted again (CodeMirror redrawing its line)', async () => {
		const field = await fieldWith('x')
		field.remove()
		body().appendChild(field)
		await settle()
		expect(copied(field)).toBe('$x$')
	})

	test('cutting gives the same text and takes the maths out', async () => {
		const field = await fieldWith('a+b')
		field.selection = { ranges: [[0, 1]] }
		expect(clipboardEvent(field, 'cut').getData('text/plain')).toBe('$a$')
		expect(field.getValue('latex')).toBe('+b')
	})
})

/** An item of a field's menu, as far as these tests read it. */
type MenuEntry = { id?: string; label?: unknown; submenu?: MenuEntry[]; onMenuSelect?: (selected: unknown) => void }

/** The field's Copy submenu. */
const copyMenu = (field: Field) => ((field.menuItems as MenuEntry[]).find((item) => item.id === 'copy')?.submenu ?? []) as MenuEntry[]

/** Chooses the item of the field's Copy submenu with `id`, as the menu does. */
const choose = (field: Field, id: string) => copyMenu(field).find((item) => item.id === id)!.onMenuSelect!({ modifiers: {} })

/**
 * The test window's clipboard, with what is written to it recorded, or refused when asked to. Like a
 * browser's, it waits for an item's data before taking it, and refuses the item when the data fails.
 */
function recordedClipboard(options: { refuses?: boolean } = {}) {
	const clipboard = (window.navigator as unknown as Navigator).clipboard
	const texts: string[] = []
	const written: string[][] = []
	const writeText = spyOn(clipboard, 'writeText').mockImplementation(async (text: string) => {
		if (options.refuses) throw new Error('refused')
		texts.push(text)
	})
	const write = spyOn(clipboard, 'write').mockImplementation(async (items: ClipboardItems) => {
		written.push(...items.map((item) => [...item.types]))
		await Promise.all(items.flatMap((item) => item.types.map((type) => item.getType(type))))
		if (options.refuses) throw new Error('refused')
	})
	const restore = () => {
		writeText.mockRestore()
		write.mockRestore()
	}
	return { texts, written, restore }
}

/** The errors a test's run logs, by their message; `restore()` puts the console back. */
function loggedErrors() {
	const logged = spyOn(console, 'error').mockImplementation(() => {})
	return { messages: () => logged.mock.calls.map(([message]) => message), restore: () => logged.mockRestore() }
}

describe('the field’s menu', () => {
	test('copies as LaTeX, as text, as MathML and as an image; MathLive’s other items stay', async () => {
		const field = await fieldWith('x^2')
		expect(copyMenu(field).map((item) => [item.id, item.label])).toEqual([
			['copy-latex', 'Copy as LaTeX'],
			['copy-text', 'Copy as text'],
			['copy-math-ml', expect.any(Function)],
			['copy-image', 'Copy as image']
		])
		const ids = (field.menuItems as MenuEntry[]).map((item) => item.id)
		expect(ids).toContain('cut')
		expect(ids).toContain('paste')
	})

	test('as LaTeX is what Ctrl+C gives; as text is ASCIIMath; a selection copies its part', async () => {
		const clipboard = recordedClipboard()
		try {
			const field = await fieldWith('\\frac{a}{b}+c', { display: true })
			choose(field, 'copy-latex')
			choose(field, 'copy-text')
			field.selection = { ranges: [[field.lastOffset, field.lastOffset - 1]] }
			choose(field, 'copy-latex')
			choose(field, 'copy-text')
			expect(clipboard.texts).toEqual(['$$\\frac{a}{b}+c$$', '(a)/(b)+c', '$c$', 'c'])
		} finally {
			clipboard.restore()
		}
	})

	test('as an image hands the clipboard a PNG; one that can’t be drawn is reported', async () => {
		const clipboard = recordedClipboard()
		const errors = loggedErrors()
		try {
			const field = await fieldWith('x^2')
			choose(field, 'copy-image')
			await settle()
			expect(clipboard.written).toEqual([['image/png']])
			// happy-dom has no canvas to draw on, so the drawing fails here (it is checked in a browser:
			// `formula-image.ts`), and that is reported as any failed copy is.
			expect(errors.messages()).toEqual(['Oxidian: the formula could not be copied as an image.'])
		} finally {
			errors.restore()
			clipboard.restore()
		}
	})

	test('as an image: the formula or its selected part, as display maths for a display formula, at the field’s size', async () => {
		const inline = await fieldWith('x^2+1')
		inline.style.fontSize = '23px'
		expect(imageOfField(inline)).toEqual({ latex: 'x^2+1', display: false, fontSize: '23px' })
		const display = await fieldWith('a+b', { display: true })
		display.style.fontSize = '31px'
		display.selection = { ranges: [[0, 1]] }
		expect(imageOfField(display)).toEqual({ latex: 'a', display: true, fontSize: '31px' })
	})

	test('a copy the clipboard refuses is reported', async () => {
		const clipboard = recordedClipboard({ refuses: true })
		const errors = loggedErrors()
		try {
			const field = await fieldWith('x')
			choose(field, 'copy-latex')
			choose(field, 'copy-text')
			await settle()
			expect(errors.messages()).toEqual(['Oxidian: the formula could not be copied as LaTeX.', 'Oxidian: the formula could not be copied as text.'])
		} finally {
			errors.restore()
			clipboard.restore()
		}
	})

	test('still Oxidian’s after the field is mounted again', async () => {
		const field = await fieldWith('x')
		field.remove()
		body().appendChild(field)
		await settle()
		expect(copyMenu(field).map((item) => item.id)).toEqual(['copy-latex', 'copy-text', 'copy-math-ml', 'copy-image'])
	})
})

describe('pasting', () => {
	test('LaTeX, bare or between delimiters, is MathLive’s to read', async () => {
		expect(await pasted({ 'text/plain': '\\frac{1}{2}' })).toBe('\\frac{1}{2}')
		expect(await pasted({ 'text/plain': '$x^2$' })).toBe('x^2')
		expect(await pasted({ 'text/plain': '$$\\sqrt{2}$$' })).toBe('\\sqrt{2}')
		expect(await pasted({ 'text/plain': '\\(a\\)' })).toBe('a')
		// Braces without a backslash are LaTeX too (`a_{n+1}`), not set brackets.
		expect(await pasted({ 'text/plain': 'a_{n+1}' })).toBe('a_{n+1}')
	})

	test('maths written as plain text is read as maths', async () => {
		expect(await pasted({ 'text/plain': '(a+b)/2' })).toBe('\\frac{a+b}{2}')
		expect(await pasted({ 'text/plain': 'x^2 <= 1' })).toBe('x^2\\le1')
		expect(await pasted({ 'text/plain': 'alpha*r' })).toBe('\\alpha\\cdot r')
		expect(await pasted({ 'text/plain': ' a +\n b ' })).toBe('a+b')
	})

	test('MathML, as text or in a page’s HTML, becomes LaTeX', async () => {
		expect(await pasted({ 'text/plain': '<math><mfrac><mi>a</mi><mn>2</mn></mfrac></math>' })).toBe('\\frac{a}{2}')
		const wikipedia =
			'<span><math><semantics><mrow><msup><mi>x</mi><mn>2</mn></msup></mrow><annotation encoding="application/x-tex">{\\displaystyle x^{2}}</annotation></semantics></math></span>'
		expect(await pasted({ 'text/plain': 'x2', 'text/html': wikipedia })).toBe('x^{2}')
	})

	test('a page’s prose with a formula in it is pasted as its text', async () => {
		expect(await pasted({ 'text/plain': 'a/2', 'text/html': '<p>half <math><mi>a</mi></math></p>' })).toBe('a/2')
	})

	test('a copy from a field (MathLive’s format, or LaTeX as such) is MathLive’s to read', async () => {
		const from = await fieldWith('\\frac{1}{3}')
		const clipboard = clipboardEvent(from, 'copy')
		const into = await fieldWith('')
		clipboardEvent(into, 'paste', clipboard)
		expect(into.getValue('latex')).toBe('\\frac{1}{3}')
		expect(await pasted({ 'application/x-latex': '\\sqrt{3}', 'text/plain': '<math><mi>q</mi></math>' })).toBe('\\sqrt{3}')
	})

	test('a paste the field takes is cancelled for the browser (which would type it into the hidden input)', async () => {
		const field = await fieldWith('')
		const event = new window.ClipboardEvent('paste', {
			clipboardData: clipboardOf({ 'text/plain': 'x/2' }) as never,
			bubbles: true,
			cancelable: true,
			composed: true
		})
		sinkOf(field).dispatchEvent(event as unknown as Event)
		expect(event.defaultPrevented).toBe(true)
		expect(field.getValue('latex')).toBe('x/2')
	})

	test('the paste replaces the selection', async () => {
		const field = await fieldWith('a+b')
		field.selection = { ranges: [[0, 1]] }
		clipboardEvent(field, 'paste', clipboardOf({ 'text/plain': 'x/2' }))
		expect(field.getValue('latex')).toBe('x/2+b')
	})

	test('in text, a paste is text', async () => {
		const field = await fieldWith('x\\text{ab}')
		field.executeCommand('moveToMathfieldEnd')
		field.executeCommand('moveToPreviousChar')
		expect(field.mode).toBe('text')
		clipboardEvent(field, 'paste', clipboardOf({ 'text/plain': 'the area/2' }))
		expect(field.getValue('latex')).toBe('x\\text{athe area/2b}')
	})

	test('a read-only field takes nothing', async () => {
		const field = await fieldWith('a', { readOnly: true })
		clipboardEvent(field, 'paste', clipboardOf({ 'text/plain': 'x/2' }))
		clipboardEvent(field, 'paste', clipboardOf({ 'text/plain': '<math><mi>q</mi></math>' }))
		expect(field.getValue('latex')).toBe('a')
	})

	test('what is left to MathLive, and what isn’t', () => {
		expect(pastedMaths(clipboardOf({ 'text/plain': '1/2' }), parser())).toEqual({ text: '1/2', format: 'ascii-math' })
		expect(pastedMaths(clipboardOf({ 'text/plain': '\\pi' }), parser())).toBeNull()
		expect(pastedMaths(clipboardOf({ 'text/plain': 'a $b$' }), parser())).toBeNull()
		expect(pastedMaths(clipboardOf({ 'text/plain': '   ' }), parser())).toBeNull()
		expect(pastedMaths(clipboardOf({ 'text/html': '<b>bold</b>' }), parser())).toBeNull()
		expect(pastedMaths(clipboardOf({ 'application/json+mathlive': '[]', 'text/plain': '1/2' }), parser())).toBeNull()
		expect(pastedMaths(clipboardOf({ 'text/plain': '<mml:math><mml:mi>q</mml:mi></mml:math>' }), parser())).toEqual({ text: 'q', format: 'latex' })
	})
})

describe('in a note', () => {
	let remove: () => void
	beforeAll(() => {
		remove = runtime.configureField(configureClipboard(runtime))
	})
	afterAll(() => remove())

	test('a paste into a note’s field is written to the note', async () => {
		const view = editor('Area $x$| now')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		clipboardEvent(field, 'paste', clipboardOf({ 'text/plain': '+(a+b)/2' }))
		await settle()
		expect(view.state.doc.toString()).toBe('Area $x+\\frac{a+b}{2}$ now')
		view.destroy()
	})

	test('Backspace after a paste deletes its last character, not the letters typed before it', async () => {
		const view = editor('Area $x$| now')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		await typeInField(field, '+ab')
		clipboardEvent(field, 'paste', clipboardOf({ 'text/plain': 'yz' }))
		await settle()
		expect(view.state.doc.toString()).toBe('Area $x+abyz$ now')
		// Not undone either (as a conversion is): that would take the whole paste.
		await keyInField(field, 'Backspace')
		expect(view.state.doc.toString()).toBe('Area $x+aby$ now')
		view.destroy()
	})

	test('Backspace after MathLive’s own paste of LaTeX deletes its last character; also pasted with Ctrl+V', async () => {
		for (const withKeys of [false, true]) {
			const view = editor('Area $x$| now')
			keyInNote(view, 'ArrowLeft')
			const [field] = fieldsOf(view)
			await typeInField(field, '+ab')
			// Ctrl+V goes down before the paste, and comes up only after it.
			if (withKeys) pressInField(field, 'v', { ctrlKey: true })
			clipboardEvent(field, 'paste', clipboardOf({ 'text/plain': '\\alpha+\\beta' }))
			await settle()
			expect(view.state.doc.toString()).toBe('Area $x+ab\\alpha+\\beta$ now')
			await keyInField(field, 'Backspace')
			expect([withKeys, view.state.doc.toString()]).toEqual([withKeys, 'Area $x+ab\\alpha+$ now'])
			view.destroy()
		}
	})

	test('MathML pasted with the caret in text is maths; plain text there stays text', async () => {
		const view = editor('Area $x+\\text{ab}$| now')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		field.position = 3
		expect(field.mode).toBe('text')
		clipboardEvent(field, 'paste', clipboardOf({ 'text/plain': '<math><msqrt><mi>y</mi></msqrt></math>' }))
		await settle()
		const note = view.state.doc.toString()
		expect(note).toContain('\\sqrt{y}')
		expect(note).not.toContain('textbackslash')
		view.destroy()
	})

	test('a copy from a note’s field pastes into a note line as the same formula', async () => {
		const view = editor('Area $\\frac{a}{2}$| now')
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		// A field's settings come with its mount, a moment after it opens.
		await settle()
		expect(copied(field)).toBe('$\\frac{a}{2}$')
		view.destroy()
	})
})
