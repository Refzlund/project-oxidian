/*
	──────────────────────────────
	        The quick-add box
	──────────────────────────────
	The "Quick add event" command (and the views' box): one line through the
	engine's `parseQuickAdd`, made into a note in the New Events Folder. A location
	is written as plain text; picking a place with coordinates is the full editor's job.
*/

import { Modal, Notice } from 'obsidian'
import { mount, unmount } from 'svelte'
import {
	describeQuick,
	fromInstant,
	nameForEvent,
	newEventProperties,
	parseQuickAdd,
	propertyNames,
	rangeEnd,
	toNoteProperties,
	type Day,
	type PropertyNames,
	type QuickEvent
} from '@oxidian/calendar'
import { createEventNote, reportFailure, takenIn, undoCreate } from './apply'
import { undoNotice } from './history'
import { cleanFolder } from './calendars-note'
import { openEventEditor, type EditorContext } from './event-modal'
import QuickAdd from './QuickAdd.svelte'
import { holdsWhileOpen } from '../../../shared/held-work'

/** The end a quick-add line gives, or null (an hour, or the one day). */
function quickEnd(q: QuickEvent): { day: Day; minutes: number } | null {
	return q.startMinutes !== null && q.endMinutes !== null ? rangeEnd(q.start, q.startMinutes, q.endMinutes) : null
}

/** The quick-add box in a modal. */
export class QuickAddModal extends Modal {
	#component: ReturnType<typeof mount> | null = null
	readonly #today: Day
	readonly #nowMinutes: number
	readonly #names: PropertyNames | undefined

	/**
	 * @param day - the day the box was opened on; lines without a day go there (the device's today when absent)
	 * @param names - the property lists the note is written with (the view's it was opened from); the vault's when absent
	 */
	constructor(
		private readonly ctx: EditorContext,
		day?: Day,
		names?: PropertyNames
	) {
		super(ctx.app)
		const now = fromInstant(Date.now(), ctx.zone())
		this.#today = day ?? now.day
		// On another day there is no "it's past 07:00, so tomorrow".
		this.#nowMinutes = !day || day === now.day ? now.minutes : -1
		this.#names = names
	}

	onOpen() {
		holdsWhileOpen(this, 'an event being typed')
		this.setTitle('Quick add event')
		this.#component = mount(QuickAdd, {
			target: this.contentEl,
			props: {
				today: this.#today,
				nowMinutes: this.#nowMinutes,
				onsubmit: (line: string) => this.#add(line),
				onmore: (line: string) => this.#more(line)
			}
		})
	}

	onClose() {
		if (this.#component) void unmount(this.#component)
		this.#component = null
		this.contentEl.empty()
	}

	async #add(line: string): Promise<boolean> {
		const q = parseQuickAdd(line, this.#today, this.#nowMinutes)
		if (!q) return false
		const { app } = this.ctx
		const made = await reportFailure('add the event', async () => {
			const folder = cleanFolder(this.ctx.settings().newEventsFolder)
			const named = nameForEvent(q.title, q.start, q.startMinutes, takenIn(app, folder))
			const properties = newEventProperties({ start: q.start, startMinutes: q.startMinutes, end: quickEnd(q), title: named.title, repeat: q.repeat, reminders: q.reminders, location: q.location })
			const names = this.#names ?? propertyNames(this.ctx.settings().propertyNames)
			return createEventNote(app, folder, named.name, toNoteProperties(properties, names), '')
		})
		if (!made) return false
		this.close()
		// (The name was checked free a moment ago; a note appearing meanwhile is never offered for undo.)
		if (made.existed) {
			new Notice(`A note called ${made.file.basename} is already there; nothing was changed.`)
			return true
		}
		undoNotice(`Added ${describeQuick(q)}.`, await undoCreate(app, made.file))
		return true
	}

	/** Opens the full editor with what the line says so far. */
	#more(line: string) {
		const q = line.trim() ? parseQuickAdd(line, this.#today, this.#nowMinutes) : null
		this.close()
		const end = q ? quickEnd(q) : null
		openEventEditor(this.ctx, {
			kind: 'new',
			draft: q
				? { start: q.start, startMinutes: q.startMinutes, end, title: q.title, location: q.location, repeat: q.repeat, reminders: q.reminders, names: this.#names }
				: { start: this.#today, startMinutes: null, names: this.#names }
		})
	}
}
