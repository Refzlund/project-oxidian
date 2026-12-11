/*
	──────────────────────────────
	   Month and day names (Intl)
	──────────────────────────────
	The month and weekday names a fill continues, in the languages it knows, read from the system's own
	`Intl.DateTimeFormat` rather than typed in here, so they read as the device writes them.

	Each language gives up to four lists of each kind: full and short names, each as written on their own
	(`{ month: 'short' }`: German `Mär`) and inside a date (`{ day, month: 'short' }`: German `März`, `Sept.`).
	A list that repeats an earlier one is dropped, and so is one holding digits (Finnish writes its short
	months in a date as `1.`–`12.`).

	→ KEY: words are kept WITHOUT their trailing dot. Whether a fill writes a dot is decided per cell from what
	  the user typed (see `fill-lists.ts`), and `abbreviated` says which words take one.
	→ GOTCHA: an engine without a language's data falls back to another language's names, which would put a
	  second English list under "fi"; `supportedLocalesOf` keeps such a language out instead.
	→ NOTE: the names differ a little between ICU versions (Bun writes German `Mär`, some engines `März`);
	  whatever the device has is what a fill reads and writes.
*/

/** The languages fills know month and day names in, in the order they are tried when nothing says otherwise. */
export const nameLanguages = ['en', 'da', 'nb', 'sv', 'de', 'fr', 'es', 'it', 'nl', 'pt', 'fi'] as const

/** A language fills know names in. */
export type NameLanguage = (typeof nameLanguages)[number]

/** One list of names a fill wraps round: the months or the weekdays of one language, in one form. */
export interface NameList {
	language: NameLanguage
	kind: 'month' | 'weekday'
	/** Full names (`January`) or abbreviations (`Jan`). */
	width: 'long' | 'short'
	/** The names, January (Sunday) first, as Intl writes them less any trailing dot. */
	words: readonly string[]
	/** Per word: an abbreviation (it differs from the full name), so a user writing dots gets one on it. */
	abbreviated: readonly boolean[]
	/** Per word: Intl writes it with a dot (Danish `jan.`, not English `Jan`), which a dotted cell prefers. */
	dotted: readonly boolean[]
	/** The list's place in the order lists are tried within its language: full before short, months before weekdays. */
	order: number
}

/** A name's place: the list it is in and where. */
export interface NamePlace {
	list: NameList
	index: number
}

/** The name lists, built once on first use (about 900 Intl calls). */
let built: readonly NameList[] | null = null

/** Every name's places by `nameKey`, built with the lists. */
let byKey: ReadonlyMap<string, readonly NamePlace[]> | null = null

/** Every name list, language by language in `nameLanguages` order. */
export function nameLists(): readonly NameList[] {
	built ??= nameLanguages.flatMap(listsOf)
	return built
}

/** The lists a name is in, and where in each (none for a word that is no name). */
export function namePlaces(text: string): readonly NamePlace[] {
	if (!byKey) {
		const index = new Map<string, NamePlace[]>()
		for (const list of nameLists()) {
			list.words.forEach((word, i) => {
				const key = nameKey(word)
				const places = index.get(key)
				if (places) places.push({ list, index: i })
				else index.set(key, [{ list, index: i }])
			})
		}
		byKey = index
	}
	return byKey.get(nameKey(text)) ?? []
}

/**
 * The key a name is matched by: lower case, Unicode-composed (`ä` typed as `a` + `¨` matches), with one
 * trailing dot dropped (`Jan.` and `jan` are one name).
 */
export function nameKey(text: string): string {
	return text.normalize('NFC').toLowerCase().replace(/\.$/, '')
}

/** A language's lists: months then weekdays, full then short, alone then in a date. */
function listsOf(language: NameLanguage): NameList[] {
	if (!Intl.DateTimeFormat.supportedLocalesOf([language]).length) return []
	const lists: NameList[] = []
	for (const kind of ['month', 'weekday'] as const) {
		const full = namesOf(language, kind, 'long', false)
		const candidates: [NameList['width'], string[]][] = [
			['long', full],
			['short', namesOf(language, kind, 'short', false)],
			['long', namesOf(language, kind, 'long', true)],
			['short', namesOf(language, kind, 'short', true)]
		]
		const seen = new Set<string>()
		for (const [width, raw] of candidates) {
			const words = raw.map((word) => word.normalize('NFC').replace(/\.$/, ''))
			const keys = words.map(nameKey)
			const signature = keys.join('|')
			// A repeat of a list already made, digits for names, or two names alike can't be wrapped round.
			if (seen.has(signature) || keys.some((key) => !key || /\d/.test(key)) || new Set(keys).size !== keys.length) continue
			seen.add(signature)
			const abbreviated = keys.map((key, i) => key !== nameKey(full[i]))
			const dotted = raw.map((word) => word.endsWith('.'))
			lists.push({ language, kind, width, words, abbreviated, dotted, order: lists.length })
		}
	}
	return lists
}

/**
 * The twelve month (or seven weekday, Sunday first) names of a language, as Intl writes them alone or as
 * part of a date. Read in UTC, so the device's time zone can't move a date into the next day.
 */
function namesOf(language: NameLanguage, kind: NameList['kind'], width: 'long' | 'short', inDate: boolean): string[] {
	const options: Intl.DateTimeFormatOptions = kind === 'month' ? { month: width } : { weekday: width }
	const format = new Intl.DateTimeFormat(language, inDate ? { ...options, day: 'numeric', month: options.month ?? 'long', timeZone: 'UTC' } : { ...options, timeZone: 'UTC' })
	// 2026-02-01 is a Sunday; the 15th keeps every month's date clear of any edge.
	const dates = kind === 'month' ? Array.from({ length: 12 }, (_, i) => Date.UTC(2026, i, 15)) : Array.from({ length: 7 }, (_, i) => Date.UTC(2026, 1, 1 + i))
	return dates.map((date) => format.formatToParts(date).find((part) => part.type === kind)?.value ?? '')
}
