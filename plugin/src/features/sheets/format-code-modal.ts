/*
	──────────────────────────────
	   The custom format editor
	──────────────────────────────
	"Custom…" in the number format picker: a field for an Excel format code, a live preview of the
	active cell's value and a few samples in it, example codes to start from, and what is wrong with a
	code that isn't one. Apply (or Enter) sets it; Cancel (or Escape) leaves the cell as it was.

	→ NOTE: on a device that writes decimal commas, a code typed with those marks (`#.##0,00`) gets a
	  warning and a one-click fix (`#,##0.00`), never a silent reading: a stored code must mean the same
	  on every device, as in Excel, whose codes always use `.` for decimals.
*/

import { Modal, Setting, type App } from 'obsidian'
import { strokeCss } from '../../shared/colors'
import { decimalCommaCodeFix, parseFormatCode } from './format-code'
import type { CellValue } from './model'
import { deviceLocale, formatCellDisplay, writesDecimalComma } from './number-format'
import { holdsWhileOpen } from '../../shared/held-work'

/** Codes offered to click, each with what it is for. */
export const exampleCodes: readonly { code: string; label: string }[] = [
	{ code: '#,##0.00', label: 'Thousands, two decimals' },
	{ code: '0.0%', label: 'Percent, one decimal' },
	{ code: '"kr "#,##0', label: 'Text before the number' },
	{ code: '#,##0.00;[Red]-#,##0.00', label: 'Negatives in red' },
	{ code: 'yyyy-mm-dd', label: 'ISO date' },
	{ code: 'dddd d mmmm', label: 'Weekday, day and month' },
	{ code: '[h]:mm', label: 'Hours past 24' },
	{ code: '0.00E+00', label: 'Scientific' },
	{ code: '# ?/?', label: 'Fraction' },
	{ code: '@" units"', label: 'Text after text' }
]

/** The values every preview shows, after the active cell's. */
const samples: readonly CellValue[] = [1234.5, -1234.5, 0, 'text']

/** One preview line: the value as typed, and how the code shows it. */
export interface PreviewRow {
	/** The value, as it reads unformatted (`-1234.5`, `"text"`), or "This cell". */
	label: string
	text: string
	/** A theme colour name or hex, from the code's `[Red]`-style tag. */
	color?: string
}

/**
 * What the editor shows for a code: why it isn't one (and no rows), or the active cell's value (when it
 * has one) and the samples, each as the code shows it.
 *
 * @param value - The active cell's value (null: no "This cell" row).
 * @param locale - Marks and names to show with (the device's by default).
 * @example formatCodePreview('0.0;[Red]-0.0', null, 'en-US').rows[1] // { label: '-1234.5', text: '-1234.5', color: 'red' }
 */
export function formatCodePreview(code: string, value: CellValue, locale?: string): { error: string | null; rows: PreviewRow[] } {
	const parsed = parseFormatCode(code)
	if (!parsed.ok) return { error: parsed.error, rows: [] }
	const format = { kind: 'custom' as const, code }
	const rows: PreviewRow[] = []
	const row = (label: string, of: CellValue) => {
		const shown = formatCellDisplay(of, format, locale)
		rows.push(shown.color ? { label, text: shown.text, color: shown.color } : { label, text: shown.text })
	}
	if (value !== null && (typeof value === 'number' || typeof value === 'string')) row('This cell', value)
	for (const sample of samples) row(typeof sample === 'string' ? `"${sample}"` : String(sample), sample)
	return { error: null, rows }
}

/**
 * A warning for a code that looks written with the device's decimal comma and dot grouping
 * (`#.##0,00`, which a code reads as decimals `##0` then a comma), with the code it probably means.
 * Null on a device writing decimal points, and for codes that don't look so.
 *
 * @param locale - The device's language (its marks decide whether to look at all).
 * @example localeMarksHint('#.##0,00', 'da-DK')?.code // '#,##0.00'
 */
export function localeMarksHint(code: string, locale: string = deviceLocale()): { code: string; message: string } | null {
	if (!writesDecimalComma(locale)) return null
	const fix = decimalCommaCodeFix(code)
	if (!fix) return null
	const shown = formatCellDisplay(1234.5, { kind: 'custom', code }, locale).text
	return { code: fix, message: `Format codes use . for decimals and , between thousands in every language, as Excel's do, so this code shows 1234.5 as ${shown}. A language tag fixes the marks a code shows: [$-406] gives 1.234,50, [$-414] 1 234,50.` }
}

/**
 * Opens the editor and resolves with the code to apply, or null when cancelled.
 *
 * @param code - The active cell's code, pre-filled ('' for a cell without a custom format).
 * @param value - The active cell's value, previewed first.
 */
export function askFormatCode(app: App, code: string, value: CellValue): Promise<string | null> {
	return new Promise((resolve) => {
		let chosen: string | null = null
		const modal = new Modal(app)
		modal.setTitle('Custom number format')
		const body = modal.contentEl.createDiv({ cls: 'oxidian-format-code' })

		const input = body.createEl('input', { type: 'text', cls: 'oxidian-format-code-input', attr: { spellcheck: 'false', 'aria-label': 'Format code', placeholder: '#,##0.00;[Red]-#,##0.00' } })
		input.value = code
		const error = body.createDiv({ cls: 'oxidian-format-code-error mod-warning', attr: { role: 'alert' } })
		const hint = body.createDiv({ cls: 'oxidian-format-code-error oxidian-format-code-hint', attr: { 'aria-live': 'polite' } })
		const preview = body.createDiv({ cls: 'oxidian-format-code-preview', attr: { 'aria-live': 'polite' } })

		body.createDiv({ cls: 'oxidian-format-code-heading', text: 'Examples' })
		const examples = body.createDiv({ cls: 'oxidian-format-code-examples' })
		for (const example of exampleCodes) {
			const button = examples.createEl('button', { cls: 'oxidian-format-code-example', text: example.code, attr: { type: 'button', 'aria-label': `${example.label}: ${example.code}` } })
			button.addEventListener('click', () => {
				input.value = example.code
				update()
				input.focus()
			})
		}

		let apply: HTMLButtonElement | undefined
		const valid = () => parseFormatCode(input.value).ok
		const finish = () => {
			if (!valid()) return
			chosen = input.value
			modal.close()
		}
		new Setting(modal.contentEl)
			.addButton((button) => button.setButtonText('Cancel').onClick(() => modal.close()))
			.addButton((button) => {
				apply = button.setButtonText('Apply').setCta().onClick(finish).buttonEl
			})

		/** Redraws the preview and the error line for the code typed so far. */
		const update = () => {
			const { error: problem, rows } = formatCodePreview(input.value, value)
			error.setText(problem ?? '')
			error.toggleClass('is-hidden', !problem)
			const marks = localeMarksHint(input.value)
			hint.empty()
			// (Shown only when there is something to say: an empty line under the error would push the preview down.)
			hint.toggle(!!marks)
			if (marks) {
				hint.createSpan({ text: `${marks.message} ` })
				const use = hint.createEl('button', { text: `Use ${marks.code}`, attr: { type: 'button' } })
				use.addEventListener('click', () => {
					input.value = marks.code
					update()
					input.focus()
				})
			}
			preview.empty()
			for (const row of rows) {
				const line = preview.createDiv({ cls: 'oxidian-format-code-row' })
				line.createSpan({ cls: 'oxidian-format-code-value', text: row.label })
				const shown = line.createSpan({ cls: 'oxidian-format-code-shown', text: row.text || ' ' })
				if (row.color) shown.style.color = strokeCss(row.color)
			}
			if (apply) apply.disabled = !!problem
		}
		input.addEventListener('input', update)
		input.addEventListener('keydown', (event) => {
			if (event.key !== 'Enter' || event.isComposing) return
			event.preventDefault()
			// (A held one doesn't answer: it may still be the Enter that opened this, or that chose an example.)
			if (!event.repeat) finish()
		})
		update()

		modal.onClose = () => resolve(chosen)
		holdsWhileOpen(modal, 'a number format being written')
		modal.open()
		input.focus()
		input.select()
	})
}
