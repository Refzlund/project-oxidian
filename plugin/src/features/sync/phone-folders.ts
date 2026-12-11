/*
	──────────────────────────────
	   Folders offered to a phone
	──────────────────────────────
	The pairing form's folder list: the vault's top-level folders, plus the
	calendar's own folders from the Calendars note (`Calendar Folders` and the
	`Ink Folder`, which may be nested or outside `Calendar/`). The calendar's
	are ticked from the start, so the phone gets every event the computer
	reminds about without the person having to find them.

	→ GOTCHA: the server refuses a folder with an empty, hidden (`.x`) or parent
	  (`..`) part (people.ts `widgetFolders`), and refuses the WHOLE request then,
	  so such a folder from a hand-edited note is left out here rather than sent.
*/

import { inFolders } from '../calendar/editor/calendars-note'

/** What the pairing form shows. */
export interface PhoneFolderChoices {
	/** Every folder offered, sorted: the top-level ones and the calendar's (nested ones included). */
	offered: string[]
	/** The ones ticked to begin with: the calendar's folders, without any already inside another ticked one. */
	preselected: string[]
}

/** A folder path without surrounding slashes, or null when the server would refuse it. */
function usable(folder: string): string | null {
	const clean = folder.trim().replace(/^\/+|\/+$/g, '')
	if (!clean || clean.split('/').some((part) => !part.trim() || part.startsWith('.'))) return null
	return clean
}

/** The list without repeats, ignoring capitals (the first spelling wins). */
function distinct(list: string[]): string[] {
	return list.filter((f, i) => list.findIndex((g) => g.toLowerCase() === f.toLowerCase()) === i)
}

/**
 * @description Works out the pairing form's folder choices.
 * @param top - the vault's top-level folders (hidden ones already left out)
 * @param calendar - the Calendars note's `Calendar Folders` and `Ink Folder`, as `readCalendarSettings` reads them
 * @example phoneFolderChoices(['Calendar', 'Work'], { folders: ['Calendar', 'Work/Shifts'], inkFolder: 'Calendar/Ink' })
 * // → { offered: ['Calendar', 'Work', 'Work/Shifts'], preselected: ['Calendar', 'Work/Shifts'] }
 */
export function phoneFolderChoices(top: string[], calendar: { folders: string[]; inkFolder: string }): PhoneFolderChoices {
	// Spelled as the vault's own folder when it is one, so its checkbox shows ticked.
	const spelled = (f: string) => top.find((t) => t.toLowerCase() === f.toLowerCase()) ?? f
	const wanted = distinct([...calendar.folders, calendar.inkFolder].map(usable).filter((f): f is string => f !== null).map(spelled))
	// A folder inside another wanted one adds nothing: the key's folders include their sub-folders.
	const preselected = wanted.filter((f) => !wanted.some((other) => other !== f && inFolders(`${f}/x`, [other])))
	const offered = distinct([...top, ...preselected]).sort((a, b) => a.localeCompare(b))
	return { offered, preselected }
}
