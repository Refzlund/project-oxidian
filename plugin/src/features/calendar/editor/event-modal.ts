/*
	──────────────────────────────
	     The event editor modal
	──────────────────────────────
	Opens EventEditor.svelte for a new event or at one occurrence of an existing
	one, and saves what it returns.

	Saving an existing REPEATING event asks "only this one / this and the
	following / all of them" when anything but its repeating fields changed:
	  → only this one: new times only → a `Repeat Changes` entry; anything more
	    (title, place, all day…) → the repetition is split off into its own note,
	    with the edits;
	  → this and the following: the engine's split at that day, edits on the new note;
	  → all of them: the engine's move (weekdays follow a day shift) plus the edits.
	→ "This and the following" on the FIRST repetition is all of them: the engine
	  would otherwise end the old note before it starts and leave it empty.
*/

import { Keymap, Modal, Notice, Platform, TFile, type App } from 'obsidian'
import { mount, unmount } from 'svelte'
import {
	applyPatch,
	colorOf,
	defaultRemindersFor,
	formatReminder,
	moveOccurrence,
	nameForEvent,
	nameForSplit,
	PROP,
	propertyNames,
	splitOff,
	toNoteProperties,
	type CalendarSettings,
	type CalEvent,
	type EditScope,
	type Occurrence,
	type PropertyNames,
	type PropertyPatch
} from '@oxidian/calendar'
import type { LocationServices } from '../../locations'
import { formatCoordinates } from '../../locations/geo'
import { parseNoteLink } from '../../locations/note-locations'
import { freshEntry, readEntry } from '../entry'
import type { CalendarEntry, NewEventDraft } from '../host'
import { applyEdit, createEventNote, folderOf, isEmptyPatch, nothingToUndo, notePath, patchNote, renameNote, reportFailure, takenIn, trashNote, undoAll, undoCreate, type Undo } from './apply'
import { undoNotice } from './history'
import { cleanFolder } from './calendars-note'
import EventEditor, { type LocationFieldProps } from './EventEditor.svelte'
import {
	fieldPatch,
	formEvent,
	formFromDraft,
	formFromEvent,
	formTimes,
	newNoteProperties,
	onlyRepeatFieldsChanged,
	retitle,
	timesChanged,
	timesPatch,
	type EventForm
} from './event-form'
import { openDayWriter } from '../ink/writer'
import { confirmChoice } from '../../../shared/confirm-choice'
import { eventDraft } from './draft.svelte'
import { lingerSaved } from './draft-linger'
import { describeDefaults } from './reminder-choices'
import { askScope } from './scope-modal'
import { holdsWhileOpen } from '../../../shared/held-work'

/** What the editor needs from the rest of the calendar feature. */
export interface EditorContext {
	app: App
	/** The Calendars note now. */
	settings: () => CalendarSettings
	/** The device's zone. */
	zone: () => string
	/** The Location property's search, or null to type a location as text. */
	location: LocationServices | null
}

/** What the editor opens on. */
export type EditorTarget =
	| { kind: 'new'; draft: NewEventDraft }
	| { kind: 'edit'; entry: CalendarEntry; occurrence: Occurrence | null }

/** The repeating fields: edits to these apply to the whole series and never ask which repetitions. */
const REPEAT_FIELDS: string[] = [PROP.repeat, PROP.until, PROP.pauses, PROP.changes]

/** A patch without the repeating fields (for a split-off note, which doesn't repeat). */
function withoutRepeatFields(patch: PropertyPatch): PropertyPatch {
	const keep = (name: string) => !REPEAT_FIELDS.includes(name)
	return {
		set: Object.fromEntries(Object.entries(patch.set).filter(([k]) => keep(k))),
		remove: patch.remove.filter(keep),
		add: Object.fromEntries(Object.entries(patch.add).filter(([k]) => keep(k))),
		drop: Object.fromEntries(Object.entries(patch.drop).filter(([k]) => keep(k)))
	}
}

/** True when a note has a property, any capitals. */
const hasProperty = (properties: Record<string, unknown>, name: string) => Object.keys(properties).some((k) => k.toLowerCase() === name.toLowerCase())

/** The event editor in a modal. */
export class EventModal extends Modal {
	#component: ReturnType<typeof mount> | null = null
	#initial: EventForm
	/** The new event's note, once saved: its draft lingers after the modal closes (see `onClose`). */
	#savedAs: string | null = null

	constructor(
		private readonly ctx: EditorContext,
		private readonly target: EditorTarget
	) {
		super(ctx.app)
		if (target.kind === 'new') this.#initial = formFromDraft(target.draft)
		else this.#initial = formFromEvent(target.entry.event, freshEntry(ctx.app, target.entry).properties, target.occurrence, ctx.zone())
	}

	onOpen() {
		holdsWhileOpen(this, 'an event being written')
		const { app } = this.ctx
		const target = this.target
		const isNew = target.kind === 'new'
		this.setTitle(isNew ? 'New entry' : 'Edit event')
		const settings = this.ctx.settings()
		const file = target.kind === 'edit' ? target.entry.file : null
		const repeating = target.kind === 'edit' && !!target.entry.event.rule

		this.#component = mount(EventEditor, {
			target: this.contentEl,
			props: {
				initial: this.#initial,
				isNew,
				atOccurrence: repeating && target.kind === 'edit' && !!target.occurrence,
				// The colour the event has without a `Color` of its own: its view's Colour by value's, else the default.
				automaticColor: colorOf(null, target.kind === 'edit' ? (target.entry.colorValue ?? null) : null, settings.defaultColor),
				defaultsFor: (allDay: boolean) => {
					const defaults = defaultRemindersFor(this.ctx.settings().defaultReminders, allDay)
					return { words: describeDefaults(defaults), entries: defaults.map(formatReminder) }
				},
				noteName: file?.basename ?? 'New event',
				preview: file ? notePreview(app, file) : null,
				zones: knownZones(),
				location: this.ctx.location ? locationField(app, this.ctx.location, () => file?.path ?? '') : null,
				mobile: Platform.isMobile,
				onsave: (form: EventForm, open: boolean) => this.#save(form, open),
				oncancel: () => this.close(),
				// Writing instead of making an event: this window closes, and the day opens as big as the screen.
				// The writer takes only the day, so anything typed here (a title, a time, a place, notes, a repeat)
				// would be lost: that is asked first, whenever the form isn't as it opened. (Comparing the title
				// alone let a typed time or notes go without a word.)
				onwrite: isNew
					? async (day: string, form: EventForm) => {
							const typed = JSON.stringify(form) !== JSON.stringify(this.#initial)
							if (typed && !(await confirmChoice(app, { title: 'Write on this day?', message: 'The new event is closed without saving; what you typed in it is lost.', confirm: 'Write' }))) return
							this.close()
							openDayWriter(this.ctx, day)
						}
					: null,
				onsplit: repeating ? (form: EventForm) => void this.#split(form) : null,
				// The views draw the form behind the editor as it changes. Not for a repeating event: which
				// repetitions an edit reaches is only decided when it is saved.
				onform: repeating
					? null
					: (form: EventForm) => {
							// The title usually becomes the note's NAME rather than a property, so it is passed as the name.
							const name = form.title.trim() || file?.basename || 'New event'
							eventDraft.current = { event: formEvent(form, name), replaces: file?.path ?? null }
						},
				onopen: file
					? () => {
							this.close()
							void app.workspace.getLeaf(false).openFile(file)
						}
					: null
			}
		})
	}

	onClose() {
		// A new event just saved keeps its draft drawn until the views have read the note (see
		// `EventDraft.savedAs`); anything else (cancel, an edit) clears it now.
		if (this.#savedAs) {
			const { vault } = this.ctx.app
			lingerSaved(eventDraft, this.#savedAs, {
				setTimeout: (run, ms) => window.setTimeout(run, ms),
				clearTimeout: (id) => window.clearTimeout(id),
				onDelete: (path, run) => {
					const ref = vault.on('delete', (file) => {
						if (file.path === path) run()
					})
					return () => vault.offref(ref)
				}
			})
		} else eventDraft.current = null
		if (this.#component) void unmount(this.#component)
		this.#component = null
		this.contentEl.empty()
	}

	/**
	 * Saves the form; resolves to whether the modal closed.
	 * @param open - open the new event's note once it is made (Save and open); edits ignore it
	 */
	async #save(form: EventForm, open: boolean): Promise<boolean> {
		const done = await reportFailure('save the event', () => (this.target.kind === 'new' ? this.#saveNew(form, this.target.draft, open) : this.#saveEdit(form, this.target.entry, this.target.occurrence)))
		return done ?? false
	}

	async #saveNew(form: EventForm, draft: NewEventDraft, open: boolean): Promise<boolean> {
		const { app } = this.ctx
		const folder = cleanFolder(draft.folder ?? this.ctx.settings().newEventsFolder)
		const named = nameForEvent(form.title, form.startDay, form.allDay ? null : form.startMinutes, takenIn(app, folder))
		const body = form.notes.trim() ? `${form.notes.trim()}\n` : ''
		const names = draft.names ?? propertyNames(this.ctx.settings().propertyNames)
		const made = await createEventNote(app, folder, named.name, toNoteProperties(newNoteProperties(form, named.title), names), body)
		if (!made.existed) this.#savedAs = made.file.path
		this.close()
		if (made.existed) {
			new Notice(`A note called ${named.name} is already there; nothing was changed.`)
			return true
		}
		undoNotice(`Added ${form.title.trim() || '(No title)'}.`, await undoCreate(app, made.file))
		// Only a note this made: when one of that name was already there, nothing was saved to open.
		if (open) await app.workspace.getLeaf(false).openFile(made.file)
		return true
	}

	async #saveEdit(edited: EventForm, entry: CalendarEntry, occurrence: Occurrence | null): Promise<boolean> {
		const { app } = this.ctx
		const initial = this.#initial
		if (JSON.stringify(initial) === JSON.stringify(edited)) {
			this.close()
			return true
		}
		const { event, properties, names } = freshEntry(app, entry)
		const times = timesChanged(initial, edited)
		const otherFields = !onlyRepeatFieldsChanged(initial, edited)
		let scope: EditScope = 'all'
		if (event.rule && occurrence && (times || otherFields)) {
			const answer = await askScope(app, event.title)
			if (!answer) return false
			scope = answer === 'following' && (occurrence.first || occurrence.original === event.start) ? 'all' : answer
		}

		let undo: Undo
		if (scope === 'one' && occurrence) {
			const onlyTimes = !otherFields && initial.allDay === edited.allDay
			if (!onlyTimes) {
				const split = await this.#splitWithEdits(event, properties, names, entry.file, occurrence, initial, edited)
				undo = split.undo
			} else {
				const moved = moveOccurrence(event, properties, entry.file.basename, occurrence, formTimes(edited), 'one')
				// Edits to the repeating fields still apply to the whole series.
				const repeatEdits = fieldPatch(initial, edited)
				undo = await patchNote(app, entry.file, moved.patch, names, (props) => applyPatch(props, repeatEdits))
			}
		} else if (scope === 'following' && occurrence) {
			const result = moveOccurrence(event, properties, entry.file.basename, occurrence, formTimes(edited), 'following')
			if (result.create && edited.title !== initial.title) {
				const named = nameForSplit(edited.title, formTimes(edited).start)
				result.create = { ...result.create, name: named.name }
			}
			const applied = await applyEdit(app, entry.file, result, names, (props) => {
				applyPatch(props, fieldPatch(initial, edited))
				if (edited.title !== initial.title) setTitle(props, nameForSplit(edited.title, formTimes(edited).start).title)
			})
			undo = applied.undo
		} else {
			undo = await this.#saveAll(event, properties, names, entry.file, occurrence, initial, edited, times)
		}
		this.close()
		undoNotice(`Saved ${edited.title.trim() || '(No title)'}.`, undo)
		return true
	}

	/**
	 * Writes the edits to the event's own note (a one-off event, or "all of them").
	 * @param properties - the note's properties in the standard names (its entry's)
	 * @param names - the lists the note is written with
	 */
	async #saveAll(event: CalEvent, properties: Record<string, unknown>, names: PropertyNames, file: TFile, occurrence: Occurrence | null, initial: EventForm, edited: EventForm, times: boolean): Promise<Undo> {
		const { app } = this.ctx
		const patches: PropertyPatch[] = []
		if (times) {
			// Repeating: the engine shifts the start by the occurrence's move, and the weekdays with it.
			if (event.rule && occurrence) patches.push(moveOccurrence(event, properties, file.basename, occurrence, formTimes(edited), 'all').patch)
			else patches.push(timesPatch(edited))
		}
		patches.push(fieldPatch(initial, edited))
		let rename: string | null = null
		if (edited.title !== initial.title) {
			const folder = folderOf(file)
			const taken = takenIn(app, folder)
			const plan = retitle(edited.title, file.basename, hasProperty(properties, PROP.title), (name) => name.toLowerCase() !== file.basename.toLowerCase() && taken(name))
			rename = plan.rename
			const titlePatch: PropertyPatch = { set: {}, remove: [], add: {}, drop: {} }
			if (plan.title === 'remove') titlePatch.remove.push(PROP.title)
			else if (plan.title !== 'keep') titlePatch.set[PROP.title] = plan.title
			patches.push(titlePatch)
		}
		const [first, ...rest] = patches.filter((p) => !isEmptyPatch(p))
		const undoPatch = first ? await patchNote(app, file, first, names, rest.length ? (props) => rest.forEach((p) => applyPatch(props, p)) : undefined) : nothingToUndo
		if (!rename) return undoPatch
		return undoAll([undoPatch, await renameNote(app, file, notePath(folderOf(file), rename))])
	}

	/**
	 * Splits one repetition off into its own note, with the editor's edits on it.
	 * @param properties - the event note's properties in the standard names (its entry's)
	 * @param names - the lists both notes are written with
	 */
	async #splitWithEdits(event: CalEvent, properties: Record<string, unknown>, names: PropertyNames, file: TFile, occurrence: Occurrence, initial: EventForm, edited: EventForm) {
		const result = splitOff(event, properties, file.basename, occurrence)
		const dayMoved = formTimes(edited).start !== formTimes(initial).start
		if (result.create && (edited.title !== initial.title || dayMoved)) {
			result.create = { ...result.create, name: nameForSplit(edited.title, formTimes(edited).start).name }
		}
		return applyEdit(this.ctx.app, file, result, names, (props) => {
			applyPatch(props, timesPatch(edited))
			applyPatch(props, withoutRepeatFields(fieldPatch(initial, edited)))
			if (edited.title !== initial.title || dayMoved) setTitle(props, nameForSplit(edited.title, formTimes(edited).start).title)
		})
	}

	/** "Make this one its own note": splits with the edits so far, then edits the new note. */
	async #split(edited: EventForm) {
		if (this.target.kind !== 'edit' || !this.target.occurrence) return
		const { entry, occurrence } = this.target
		const { event, properties, names } = freshEntry(this.ctx.app, entry)
		const split = await reportFailure('split off the repetition', () => this.#splitWithEdits(event, properties, names, entry.file, occurrence, this.#initial, edited))
		if (!split) return
		this.close()
		undoNotice(`Made ${edited.title.trim() || '(No title)'} on ${occurrence.start} its own note.`, split.undo)
		// Read from what was written (the cache may not have the new note yet), with the same lists.
		const created = split.created && split.written ? readEntry(split.created, split.written, names) : null
		if (created) new EventModal(this.ctx, { kind: 'edit', entry: created, occurrence: null }).open()
	}
}

/** Sets or removes `Title` on a new note's properties. */
function setTitle(props: Record<string, unknown>, title: string | null) {
	const key = Object.keys(props).find((k) => k.toLowerCase() === PROP.title.toLowerCase()) ?? PROP.title
	if (title === null) delete props[key]
	else props[key] = title
}

/** The start of a note's text, without its properties. */
async function notePreview(app: App, file: TFile): Promise<string> {
	const text = await app.vault.cachedRead(file)
	const end = app.metadataCache.getFileCache(file)?.frontmatterPosition?.end.offset
	const body = end !== undefined ? text.slice(end).replace(/^-+\s*/, '') : text.replace(/^---\n[\s\S]*?\n---\n?/, '')
	const trimmed = body.trim()
	return trimmed.length > 400 ? `${trimmed.slice(0, 400)}…` : trimmed
}

/** Every IANA zone this device knows, for the Time zone field's suggestions. */
function knownZones(): string[] {
	const intl = Intl as typeof Intl & { supportedValuesOf?: (key: 'timeZone') => string[] }
	return intl.supportedValuesOf?.('timeZone') ?? []
}

/**
 * @description The Location property's editor, wired to the form instead of a note: a picked place stores
 * its address and coordinates together, exactly as the Location property writes them (`formatCoordinates`).
 * @param sourcePath - the note links resolve from ('' for a new event)
 */
function locationField(app: App, services: LocationServices, sourcePath: () => string) {
	const { places, notes, openPlace } = services
	return (store: (address: string, coordinates: string | null | undefined) => void): LocationFieldProps => ({
		app,
		places,
		// A typed address leaves any picked coordinates; they stop applying by their address fingerprint.
		onchange: (address: string | null) => store(address ?? '', undefined),
		onpick: async (suggestion) => {
			try {
				const place = await places.pick(suggestion)
				store(place.address, place.coordinates ? formatCoordinates(place.coordinates, place.address) : null)
				return place.address
			} catch (error) {
				new Notice(`Could not use this place: ${error instanceof Error ? error.message : String(error)}`)
				return null
			}
		},
		notes: (query: string) => notes.suggest(query, sourcePath()),
		onpicknote: async (suggestion) => {
			const link = notes.linkTo(suggestion, sourcePath())
			if (!link) return null
			// The linked note's place is used; coordinates picked for an earlier address go.
			store(link, null)
			return link
		},
		linked: (text: string) => {
			const link = parseNoteLink(text)
			const resolved = link && notes.resolve(text, sourcePath())
			const note = resolved && notes.noteFor(link, sourcePath())
			return resolved && note ? { note: note.basename, address: resolved.place.address } : null
		},
		onnoteschanged: (callback: () => void) => {
			const ref = app.metadataCache.on('changed', callback)
			return () => app.metadataCache.offref(ref)
		},
		open: (address: string) => {
			const link = parseNoteLink(address)
			if (!link) return openPlace({ address })
			const resolved = notes.resolve(address, sourcePath())
			if (resolved) openPlace(resolved.place)
			else new Notice(`No note "${link.target}" with a location.`)
		},
		opennote: (text: string, event: MouseEvent) => {
			const link = parseNoteLink(text)
			const target = link && notes.noteFor(link, sourcePath())
			if (target) void app.workspace.getLeaf(Keymap.isModEvent(event)).openFile(target)
			else if (link) new Notice(`No note "${link.target}".`)
		},
		onblur: () => {},
		handle: {}
	})
}

/** Opens the editor. */
export function openEventEditor(ctx: EditorContext, target: EditorTarget): void {
	new EventModal(ctx, target).open()
}

/**
 * @description Deletes one occurrence (a repeating event: pauses its day) or the whole note (a one-off),
 * with an Undo notice. The views' delete and the editor share this.
 * @param pause - the patch that pauses the occurrence, from the note's properties in the standard names
 */
export async function deleteEventOccurrence(app: App, entry: CalendarEntry, occurrence: Occurrence, pause: (properties: Record<string, unknown>) => PropertyPatch): Promise<void> {
	const title = entry.event.title.trim() || '(No title)'
	await reportFailure('delete the event', async () => {
		if (entry.event.rule) {
			const current = freshEntry(app, entry)
			const undo = await patchNote(app, entry.file, pause(current.properties), current.names)
			undoNotice(`Removed ${title} on ${occurrence.start}.`, undo)
		} else {
			const undo = await trashNote(app, entry.file)
			undoNotice(`Deleted ${title}.`, undo)
		}
	})
}
