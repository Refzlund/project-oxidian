/*
	──────────────────────────────
	    Reading an event note
	──────────────────────────────
	Every place in the plugin that turns a note's frontmatter into an event goes through here, so the
	property lists (the engine's property-names.ts) are applied the same way everywhere: the views, the
	editor, the drag and delete paths, the commands.

	→ KEY: an entry's `properties` are in the STANDARD names, and its `keys` and `names` say how to write
	  back. Writes translate at `patchNote` / `applyEdit` (editor/apply.ts), never here.
*/

import { readEventIn, type PropertyNames } from '@oxidian/calendar'
import type { App, TFile } from 'obsidian'
import type { CalendarEntry } from './host'

/**
 * @description A note as an entry, read through the lists.
 * @param frontmatter - the note's properties as written (Obsidian's cache)
 * @param names - the lists in effect: a view's, or the vault's
 * @returns null when the note has no readable start (it isn't an event)
 */
export function readEntry(file: TFile, frontmatter: Record<string, unknown>, names: PropertyNames): CalendarEntry | null {
	const read = readEventIn(frontmatter, file.basename, names)
	if (!read) return null
	return { file, event: read.event, properties: read.canonical.properties, keys: read.canonical.keys, names }
}

/**
 * @description The entry as Obsidian's cache has the note now (a view's copy may be a moment old), read
 * with the entry's own lists; the entry itself when the cache has no event there.
 */
export function freshEntry(app: App, entry: CalendarEntry): CalendarEntry {
	const frontmatter = app.metadataCache.getFileCache(entry.file)?.frontmatter
	return (frontmatter && readEntry(entry.file, frontmatter, entry.names)) || entry
}
