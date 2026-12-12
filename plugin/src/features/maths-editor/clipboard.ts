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
	ASCIIMath with the field's conversions.

	→ KEY: MathLive hands each paste it will take to the field's own `paste` listeners first, as a
	  cancellable event on the field (`ModeEditor.onPaste` in mathlive.mjs), after refusing a paste into a
	  read-only field; cancelling it is how a paste is taken over here. In a `\text{…}`, MathLive's
	  `insert` writes text whatever the format, so a paste there stays text. The paste is an undo step of
	  its own and never taken for a conversion (`insertIntoField`), so Backspace after it deletes only
	  its last character, not the letters typed before it.
	→ GOTCHA: MathLive's export hook is reset when a field is mounted again (as its key bindings are), so
	  it is set on every mount.
	→ NOTE: plain text keeps MathLive's reading where it has `\`, `$` or braces: that is LaTeX, and
	  ASCIIMath would read `a_{n+1}`'s braces as set brackets.
*/

import type { MathfieldElement } from 'mathlive'
import { insertIntoField } from './field-widget'
import { mathmlToLatex } from './mathml'
import { writtenLatex } from './latex-edit'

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
 * @description Copy and paste for a field (see the file note); a `runtime.configureField` step. Side
 * effects: the field's export hook (on every mount) and a paste listener on it.
 */
export function configureClipboard(field: MathfieldElement) {
	field.addEventListener('mount', () => {
		field.onExport = (_from, _latex, [start, end]) => {
			const whole = start === 0 && end === field.lastOffset
			return copiedText(field.getValue(start, end, 'latex'), whole && field.defaultMode === 'math')
		}
	})
	// The paste MathLive hands on (see the file note).
	field.addEventListener('paste', (event) => {
		const data = (event as ClipboardEvent).clipboardData
		const Parser = field.ownerDocument.defaultView?.DOMParser
		if (!data || !Parser) return
		const paste = pastedMaths(data, new Parser())
		if (!paste) return
		event.preventDefault()
		insertIntoField(field, paste.text, { format: paste.format, insertionMode: 'replaceSelection', selectionMode: 'placeholder' })
	})
}
