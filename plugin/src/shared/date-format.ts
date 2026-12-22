/*
	──────────────────────────────
	     Dates in a written format
	──────────────────────────────
	One reading of `DD-MM-YYYY` everywhere a person writes a date's format: `{{date:…}}` in a snippet, and
	`TODAY("…")` and `NOW("…")` in formulas. The tokens are Moment.js's, which Obsidian's daily notes use.

	→ NOTE: a spreadsheet's own codes (`TEXT(A1, "dd-mm-yyyy")`, `sheets/format-code.ts`) are another language:
	  there `mm` is the month or the minutes by what stands beside it. Here case tells them apart (`MM`, `mm`).
*/

/** The tokens a format understands, longest first (Moment.js's names, which Obsidian's own dates use). */
const tokens = /\[([^\]]*)\]|YYYY|YY|MMMM|MMM|MM|M|DDDD|DD|D|dddd|ddd|HH|H|hh|h|mm|m|ss|s|A|a/g

/** Two digits. */
const pad = (n: number) => String(n).padStart(2, '0')

/**
 * A date written in a Moment-style format: `YYYY` `YY` `MMMM` `MMM` `MM` `M` `DD` `D` `dddd` `ddd` `HH` `H` `hh`
 * `h` `mm` `m` `ss` `s` `A` `a`, and `[text]` kept as written.
 * @example formatDate(new Date(2026, 11, 12, 9, 5), 'D MMMM YYYY, HH:mm', 'en') === '12 December 2026, 09:05'
 */
export function formatDate(date: Date, format: string, locale?: string): string {
	const name = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, options).format(date)
	const hours12 = date.getHours() % 12 || 12
	return format.replace(tokens, (token, literal: string | undefined) => {
		if (literal !== undefined) return literal
		switch (token) {
			case 'YYYY':
				return String(date.getFullYear())
			case 'YY':
				return pad(date.getFullYear() % 100)
			case 'MMMM':
				return name({ month: 'long' })
			case 'MMM':
				return name({ month: 'short' })
			case 'MM':
				return pad(date.getMonth() + 1)
			case 'M':
				return String(date.getMonth() + 1)
			case 'DD':
				return pad(date.getDate())
			case 'D':
				return String(date.getDate())
			case 'dddd':
				return name({ weekday: 'long' })
			case 'ddd':
				return name({ weekday: 'short' })
			case 'HH':
				return pad(date.getHours())
			case 'H':
				return String(date.getHours())
			case 'hh':
				return pad(hours12)
			case 'h':
				return String(hours12)
			case 'mm':
				return pad(date.getMinutes())
			case 'm':
				return String(date.getMinutes())
			case 'ss':
				return pad(date.getSeconds())
			case 's':
				return String(date.getSeconds())
			case 'A':
				return date.getHours() < 12 ? 'AM' : 'PM'
			case 'a':
				return date.getHours() < 12 ? 'am' : 'pm'
			default:
				// (`DDDD`, day of the year, isn't supported: kept as written rather than guessed.)
				return token
		}
	})
}

/** What each token is replaced by, or a `[literal]`, or anything else: how a format reads. */
export type FormatPart = { token: string } | { text: string }

/**
 * A format cut into its tokens and the text between them, for what must build a date from the parts itself
 * (a formula sent to Excel).
 * @example formatParts('D [of] MMMM') // [{ token: 'D' }, { text: ' of ' }, { token: 'MMMM' }]
 */
export function formatParts(format: string): FormatPart[] {
	const parts: FormatPart[] = []
	const addText = (text: string) => {
		const last = parts[parts.length - 1]
		if (!text) return
		if (last && 'text' in last) last.text += text
		else parts.push({ text })
	}
	let at = 0
	for (const match of format.matchAll(tokens)) {
		addText(format.slice(at, match.index))
		if (match[1] !== undefined) addText(match[1])
		else parts.push({ token: match[0] })
		at = match.index + match[0].length
	}
	addText(format.slice(at))
	return parts
}

/**
 * What's wrong with a format, for a place that can say so: letters that are no token (`dd-mm-yyyy`, a word
 * outside brackets), which `formatDate` would leave as written beside a date. Null when it reads whole.
 * (A lone `T` is let through: `YYYY-MM-DDTHH:mm` is how ISO writes a moment.)
 */
export function formatProblem(format: string): string | null {
	// (Literals go first: what's in brackets is never read.)
	const rest = format.replace(tokens, (token) => (token === 'DDDD' ? token : ' '))
	const unread = /\p{L}+/u.exec(rest.replace(/(?<!\p{L})T(?!\p{L})/gu, ' '))
	if (!unread) return null
	// A spreadsheet's spelling, `dd-mm-yyyy hh:mm`: the date's letters in capitals is what was meant.
	if (/^[dmyhs\P{L}]+$/u.test(format)) {
		// (Minutes stay small, as a spreadsheet tells them: after hours or before seconds. So do weekday names.)
		const meant = format.replace(/(?<!m|h[^a-z]*)m+(?!m|[^a-z]*s)|(?<!d)d{1,2}(?!d)|y+/g, (letters) => letters.toUpperCase())
		return `Write days, months and years in capitals: "${meant}".`
	}
	return `"${unread[0]}" isn’t part of a date’s format. Put words in square brackets: "[${unread[0]}]".`
}
