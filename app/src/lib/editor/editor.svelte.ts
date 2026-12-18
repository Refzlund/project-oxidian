/*
	──────────────────────────────
	     The event editor's state
	──────────────────────────────
	Holds the form being edited and runs saving: the scope question for repeating events, sending
	the commands in order, and resolving a conflict (a property changed on another device since the
	editor opened: the server refuses the `set` and sends its current values).

	→ The page (`routes/edit/+page.svelte`) is only markup and wiring over this.
*/

import { addMinutes, daysBetween, readEvent, unusedExceptions, type Day, type EditScope, type Occurrence } from '@oxidian/calendar'
import { deadlineProblem, formFromEntry, formProblem, newForm, zoneProblem, otherChanges, planCreate, planUpdate, timesChanged, type EventForm, type SavePlan } from '../calendar/edit'
import { keepTheirs, useMine } from '../calendar/conflict'
import type { Entry } from '../calendar/entries'
import { undoOf } from '../calendar/undo'
import { undoAction } from '../calendar-ui/actions'
import { sendPinningUndo } from '../calendar/note-keys'
import type { Command } from '../native/contract'
import { commandErrorText, notices } from '../notices.svelte'
import { app } from '../state.svelte'

/** A refused save waiting for the person's choice. */
export interface Conflict {
	/** Property → the value on the other device now. */
	theirs: Record<string, unknown>
	/** Property → the value this editor wanted to write. */
	mine: Record<string, unknown>
	/** The commands not yet applied (the refused one first). */
	remaining: Command[]
}

/** The outcome of a save attempt. */
export type SaveOutcome = 'saved' | 'ask-scope' | 'conflict' | 'failed' | 'invalid'

/** One editing session. */
export class EventEditor {
	readonly entry: Entry | null
	readonly occ: Occurrence | null
	readonly before: EventForm
	form = $state<EventForm>() as EventForm
	saving = $state(false)
	conflict = $state<Conflict | null>(null)

	readonly isNew: boolean
	/** True when the form differs from how it opened. */
	get dirty(): boolean {
		return JSON.stringify(this.form) !== JSON.stringify(this.before)
	}
	problem = $derived(formProblem(this.form))
	/** Why the Deadline field can't be saved as typed, or null (shown under the field; Save waits for it). */
	get deadlineError(): string | null {
		return deadlineProblem(this.form, this.isNew ? null : this.before)
	}
	/** Why the Time zone can't be saved (a zone this phone doesn't know), or null; Save waits for it. */
	get zoneError(): string | null {
		return zoneProblem(this.form)
	}
	/** True when "Only this one" can't be offered (the rule itself changed). */
	get ruleChanged(): boolean {
		return this.form.repeat !== this.before.repeat || this.form.until !== this.before.until
	}

	/** Pauses and changes that no longer match any repetition, as the form stands. */
	unused = $derived.by(() => {
		if (!this.entry || !this.form.repeat) return { pauses: [] as string[], changes: [] as string[] }
		const props = { ...this.entry.item.properties, Repeat: this.form.repeat, 'Repeat Until': this.form.until ?? undefined, 'Repeat Pauses': this.form.pauses, 'Repeat Changes': this.form.changes }
		const event = readEvent(props, this.entry.name)
		if (!event) return { pauses: [], changes: [] }
		const unused = unusedExceptions(event)
		const changeTexts = this.form.changes.filter((text) => unused.changes.some((c) => text.startsWith(c.original)))
		return { pauses: unused.pauses, changes: changeTexts }
	})

	/**
	 * @param entry - the event being edited, or null for a new one
	 * @param occ - the occurrence opened (repeating events)
	 * @param start - for a new event: its day, start minutes (null = next hour), all-day flag, and how long it
	 *   lasts in minutes (hours dragged over in the week view; an hour when left out)
	 */
	constructor(entry: Entry | null, occ: Occurrence | null, start: { day: Day; minutes: number | null; allDay: boolean; length?: number }) {
		this.entry = entry
		this.occ = occ
		this.isNew = !entry
		this.before = entry ? formFromEntry(entry, occ, app.zone) : newForm(start.day, start.minutes, { today: app.today, minutes: app.nowMinutes }, start.allDay, start.length)
		this.form = structuredClone(this.before)
	}

	/** Moves the start, keeping the event's length (as every calendar's form does). */
	setStart(day: Day, minutes: number) {
		const f = this.form
		if (f.allDay) {
			const length = daysBetween(f.startDay, f.endDay)
			f.startDay = day
			f.endDay = addMinutes(day, 0, length * 1440).day
			return
		}
		const length = daysBetween(f.startDay, f.endDay) * 1440 + f.endMinutes - f.startMinutes
		f.startDay = day
		f.startMinutes = minutes
		const end = addMinutes(day, minutes, Math.max(15, length))
		f.endDay = end.day
		f.endMinutes = end.minutes
	}

	/** True when saving must first ask which repetitions change. */
	needsScope(): boolean {
		if (!this.entry?.event.rule || !this.occ) return false
		return timesChanged(this.form, this.before) || otherChanges(this.form, this.before).length > 0
	}

	/**
	 * @description Saves the form.
	 * @param scope - for a repeating event, the answer to the scope question (ask first: `needsScope`)
	 */
	async save(scope?: EditScope): Promise<SaveOutcome> {
		const problem = this.problem ?? this.deadlineError ?? this.zoneError
		if (problem) {
			notices.show(problem, { tone: 'error' })
			return 'invalid'
		}
		if (!this.isNew && !this.dirty) return 'saved'
		if (this.needsScope() && !scope) return 'ask-scope'
		const plan: SavePlan = this.entry ? planUpdate(this.entry, this.occ, this.before, this.form, scope ?? 'all') : planCreate(this.form, app.settings)
		return this.#send(plan.commands, plan.mine, this.entry ? undoOf(plan.commands, this.entry.item.properties) : null)
	}

	/** Resolves the conflict: write mine over theirs, or keep theirs and write the rest. */
	async resolve(keep: 'mine' | 'theirs'): Promise<SaveOutcome> {
		const conflict = this.conflict
		if (!conflict) return 'failed'
		this.conflict = null
		const [refused, ...rest] = conflict.remaining
		if (refused.t !== 'set-properties') return this.#send(conflict.remaining, conflict.mine)
		const retry = keep === 'mine' ? useMine(refused) : keepTheirs(refused, Object.keys(conflict.theirs))
		const commands = retry ? [retry, ...rest] : rest
		if (!commands.length) {
			notices.show('Kept the other device’s version')
			return 'saved'
		}
		return this.#send(commands, conflict.mine)
	}

	/**
	 * @param undo - puts the edit back, offered on the "Saved" notice; null when it can't be undone (a new
	 *   event, a split-off, a save after a conflict, whose values were never the ones this editor opened with)
	 */
	async #send(commands: Command[], mine: Record<string, unknown>, undo: Command | null = null): Promise<SaveOutcome> {
		this.saving = true
		try {
			// The Undo's names are pinned before sending: the edit may take the note out of the calendar view.
			const { result: refused, undoNames } = await sendPinningUndo(undo, () => app.noteNames, () => app.sendAll(commands))
			const offer = undo && undoNames ? undoAction(undo, undoNames) : null
			if (!refused) {
				const text = app.status?.queued ? 'Saved on this phone. It’s sent when you’re back online.' : this.isNew ? 'Event added' : 'Saved'
				notices.show(text, offer ? { action: offer } : {})
				return 'saved'
			}
			if (refused.result.error === 'changed' && 'current' in refused.result) {
				const theirs = refused.result.current
				this.conflict = { theirs, mine: Object.fromEntries(Object.keys(theirs).map((k) => [k, mine[k] ?? null])), remaining: commands.slice(refused.index) }
				return 'conflict'
			}
			notices.show(commandErrorText(refused.result.error), { tone: 'error' })
			return 'failed'
		} catch (error) {
			// REPORT: the bridge failed; the form stays open so nothing is lost.
			console.error('[oxidian-companion] saving the event failed', error)
			notices.show(`The event couldn’t be saved: ${error instanceof Error ? error.message : String(error)}`, { tone: 'error' })
			return 'failed'
		} finally {
			this.saving = false
		}
	}
}
