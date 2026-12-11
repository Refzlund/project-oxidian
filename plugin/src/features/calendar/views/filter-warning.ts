/*
	──────────────────────────────
	   Filters that hide repeats
	──────────────────────────────
	A base's filters and limit run BEFORE a view sees its notes. A filter such as `Start >= today()`
	drops a weekly event that started last year, though it repeats next week; a limit drops whatever
	sorts last. The views say so in one line, so a missing event is never a mystery.

	→ A filter is a string in Bases' formula language, or `and`/`or`/`not` lists of them. Only a
	  COMPARISON on a start property (any name in the view's Start list) (or a date function applied to it) can hide repetitions; `Start.isEmpty()`
	  and `file.inFolder(…)` cannot, so they don't warn.
*/

/** What the view could read about its base's filters. */
export interface FilterSource {
	/** The base's own `filters` (from the `.base` file), when it could be read. */
	baseFilters?: unknown
	/** This view's own `filters`. */
	viewFilters?: unknown
	/** This view's `limit`. */
	limit?: unknown
	/** The view's Start list (the names its starts are read from); `['Start']` when absent. */
	startNames?: readonly string[]
}

/**
 * @description A property name written any of the ways Bases accepts, any capitals: `note["Start Date"]` always;
 * a one-word name also bare or as `note.Start`. A one-word name followed by another word (`Start Date`) isn't it.
 */
function propertyPattern(name: string): RegExp {
	const escaped = name.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
	const bracket = `note\\[\\s*["']${escaped}["']\\s*\\]`
	if (/\s/.test(name.trim())) return new RegExp(bracket, 'i')
	return new RegExp(`(?:^|[^\\w."'])(?:note\\.)?${escaped}\\b(?!\\s+\\w)|${bracket}`, 'i')
}
/** A comparison, or a date function that only makes sense against a date. */
const comparison = /[<>]=?|==|!=|\b(?:today|now|date|dateBefore|dateAfter|dateOnly|isBefore|isAfter)\s*\(/i

/**
 * @description The filter strings in a Bases filter, however deeply nested.
 * @param filter - a string, or `{and|or|not: [...]}`, or anything unreadable (ignored)
 */
export function filterStrings(filter: unknown): string[] {
	if (typeof filter === 'string') return [filter]
	if (!filter || typeof filter !== 'object') return []
	const out: string[] = []
	for (const key of ['and', 'or', 'not'] as const) {
		const list = (filter as Record<string, unknown>)[key]
		if (Array.isArray(list)) for (const item of list) out.push(...filterStrings(item))
	}
	return out
}

/** The first filter string that compares any of the start names, or null. */
export function startComparison(filter: unknown, startNames: readonly string[] = ['Start']): string | null {
	const patterns = startNames.map(propertyPattern)
	return filterStrings(filter).find((f) => comparison.test(f) && patterns.some((p) => p.test(f))) ?? null
}

/**
 * @description The warning line a view shows above the calendar, or null when nothing can hide events.
 * @param source - the filters and limit the view could read
 */
export function filterWarning(source: FilterSource): string | null {
	const parts: string[] = []
	const found = startComparison(source.viewFilters, source.startNames) ?? startComparison(source.baseFilters, source.startNames)
	if (found) parts.push(`The filter "${found.trim()}" hides repeating events that started before it.`)
	const limit = typeof source.limit === 'number' ? source.limit : typeof source.limit === 'string' ? Number(source.limit) : NaN
	if (Number.isFinite(limit) && limit > 0) parts.push(`The limit of ${limit} results can leave events out.`)
	return parts.length ? parts.join(' ') : null
}

/**
 * @description The line a view shows when its Start list reads names the vault's list doesn't. Reminders, the
 * phone and its widgets read the vault's list, so without the line an event this view shows would silently
 * never ring. Null when the vault's list covers the view's.
 * @param viewStart - the view's Start list (its own names, then the vault's, then `Start`)
 * @param vaultStart - the vault's Start list
 */
export function vaultListWarning(viewStart: readonly string[], vaultStart: readonly string[]): string | null {
	const known = new Set(vaultStart.map((n) => n.toLowerCase()))
	const extra = viewStart.filter((n) => !known.has(n.toLowerCase()))
	if (!extra.length) return null
	const quoted = extra.map((n) => `"${n}"`).join(', ')
	return `Reminders and the phone don't read ${quoted}: add it under Settings → Project Oxidian → Calendar → Property names.`
}
