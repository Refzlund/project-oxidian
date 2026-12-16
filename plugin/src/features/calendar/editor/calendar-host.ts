/*
	──────────────────────────────
	      The calendar's host
	──────────────────────────────
	Implements `CalendarHost` (../host.ts): the one place views and ink change
	events. A drag in a view arrives as `moveEvent`; this asks which repetitions,
	writes what the engine works out, and offers undo.
*/

import type { App } from 'obsidian'
import { deleteOccurrence as pauseOccurrence, moveOccurrence, type Day, type EditScope, type NewTimes, type Occurrence, type PropertyNames } from '@oxidian/calendar'
import { freshEntry } from '../entry'
import type { CalendarEntry, CalendarHost, NewEventDraft } from '../host'
import { applyEdit, reportFailure } from './apply'
import { undoNotice } from './history'
import { deleteEventOccurrence, openEventEditor, type EditorContext } from './event-modal'
import { QuickAddModal } from './quick-add-modal'
import { refusesReadOnly } from './read-only'
import { askScope } from './scope-modal'
import type { CalendarSettingsSource } from './settings-source'

/** The device's IANA zone. */
export const deviceZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone

/**
 * @description Makes the host the views and ink use.
 * @param settings - the Calendars note, kept current
 * @param editor - what the editor needs (the same settings and zone, and the Location search)
 */
export function createCalendarHost(app: App, settings: CalendarSettingsSource, editor: EditorContext): CalendarHost {
	return {
		app,
		settings: () => settings.get(),
		onSettingsChange: (fn) => settings.onChange(fn),
		zone: deviceZone,
		newEvent: (draft: NewEventDraft) => openEventEditor(editor, { kind: 'new', draft }),
		editEvent: (entry: CalendarEntry, occurrence: Occurrence) => {
			if (!refusesReadOnly(entry)) openEventEditor(editor, { kind: 'edit', entry, occurrence })
		},
		moveEvent: async (entry, occurrence, to, scope) => !refusesReadOnly(entry) && moveEvent(app, entry, occurrence, to, scope),
		deleteOccurrence: async (entry, occurrence) => {
			if (!refusesReadOnly(entry)) await deleteEventOccurrence(app, entry, occurrence, (properties) => pauseOccurrence(properties, occurrence).patch)
		},
		quickAdd: (day?: Day, names?: PropertyNames) => new QuickAddModal(editor, day, names).open()
	}
}

/**
 * @description Moves or retimes one occurrence (a drag): asks which repetitions for a repeating event,
 * writes the engine's edit, and shows an Undo notice.
 * @returns false when the person cancelled (or the write failed)
 */
async function moveEvent(app: App, entry: CalendarEntry, occurrence: Occurrence, to: NewTimes, scope?: EditScope): Promise<boolean> {
	// The view's copy may be a moment old; the cache has what is on disk.
	const { event, properties, names } = freshEntry(app, entry)
	let chosen = scope ?? null
	if (!chosen) chosen = event.rule ? await askScope(app, event.title, 'Move') : 'all'
	if (!chosen) return false
	// "This and the following" from the first repetition is every repetition (see event-modal.ts).
	if (chosen === 'following' && (occurrence.first || occurrence.original === event.start)) chosen = 'all'
	const result = moveOccurrence(event, properties, entry.file.basename, occurrence, to, chosen)
	const applied = await reportFailure('move the event', () => applyEdit(app, entry.file, result, names))
	if (!applied) return false
	undoNotice(`Moved ${event.title.trim() || '(No title)'}.`, applied.undo)
	return true
}
