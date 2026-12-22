/*
	──────────────────────────────
	      The style bar's menus
	──────────────────────────────
	The menus the style bar's buttons open (`shared/style-menu.ts` opens them above the button): pictures
	of the choices (`style-pickers.ts` draws them) for text and fill colour, alignment, borders and number
	formats. Each picks through `commands.ts`, on the selection.
*/

import type { Menu } from 'obsidian'
import { pickerMenu } from '../../shared/visual-picker'
import { emphasisOf, shownStyle } from './emphasis'
import { restyleBordersOn, setBordersOn, setDecimals, setNumberFormat, setStyleOn } from './commands'
import type { BorderSide, CellStyle, NumberFormat, Spreadsheet } from './model'
import { deviceLocale } from './number-format'
import type { SheetSession } from './session.svelte'
import { alignSections, borderSections, colorSections, formatSections, type BorderPen, type CustomFormats, type StyleTarget } from './style-pickers'
import { numberFormatCode } from './xlsx-styles'

/** The active cell's style (what the bar shows as on). */
export const activeStyle = (session: SheetSession): CellStyle => {
	const { row, col } = session.selection.active
	return session.cellAt(row, col)?.style ?? {}
}

/** The active cell's look for the bar's toggles: its style with its Markdown emphasis counted in (`**5**` is bold). */
export const activeLook = (session: SheetSession): CellStyle & { highlight: boolean } => {
	const { row, col } = session.selection.active
	const cell = session.cellAt(row, col)
	return { ...(shownStyle(cell) ?? {}), highlight: !!emphasisOf(cell?.input).highlight }
}

/** The active cell's own number format; none for one with no `kind`, which means nothing (so the toolbar shows none on). */
export const activeFormat = (session: SheetSession): NumberFormat | undefined => {
	const { row, col } = session.selection.active
	const format = session.cellAt(row, col)?.format
	return format?.kind ? format : undefined
}

/** What the pickers read and do, for a session: the active cell's look, and commands on the selection. */
function targetOf(session: SheetSession): StyleTarget {
	return {
		style: () => activeStyle(session),
		format: () => activeFormat(session),
		setStyle: (patch) => setStyleOn(session, patch),
		setBorders: (which, side) => setBordersOn(session, which, side),
		restyleBorders: (side) => restyleBordersOn(session, side),
		setFormat: (format) => setNumberFormat(session, format),
		setDecimals: (decimals) => setDecimals(session, decimals)
	}
}

/** Text colour or fill: the colours in their tabs (Vibrant, Faded, My Palette) where the host keeps them, and the opacity. */
export function colorMenu(session: SheetSession, key: 'color' | 'fill'): Menu {
	return pickerMenu(key === 'fill' ? 'Fill' : 'Text colour', () => colorSections(targetOf(session), key, session.host.colors))
}

/** Alignment: a 3 × 3 grid of left, centre, right by top, middle, bottom. */
export function alignMenu(session: SheetSession): Menu {
	return pickerMenu('Align', () => alignSections(targetOf(session)))
}

/** Each session's border pen: the line and colour its next borders are drawn with. */
const pens = new WeakMap<SheetSession, BorderSide>()

/**
 * Borders, with their line and colour. The pen starts as the active cell's own border (so the picker shows
 * what's there), else the last one picked in this sheet, else a thin line in the text colour.
 */
export function bordersMenu(session: SheetSession): Menu {
	const border = activeStyle(session).border
	const existing = border?.top ?? border?.right ?? border?.bottom ?? border?.left
	if (existing) pens.set(session, { ...existing })
	const pen: BorderPen = { get: () => pens.get(session) ?? { style: 'thin' }, set: (side) => pens.set(session, side) }
	return pickerMenu('Borders', () => borderSections(targetOf(session), pen, session.host.colors))
}

/** The currency a device's region uses, for the currency format (USD when it can't tell). */
export function localCurrency(locale = deviceLocale()): string {
	const region = /[-_]([A-Za-z]{2})\b/.exec(locale)?.[1]?.toUpperCase() ?? ''
	const byRegion: Record<string, string> = { US: 'USD', GB: 'GBP', DK: 'DKK', SE: 'SEK', NO: 'NOK', CH: 'CHF', JP: 'JPY', CA: 'CAD', AU: 'AUD', IS: 'ISK', PL: 'PLN' }
	const euro = ['AT', 'BE', 'CY', 'DE', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PT', 'SI', 'SK']
	if (byRegion[region]) return byRegion[region]
	if (euro.includes(region)) return 'EUR'
	if (/^da\b/i.test(locale)) return 'DKK'
	return 'USD'
}

/** Each session's custom codes, most recently applied first (kept while the sheet is open; the file keeps those in use). */
const recentCodes = new WeakMap<SheetSession, string[]>()

/** How many custom codes the picker offers. */
const offeredCount = 6

/**
 * The custom codes the number format picker offers: those applied recently, then the others the
 * spreadsheet's cells use (in file order), without repeats, at most six.
 */
export function offeredCodes(recent: readonly string[], spreadsheet: Spreadsheet): string[] {
	const used = spreadsheet.cells.map((cell) => (cell.format?.kind === 'custom' && typeof cell.format.code === 'string' ? cell.format.code : '')).filter(Boolean)
	return [...new Set([...recent, ...used])].slice(0, offeredCount)
}

/**
 * Number formats, each a tile showing a sample of it, and the decimals; where the host can ask for a code
 * ("Custom…"), the custom codes offered too. Applying a custom code is one step to undo, like any format.
 */
export function formatMenu(session: SheetSession): Menu {
	const currency = localCurrency()
	const target = targetOf(session)
	const remember = (code: string) => recentCodes.set(session, [code, ...(recentCodes.get(session) ?? []).filter((c) => c !== code)].slice(0, offeredCount))
	const remembering: StyleTarget = {
		...target,
		setFormat: (format) => {
			if (format?.kind === 'custom' && typeof format.code === 'string') remember(format.code)
			target.setFormat(format)
		}
	}
	const ask = session.host.askFormatCode
	let menu: Menu | undefined
	const custom: CustomFormats | undefined = ask && {
		codes: () => offeredCodes(recentCodes.get(session) ?? [], session.spreadsheet),
		edit: () => {
			menu?.hide()
			const { row, col } = session.selection.active
			// A cell in another kind of format starts from that format's code (`#,##0.00` for a number).
			const start = numberFormatCode(activeFormat(session)) ?? ''
			void ask(start, session.value(row, col)).then((code) => {
				if (code !== null) remembering.setFormat({ kind: 'custom', code })
			})
		}
	}
	menu = pickerMenu('Number format', () => formatSections(remembering, currency, custom))
	return menu
}
