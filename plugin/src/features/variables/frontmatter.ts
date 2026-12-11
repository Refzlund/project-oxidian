import { isPlainObject } from '../../shared/frontmatter'
import { storedValue, type Result } from './expression'
import { variableKey } from './reference'

/**
 * Works out the new `variables` frontmatter object for a note. It mirrors the note's text and
 * nothing else: variables are assigned in the text, never in the frontmatter.
 *
 * - Every variable assigned in the text gets its value at the end of the note.
 * - A variable whose value is an error keeps whatever is stored.
 * - Anything else (e.g. variables added or changed by hand) is removed.
 *
 * Returns null when nothing needs to change.
 */
export function nextVariables(existing: unknown, finalValues: ReadonlyMap<string, Result>): Record<string, unknown> | null {
	// A `variables` property holding something else (text, a list) is the user's; never overwrite it.
	if (existing !== undefined && existing !== null && !isPlainObject(existing)) return null
	const current = isPlainObject(existing) ? existing : {}
	const next: Record<string, unknown> = {}

	for (const [name, result] of finalValues) {
		const key = variableKey(name)
		if ('value' in result) next[key] = storedValue(result.value)
		else if (key in current) next[key] = current[key]
	}

	const unchanged = isPlainObject(existing) && sameRecord(current, next)
	const nothingToStore = (existing === undefined || existing === null) && Object.keys(next).length === 0
	return unchanged || nothingToStore ? null : next
}

function sameRecord(a: Record<string, unknown>, b: Record<string, unknown>) {
	const keys = Object.keys(a)
	if (keys.length !== Object.keys(b).length) return false
	return keys.every((key) => key in b && JSON.stringify(a[key]) === JSON.stringify(b[key]))
}
