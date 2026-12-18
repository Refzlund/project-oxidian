/*
	The calendar screen's place: which view, which day is selected, where the week view starts.
	A module-level store, so opening an event and coming back keeps the screen where it was.
	The view and the week's day count are also remembered across launches (localStorage). Until this phone
	has chosen either, the shown calendar view's "Opens on" decides them (`follow`).
*/

import type { Day } from '@oxidian/calendar'

export type CalendarViewKind = 'month' | 'week' | 'schedule'
export type WeekSpan = 1 | 3 | 5 | 7

const KEY = 'oxidian-companion-calendar-view'

/** What localStorage keeps. */
interface Remembered {
	view: CalendarViewKind
	span: WeekSpan
}

/** What this phone remembers; null when nothing was chosen here yet (or it can't be read). */
function remembered(): Remembered | null {
	try {
		const value = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Remembered> | null
		return value ? { view: value.view ?? 'month', span: value.span ?? 3 } : null
	} catch (error) {
		// RECOVER: an unreadable value only loses the remembered view.
		console.warn('[oxidian-companion] remembered calendar view unreadable', error)
		return null
	}
}

/** The calendar screen's state. */
class CalendarView {
	view = $state<CalendarViewKind>('month')
	span = $state<WeekSpan>(3)
	/** The day tapped in the month (its events list below); null before any tap. */
	selected = $state<Day | null>(null)
	/** The first day the week view shows; null = start from today. */
	weekFrom = $state<Day | null>(null)
	/** Bumped to ask the month view to scroll to `selected` (today button, a launch). */
	jump = $state(0)
	/** True once this phone has a layout of its own (remembered, or chosen now): a view's "Opens on" no longer applies. */
	#chosen = false

	constructor() {
		if (typeof localStorage === 'undefined') return
		const r = remembered()
		if (!r) return
		this.view = r.view
		this.span = r.span
		this.#chosen = true
	}

	/** Switches view and remembers it. */
	setView(view: CalendarViewKind) {
		this.view = view
		this.#save()
	}

	setSpan(span: WeekSpan) {
		this.span = span
		this.#save()
	}

	/**
	 * @description Opens on the shown calendar view's layout (`views.ts` `firstLayout`) while this phone hasn't
	 * chosen one; once it has, its own choice wins and this does nothing.
	 * @param layout - the layout, and its days across (null: keep the phone's)
	 */
	follow(layout: { view: CalendarViewKind; span: WeekSpan | null }) {
		if (this.#chosen) return
		this.view = layout.view
		if (layout.span) this.span = layout.span
	}

	/** Shows `day`: selects it in the month and starts the week view on it. */
	goTo(day: Day) {
		this.selected = day
		this.weekFrom = day
		this.jump++
	}

	#save() {
		this.#chosen = true
		localStorage.setItem(KEY, JSON.stringify({ view: this.view, span: this.span } satisfies Remembered))
	}
}

export const calendarView = new CalendarView()
