/*
	──────────────────────────────
	   What a widget preview shows
	──────────────────────────────
	The made-up calendar the settings pages' widget previews draw, and the decisions that make a preview
	follow the widget's options: which deadlines are kept and in what order, bars or rings, what folds into
	"+N more", how full a bar is and in what colour, the month's tints and lanes, the note's title.
	The components in this folder only draw what these functions return.

	→ KEY: each decision mirrors the real widget's Kotlin (widgets/DeadlineLayout.kt, MonthDeadlines.kt,
	  AgendaWidget.kt), so a preview changes the way the widget on the home screen will. Change both together.
	→ KEY: dates are local calendar days counted from `today`, which callers pass in, so the tests can pin it.
	→ GOTCHA: an overdue deadline is due before any upcoming one, so "Overdue first" reorders nothing in the
	  preview. The real widget's order differs only when a RUNNING deadline (a multi-day entry, "Now") began
	  before an overdue one was due; `pickDeadlines` handles that, but the sample has none, to keep the strip's
	  three bars of the approved design at the default 30 days.
*/

import { DEADLINE_COLORS, type DeadlineStage } from '@oxidian/calendar'
import type { DeadlineOptions, WidgetOptions } from '#lib/native/contract.ts'

/*
	──────────────────────────────
	        Widget colours
	──────────────────────────────
	Fixed, as the real widgets are: one dark card on any wallpaper, never the app's light or dark theme.
*/

/** The widgets' colours, from `WidgetColors` in widgets/WidgetKit.kt. */
export const WIDGET_COLORS = {
	text: '#f2f2f2',
	muted: '#a4a4a8',
	faint: '#6e6e73',
	divider: 'rgb(255 255 255 / 0.2)',
	sunday: '#ff6b6b',
	todayFill: '#f2f2f2',
	todayText: '#111111',
	/** The bar's and the ring's empty part, `TRACK` in DeadlineKit.kt. */
	track: 'rgb(255 255 255 / 0.15)',
	/** The "2d late" pill, `LATE_PILL` in DeadlineLayout.kt. */
	latePill: '#e5364b',
	/** The line under the Deadlines section, `SECTION_DIVIDER` in AgendaWidget.kt. */
	sectionDivider: 'rgb(255 255 255 / 0.33)',
	/** An event without a colour of its own, `calendarColor`'s fallback in WidgetKit.kt. */
	event: '#4f6bed'
} as const

/** Below this card opacity (percent) the widget's light text carries a shadow: `SHADOW_BELOW_OPACITY`. */
export const SHADOW_BELOW_OPACITY = 50

/**
 * @description The widget card's colour at an opacity: `WidgetOptions.card` (`#1C1B1F` at that alpha).
 * @param opacity - percent, 0 (only the text on the wallpaper) to 100 (solid); clamped
 */
export function cardColor(opacity: number): string {
	const alpha = Math.round(clamp(opacity, 0, 100)) / 100
	return `rgb(28 27 31 / ${alpha})`
}

/** @description Whether the light text needs its shadow: the wallpaper shows through the card. */
export function needsTextShadow(opacity: number): boolean {
	return opacity < SHADOW_BELOW_OPACITY
}

/*
	──────────────────────────────
	          The sample
	──────────────────────────────
	Like `sampleModel` in widgets/SampleData.kt (its deadline colours), with the names of the approved design.
*/

/** One made-up deadline: a note with a `Deadline` (its lead-up) and a one-day `Start` (when it's due). */
export interface SampleDeadline {
	/** The note's name, as the widget shows it. */
	title: string
	/** Whole days from today to its due day; negative when overdue. */
	daysLeft: number
	/** The lead-up: how many days before its due day it became present. */
	leadDays: number
	/** The note's own colour (its identity: the dot, the month's tints and lanes). */
	color: string
	/** A multi-day entry under way ("Now"): it began `-daysLeft` days ago and isn't overdue. */
	running?: boolean
}

/**
 * The made-up deadlines. Within 7, 14 or 30 days three are kept (the strip's three bars in the design); the
 * fourth is due in 40 days, so "Include deadlines due within" 60 or more adds it (and turns the strip to rings).
 */
export const SAMPLE_DEADLINES: readonly SampleDeadline[] = [
	{ title: 'Order Christmas gifts', daysLeft: 2, leadDays: 17, color: '#7fd67a' },
	{ title: 'Sign Poland trip insurance', daysLeft: -2, leadDays: 12, color: '#b388ff' },
	{ title: 'Renew passport', daysLeft: 40, leadDays: 60, color: '#ff5c8a' },
	{ title: 'Dinero bookkeeping Q4', daysLeft: 5, leadDays: 14, color: '#4fc3f7' }
]

/** One made-up timed event. */
export interface SampleEvent {
	/** Whole days from today. */
	dayOffset: number
	/** Its start, `HH:MM` on a 24-hour clock. */
	time: string
	title: string
	/** Its colour bar. */
	color: string
}

/** The made-up events, today and the next two days. */
export const SAMPLE_EVENTS: readonly SampleEvent[] = [
	{ dayOffset: 0, time: '09:00', title: 'Standup', color: WIDGET_COLORS.event },
	{ dayOffset: 0, time: '14:00', title: 'Charlotte Svendsen', color: WIDGET_COLORS.event },
	{ dayOffset: 0, time: '19:30', title: 'Suntago Waterpark', color: '#7fd67a' },
	{ dayOffset: 1, time: '03:00', title: 'Poland Trip', color: '#ff5c8a' },
	{ dayOffset: 2, time: '10:00', title: 'Dentist', color: WIDGET_COLORS.event }
]

/** One line of the sample note. */
export interface SampleTodo {
	text: string
	/** Ticked. */
	done: boolean
}

/** The sample note's to-dos. */
export const SAMPLE_TODOS: readonly SampleTodo[] = [
	{ text: 'Buy wrapping paper', done: true },
	{ text: 'Call Charlotte', done: false },
	{ text: 'Pack for Poland', done: false }
]

/*
	──────────────────────────────
	          Deadlines
	──────────────────────────────
*/

/**
 * @description A deadline's stage. Mirrors the private `stageFor` and `stageAt` in
 * packages/calendar/src/deadline.ts: a running multi-day entry is `now`; a one-day one counts down by days left.
 */
export function stageOf(sample: Pick<SampleDeadline, 'daysLeft' | 'running'>): DeadlineStage {
	if (sample.running) return 'now'
	if (sample.daysLeft < 0) return 'overdue'
	if (sample.daysLeft === 0) return 'today'
	if (sample.daysLeft <= 2) return 'near'
	if (sample.daysLeft <= 7) return 'soon'
	return 'far'
}

/** @description The countdown beside the name: `5d`, `Tomorrow`, `Today`, `2d late`, `Now` (deadline.ts `countdownFor`). */
export function countdownOf(stage: DeadlineStage, daysLeft: number): string {
	if (stage === 'now') return 'Now'
	if (stage === 'today') return 'Today'
	if (stage === 'overdue') return `${-daysLeft}d late`
	if (daysLeft === 1) return 'Tomorrow'
	return `${daysLeft}d`
}

/** @description The text inside a ring: the countdown, an overdue one shortened to `2d!` (`ringText`). */
export function ringTextOf(stage: DeadlineStage, daysLeft: number): string {
	return stage === 'overdue' ? `${-daysLeft}d!` : countdownOf(stage, daysLeft)
}

/** @description The share of a deadline's lead-up that has passed, 0 to 1 (1 once it's due, or running). */
export function progressOf(sample: SampleDeadline): number {
	if (sample.running || sample.leadDays <= 0) return 1
	return clamp((sample.leadDays - sample.daysLeft) / sample.leadDays, 0, 1)
}

/**
 * @description How full a bar or ring is (`deadlineFill`).
 * @param timeUsed - fill with the share of the lead-up used (true), or with the share left
 */
export function fillOf(progress: number, timeUsed: boolean): number {
	const used = clamp(progress, 0, 1)
	return timeUsed ? used : 1 - used
}

/**
 * @description The countdown's and the fill's colour (`deadlineAccent`): the stage's urgency colour (the text
 * colour while it's far off), or the note's own colour.
 */
export function accentOf(stage: DeadlineStage, identity: string, urgency: boolean): string {
	if (!urgency) return identity
	return DEADLINE_COLORS[stage] ?? WIDGET_COLORS.text
}

/** One deadline, decided for drawing. */
export interface ShownDeadline {
	title: string
	/** The countdown text, or for an overdue one the pill's `2d late`. */
	countdown: string
	/** The countdown inside a ring. */
	ringText: string
	/** Drawn with the red pill instead of a countdown. */
	overdue: boolean
	/** The note's own colour: the dot. */
	identity: string
	/** The countdown's and the fill's colour. */
	accent: string
	/** How full its bar or ring is, 0 to 1. */
	fill: number
}

/**
 * @description The deadlines a widget shows, in order (`pickDeadlines`): those due within `within` days (an
 * overdue or running one always: its days left are negative), overdue first when `overdueFirst`, then by when
 * they're due.
 */
export function pickDeadlines(samples: readonly SampleDeadline[], options: DeadlineOptions): ShownDeadline[] {
	const kept = samples.filter((s) => s.daysLeft <= options.within)
	const sorted = [...kept].sort((a, b) => {
		if (options.overdueFirst) {
			const overdue = Number(stageOf(b) === 'overdue') - Number(stageOf(a) === 'overdue')
			if (overdue !== 0) return overdue
		}
		return a.daysLeft - b.daysLeft
	})
	return sorted.map((s) => {
		const stage = stageOf(s)
		return {
			title: s.title,
			countdown: countdownOf(stage, s.daysLeft),
			ringText: ringTextOf(stage, s.daysLeft),
			overdue: stage === 'overdue',
			identity: s.color,
			accent: accentOf(stage, s.color, options.urgency),
			fill: fillOf(progressOf(s), options.timeUsed)
		}
	})
}

/** The most rings one row holds in a preview: as many as fit a phone-wide widget. */
export const PREVIEW_RING_CAPACITY = 5

/** The Schedule widget's Deadlines section, or the strip: what it draws and what it folds away. */
export interface DeadlineSection {
	/** One row of rings (true), or a bar each. */
	rings: boolean
	shown: ShownDeadline[]
	/** The rest, named in the "+N more" line. */
	folded: ShownDeadline[]
}

/**
 * @description The Schedule widget's Deadlines section (`deadlineSection`): `max` bars, or one row of rings;
 * null when the section is off or nothing is kept.
 */
export function scheduleSection(deadlines: ShownDeadline[], options: DeadlineOptions): DeadlineSection | null {
	if (!options.show || deadlines.length === 0) return null
	const rings = options.style === 'rings'
	const room = rings ? PREVIEW_RING_CAPACITY : clamp(options.max, 1, 5)
	return { rings, shown: deadlines.slice(0, room), folded: deadlines.slice(room) }
}

/** The strip shows bars for up to this many deadlines; more switch it to rings (`STRIP_MAX_BARS`). */
export const STRIP_MAX_BARS = 3

/** @description The strip's layout: 1–3 deadlines as bars, 4 or more (or any with `alwaysRings`) as rings. */
export function stripSection(deadlines: ShownDeadline[], options: DeadlineOptions): DeadlineSection {
	const rings = options.alwaysRings || deadlines.length > STRIP_MAX_BARS
	const room = rings ? PREVIEW_RING_CAPACITY : STRIP_MAX_BARS
	return { rings, shown: deadlines.slice(0, room), folded: deadlines.slice(room) }
}

/** @description The "+2 more · Renew passport · …" line for folded deadlines (`moreLine`); null when none are. */
export function moreLine(folded: ShownDeadline[]): string | null {
	if (folded.length === 0) return null
	return [`+${folded.length} more`, ...folded.map((d) => d.title)].join(' · ')
}

/*
	──────────────────────────────
	         Days and dates
	──────────────────────────────
	English names, as the approved design; the real widget uses the phone's language.
*/

const WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const
const MONTHS_LONG = [
	'January',
	'February',
	'March',
	'April',
	'May',
	'June',
	'July',
	'August',
	'September',
	'October',
	'November',
	'December'
] as const

/** The month grid's weekday letters, Monday first. */
export const WEEKDAY_LETTERS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'] as const

/** @description Local midnight of `day`, `offset` days later. */
export function addDays(day: Date, offset: number): Date {
	return new Date(day.getFullYear(), day.getMonth(), day.getDate() + offset)
}

/** @description A day's heading in the Schedule widget (`dayHeading`): "Today, Wed, Dec 16", or "Fri, Dec 18". */
export function dayHeading(day: Date, today: Date): string {
	const date = `${WEEKDAYS_SHORT[day.getDay()]}, ${MONTHS_SHORT[day.getMonth()]} ${day.getDate()}`
	const offset = Math.round((startOfDay(day).getTime() - startOfDay(today).getTime()) / 86_400_000)
	if (offset === 0) return `Today, ${date}`
	if (offset === 1) return `Tomorrow, ${date}`
	return date
}

/** @description The Day widget's heading: "Wed 16". */
export function shortDayHeading(day: Date): string {
	return `${WEEKDAYS_SHORT[day.getDay()]} ${day.getDate()}`
}

/** @description The month's name, as the Month widget's header shows it. */
export function monthName(day: Date): string {
	return MONTHS_LONG[day.getMonth()]
}

/** One day in the Schedule widget below its header. */
export interface ScheduleDay {
	/** Null for today: the widget's own header names today. */
	heading: string | null
	events: SampleEvent[]
}

/**
 * @description The days a Schedule widget shows (`days` ahead, today included): today's events under the
 * header, then a heading per later day that has events.
 */
export function scheduleDays(days: number, today: Date, events: readonly SampleEvent[] = SAMPLE_EVENTS): ScheduleDay[] {
	const shown: ScheduleDay[] = []
	for (let offset = 0; offset < Math.max(1, days); offset++) {
		const onDay = events.filter((e) => e.dayOffset === offset)
		if (offset === 0) shown.push({ heading: null, events: onDay })
		else if (onDay.length > 0) shown.push({ heading: dayHeading(addDays(today, offset), today), events: onDay })
	}
	return shown
}

/*
	──────────────────────────────
	          The month
	──────────────────────────────
*/

/** A lane's piece on one day (Lanes). */
export interface LanePiece {
	/** The lane row, 0 nearest the date. */
	row: number
	color: string
	/** The lane starts on this day (rounded left end). */
	start: boolean
	/** The lane ends on this day: its due day, or today for an overdue one (rounded right end). */
	end: boolean
}

/** One cell of the month grid. */
export interface MonthCell {
	/** The day of the month, or null for a cell outside it. */
	date: number | null
	today: boolean
	sunday: boolean
	/** The selected deadline's tint behind the day (One at a time), 0 to 1; 0 for none. */
	tint: number
	tintColor: string | null
	/** Deadlines due this day, as small flags in their own colour (One at a time). */
	flags: string[]
	/** Lane pieces under the date (Lanes). */
	lanes: LanePiece[]
}

/** The most lane rows drawn under the dates (`MAX_LANES`). */
export const MAX_LANES = 3

/**
 * @description The month grid of `today`'s month, Monday first, with the deadline marks the options ask for.
 * @param samples - the deadlines; the month shows all present ones (`within` is the list's and the strip's)
 * @param selected - the deadline One at a time tints: its title
 */
export function monthGrid(today: Date, options: DeadlineOptions, samples: readonly SampleDeadline[] = SAMPLE_DEADLINES, selected = MONTH_SELECTED): MonthCell[][] {
	const first = new Date(today.getFullYear(), today.getMonth(), 1)
	const length = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate()
	// getDay() is 0 for Sunday; Monday-first puts Sunday last.
	const lead = (first.getDay() + 6) % 7
	// The deadlines due soonest get the lanes; the rest still have their place in the list, just no line.
	const lanes = options.show && options.monthStyle === 'lanes' ? [...samples].sort((x, y) => x.daysLeft - y.daysLeft).slice(0, MAX_LANES) : []
	const tinted = options.show && options.monthStyle === 'one' ? samples.find((s) => s.title === selected) ?? null : null

	const weeks: MonthCell[][] = []
	for (let index = 0; index < Math.ceil((lead + length) / 7) * 7; index++) {
		const date = index - lead + 1
		const inMonth = date >= 1 && date <= length
		const offset = date - today.getDate()
		const cell: MonthCell = {
			date: inMonth ? date : null,
			today: inMonth && offset === 0,
			sunday: index % 7 === 6,
			tint: 0,
			tintColor: null,
			flags: [],
			lanes: []
		}
		if (inMonth && tinted) {
			cell.tint = tintOn(tinted, offset)
			cell.tintColor = cell.tint > 0 ? tinted.color : null
		}
		if (inMonth && options.show && options.monthStyle === 'one') {
			cell.flags = samples.filter((s) => s.daysLeft === offset).map((s) => s.color)
		}
		if (inMonth) cell.lanes = lanes.flatMap((s, row) => lanePiece(s, row, offset, date === 1, date === length))
		if (index % 7 === 0) weeks.push([])
		weeks[weeks.length - 1].push(cell)
	}
	return weeks
}

/** The deadline the Month preview's One at a time tints, as if it was tapped. */
export const MONTH_SELECTED = 'Order Christmas gifts'

/**
 * @description How strong the selected deadline's tint is on a day (`DayTint.alpha`): from today (an upcoming
 * one) up to its due day, deepening toward it; 0 outside that.
 * @param offset - the day, in days from today
 */
export function tintOn(sample: SampleDeadline, offset: number): number {
	const from = sample.daysLeft < 0 ? sample.daysLeft - sample.leadDays : 0
	if (offset < from || offset > sample.daysLeft) return 0
	const span = Math.max(1, sample.daysLeft - from)
	return 0.35 + 0.5 * ((offset - from) / span)
}

/**
 * @description A deadline's lane on one day (`laneSpan`): from where its lead-up began to its due day (an
 * overdue one's runs on to today), cut at the month's edges.
 * @param offset - the day, in days from today
 * @param monthStart - the day is the month's first; a lane begun earlier is cut there, not rounded
 * @param monthEnd - the day is the month's last
 */
function lanePiece(sample: SampleDeadline, row: number, offset: number, monthStart: boolean, monthEnd: boolean): LanePiece[] {
	const from = sample.daysLeft - sample.leadDays
	const to = sample.daysLeft < 0 ? 0 : sample.daysLeft
	if (offset < from || offset > to) return []
	return [{ row, color: sample.color, start: offset === from && !monthStart, end: offset === to && !monthEnd }]
}

/*
	──────────────────────────────
	           The note
	──────────────────────────────
*/

/** The Note widget preview's header and whether it has a note to show. */
export interface NoteLook {
	/** The header: the note's name, or "Note" when none is picked. */
	title: string
	/** No note: the "Pick a note" button instead of the to-dos. */
	pick: boolean
}

/**
 * @description What a Note widget is titled (`noteName` in CalendarModel.kt): the note's file name without its
 * folders and `.md`. A daily note is named by its date format, so its title follows the format; a path not yet
 * known (a format being typed) falls back to today's date as the design shows it, "17 Dec 2026".
 */
export function noteLook(note: WidgetOptions['note'], today: Date): NoteLook {
	if (note === null) return { title: 'Note', pick: true }
	const name = noteName(note.path)
	if (name !== '') return { title: name, pick: false }
	return { title: note.kind === 'daily' ? `${today.getDate()} ${MONTHS_SHORT[today.getMonth()]} ${today.getFullYear()}` : 'Note', pick: false }
}

/** @description A note's name from its vault path: the file name without folders and `.md`. */
export function noteName(path: string): string {
	return (path.split('/').at(-1) ?? '').replace(/\.md$/i, '')
}

/** @description `value` held within `low` and `high`. */
function clamp(value: number, low: number, high: number): number {
	return Math.min(high, Math.max(low, value))
}

/** @description Local midnight of a day. */
function startOfDay(day: Date): Date {
	return new Date(day.getFullYear(), day.getMonth(), day.getDate())
}
