/*
	──────────────────────────────
	   What a sheet takes from settings
	──────────────────────────────
	The plugin's settings as a spreadsheet follows them (`SheetSession.options`): the style bar's, the
	fill handle's custom lists and languages and Flash Fill's preview, when answers are typeset, and whether
	comments are on. Pure;
	the sheet view and sheets in notes read them (`view.ts`, `inline-sheet.ts`).
*/

import type { TypesetMode } from '../variables/typeset-modes'

/** The settings a sheet follows. */
export interface SheetOptions {
	/** As the formatting bar: style menus open on hover. */
	menusOnHover: boolean
	/** The closed style bar shows what's on. */
	showActiveStyle: boolean
	fill: FillSettings
	/** When a cell's value is drawn as typeset maths (`cell-typeset.ts`): the maths "Typeset answers" setting, Never while maths is off. */
	typesetAnswers: TypesetMode
	/** The Comments setting: off, a sheet shows no comment UI (its buttons, menu items, Shift+F2, pins). */
	comments: boolean
}

/** What the fill handle and Flash Fill follow. */
export interface FillSettings {
	/** The user's own lists a cell continues (`Low, Medium, High`), from "Custom fill lists". */
	lists: string[][]
	/** Languages month and day names are read in first: the app's, then English. */
	languages: string[]
	/** "Suggest Flash Fill while typing": the faint preview under a second example. */
	flashFillPreview: boolean
}

/** The options before the host sets any. */
export function defaultSheetOptions(): SheetOptions {
	return { menusOnHover: true, showActiveStyle: true, fill: { lists: [], languages: ['en'], flashFillPreview: true }, typesetAnswers: 'needed', comments: true }
}

/**
 * The "Custom fill lists" setting read as lists: one per line, entries split at commas and trimmed. A line
 * with fewer than two entries is no list and is left out.
 * @example fillLists('Low, Medium, High\n\nNorth,South') // [['Low', 'Medium', 'High'], ['North', 'South']]
 */
export function fillLists(text: string): string[][] {
	return text
		.split(/\r?\n/)
		.map((line) =>
			line
				.split(',')
				.map((entry) => entry.trim())
				.filter(Boolean)
		)
		.filter((list) => list.length >= 2)
}

/**
 * The languages names are read in: the app's own (Obsidian's language, as its date library has it), then
 * English, each once.
 * @param locale - the app's locale (`da`, `en-gb`); none or empty reads English only
 */
export function fillLanguages(locale: string | undefined): string[] {
	const own = (locale ?? '').trim().toLowerCase()
	return own && !own.startsWith('en') ? [own, 'en'] : ['en']
}

/** Obsidian's language as its date library (`window.moment`) has it, if there is one. */
export function appLocale(): string | undefined {
	return (globalThis as { moment?: { locale(): string } }).moment?.locale()
}

/** The part of the plugin's settings a sheet reads; a part missing (an older settings object) reads as the default. */
export interface SheetSettingsSource {
	wysiwyg?: { formatBarHover?: boolean; formatBarActive?: boolean }
	spreadsheets?: { fillLists?: string; flashFillPreview?: boolean }
	math?: { enabled?: boolean; typesetAnswers?: TypesetMode }
	comments?: { enabled?: boolean }
}

/** The options a sheet follows, from the plugin's settings and the app's locale. */
export function sheetOptionsFrom(settings: SheetSettingsSource, locale: string | undefined): SheetOptions {
	const defaults = defaultSheetOptions()
	return {
		menusOnHover: settings.wysiwyg?.formatBarHover ?? defaults.menusOnHover,
		showActiveStyle: settings.wysiwyg?.formatBarActive ?? defaults.showActiveStyle,
		fill: {
			lists: fillLists(settings.spreadsheets?.fillLists ?? ''),
			languages: fillLanguages(locale),
			flashFillPreview: settings.spreadsheets?.flashFillPreview ?? defaults.fill.flashFillPreview
		},
		// (The setting shows only while maths is on, as notes typeset nothing without it.)
		typesetAnswers: settings.math?.enabled === false ? 'never' : (settings.math?.typesetAnswers ?? defaults.typesetAnswers),
		comments: settings.comments?.enabled ?? defaults.comments
	}
}
