/*
	──────────────────────────────
	   Copy and paste in a field
	──────────────────────────────
	Copying or cutting in a field gives, as text, what the note itself holds: the LaTeX in `$…$`, or in
	`$$…$$` for the whole of a display formula, so pasting it into a line of a note makes the same
	formula. MathLive's other formats stay on the clipboard (another field pastes the maths exactly).
	Pasting into a field: MathLive takes LaTeX, bare or in `$…$`, `$$…$$`, `\(…\)` and `\[…\]`, and its
	own format; here MathML (as text, or in a web page's HTML) becomes LaTeX (`mathml.ts`), and maths
	written as plain text (`(a+b)/2`, `x^2 <= 1`, `sqrt(2)`) is read as maths, by MathLive's reading of
	ASCIIMath with the field's conversions. The field's own menu (a right click or a long press) copies
	as the note's LaTeX, as plain text, as MathML and as an image (`formula-image.ts`).

	→ KEY: MathLive hands each paste it will take to the field's own `paste` listeners first, as a
	  cancellable event on the field (`ModeEditor.onPaste` in mathlive.mjs), after refusing a paste into a
	  read-only field; cancelling it is how a paste is taken over here. MathLive's `insert` writes in the
	  caret's mode unless told: MathML is maths wherever the caret is, so it is inserted as maths; plain
	  text pasted in a `\text{…}` stays text.
	→ GOTCHA: MathLive's export hook and menu are reset when a field is mounted again (as its key bindings
	  are), so they are set on every mount.
	→ NOTE: plain text keeps MathLive's reading where it has `\`, `$` or braces: that is LaTeX, and
	  ASCIIMath would read `a_{n+1}`'s braces as set brackets.
*/

import { Notice } from 'obsidian'
import type { MathfieldElement } from 'mathlive'
import { formulaSvg, pngOf } from './formula-image'
import { mathmlToLatex } from './mathml'
import { writtenLatex } from './latex-edit'
import type { MathRuntime } from './mathlive-runtime'

/** One item of a field's menu (MathLive's `MenuItem`, which its typings don't export). */
type MenuItem = MathfieldElement['menuItems'][number]

/** What the menu's "Copy as image" draws with: MathLive's static drawing and its stylesheets. */
export type FormulaDrawing = Pick<MathRuntime, 'renderStatic' | 'staticStyles'>

/**
 * @description The text a copy from a field gives (see the file note).
 * @param latex - the copied maths, in MathLive's `latex` format
 * @param display - true for the whole of a display formula
 */
export function copiedText(latex: string, display: boolean): string {
	return display ? `$$${writtenLatex(latex, true)}$$` : `$${writtenLatex(latex, false)}$`
}

/** What a field takes from a paste: the text, and how MathLive is to read it. */
export interface Paste {
	/** What goes into the field. */
	text: string
	/** LaTeX (MathML read as it), or plain maths for MathLive's ASCIIMath reading. */
	format: 'latex' | 'ascii-math'
}

/** MathML as text, as Word copies it (possibly with a namespace prefix). */
const mathmlText = /<(?:[\w-]+:)?math[\s>]/

/** Plain text that is LaTeX for MathLive to read (see the file note), rather than plain maths. */
const latexSigns = /[\\${}]/

/**
 * @description What a field does with a paste that MathLive wouldn't read as maths (see the file note).
 * @param data - the paste's clipboard
 * @param parser - a parser of the field's window, for MathML
 * @returns the paste for the field, or null to leave the paste to MathLive
 */
export function pastedMaths(data: DataTransfer, parser: DOMParser): Paste | null {
	// Copied from a field, by MathLive (its own format) or another program that writes LaTeX.
	if (data.types.includes('application/json+mathlive') || data.types.includes('application/x-latex')) return null
	const plain = data.getData('text/plain')
	const fromMathml = mathmlToLatex(mathmlText.test(plain) ? plain : data.getData('text/html'), parser)
	if (fromMathml) return { text: fromMathml, format: 'latex' }
	const text = plain.replace(/\s+/g, ' ').trim()
	return text && !latexSigns.test(text) ? { text, format: 'ascii-math' } : null
}

/**
 * @description The text a copy of part of a field gives (`copiedText`): `$$…$$` only for the whole of a
 * display formula.
 * @param field - the field
 * @param range - the copied part, as offsets in the field
 */
function exportedText(field: MathfieldElement, [start, end]: readonly [number, number]): string {
	const whole = start === 0 && end === field.lastOffset
	return copiedText(field.getValue(start, end, 'latex'), whole && field.defaultMode === 'math')
}

/**
 * @description What a copy from the menu takes: the selection, or the whole formula when nothing is
 * selected (as MathLive's own menu does).
 * @param field - the field
 * @returns the offsets (MathLive keeps a selection's lower one first, whichever way it was made)
 */
function menuCopyRange(field: MathfieldElement): readonly [number, number] {
	return field.selectionIsCollapsed ? [0, field.lastOffset] : field.selection.ranges[0]
}

/**
 * @description Reports a copy from the menu that failed: in the console, and in a notice.
 * @param what - what was being copied ("as an image")
 * @param error - why it failed
 */
function copyFailed(what: string, error: unknown) {
	console.error(`Oxidian: the formula could not be copied ${what}.`, error)
	new Notice(`Oxidian: the formula could not be copied ${what} (see the console).`)
}

/**
 * @description Puts text on the clipboard from the menu. Side effect: the clipboard, or a report.
 * @param field - the field the menu is for (its window's clipboard)
 * @param text - what to copy
 * @param what - what it is, for a report of a failure
 */
function copyText(field: MathfieldElement, text: string, what: string) {
	const clipboard = field.ownerDocument.defaultView?.navigator.clipboard
	if (!clipboard) return copyFailed(what, new Error('No clipboard in this window'))
	clipboard.writeText(text).catch((error: unknown) => copyFailed(what, error))
}

/** What "Copy as image" draws: the maths, whether as display maths, and at what size. */
export interface ImageOfField {
	/** The formula, or its selected part, as the note writes it. */
	latex: string
	/** A display formula is drawn as display maths (its selected part too). */
	display: boolean
	/** The field's own font size, as CSS: the image is the size the formula shows at. */
	fontSize: string
}

/**
 * @description What "Copy as image" draws for a field (`ImageOfField`).
 * @param field - the field, on the page
 */
export function imageOfField(field: MathfieldElement): ImageOfField {
	const display = field.defaultMode === 'math'
	const [start, end] = menuCopyRange(field)
	const fontSize = field.ownerDocument.defaultView?.getComputedStyle(field).fontSize ?? ''
	return { latex: writtenLatex(field.getValue(start, end, 'latex'), display), display, fontSize }
}

/**
 * @description Puts a field's formula, or its selected part, on the clipboard as a PNG (`imageOfField`,
 * `formula-image.ts`). The PNG is handed to the clipboard as a promise, at once, so the copy still counts as
 * the menu click's even though drawing it takes a moment. Side effect: the clipboard, or a report.
 * @param field - the field
 * @param drawing - what draws the formula
 */
function copyImage(field: MathfieldElement, drawing: FormulaDrawing) {
	const doc = field.ownerDocument
	const win = doc.defaultView as (Window & typeof globalThis) | null
	if (!win?.navigator.clipboard || !('ClipboardItem' in win)) return copyFailed('as an image', new Error('No clipboard for images in this window'))
	const { latex, display, fontSize } = imageOfField(field)
	const png = formulaSvg(drawing, doc, latex, display, fontSize).then((svg) => pngOf(svg, win))
	const item = new win.ClipboardItem({ 'image/png': png })
	win.navigator.clipboard.write([item]).catch((error: unknown) => copyFailed('as an image', error))
}

/**
 * @description A field's menu with its Copy submenu made Oxidian's (see the file note): the note's LaTeX
 * (what Ctrl+C gives), plain text (MathLive's ASCIIMath), MathML (MathLive's own item) and an image.
 * MathLive's Typst item goes: nothing reads it here. Every other item stays MathLive's.
 * @param field - the field the menu is for
 * @param items - the menu MathLive gave it
 * @param drawing - what "Copy as image" draws with
 * @returns the menu
 */
export function withCopyItems(field: MathfieldElement, items: readonly MenuItem[], drawing: FormulaDrawing): MenuItem[] {
	return items.map((item) => {
		if ((item as { id?: string }).id !== 'copy' || !('submenu' in item)) return item
		const mathml = item.submenu.find((entry) => (entry as { id?: string }).id === 'copy-math-ml')
		const copies: MenuItem[] = [
			{ id: 'copy-latex', label: 'Copy as LaTeX', keyboardShortcut: 'meta+C', onMenuSelect: () => copyText(field, exportedText(field, menuCopyRange(field)), 'as LaTeX') },
			{
				id: 'copy-text',
				label: 'Copy as text',
				onMenuSelect: () => {
					const [start, end] = menuCopyRange(field)
					copyText(field, field.getValue(start, end, 'ascii-math'), 'as text')
				}
			},
			...(mathml ? [mathml] : []),
			{ id: 'copy-image', label: 'Copy as image', onMenuSelect: () => copyImage(field, drawing) }
		]
		return { ...item, submenu: copies }
	})
}

/**
 * @description Copy and paste for a field (see the file note); a `runtime.configureField` step. Side
 * effects: the field's export hook and menu (on every mount) and a paste listener on it.
 * @param drawing - what the menu's "Copy as image" draws with
 * @returns the step
 */
export const configureClipboard = (drawing: FormulaDrawing) => (field: MathfieldElement) => {
	field.addEventListener('mount', () => {
		field.onExport = (_from, _latex, range) => exportedText(field, range)
		field.menuItems = withCopyItems(field, field.menuItems, drawing)
	})
	// The paste MathLive hands on (see the file note).
	field.addEventListener('paste', (event) => {
		const data = (event as ClipboardEvent).clipboardData
		const Parser = field.ownerDocument.defaultView?.DOMParser
		if (!data || !Parser) return
		const paste = pastedMaths(data, new Parser())
		if (!paste) return
		event.preventDefault()
		const asMaths = paste.format === 'latex' ? ({ mode: 'math' } as const) : {}
		field.insert(paste.text, { format: paste.format, insertionMode: 'replaceSelection', selectionMode: 'placeholder', ...asMaths })
	})
}
