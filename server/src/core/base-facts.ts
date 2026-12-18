import { parse, YAMLError } from 'yaml';
import { extensionOf } from '@oxidian/paths';
import { EMPTY_FACTS, type FileFacts } from '@oxidian/protocol';

/*
	──────────────────────────────
	     A base's facts
	──────────────────────────────
	An Obsidian base (`*.base`) is YAML. The Worker reads its top-level `filters`, `views`, `formulas` and
	`properties` into facts at upload, so a subscription (`file.ext == "base"`, props ["filters", "views"]) gets
	each base's views as JSON and the phone needs no YAML parser. Stored apart from a note's facts
	(`files.base_facts`, read only by subscriptions), so sharing rules never see them.

	→ KEY: the stored text is FileFacts JSON, or `{"error": …}` when the base couldn't be read; either way it
	  names the content hash it was read from (`files.base_hash`), so a later upload or a backfill can tell it's stale.
*/

/** The top-level keys of a base kept as its facts' properties: what a view needs, nothing of Obsidian's own state. */
export const BASE_KEYS = ['filters', 'views', 'formulas', 'properties'] as const;

/** A base larger than this isn't read (its facts say `too-large`): far past any hand-made base, and the Worker's CPU. */
export const BASE_READ_MAX = 256 * 1024;

/** Whether a path is an Obsidian base, by its extension (any letter case). */
export const isBasePath = (path: string): boolean => extensionOf(path) === 'base';

/**
 * @description Reads a base's YAML into facts: its BASE_KEYS as properties (only those it has), no tags, links or
 *   embeds. An empty base reads as one with none of them, as Obsidian opens it.
 * @param text - the base's whole text
 * @returns the facts, or `{ error }` when the text isn't YAML, or its top level isn't a mapping
 * @example readBaseFacts('views:\n  - type: table\n    name: All\n') // { properties: { views: [{ type: 'table', name: 'All' }] }, … }
 */
export function readBaseFacts(text: string): FileFacts | { error: string } {
	let doc: unknown;
	try {
		doc = parse(text, { schema: 'core' });
	} catch (e) {
		// A base is the owner's own text and may be mid-edit or broken: that's a value (`error`), never a failed
		// upload. Only the parser's refusals: its own errors, and its guards against alias bombs (ReferenceError)
		// and nesting too deep to walk (RangeError).
		if (e instanceof YAMLError || e instanceof ReferenceError || e instanceof RangeError) return { error: `not YAML: ${e.message.split('\n')[0]}` };
		throw e;
	}
	if (doc === null || doc === undefined) return EMPTY_FACTS;
	if (typeof doc !== 'object' || Array.isArray(doc)) return { error: 'not a YAML mapping' };
	const properties: Record<string, unknown> = {};
	for (const key of BASE_KEYS) if (Object.hasOwn(doc, key)) properties[key] = (doc as Record<string, unknown>)[key];
	return { ...EMPTY_FACTS, properties };
}

/**
 * A base's facts as `files.base_facts` stores them, or null when they don't apply: the file isn't a base, its
 * facts were read from other content than it has now (`base_hash` ≠ `hash`: stale until read again), or the base
 * couldn't be read. Never throws: a stored text that doesn't parse reads as none.
 */
export function storedBaseFacts(row: { path: string; hash: string; base_facts?: string | null; base_hash?: string | null }): FileFacts | null {
	if (!row.base_facts || row.base_hash !== row.hash || !isBasePath(row.path)) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(row.base_facts);
	} catch {
		// RECOVER: only the Worker writes this column, always with JSON.stringify; unreadable reads as unread.
		return null;
	}
	if (!parsed || typeof parsed !== 'object' || 'error' in parsed) return null;
	return parsed as FileFacts;
}
