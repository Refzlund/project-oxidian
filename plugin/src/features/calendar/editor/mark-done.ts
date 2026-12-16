/*
	Marks a deadline done, for the Event card's overdue banner and the calendar's event pop-up: writes
	`Done` where the note keeps it (the vault's property lists may name another, such as `Status`),
	with an Undo notice; a failed write is reported.
*/

import { doneValueFor, PROP, type PropertyNames } from '@oxidian/calendar'
import type { App, TFile } from 'obsidian'
import { patchNote, reportFailure } from './apply'
import { undoNotice } from './history'

/**
 * @description Marks the entry in `file` done.
 * @param names - the property lists the entry was read with (decides where `Done` is written)
 * @param title - the entry's title, for the Undo notice
 */
export async function markDone(app: App, file: TFile, names: PropertyNames, title: string): Promise<void> {
	// A vault that reads done from another property (a `Status`) gets the word there, not a tick.
	const textual = names.done[0].toLowerCase() !== PROP.done.toLowerCase()
	const undo = await reportFailure('mark it done', () =>
		patchNote(app, file, { set: {}, remove: [], add: {}, drop: {} }, names, (properties) => {
			properties[PROP.done] = doneValueFor(properties[PROP.done], textual)
		})
	)
	if (undo) undoNotice(`Marked ${title.trim() || '(No title)'} done.`, undo)
}
