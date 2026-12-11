/*
	The calendar screen's place: which view, which day is selected, where the week view starts.
	A module-level store, so opening an event and coming back keeps the screen where it was.
	The view and the week's day count are also remembered across launches (localStorage).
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

function remembered(): Remembered {
	try {
		const value = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Remembered> | null
		return { view: value?.view ?? 'month', span: value?.span ?? 3 }
	} catch (error) {
		// RECOVER: an unreadable value only loses the remembered view.
		console.warn('[oxidian-companion] remembered calendar view unreadable', error)
		return { view: 'month', span: 3 }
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

	constructor() {
		if (typeof localStorage === 'undefined') return
		const r = remembered()
		this.view = r.view
		this.span = r.span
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

	/** Shows `day`: selects it in the month and starts the week view on it. */
	goTo(day: Day) {
		this.selected = day
		this.weekFrom = day
		this.jump++
	}

	#save() {
		localStorage.setItem(KEY, JSON.stringify({ view: this.view, span: this.span } satisfies Remembered))
	}
}

export const calendarView = new CalendarView()
