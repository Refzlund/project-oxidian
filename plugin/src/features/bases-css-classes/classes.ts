/*
	──────────────────────────────
	   A base's `cssclasses`
	──────────────────────────────
	Reads the classes a base asks for from Obsidian's own in-memory copy of the base (its "query"), so a change
	made in the Bases toolbar shows at once, and a ```base code block works as well as a `.base` file.

	→ KEY: Obsidian keeps keys it doesn't know and writes them back whenever it saves the base (read in the 1.15.1
	  bundle): top-level ones in `query.unrecognizedData`, which `getSerializable()` starts from; a view's in
	  `view.data`, which `serialize()` copies back for every key the view object doesn't own. So `cssclasses`
	  survives sorting a column, adding a view or any other change made in the Bases UI.
	→ GOTCHA: both are Obsidian internals, not API. If they change, a base simply gets no classes.
*/

/** A base as Obsidian holds it in memory (its internal `query`): only what this reads. */
export interface BaseQuery {
	/** The base's top-level keys Obsidian doesn't use itself, as written. */
	unrecognizedData?: Record<string, unknown>
	/** The view called `name`, or null when there is none. */
	getViewConfig?(name: string): BaseViewConfig | null | undefined
}

/** One view of a base as Obsidian holds it (`BasesViewConfig`): only what this reads. */
export interface BaseViewConfig {
	/** The view's keys Obsidian doesn't use itself (its options, and anything else written there). */
	getAll?(): Record<string, unknown>
}

/**
 * @description The classes one set of keys asks for, read as Obsidian reads a note's `cssclasses`: the key matched
 *   in any letter case, a single string taken as one class, a list's strings each one class, each trimmed, and a
 *   class that is empty or holds a space left out (Obsidian 1.15.1, its `cssclasses` reader).
 * @param keys - a base's top-level keys or one view's keys; anything else (null, a list) asks for nothing
 * @returns the classes in the order written, possibly with repeats
 */
export function cssClassesOf(keys: unknown): string[] {
	if (!keys || typeof keys !== 'object' || Array.isArray(keys)) return []
	const key = Object.keys(keys).find((name) => /^cssclasses$/i.test(name))
	if (key === undefined) return []

	const value = (keys as Record<string, unknown>)[key]
	const written = typeof value === 'string' ? [value] : Array.isArray(value) ? value.filter((item) => typeof item === 'string') : []
	return written.map((name) => name.trim()).filter((name) => name !== '' && !name.includes(' '))
}

/**
 * @description The classes a base shows with while `viewName` is the view on screen: its top-level `cssclasses`,
 *   then that view's own, each class once.
 * @param query - the base as Obsidian holds it; null when the base couldn't be read (shows with no classes)
 * @param viewName - the view on screen; a name the base has no view for adds nothing
 * @returns the classes, in the order written, without repeats
 * @example
 *   // cssclasses: [anime-wall]   views: [{ name: Wall, cssclasses: wall-cards }]
 *   baseCssClasses(query, 'Wall') // ['anime-wall', 'wall-cards']
 */
export function baseCssClasses(query: BaseQuery | null | undefined, viewName: string): string[] {
	if (!query) return []
	const view = viewName ? query.getViewConfig?.(viewName) : null
	return [...new Set([...cssClassesOf(query.unrecognizedData), ...cssClassesOf(view?.getAll?.())])]
}
