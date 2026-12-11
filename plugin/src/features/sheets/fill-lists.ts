/*
	──────────────────────────────
	    Lists a fill wraps round
	──────────────────────────────
	A cell matching a word of a list continues the list and wraps: the user's own lists (`Low, Medium,
	High`) first, then month and weekday names in eleven languages (`fill-names.ts`). Two or more cells set
	the step (`Mon, Wed` → `Fri`); one cell steps by one. A month may carry a year that runs on with it
	(`Dec 2026` → `Jan 2027`).

	Each new cell is written the way the source cell it repeats was: in its case (`JAN`, `Jan`, `jan`), its
	form (full or short, the list matched), and with or without the dot (`jan.` → `feb.`, but Danish `maj`,
	which is no abbreviation, never gets one).

	→ KEY: when a word is in several lists, the first list holding EVERY cell of the line wins: the user's
	  lists in their order; then, for a word typed with a dot, the languages that write it with one (`jan.`
	  is Danish, so May is `maj`); then the preferred languages, then the rest in `nameLanguages` order;
	  within a language full names before short ones, so `May` → `June` but `May, Jun` → `Jul`.
	→ GOTCHA: short names are common words in other languages (`ma`, `to`, `so`, `set`, `out`, `man`). One
	  cell only counts on as an abbreviation written without its dot when it is in a preferred language
	  (English unless the caller says otherwise); two cells, a full name, or a dot are evidence enough.
*/

import { integerStep, mod, unwrapCycle } from './fill-counting'
import type { Series } from './fill-series'
import { nameLanguages, nameLists, namePlaces, type NameList } from './fill-names'

/** What a fill needs to match lists. */
export interface ListOptions {
	/** The user's own lists, each one word per entry, tried before the built-in names. */
	lists?: readonly (readonly string[])[]
	/**
	 * Languages to read names in first (`['da', 'en']`), which are also the ones whose undotted short names
	 * count on from a single cell. `no` means Norwegian Bokmål; a region (`da-DK`) is read as its language.
	 * Defaults to English.
	 */
	languages?: readonly string[]
}

/** A list a line of cells can match: one of the user's, or a built-in name list. */
interface Cycle {
	words: readonly string[]
	/** Lower is tried first. */
	rank: number
	/** The built-in list behind it; none for the user's own. */
	names?: NameList
	/** Whether a single cell may count on as an undotted abbreviation of it. */
	preferred: boolean
}

/** A cell's word found in a list. */
interface Found {
	cycle: Cycle
	index: number
	/** A month's year written after it (`Jan 2026`), and what separates the two. */
	year?: { value: number; separator: string }
}

/** One cell's text, read for matching and for writing others the same way. */
interface Written {
	text: string
	/** The text before a trailing year, if it has one (`Jan.` of `Jan. 2026`). */
	head?: { text: string; separator: string; year: number }
}

/** How a user cased a word: kept on the words written after it. */
type Casing = 'upper' | 'lower' | 'title' | 'as-is'

/** A trailing four-digit year after a word: `Jan 2026`, `Jan-2026`, `jan./2026`. */
const yearTail = /^(.*\S)(\s+|\s*[-/]\s*)(\d{4})$/s

/**
 * The series a line of texts continues as a list (theirs or month and day names), or null when no single
 * list holds them all with an even step.
 */
export function listSeries(texts: readonly string[], options: ListOptions = {}): Series | null {
	const custom = customIndex(options.lists ?? [])
	const named = namedCycles(preferredLanguages(options.languages))

	const written: Written[] = texts.map((text) => {
		const tail = yearTail.exec(text)
		return tail ? { text, head: { text: tail[1], separator: tail[2], year: Number(tail[3]) } } : { text }
	})
	const found = written.map((cell) => findAll(cell, custom, named))
	const single = texts.length === 1

	// The candidates of the first cell, best first: the first one every other cell also has wins.
	const firstDotted = typedWord(found[0][0], written[0]).endsWith('.')
	const candidates = [...found[0]].sort((a, b) => preference(a, firstDotted) - preference(b, firstDotted))
	for (const candidate of candidates) {
		const line: Found[] = []
		for (const cellFound of found) {
			const match = cellFound.find((f) => f.cycle === candidate.cycle && !f.year === !candidate.year)
			if (!match) break
			line.push(match)
		}
		if (line.length !== texts.length) continue
		if (single && !singleCellCounts(candidate, written[0])) continue
		const series = seriesAlong(candidate.cycle, line, written)
		if (series) return series
	}
	return null
}

/**
 * Where a candidate list ranks for a line (lower first): the user's lists, then (for a word typed with a
 * dot) the languages that write it with one, so `jan.` reads as Danish (`maj`) rather than English (`may`);
 * then by language preference and form.
 */
function preference(found: Found, dotted: boolean): number {
	const names = found.cycle.names
	const dotMiss = dotted && names && !names.dotted[found.index] ? 1 : 0
	// The user’s lists rank below zero, so they come first whatever the dot says.
	return dotMiss * 1e4 + found.cycle.rank
}

/** The word a cell typed for a list: without the year after it when it was found with one. */
function typedWord(found: Found | undefined, cell: Written): string {
	return (found?.year ? cell.head!.text : cell.text).trim()
}

/**
 * The user's lists as cycles, found by their words' lower case: blanks dropped, any list of fewer than two
 * words left out, and a word repeated in a list found at its first place.
 */
function customIndex(lists: readonly (readonly string[])[]): Map<string, Found[]> {
	const index = new Map<string, Found[]>()
	const kept = lists.map((list) => list.map((word) => word.trim()).filter(Boolean)).filter((words) => words.length > 1)
	kept.forEach((words, i) => {
		const cycle: Cycle = { words, rank: i - kept.length, preferred: true }
		words.forEach((word, at) => {
			const key = word.toLowerCase()
			const found = index.get(key) ?? []
			if (!found.some((f) => f.cycle === cycle)) found.push({ cycle, index: at })
			index.set(key, found)
		})
	})
	return index
}

/** Every built-in name list as a cycle, ranked by language preference, then by its order within the language. */
function namedCycles(preferred: readonly string[]): Map<NameList, Cycle> {
	return new Map(
		nameLists().map((names) => {
			const at = preferred.indexOf(names.language)
			const languageRank = at >= 0 ? at : preferred.length + nameLanguages.indexOf(names.language)
			return [names, { words: names.words, rank: languageRank * 16 + names.order, names, preferred: at >= 0 }]
		})
	)
}

/** The languages asked for, as name languages (`no` → `nb`, `da-DK` → `da`); English when none are given. */
function preferredLanguages(languages: readonly string[] | undefined): string[] {
	if (!languages?.length) return ['en']
	return languages.map((tag) => {
		const base = tag.toLowerCase().split(/[-_]/)[0]
		return base === 'no' || base === 'nn' ? 'nb' : base
	})
}

/** Where a cell's text is found: whole in any list, or as a month before a year. */
function findAll(cell: Written, custom: ReadonlyMap<string, readonly Found[]>, named: ReadonlyMap<NameList, Cycle>): Found[] {
	const found: Found[] = [...(custom.get(cell.text.trim().toLowerCase()) ?? [])]
	found.push(...namesFound(cell.text, named))
	if (cell.head) {
		const { text, separator, year } = cell.head
		for (const f of namesFound(text, named)) if (f.cycle.names?.kind === 'month') found.push({ ...f, year: { value: year, separator } })
	}
	return found
}

/** The built-in lists a word is in (a map lookup, so a fill stays linear in its cells). */
function namesFound(text: string, named: ReadonlyMap<NameList, Cycle>): Found[] {
	return namePlaces(text.trim()).map((place) => ({ cycle: named.get(place.list)!, index: place.index }))
}

/** Whether one cell on its own counts on in a list (see the GOTCHA above). */
function singleCellCounts(found: Found, cell: Written): boolean {
	const names = found.cycle.names
	if (!names || found.cycle.preferred || names.width === 'long' || !names.abbreviated[found.index]) return true
	return typedWord(found, cell).endsWith('.')
}

/** The series of a line found in one list: wrapping round it, or running on through the years. */
function seriesAlong(cycle: Cycle, line: readonly Found[], written: readonly Written[]): Series | null {
	const size = cycle.words.length
	const dated = line[0].year !== undefined
	const run = dated ? line.map((f) => f.year!.value * size + f.index) : unwrapCycle(line.map((f) => f.index), size)
	const step = integerStep(run)
	if (step === null) return null
	const writers = line.map((f, i) => writerFor(cycle, f, written[i]))
	return (k) => writers[mod(k, writers.length)](run[0] + step * k)
}

/** Writes any place in a list (counted on through the years when dated) the way one source cell is written. */
function writerFor(cycle: Cycle, found: Found, cell: Written): (place: number) => string {
	const size = cycle.words.length
	const typed = typedWord(found, cell)
	const exact = typed === cycle.words[found.index]
	const casing = casingOf(typed)
	const dotted = typed.endsWith('.')
	const names = cycle.names
	return (place) => {
		const index = mod(place, size)
		const base = cycle.words[index]
		let word = exact && !names ? base : withCasing(base, casing)
		if (names && dotted && names.abbreviated[index]) word += '.'
		if (!found.year) return word
		return `${word}${found.year.separator}${String(Math.floor(place / size)).padStart(4, '0')}`
	}
}

/** How a word is cased: all capitals, all small, a capital then small, or anything else (left as the list has it). */
function casingOf(text: string): Casing {
	const letters = text.replace(/[^\p{L}]/gu, '')
	if (!letters || letters.toUpperCase() === letters.toLowerCase()) return 'as-is'
	if (letters === letters.toUpperCase() && letters.length > 1) return 'upper'
	if (letters === letters.toLowerCase()) return 'lower'
	if (letters[0] === letters[0].toUpperCase() && letters.slice(1) === letters.slice(1).toLowerCase()) return 'title'
	return 'as-is'
}

/** A word put in a casing. */
function withCasing(word: string, casing: Casing): string {
	if (casing === 'upper') return word.toUpperCase()
	if (casing === 'lower') return word.toLowerCase()
	if (casing === 'title') return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()
	return word
}
