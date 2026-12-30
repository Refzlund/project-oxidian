/*
	──────────────────────────────
	      Write on the calendar
	──────────────────────────────
	Opens the full-screen writing screen for a month: reads the month's Ink notes and events, shows
	`InkWriter.svelte`, and on Save applies `planSave`'s changes to the vault, one note per day.
	`openDayWriter` opens the same screen on ONE day, as big as the screen (right-click on a date, or
	the New event window's pen button); on Save its writing is cropped (`cropToWriting`), so the views
	fit what was written onto the date rather than the whole big page.

	→ KEY: an existing note is changed with `vault.process`, rewriting ONLY its drawing block and
	  merging with whatever another device wrote meanwhile (`resolveChange`); its frontmatter and any
	  text under the writing are never touched. A day whose last stroke was erased is moved to the
	  trash (`fileManager.trashFile`, which follows the person's trash setting), never deleted outright.
	→ GOTCHA: `Modal.close()` is also what Escape, the back gesture and a click outside call, so
	  "discard unsaved writing?" is asked there, not only on the Back button.
	→ New Ink notes are written in the STANDARD property names (`Start`, `Ink`), whatever the Property
	  names lists say: the standard name is always every list's last fallback, so every view, the phone
	  and the server read them, and a handwriting note never depends on one vault's or view's lists.
	→ The events drawn behind the writing are read with the vault's lists (the writer belongs to no view).
	→ GOTCHA: cropping rewrites every stroke of the day (moved and scaled into the new frame). A stroke
	  another device added to that day meanwhile is merged in its OLD frame's units, so it lands as far
	  off as the crop moved the frame: scaled by the crop's zoom (up to 3x, or a zoom-out) and shifted by
	  its offset. The one-day writer is a desktop tool, so the two rarely meet.
*/

import { type App, Modal, normalizePath, Notice } from 'obsidian'
import { mount, unmount } from 'svelte'
import { addDays, colorOf, colorValue, dayOf, expand, fromInstant, MONTHS, parts, prop, propertyNames, readEventIn, type Day } from '@oxidian/calendar'
import { fitsInkLimit, inkNotePath, newInkNote, parseInkDay } from '@oxidian/drawing/ink-day'
import { emptyDrawing } from '@oxidian/drawing/model'
import { strokeCss } from '../../../shared/colors'
import { ignoreHeldEnter } from '../../../shared/held-enter'
import { ensureFolder, noteTextAt, restoreNotes, type NoteWrite } from '../editor/apply'
import { undoNotice } from '../editor/history'
import type { CalendarHost } from '../host'
import { monthGrid } from './geometry'
import InkWriter from './InkWriter.svelte'
import { type DayChange, type LoadedDay, planSave, type Resolution, resolveChange } from './plan'
import { type DayEvent, InkSession } from './writer-session.svelte'
import { holdsWhileOpen } from '../../../shared/held-work'

/** Shown in front of every log line and failure, so a problem names its source. */
const tag = 'Oxidian calendar ink'

/** The most event titles a day shows faintly behind the writing. */
const eventsPerDay = 4

/** What the writer needs: the app, the Calendars note's settings and the device's zone (a view's host, or the editor's context). */
export type InkHost = Pick<CalendarHost, 'app' | 'settings' | 'zone'>

/**
 * Opens the writing screen on a month.
 * @param host - the calendar's host (its app, settings and zone)
 * @param anyDayInMonth - any day of the month to open, `YYYY-MM-DD`
 */
export function openInkWriter(host: InkHost, anyDayInMonth: string): void {
	new InkWriterModal(host, anyDayInMonth, false).open()
}

/**
 * Opens the writing screen on one day, as big as the screen. What is written is fitted onto the date.
 * @param host - the calendar's host (its app, settings and zone)
 * @param day - the day to write on, `YYYY-MM-DD`
 */
export function openDayWriter(host: InkHost, day: Day): void {
	new InkWriterModal(host, day, true).open()
}

/** A day in full, for the one-day writer's header: "Wednesday 16 December 2026". */
const longDayName = (day: Day) => `${new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' })} ${dayName(day)} ${parts(day).y}`

/** A day as the person reads it in a message: "10 December". */
const dayName = (day: Day) => `${parts(day).d} ${MONTHS[parts(day).m - 1]}`

/** The full-screen modal holding the writing screen, one month (or one day) at a time. */
class InkWriterModal extends Modal {
	readonly #host: InkHost
	#month: Day
	/** The one day written on, or null for the month. */
	readonly #single: Day | null
	#session: InkSession | null = null
	#component: ReturnType<typeof mount> | null = null
	/** Set once the person has agreed to lose unsaved writing (or it was saved), so `close` lets go. */
	#leaving = false
	/** Counts month loads, so a slow load that's been overtaken by another is dropped. */
	#loads = 0

	/**
	 * @param host - the calendar's host
	 * @param anyDayInMonth - any day of the month to open
	 * @param single - write on that day alone
	 */
	constructor(host: InkHost, anyDayInMonth: Day, single: boolean) {
		super(host.app)
		this.#host = host
		this.#month = monthOf(anyDayInMonth)
		this.#single = single ? anyDayInMonth : null
	}

	onOpen() {
		holdsWhileOpen(this, 'handwriting')
		this.modalEl.addClass('oxi-ink-modal')
		// One day opens as a large dialog over the calendar; the month fills the screen.
		if (this.#single) this.modalEl.addClass('oxi-ink-day-modal')
		this.scope.register(['Mod'], 'z', () => (this.#session?.undo(), false))
		this.scope.register(['Mod', 'Shift'], 'z', () => (this.#session?.redo(), false))
		this.scope.register(['Mod'], 'y', () => (this.#session?.redo(), false))
		this.scope.register([], 'Delete', () => (this.#session?.deleteSelection(), false))
		this.scope.register([], 'Backspace', () => (this.#session?.deleteSelection(), false))
		void this.#show(this.#month)
	}

	onClose() {
		if (this.#component) void unmount(this.#component)
		this.#component = null
		this.contentEl.empty()
	}

	/** Closes, asking first when there's unsaved writing. */
	close() {
		if (this.#leaving || !this.#session?.unsaved) {
			super.close()
			return
		}
		void ask(this.app, 'Discard your writing?', 'What you wrote since opening this month is not saved.', [{ label: 'Discard', value: true, warning: true }, { label: 'Keep writing', value: false }]).then(
			(discard) => {
				if (!discard) return
				this.#leaving = true
				super.close()
			}
		)
	}

	/**
	 * Reads a month and shows it.
	 * @param month - the month's first day
	 */
	async #show(month: Day): Promise<void> {
		const load = ++this.#loads
		const [loaded, events] = await Promise.all([readInkNotes(this.#host, month), Promise.resolve(eventsOf(this.#host, month))])
		if (load !== this.#loads) return

		this.#month = month
		this.#session = new InkSession(month, loaded, events, this.#single)
		if (this.#component) void unmount(this.#component)
		this.contentEl.empty()
		const { y, m } = parts(month)
		this.#component = mount(InkWriter, {
			target: this.contentEl,
			props: {
				session: this.#session,
				title: this.#single ? longDayName(this.#single) : `${MONTHS[m - 1]} ${y}`,
				today: fromInstant(Date.now(), this.#host.zone()).day,
				onSave: () => this.#saveAndClose(),
				onBack: () => this.close(),
				onMonth: this.#single ? null : (delta: number) => void this.#changeMonth(delta),
				onFull: (day: Day) => new Notice(`${dayName(day)} is full: a day can hold up to 256 KB of writing.`)
			}
		})
	}

	/**
	 * Goes to another month. Unsaved writing is saved first or discarded, as the person chooses.
	 * @param delta - months to move (-1 back, 1 on)
	 */
	async #changeMonth(delta: number): Promise<void> {
		if (this.#session?.unsaved) {
			const choice = await ask(this.app, 'Save your writing?', `You wrote on ${MONTHS[parts(this.#month).m - 1]} without saving.`, [
				{ label: 'Save', value: 'save' as const, cta: true },
				{ label: 'Discard', value: 'discard' as const, warning: true },
				{ label: 'Keep writing', value: 'stay' as const }
			])
			if (choice === 'stay' || choice === null) return
			if (choice === 'save' && !(await this.#save())) return
		}
		const { y, m } = parts(this.#month)
		const next = m + delta
		await this.#show(dayOf(y + Math.floor((next - 1) / 12), ((((next - 1) % 12) + 12) % 12) + 1, 1))
	}

	/** Saves, then closes when everything was saved. */
	async #saveAndClose(): Promise<void> {
		if (!(await this.#save())) return
		this.#leaving = true
		this.close()
	}

	/**
	 * Saves the page: each day's note created, rewritten or trashed. What was saved goes into the calendar's
	 * history, so Ctrl+Z (or the notice's Undo) takes the whole save back, and Ctrl+Y does it again.
	 * → This is the boundary for vault failures: one is shown and logged here, and the screen stays
	 *   open with the writing, so nothing is lost.
	 * @returns true when every day was saved
	 */
	async #save(): Promise<boolean> {
		const session = this.#session
		if (!session?.grid) return true
		const plan = planSave(session.grid, session.loaded, session.page)
		if (plan.full.length) {
			new Notice(`Not saved: ${plan.full.map(dayName).join(', ')} ${plan.full.length === 1 ? 'is' : 'are'} full (256 KB a day). Erase some writing there.`)
			return false
		}
		let full: Day[]
		try {
			// (The one-day writer's crop to the writing is already in the plan: `planSave` makes it.)
			full = await saveDays(this.app, this.#host.settings().inkFolder, plan.changes)
		} catch (error) {
			console.error(`${tag}: saving failed`, error)
			new Notice(`Couldn't save the writing: ${error instanceof Error ? error.message : String(error)}`)
			return false
		}
		if (full.length) {
			new Notice(`${full.map(dayName).join(', ')} became full with writing from another device; those days weren't saved.`)
			return false
		}
		return true
	}
}

/** The day an Ink note is for, from its path (`<Ink Folder>/YYYY-MM-DD.md`). */
const dayOfPath = (path: string): Day => path.slice(path.lastIndexOf('/') + 1, -'.md'.length)

/** The first day of the month holding a day. */
function monthOf(day: Day): Day {
	const { y, m } = parts(day)
	return dayOf(y, m, 1)
}

/** The days the writer shows for a month: Monday before its first to Sunday after its last. */
function shownRange(month: Day): { from: Day; to: Day } {
	const { cells } = monthGrid(month, 1, 0)
	return { from: cells[0].date, to: cells[cells.length - 1].date }
}

/**
 * The Ink notes of every day the month shows.
 * @param host - the calendar's host
 * @param month - the month's first day
 */
async function readInkNotes(host: InkHost, month: Day): Promise<Map<Day, LoadedDay>> {
	const { app } = host
	const folder = host.settings().inkFolder
	const { from, to } = shownRange(month)
	const loaded = new Map<Day, LoadedDay>()
	for (let day = from; day <= to; day = addDays(day, 1)) {
		const path = normalizePath(inkNotePath(folder, day))
		const file = app.vault.getFileByPath(path)
		if (!file) continue
		// (`read`, not `cachedRead`: this text is the merge's base, so it must be what's on disk.)
		const text = await app.vault.read(file)
		loaded.set(day, { date: day, path, text, ink: parseInkDay(text) })
	}
	return loaded
}

/**
 * The events of every day the month shows, for drawing faintly behind the writing: titles and colours,
 * repetitions expanded, handwriting notes left out.
 * @param host - the calendar's host
 * @param month - the month's first day
 */
function eventsOf(host: InkHost, month: Day): Map<Day, DayEvent[]> {
	const { app } = host
	const settings = host.settings()
	const { from, to } = shownRange(month)
	const folders = settings.folders.map((f) => f.replace(/^\/+|\/+$/g, '')).filter(Boolean)
	const names = propertyNames(settings.propertyNames)
	const byDay = new Map<Day, DayEvent[]>()
	for (const file of app.vault.getMarkdownFiles()) {
		if (folders.length && !folders.some((f) => file.path.startsWith(`${f}/`))) continue
		const properties = app.metadataCache.getFileCache(file)?.frontmatter
		if (!properties) continue
		const event = readEventIn(properties, file.basename, names)?.event
		if (!event || event.ink) continue
		// Coloured as the phone colours it: no view is in play here, so the vault's Colour by applies.
		const color = strokeCss(colorOf(event.color, settings.colorBy ? colorValue(prop(properties, settings.colorBy)) : null, settings.defaultColor))
		for (const occurrence of expand(event, from, to, host.zone())) {
			const last = occurrence.end < to ? occurrence.end : to
			for (let day = occurrence.start < from ? from : occurrence.start; day <= last; day = addDays(day, 1)) {
				const list = byDay.get(day) ?? []
				if (list.length < eventsPerDay) list.push({ title: event.title || '(No title)', color })
				byDay.set(day, list)
			}
		}
	}
	return byDay
}

/**
 * @description Applies one day's change, noting the day's note before and after it for undo.
 * @param inkFolder - the Calendars note's Ink Folder
 * @returns the note's text before and after (null for no note), or null when the day turned out full and
 *   nothing was written
 */
export async function saveDay(app: App, inkFolder: string, change: DayChange): Promise<NoteWrite | null> {
	const path = normalizePath(inkNotePath(inkFolder, change.date))
	const before = await noteTextAt(app, path)
	if (!(await applyChange(app, inkFolder, change))) return null
	// Read back rather than taken from the change: a merge with another device's writing decided the text.
	return { path, before, after: await noteTextAt(app, path) }
}

/**
 * @description Saves a page's days one by one (`saveDay`), and records what was written in the calendar's history
 * (`recordSave`), also when a later day fails: the days already written can then be taken back.
 * @param inkFolder - the Calendars note's Ink Folder
 * @param changes - each day's change, as `planSave` makes them
 * @returns the days that turned out full (another device filled them meanwhile), where nothing was written
 * @throws the first day's failure to write, once the days before it are recorded
 */
export async function saveDays(app: App, inkFolder: string, changes: readonly DayChange[]): Promise<Day[]> {
	const full: Day[] = []
	const saved: NoteWrite[] = []
	try {
		for (const change of changes) {
			const write = await saveDay(app, inkFolder, change)
			if (write) saved.push(write)
			else full.push(change.date)
		}
	} finally {
		// Also when a day threw: the days before it are written, and must stay undoable.
		recordSave(app, saved)
	}
	return full
}

/**
 * @description Records a save in the calendar's history, so Ctrl+Z (or the notice's Undo) takes every day of it
 * back (or, when a day changed since, none: `restoreNotes`), and Ctrl+Y does it again. Nothing is recorded
 * when no day was changed.
 * @param saved - the days written, in order (`saveDay`)
 */
export function recordSave(app: App, saved: readonly NoteWrite[]): void {
	// A day that came out as it was (erasing a day whose note another device had deleted already) is left out:
	// its undo would only refuse once a note is made on that day again, and with it the whole save's.
	const changed = saved.filter((write) => write.before !== write.after)
	if (!changed.length) return
	undoNotice(`Saved writing on ${changed.length === 1 ? dayName(dayOfPath(changed[0].path)) : `${changed.length} days`}.`, restoreNotes(app, changed))
}

/**
 * Applies one day's change to the vault.
 * @param inkFolder - the Calendars note's Ink Folder
 * @returns false when the day turned out full (another device filled it meanwhile)
 */
async function applyChange(app: App, inkFolder: string, change: DayChange): Promise<boolean> {
	const path = normalizePath(inkNotePath(inkFolder, change.date))
	const file = app.vault.getFileByPath(path)

	if (!file) {
		if (change.kind === 'create') {
			await ensureFolder(app, path.slice(0, Math.max(0, path.lastIndexOf('/'))))
			await app.vault.create(path, change.text)
			return true
		}
		// The note went away meanwhile (deleted on another device). Merged against nothing, the strokes it
		// had that we left alone stay deleted; only what we wrote brings the note back.
		const resolved = resolveChange('', change)
		if (resolved.kind !== 'write') return resolved.kind !== 'full'
		const text = newInkNote(change.date, parseInkDay(resolved.text))
		if (!fitsInkLimit(text)) return false
		await ensureFolder(app, path.slice(0, Math.max(0, path.lastIndexOf('/'))))
		await app.vault.create(path, text)
		return true
	}

	// A note made meanwhile for a day we're creating: merge into it, from an empty start.
	const settled: Extract<DayChange, { kind: 'write' | 'delete' }> =
		change.kind === 'create' ? { kind: 'write', date: change.date, ink: change.ink, loaded: { date: change.date, path, text: '', ink: { day: change.ink.day, strokes: [], drawing: emptyDrawing() } } } : change
	// (Decided inside `process`, against the text as it is at that moment; acted on after it.)
	const outcome: { kind: Resolution['kind'] } = { kind: 'write' }
	await app.vault.process(file, (current) => {
		const resolved = resolveChange(current, settled)
		outcome.kind = resolved.kind
		return resolved.kind === 'write' ? resolved.text : current
	})
	if (outcome.kind === 'delete') await app.fileManager.trashFile(file)
	return outcome.kind !== 'full'
}

/** One button of a question. */
interface Choice<T> {
	label: string
	value: T
	/** The button that does the expected thing. */
	cta?: boolean
	/** The button that loses something. */
	warning?: boolean
}

/**
 * Asks a question with buttons. A held Enter answers nothing.
 * @returns the chosen button's value, or null when closed without one
 */
function ask<T>(app: App, title: string, text: string, choices: Choice<T>[]): Promise<T | null> {
	return new Promise((resolve) => {
		let answer: T | null = null
		const modal = new Modal(app)
		modal.setTitle(title)
		modal.contentEl.createEl('p', { text })
		modal.contentEl.addEventListener('keydown', ignoreHeldEnter)
		const buttons = modal.contentEl.createDiv({ cls: 'modal-button-container' })
		for (const choice of choices) {
			const button = buttons.createEl('button', { text: choice.label, cls: choice.cta ? 'mod-cta' : choice.warning ? 'mod-warning' : '' })
			button.addEventListener('click', () => {
				answer = choice.value
				modal.close()
			})
		}
		modal.onClose = () => resolve(answer)
		holdsWhileOpen(modal, 'a question about handwriting')
		modal.open()
	})
}
