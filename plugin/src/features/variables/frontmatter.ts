import { isPlainObject } from '../../shared/frontmatter'
import { isRich } from '../math/value'
import { storedValue, type Result } from './expression'
import { variableKey } from './reference'
import { exactEntry } from './saved-values'

/** A note's two saved properties as they are, straight from its frontmatter. */
export interface StoredVariables {
	/** The `variables` property. */
	variables: unknown
	/** The `variables exact` property (`saved-values.ts`). */
	exact: unknown
}

/** What a note's two saved properties should become. An empty map removes the property; null leaves it as it is. */
export interface SavedVariables {
	/** The new `variables`: each variable's plain value; null when it hasn't changed. */
	variables: Record<string, unknown> | null
	/**
	 * The new `variables exact`: the full form of each variable `variables` can't hold. Null when it hasn't
	 * changed, or when the property holds something other than a map, which is the user's.
	 */
	exact: Record<string, unknown> | null
}

/**
 * Works out a note's new `variables` and `variables exact`. They mirror the note's text and nothing else:
 * variables are assigned in the text, never in the frontmatter.
 *
 * - Every variable assigned in the text gets its value at the end of the note, plus an exact entry
 *   where `variables` can't hold it (`exactEntry`).
 * - A variable whose value is an error, or still pending, keeps whatever is stored in both properties.
 * - Anything else (e.g. variables added or changed by hand) is removed.
 *
 * @param stored - both properties as the note has them now
 * @param finalValues - each variable's result at the end of the note
 * @returns null when nothing needs to change, or when `variables` holds something other than a map (the
 *   user's; neither property is touched then)
 */
export function nextVariables(stored: StoredVariables, finalValues: ReadonlyMap<string, Result>): SavedVariables | null {
	const { variables: existing, exact: existingExact } = stored
	if (existing !== undefined && existing !== null && !isPlainObject(existing)) return null
	const current = isPlainObject(existing) ? existing : {}
	const exactIsOurs = existingExact === undefined || existingExact === null || isPlainObject(existingExact)
	const currentExact = isPlainObject(existingExact) ? existingExact : {}
	const next: Record<string, unknown> = {}
	const nextExact: Record<string, unknown> = {}

	for (const [name, result] of finalValues) {
		const key = variableKey(name)
		if ('value' in result) {
			const entry = exactEntry(result.value)
			next[key] = keptOlderText(current[key], currentExact[key], result.value, entry) ? current[key] : storedValue(result.value)
			if (entry !== undefined) nextExact[key] = entry
		} else {
			// The pair is kept together, so the exact entry still matches the plain one it was saved with.
			if (key in current) next[key] = current[key]
			if (key in currentExact) nextExact[key] = currentExact[key]
		}
	}

	const variablesUnchanged = isPlainObject(existing) ? sameRecord(current, next) : Object.keys(next).length === 0
	const exactUnchanged = !exactIsOurs || sameRecord(currentExact, nextExact)
	if (variablesUnchanged && exactUnchanged) return null
	return { variables: variablesUnchanged ? null : next, exact: exactUnchanged ? null : nextExact }
}

/**
 * Whether a quantity's `variables` entry is left as the text an older Oxidian wrote (`'5 km'`, where this
 * version writes 5): when the `variables exact` entry already holds this very value, a newer device wrote
 * both and an older one has since rewritten the plain entry as text. Writing 5 again would start the two
 * rewriting each other's save on every sync for as long as both run ([[Unit conversions]], mixed plugin
 * versions). The text stays until the value changes; other notes read it as the text it is, as the older
 * version does. A first save, with no exact entry yet, still writes the number (Math Q6).
 */
function keptOlderText(stored: unknown, storedExact: unknown, value: unknown, entry: string | undefined): boolean {
	return typeof stored === 'string' && entry !== undefined && storedExact === entry && isRich(value) && value.kind === 'quantity'
}

function sameRecord(a: Record<string, unknown>, b: Record<string, unknown>) {
	const keys = Object.keys(a)
	if (keys.length !== Object.keys(b).length) return false
	return keys.every((key) => key in b && JSON.stringify(a[key]) === JSON.stringify(b[key]))
}
