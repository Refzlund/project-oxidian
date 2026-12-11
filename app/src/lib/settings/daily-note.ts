/*
	A daily note's path from a folder (kept as written) and Obsidian's date format, e.g. `Calendar/Notes` +
	`DD. MMM YYYY`, for the Note widget's settings preview. The widget works it out itself in `DailyNote.kt`; both follow the
	same rules and share their test cases, so the preview names the note the widget will look for.
*/

/** The date format a daily-note widget starts with: Obsidian's own default. */
export const DEFAULT_DAILY_FORMAT = 'YYYY-MM-DD'

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** Obsidian's date tokens understood, longest first (so `MMMM` isn't read as `MM` twice). */
const TOKENS = ['YYYY', 'MMMM', 'dddd', 'MMM', 'ddd', 'YY', 'MM', 'DD', 'Do', 'M', 'D'] as const

/** @description English ordinal suffix: 1st, 2nd, 3rd, 4th, 11th, 12th, 13th, 21st. */
function ordinal(day: number): string {
	if (day % 100 >= 11 && day % 100 <= 13) return 'th'
	return ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[day % 10] ?? 'th'
}

/** @description One token's text for a day (`month` 1–12, `weekday` 0 = Sunday). */
function valueOf(token: (typeof TOKENS)[number], year: number, month: number, day: number, weekday: number): string {
	const two = (n: number) => String(n).padStart(2, '0')
	switch (token) {
		case 'YYYY':
			return String(year).padStart(4, '0')
		case 'YY':
			return two(year % 100)
		case 'MMMM':
			return MONTHS[month - 1]
		case 'MMM':
			return MONTHS[month - 1].slice(0, 3)
		case 'MM':
			return two(month)
		case 'M':
			return String(month)
		case 'DD':
			return two(day)
		case 'D':
			return String(day)
		case 'Do':
			return day + ordinal(day)
		case 'dddd':
			return WEEKDAYS[weekday]
		case 'ddd':
			return WEEKDAYS[weekday].slice(0, 3)
	}
}

/**
 * @description A day's daily note path: the folder as written, then the date in the format (tokens replaced,
 * `[text]` kept without its brackets, a `/` making subfolders), and `.md`.
 * @param folder - e.g. `Calendar/Notes`; blank for the vault's root
 * @param format - Obsidian's date format, e.g. `DD. MMM YYYY`
 * @param date - `YYYY-MM-DD`
 */
export function dailyNotePath(folder: string, format: string, date: string): string {
	const dir = folder.trim().replace(/^\/+|\/+$/g, '')
	const name = formatDate(format, date).replace(/^\/+/, '')
	return `${dir ? `${dir}/` : ''}${name}.md`
}

/** @description A date (`YYYY-MM-DD`) in Obsidian's (moment's) format, for the tokens in `TOKENS`. */
function formatDate(format: string, date: string): string {
	const [year, month, day] = date.split('-').map(Number)
	const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay()
	const text = format.trim()
	let out = ''
	for (let i = 0; i < text.length; ) {
		if (text[i] === '[') {
			const end = text.indexOf(']', i + 1)
			if (end > i) {
				out += text.slice(i + 1, end)
				i = end + 1
				continue
			}
		}
		const token = TOKENS.find((t) => text.startsWith(t, i))
		if (!token) {
			out += text[i]
			i++
			continue
		}
		out += valueOf(token, year, month, day, weekday)
		i += token.length
	}
	return out
}

/**
 * @description Whether this phone can see a note at `path`: the server shows a widget key only the notes inside
 * its folders, never the vault's root (mirrors `DailyNote.seesPath` and the server's `inFolders`).
 * @param path - the note's path, e.g. from `dailyNotePath`
 * @param folders - the paired folders; empty means the server named none, so nothing is hidden on this side
 */
export function seesPath(path: string, folders: readonly string[]): boolean {
	const lower = path.toLowerCase()
	return folders.length === 0 || folders.some((f) => lower.startsWith(f.replace(/^\/+|\/+$/g, '').toLowerCase() + '/'))
}
