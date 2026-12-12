import { isPlainObject } from '../../shared/frontmatter'
import { storedValue, type Result } from './expression'
import { variableKey } from './reference'
import { differsOnlyByStamp, savedByOlderVersion, stampRates, yieldsToNewerRates } from './older-saves'
import { exactEntry } from './saved-values'

/** A note's two saved properties as they are, straight from its frontmatter. */
export interface StoredVariables {
	/** The `variables` property. */
	variables: unknown
	/** The `variables exact` property (`saved-values.ts`). */
	exact: unknown
}

/** How a save treats what other devices saved. */
export interface SaveOptions {
	/**
	 * Replace what an older Oxidian saved (`"5 km"` as text, `TODAY()` as its serial) with this version's form, where a
	 * save otherwise leaves it alone (`older-saves.ts` `savedByOlderVersion`). Only **Save variables again** asks for
	 * this (`save-again.ts`): it is the person's own request to bring every note up to date. Saves from newer
	 * devices (currency rates of another day) are still left alone.
	 */
	readonly upgradeOlderSaves?: boolean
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
 * - A variable whose value is an error, or still pending, keeps whatever is stored in both properties, as
 *   does one whose stored entries another device saved and that mean the same (`older-saves.ts`). That
 *   reads this device's currency rates, and may ask for newer ones (`yieldsToNewerRates`).
 * - Anything else (e.g. variables added or changed by hand) is removed.
 *
 * @param stored - both properties as the note has them now
 * @param finalValues - each variable's result at the end of the note
 * @param options - whether an older version's saves are replaced too (`SaveOptions`)
 * @param written - each variable's assignment text, by name, so an older version's answer to the same text can be
 *   told (`older-saves.ts` `savedByOlderVersion`); a variable with none is judged by its value alone
 * @returns null when nothing needs to change, or when `variables` holds something other than a map (the
 *   user's; neither property is touched then)
 */
export function nextVariables(
	stored: StoredVariables,
	finalValues: ReadonlyMap<string, Result>,
	options: SaveOptions = {},
	written: ReadonlyMap<string, string> = new Map()
): SavedVariables | null {
	const { variables: existing, exact: existingExact } = stored
	if (existing !== undefined && existing !== null && !isPlainObject(existing)) return null
	const current = isPlainObject(existing) ? existing : {}
	const exactIsOurs = existingExact === undefined || existingExact === null || isPlainObject(existingExact)
	const currentExact = isPlainObject(existingExact) ? existingExact : {}
	const next: Record<string, unknown> = {}
	const nextExact: Record<string, unknown> = {}

	for (const [name, result] of finalValues) {
		const key = variableKey(name)
		const entry = 'value' in result ? stampRates(exactEntry(result.value), result.value) : undefined
		const otherDevice =
			'value' in result &&
			((!options.upgradeOlderSaves && savedByOlderVersion(current[key], result.value, written.get(name))) ||
				yieldsToNewerRates(currentExact[key], result.value) ||
				differsOnlyByStamp(currentExact[key], entry))
		if ('value' in result && !otherDevice) {
			next[key] = storedValue(result.value)
			if (entry !== undefined) nextExact[key] = entry
		} else {
			// An error, a pending value, or another device's save that means the same (`older-saves.ts`): the pair
			// is kept together, so the exact entry still matches the plain one it was saved with.
			if (key in current) next[key] = current[key]
			if (key in currentExact) nextExact[key] = currentExact[key]
		}
	}

	const variablesUnchanged = isPlainObject(existing) ? sameRecord(current, next) : Object.keys(next).length === 0
	const exactUnchanged = !exactIsOurs || sameRecord(currentExact, nextExact)
	if (variablesUnchanged && exactUnchanged) return null
	return { variables: variablesUnchanged ? null : next, exact: exactUnchanged ? null : nextExact }
}

function sameRecord(a: Record<string, unknown>, b: Record<string, unknown>) {
	const keys = Object.keys(a)
	if (keys.length !== Object.keys(b).length) return false
	return keys.every((key) => key in b && JSON.stringify(a[key]) === JSON.stringify(b[key]))
}
