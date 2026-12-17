/*
	──────────────────────────────
	  Moving off Calendar Bases
	──────────────────────────────
	What "Convert calendar properties" and "Set up calendar base" change, worked
	out before anything is written, so the person sees every change first.
	Pure; migrate/index.ts does the writing.

	→ Only notes in the `Calendar/` folder are converted (Arthur's decision),
	  not every note the old base showed (it had no filter: the whole vault).
*/

import { LEGACY_VIEW_TYPES } from '../views/view-type-migration'

/** The old Calendar Bases names and the fixed names they become. */
export const RENAMES: readonly { from: string; to: string }[] = [
	{ from: 'Start Date', to: 'Start' },
	{ from: 'End Date', to: 'End' }
]

/** The folder whose notes are converted. */
export const CONVERT_FOLDER = 'Calendar'

/** One property renamed in one note. */
export interface Rename {
	/** The key as the note writes it (any capitals). */
	from: string
	to: string
	/** The value, shown in the list (unchanged by the rename). */
	value: unknown
}

/** The changes to one note. */
export interface NoteConversion {
	path: string
	renames: Rename[]
	/** Why a property was left alone (the new name is already there), shown beside it. */
	skipped: string[]
}

/**
 * @description The renames for one note.
 * @param path - the note's path (only notes inside `Calendar/` are considered)
 * @param frontmatter - its properties
 * @returns null when nothing in it needs converting
 */
export function planNote(path: string, frontmatter: Record<string, unknown> | undefined): NoteConversion | null {
	if (!frontmatter || !path.toLowerCase().startsWith(`${CONVERT_FOLDER.toLowerCase()}/`)) return null
	const keys = Object.keys(frontmatter)
	const find = (name: string) => keys.find((k) => k.toLowerCase() === name.toLowerCase())
	const renames: Rename[] = []
	const skipped: string[] = []
	for (const { from, to } of RENAMES) {
		const key = find(from)
		if (key === undefined) continue
		if (find(to) !== undefined) skipped.push(`${key}: the note already has ${to}`)
		else renames.push({ from: key, to, value: frontmatter[key] })
	}
	return renames.length || skipped.length ? { path, renames, skipped } : null
}

/**
 * @description Renames keys in place, keeping their order (the frontmatter object is what gets written back).
 * @param frontmatter - the object `processFrontMatter` hands over
 * @param renames - from → to; a `from` the note no longer has, or a `to` it already has, is skipped
 * @returns the renames actually made
 */
export function renameKeys(frontmatter: Record<string, unknown>, renames: readonly { from: string; to: string }[]): { from: string; to: string }[] {
	const done: { from: string; to: string }[] = []
	const entries = Object.entries(frontmatter)
	const has = (name: string) => entries.some(([k]) => k.toLowerCase() === name.toLowerCase())
	const next = entries.map(([key, value]): [string, unknown] => {
		const rename = renames.find((r) => r.from === key)
		if (!rename || has(rename.to)) return [key, value]
		done.push({ from: key, to: rename.to })
		return [rename.to, value]
	})
	if (!done.length) return done
	for (const key of Object.keys(frontmatter)) delete frontmatter[key]
	for (const [key, value] of next) frontmatter[key] = value
	return done
}

/** The view added to the base: one Calendar, which switches between its layouts (`views/` registers it). */
export const CALENDAR_VIEW = { type: 'oxidian-calendar', name: 'Calendar' } as const

/** Types that already make the base a calendar: Calendar, and the three views it replaced. */
const CALENDAR_TYPES = new Set<string>([CALENDAR_VIEW.type, ...Object.keys(LEGACY_VIEW_TYPES)])

/** The base's filter with the standard names: notes in `Calendar/` that have `Start` (the Ink folder is inside it). */
export const BASE_FILTERS = ['file.inFolder("Calendar")', 'file.hasProperty("Start")'] as const

/**
 * @description The filter that keeps notes having a start: one `hasProperty` per name in the vault's Start list.
 * → GOTCHA: a lone `hasProperty("Start")` hides every note that keeps its start in an alias such as `Start Date`.
 */
export function startFilter(startNames: readonly string[]): string | { or: string[] } {
	const each = startNames.map((n) => `file.hasProperty(${JSON.stringify(n)})`)
	return each.length === 1 ? each[0] : { or: each }
}

/**
 * @description The calendar base with the new filter and views added, everything else kept.
 * @param base - the `.base` file as YAML parsed it (null or empty for a new file)
 * @param startNames - the vault's Start list (`propertyNames(settings.propertyNames).start`)
 * @returns the new contents, and what changed (empty when it was already set up)
 */
export function setUpBase(base: unknown, startNames: readonly string[] = ['Start']): { base: Record<string, unknown>; changes: string[] } {
	const next: Record<string, unknown> = base && typeof base === 'object' && !Array.isArray(base) ? { ...(base as Record<string, unknown>) } : {}
	const changes: string[] = []

	const filters = next.filters
	const present = filterStrings(filters)
	const start = startFilter(startNames)
	const startStrings = typeof start === 'string' ? [start] : start.or
	const missing: (string | { or: string[] })[] = []
	if (!present.includes(BASE_FILTERS[0])) missing.push(BASE_FILTERS[0])
	if (!startStrings.every((s) => present.includes(s))) missing.push(start)
	if (missing.length) {
		if (filters === undefined || filters === null) next.filters = { and: [...missing] }
		else if (isRecord(filters) && Array.isArray(filters.and)) {
			// An older start filter (`hasProperty("Start")`, or an `or` of them) is REPLACED, not kept beside the
			// new one: inside the same `and` it would still hide the notes the new list reads.
			const kept = missing.includes(start) ? filters.and.filter((f) => !isStartFilter(f, startNames)) : filters.and
			next.filters = { ...filters, and: [...kept, ...missing] }
		}
		// Any other filter (an `or`, a single expression) is kept whole, inside an `and` with the new ones.
		else next.filters = { and: [filters, ...missing] }
		changes.push(`Filter: ${missing.map((m) => (typeof m === 'string' ? m : m.or.join(' or '))).join(' and ')}`)
	}

	const views = Array.isArray(next.views) ? [...next.views] : []
	if (!views.some((v) => isRecord(v) && CALENDAR_TYPES.has(v.type as string))) {
		views.push({ type: CALENDAR_VIEW.type, name: uniqueName(views, CALENDAR_VIEW.name) })
		changes.push(`View: ${CALENDAR_VIEW.name}`)
	}
	next.views = views
	return { base: next, changes }
}

/** True for a filter that only asks for a start: `file.hasProperty("<a Start name>")`, or an `or` of only those. */
function isStartFilter(filter: unknown, startNames: readonly string[]): boolean {
	const wanted = new Set(startNames.map((n) => n.toLowerCase()))
	const one = (f: unknown) => {
		const m = typeof f === 'string' ? /^\s*file\.hasProperty\(\s*["']([^"']+)["']\s*\)\s*$/.exec(f) : null
		return !!m && wanted.has(m[1].toLowerCase())
	}
	if (one(filter)) return true
	return isRecord(filter) && Object.keys(filter).length === 1 && Array.isArray(filter.or) && filter.or.length > 0 && filter.or.every(one)
}

/** Every filter expression written as a string anywhere in a base's filters. */
function filterStrings(filters: unknown): string[] {
	if (typeof filters === 'string') return [filters.trim()]
	if (Array.isArray(filters)) return filters.flatMap(filterStrings)
	if (isRecord(filters)) return Object.values(filters).flatMap(filterStrings)
	return []
}

/** A view name the base doesn't use yet ("Month", else "Month 2", …). */
function uniqueName(views: unknown[], name: string): string {
	const taken = new Set(views.map((v) => (isRecord(v) && typeof v.name === 'string' ? v.name.toLowerCase() : '')))
	if (!taken.has(name.toLowerCase())) return name
	for (let n = 2; ; n++) if (!taken.has(`${name} ${n}`.toLowerCase())) return `${name} ${n}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}
