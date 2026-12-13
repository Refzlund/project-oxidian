/*
	──────────────────────────────
	   Mermaid Gantt charts to shapes
	──────────────────────────────
	Reads `gantt` code into the canvas's own elements: a bar per task on a time axis, a frame per section
	holding its rows, milestones as small diamonds, `vert` markers as dashed lines, and a simple axis
	(a line, ticks and date labels) under the chart.

	→ KEY: dates are worked out as Mermaid's scheduler does: a task with no start begins where the task
	  written before it ends, `after a b` at the latest end of those, `until a b` at the earliest start,
	  durations (`3d`, `1w`, `24h`, `1M`) added to the start, and each excluded day (`excludes`) pushes a
	  task's end one day later, unless the end was written as a YYYY-MM-DD date.
	→ NOTE: everything is read and shown in UTC, and fields a `dateFormat` leaves out (the day, for
	  `HH:mm`) are taken from 1 January 1970 rather than today, so the same code always draws the same.
	→ NOTE: the axis and ticks are FREE lines and plain text boxes: nothing attaches to them, so they keep
	  their exact place after a paste.
*/

import type { Point } from './geometry'
import { fontSize, labelText, MermaidError, plainLabel, quoteOf, Shapes, unwrappedLines, type BoxLook, type MeasureLabel, type MermaidResult } from './mermaid-common'

/*
	──────────────────────────────
	        What the code says
	──────────────────────────────
*/

/** A task's tags, which say how its bar looks. */
type Tag = 'active' | 'done' | 'crit' | 'milestone' | 'vert'

const tagNames: readonly Tag[] = ['active', 'done', 'crit', 'milestone', 'vert']

/** One task as written: its name, section, tags and the start and end fields still unread. */
interface TaskLine {
	/** What its bar is labelled (Markdown, escaped so it reads as written). */
	text: string
	/** Its id, for `after` / `until`; only a task with three fields has one. */
	id?: string
	/** The section it's in, as an index into the sections; none before the first section. */
	section?: number
	tags: Set<Tag>
	/** Its start as written (a date or `after …`); none to start where the task before it ends. */
	start?: string
	/** Its end as written: a date, a duration or `until …`. */
	end: string
}

/** A Gantt chart as read. */
interface GanttScript {
	/** The chart's title (Markdown, escaped), when it has one. */
	title?: string
	/** The sections' names, in order. */
	sections: string[]
	/** The tasks, in the order written. */
	tasks: TaskLine[]
	/** How dates are written (`dateFormat`). */
	dateFormat: string
	/** How the axis writes dates (`axisFormat`), when given. */
	axisFormat?: string
	/** The ticks' spacing (`tickInterval`), when given and valid. */
	tickInterval?: { count: number; unit: TickUnit }
	/** The day a week starts on for weekly ticks (`weekday`), 0 for Sunday. */
	weekday: number
	/** What `excludes` lists: `weekends`, weekday names and dates, lower-cased. */
	excludes: string[]
	/** What `includes` lists: dates never excluded. */
	includes: string[]
	/** The first day of the weekend (`weekend friday`): 5 Friday, 6 Saturday, as ISO weekdays. */
	weekendStart: number
	/** `inclusiveEndDates`: an end written as a date is the last day of the task, not the day after. */
	inclusiveEnds: boolean
	/** Distinct sentences for the user about what was approximated or left out. */
	warnings: Set<string>
}

/** Units a `tickInterval` can be in. */
type TickUnit = 'millisecond' | 'second' | 'minute' | 'hour' | 'day' | 'week' | 'month'

const weekdayNames = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']

/**
 * The code's statements: its lines (without a fence, front matter or directives), split at `;`, without
 * `%%` comments.
 * → NOTE: not the shared `statementsOf`, which keeps quoted text together across lines and splits a
 *   character code's `;` (`#9829;`); Mermaid's task lines end only at a line end or `;`.
 */
function statementsIn(source: string): string[] {
	return unwrappedLines(source).flatMap((line) => {
		if (line.trim().startsWith('%%')) return []
		const guarded = line.replace(/#(\w+);/g, '#$1\u0000').replace(/%%.*$/, '')
		return guarded
			.split(';')
			.map((part) => part.replace(/\u0000/g, ';').trim())
			.filter(Boolean)
	})
}

/** Text from the code as the canvas should show it: `<br>` and character codes read, Markdown escaped. */
const shown = (raw: string) => plainLabel(labelText(raw))

/**
 * Reads Gantt chart code into its settings, sections and tasks. A line that can't be read is skipped
 * with a warning.
 * @throws MermaidError when the code doesn't start with `gantt`.
 */
function readGantt(source: string): GanttScript {
	const statements = statementsIn(source)
	if (!statements.length || !/^gantt\s*$/i.test(statements[0])) {
		throw new MermaidError('This doesn’t look like a Mermaid Gantt chart: it should start with “gantt”.')
	}
	const script: GanttScript = {
		sections: [],
		tasks: [],
		dateFormat: 'YYYY-MM-DD',
		weekday: 0,
		excludes: [],
		includes: [],
		weekendStart: 6,
		inclusiveEnds: false,
		warnings: new Set()
	}
	const { warnings } = script
	let describing = false
	for (const statement of statements.slice(1)) {
		let found: RegExpExecArray | null
		// The lines of a multi-line accessibility description (`accDescr { … }`), which draws nothing.
		if (describing) {
			if (statement.includes('}')) describing = false
			continue
		}
		if (/^accDescr\s*\{/i.test(statement)) {
			describing = !statement.includes('}')
			continue
		}
		if (/^(?:accTitle|accDescr)\s*:/i.test(statement)) continue
		if ((found = /^(title|dateFormat|axisFormat|tickInterval|excludes|includes|weekend|weekday|todayMarker|section|click)\s+(.+)$/i.exec(statement))) {
			const value = found[2].trim()
			switch (found[1].toLowerCase()) {
				case 'title':
					script.title = shown(value)
					break
				case 'dateformat':
					script.dateFormat = value
					break
				case 'axisformat':
					script.axisFormat = value
					break
				case 'tickinterval': {
					// Mermaid's own pattern; anything else it ignores, and so does this.
					const tick = /^([1-9][0-9]*)(millisecond|second|minute|hour|day|week|month)$/.exec(value)
					if (tick) script.tickInterval = { count: Number(tick[1]), unit: tick[2] as TickUnit }
					break
				}
				case 'excludes':
					script.excludes.push(...value.toLowerCase().split(/[\s,]+/).filter(Boolean))
					break
				case 'includes':
					script.includes.push(...value.toLowerCase().split(/[\s,]+/).filter(Boolean))
					break
				case 'weekend':
					if (value.toLowerCase() === 'friday') script.weekendStart = 5
					break
				case 'weekday': {
					const day = weekdayNames.indexOf(value.toLowerCase())
					if (day >= 0) script.weekday = day
					break
				}
				case 'todaymarker':
					if (value.toLowerCase() !== 'off') warnings.add('The today marker was left out.')
					break
				case 'section':
					script.sections.push(labelText(value).replace(/\s*\n\s*/g, ' '))
					break
				case 'click':
					warnings.add('Click actions (click) were left out.')
					break
			}
			continue
		}
		if (/^inclusiveEndDates$/i.test(statement)) {
			script.inclusiveEnds = true
			continue
		}
		if (/^topAxis$/i.test(statement)) {
			warnings.add('The time axis was drawn below the chart (topAxis was left out).')
			continue
		}
		const colon = statement.indexOf(':')
		const task = colon > 0 ? readTask(statement.slice(0, colon), statement.slice(colon + 1)) : null
		if (!task) {
			warnings.add(`A line that couldn’t be read was skipped: ${quoteOf(statement)}.`)
			continue
		}
		if (script.sections.length) task.section = script.sections.length - 1
		script.tasks.push(task)
	}
	return script
}

/**
 * A task line's name and fields (`Name :done, des1, 2014-01-06, 3d`): tags first, then one to three
 * fields read as Mermaid's table says (the end; the start and end; the id, start and end).
 * @returns Nothing when the fields can't be read.
 */
function readTask(name: string, data: string): TaskLine | null {
	const fields = data.split(',').map((field) => field.trim())
	const tags = new Set<Tag>()
	while (fields.length && (tagNames as readonly string[]).includes(fields[0])) tags.add(fields.shift() as Tag)
	if (fields.length === 0 || fields.length > 3 || fields.some((field) => !field)) return null
	const text = shown(name.trim())
	if (fields.length === 1) return { text, tags, end: fields[0] }
	if (fields.length === 2) return { text, tags, start: fields[0], end: fields[1] }
	return { text, tags, id: fields[0], start: fields[1], end: fields[2] }
}

/*
	──────────────────────────────
	            Dates
	──────────────────────────────
	Dates are milliseconds since 1970 in UTC throughout.
*/

const day = 86_400_000
const monthNames = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']

/** The parts of a date a format's tokens read; what's missing comes from 1 January 1970. */
interface DateParts {
	year?: number
	/** 1–12. */
	month?: number
	day?: number
	hour?: number
	minute?: number
	second?: number
	millisecond?: number
	/** `a` / `A`: whether a 12-hour clock reading is after noon. */
	afternoon?: boolean
	/** `X` / `x`: the whole date, as a Unix time in milliseconds. */
	epoch?: number
}

/** What one format token matches, and what it sets. */
interface DateToken {
	/** A pattern for its text (no capturing groups). */
	pattern: string
	read: (text: string, parts: DateParts) => void
}

/** The format tokens the canvas can read (dayjs's), each with its text's pattern. */
const dateTokens: Record<string, DateToken> = {
	YYYY: { pattern: '\\d{4}', read: (text, parts) => (parts.year = Number(text)) },
	Y: { pattern: '[+-]?\\d+', read: (text, parts) => (parts.year = Number(text)) },
	YY: { pattern: '\\d{2}', read: (text, parts) => (parts.year = Number(text) + (Number(text) > 68 ? 1900 : 2000)) },
	Q: { pattern: '[1-4]', read: (text, parts) => (parts.month = (Number(text) - 1) * 3 + 1) },
	MMMM: { pattern: '[A-Za-z]+', read: (text, parts) => (parts.month = monthNames.indexOf(text.toLowerCase()) + 1 || NaN) },
	MMM: { pattern: '[A-Za-z]{3}', read: (text, parts) => (parts.month = monthNames.findIndex((name) => name.startsWith(text.toLowerCase())) + 1 || NaN) },
	MM: { pattern: '\\d{2}', read: (text, parts) => (parts.month = Number(text)) },
	M: { pattern: '\\d{1,2}', read: (text, parts) => (parts.month = Number(text)) },
	Do: { pattern: '\\d{1,2}(?:st|nd|rd|th)', read: (text, parts) => (parts.day = Number.parseInt(text)) },
	DD: { pattern: '\\d{2}', read: (text, parts) => (parts.day = Number(text)) },
	D: { pattern: '\\d{1,2}', read: (text, parts) => (parts.day = Number(text)) },
	HH: { pattern: '\\d{2}', read: (text, parts) => (parts.hour = Number(text)) },
	H: { pattern: '\\d{1,2}', read: (text, parts) => (parts.hour = Number(text)) },
	hh: { pattern: '\\d{2}', read: (text, parts) => (parts.hour = Number(text)) },
	h: { pattern: '\\d{1,2}', read: (text, parts) => (parts.hour = Number(text)) },
	mm: { pattern: '\\d{2}', read: (text, parts) => (parts.minute = Number(text)) },
	m: { pattern: '\\d{1,2}', read: (text, parts) => (parts.minute = Number(text)) },
	ss: { pattern: '\\d{2}', read: (text, parts) => (parts.second = Number(text)) },
	s: { pattern: '\\d{1,2}', read: (text, parts) => (parts.second = Number(text)) },
	SSS: { pattern: '\\d{3}', read: (text, parts) => (parts.millisecond = Number(text)) },
	SS: { pattern: '\\d{2}', read: (text, parts) => (parts.millisecond = Number(text) * 10) },
	S: { pattern: '\\d', read: (text, parts) => (parts.millisecond = Number(text) * 100) },
	A: { pattern: 'AM|PM', read: (text, parts) => (parts.afternoon = text === 'PM') },
	a: { pattern: 'am|pm', read: (text, parts) => (parts.afternoon = text === 'pm') },
	X: { pattern: '-?\\d+(?:\\.\\d+)?', read: (text, parts) => (parts.epoch = Number(text) * 1000) },
	x: { pattern: '-?\\d+', read: (text, parts) => (parts.epoch = Number(text)) }
}

/** Reads a date written in one format; nothing when the text isn't a date in it. */
type DateReader = (text: string) => number | undefined

/**
 * A reader for dates written in `format` (dayjs's tokens: `YYYY-MM-DD`, `DD.MM.YY`, `HH:mm`, `X` …;
 * `[text]` is literal). The whole text must match.
 * @returns Nothing when the format has a token the canvas can't read (day of year, time zones, weeks).
 */
function dateReader(format: string): DateReader | null {
	const tokens = format.match(/\[[^\]]*\]|YYYY|YY|Y|Q|M{1,4}|Do|DD|D|HH|H|hh|h|mm|m|ss|s|S{1,3}|A|a|X|x|[A-Za-z]+|[^A-Za-z[]+/g) ?? []
	const reads: DateToken['read'][] = []
	let pattern = ''
	for (const token of tokens) {
		const known = dateTokens[token]
		if (known) {
			pattern += `(${known.pattern})`
			reads.push(known.read)
		} else if (/^[A-Za-z]/.test(token)) return null
		else pattern += (token.startsWith('[') ? token.slice(1, -1) : token).replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&')
	}
	const whole = new RegExp(`^${pattern}$`)
	return (text) => {
		const match = whole.exec(text.trim())
		if (!match) return undefined
		const parts: DateParts = {}
		reads.forEach((read, index) => read(match[index + 1], parts))
		if (parts.epoch !== undefined) return parts.epoch
		let hour = parts.hour ?? 0
		if (parts.afternoon !== undefined && hour < 12 && parts.afternoon) hour += 12
		else if (parts.afternoon === false && hour === 12) hour = 0
		const year = parts.year ?? 1970
		const month = (parts.month ?? 1) - 1
		const date = parts.day ?? 1
		const time = Date.UTC(year, month, date, hour, parts.minute ?? 0, parts.second ?? 0, parts.millisecond ?? 0)
		// (Rejects 31 February and 25:00, which `Date.UTC` would roll over into the next month or day.)
		const check = new Date(time)
		if (Number.isNaN(time) || check.getUTCMonth() !== month || check.getUTCDate() !== date || hour > 23 || (parts.minute ?? 0) > 59 || (parts.second ?? 0) > 59) return undefined
		// (`Date.UTC` reads years 0–99 as 1900–1999.)
		return year < 100 ? new Date(check).setUTCFullYear(year) : time
	}
}

/** A date plus a Mermaid duration (`3d`, `1.5w`, `24h`, `1M`, `500ms`); nothing when it isn't one. */
function plusDuration(start: number, text: string): number | undefined {
	const match = /^(\d+(?:\.\d+)?)(ms|[Mdhmswy])$/.exec(text.trim())
	if (!match) return undefined
	const amount = Number(match[1])
	const date = new Date(start)
	switch (match[2]) {
		case 'ms':
			return start + amount
		case 's':
			return start + amount * 1000
		case 'm':
			return start + amount * 60_000
		case 'h':
			return start + amount * 3_600_000
		// Days and weeks are whole days, as Mermaid rounds them.
		case 'd':
			return start + Math.round(amount) * day
		case 'w':
			return start + Math.round(7 * amount) * day
		case 'M':
			return date.setUTCMonth(date.getUTCMonth() + Math.round(amount))
		default:
			return date.setUTCFullYear(date.getUTCFullYear() + Math.round(amount))
	}
}

/** A task's place in time. */
interface Span {
	start: number
	end: number
}

/** The tasks' dates, and the tasks whose dates couldn't be worked out. */
interface Schedule {
	/** Each task's start and end, by index; none for a task that couldn't be placed. */
	spans: (Span | undefined)[]
	/** The names of the tasks that couldn't be placed. */
	unplaced: string[]
}

/**
 * Works out every task's start and end as Mermaid does (see the file's notes), going over the tasks
 * until nothing more can be worked out, so a task may refer to one written after it.
 * @param warnings - Gets a sentence for lengths that couldn't be read and references to unknown tasks.
 */
function scheduleTasks(script: GanttScript, read: DateReader, warnings: Set<string>): Schedule {
	const { tasks } = script
	const byId = new Map<string, number>()
	tasks.forEach((task, index) => task.id && byId.set(task.id, index))
	const starts: (number | undefined)[] = tasks.map(() => undefined)
	const ends: (number | undefined)[] = tasks.map(() => undefined)
	const failed = new Set<number>()
	const isoDate = dateReader('YYYY-MM-DD')!

	// The known tasks a list names (`after a b`); unknown ones are left out with a warning.
	const named = (list: string) =>
		list.split(/\s+/).flatMap((id) => {
			const index = byId.get(id)
			if (index === undefined) warnings.add('References to tasks that don’t exist (in “after” or “until”) were left out.')
			return index === undefined ? [] : [index]
		})
	// A start or end that waits on other tasks: undefined while one isn't known yet, null if one never will be.
	const fromTasks = (indexes: number[], values: (number | undefined)[], pick: (...values: number[]) => number) => {
		if (indexes.some((index) => failed.has(index))) return null
		if (indexes.some((index) => values[index] === undefined)) return undefined
		return pick(...indexes.map((index) => values[index]!))
	}
	const startOf = (index: number): number | null | undefined => {
		const written = tasks[index].start
		const after = written && /^after\s+(.+)$/.exec(written)
		const referenced = after ? named(after[1].trim()) : []
		if (!written || (after && !referenced.length)) {
			// No start (or none that exists): where the task written before it ends.
			if (index === 0) return null
			return fromTasks([index - 1], ends, Math.max)
		}
		if (after) return fromTasks(referenced, ends, Math.max)
		// Mermaid reads a start of bare digits as milliseconds when dates are Unix times.
		if (/^[xX]$/.test(script.dateFormat.trim()) && /^\d+$/.test(written)) return Number(written)
		return read(written) ?? null
	}
	const endOf = (index: number, start: number): number | null | undefined => {
		const written = tasks[index].end
		const until = /^until\s+(.+)$/.exec(written)
		if (until) {
			const referenced = named(until[1].trim())
			return referenced.length ? fromTasks(referenced, starts, Math.min) : start
		}
		const date = read(written)
		if (date !== undefined) return script.inclusiveEnds ? date + day : date
		const later = plusDuration(start, written)
		if (later !== undefined) return later
		warnings.add('A task length that couldn’t be read was taken as zero, as Mermaid does.')
		return start
	}

	for (let changed = true; changed; ) {
		changed = false
		tasks.forEach((task, index) => {
			if (failed.has(index) || ends[index] !== undefined) return
			if (starts[index] === undefined) {
				const start = startOf(index)
				if (start === null) failed.add(index)
				if (start === null || start === undefined) {
					changed ||= start === null
					return
				}
				starts[index] = start
				changed = true
			}
			const end = endOf(index, starts[index]!)
			if (end === null) failed.add(index)
			if (end === null || end === undefined) {
				changed ||= end === null
				return
			}
			const manual = isoDate(task.end) !== undefined
			ends[index] = script.excludes.length && !manual ? pushedPastExcluded(starts[index]!, end, script, read) : end
			changed = true
		})
	}
	return {
		spans: tasks.map((_, index) => (ends[index] === undefined ? undefined : { start: starts[index]!, end: Math.max(starts[index]!, ends[index]!) })),
		unplaced: tasks.flatMap((task, index) => (ends[index] === undefined ? [task.text] : []))
	}
}

/**
 * A task's end moved one day later for each excluded day from the day after its start to its end
 * (the end moving as it goes), as Mermaid lengthens tasks over weekends and holidays.
 */
function pushedPastExcluded(start: number, end: number, script: GanttScript, read: DateReader): number {
	const isoDate = dateReader('YYYY-MM-DD')!
	const days = (list: string[]) => new Set(list.flatMap((entry) => [read(entry), isoDate(entry)]).filter((time): time is number => time !== undefined).map((time) => Math.floor(time / day)))
	const included = days(script.includes)
	const excludedDays = days(script.excludes)
	const excluded = (time: number) => {
		const dayNumber = Math.floor(time / day)
		if (included.has(dayNumber)) return false
		const weekday = new Date(time).getUTCDay()
		const iso = weekday || 7
		if (script.excludes.includes('weekends') && (iso === script.weekendStart || iso === script.weekendStart + 1)) return true
		return script.excludes.includes(weekdayNames[weekday]) || excludedDays.has(dayNumber)
	}
	let pushed = end
	// (Mermaid gives up past 10,000 days; so does this.)
	for (let time = start + day, steps = 0; time <= pushed && steps < 10_000; time += day, steps++) if (excluded(time)) pushed += day
	return pushed
}

/*
	──────────────────────────────
	          The time axis
	──────────────────────────────
*/

/** A tick spacing: a fixed length, or whole calendar months. */
interface TickStep {
	/** Milliseconds, for a fixed length; 0 for calendar months. */
	length: number
	/** Calendar months, for a month-based step. */
	months: number
}

/** Tick spacings to choose from when `tickInterval` isn't given, shortest first. */
const tickSteps: TickStep[] = [
	...[1, 5, 15, 30].map((n) => ({ length: n * 1000, months: 0 })),
	...[1, 5, 15, 30].map((n) => ({ length: n * 60_000, months: 0 })),
	...[1, 3, 6, 12].map((n) => ({ length: n * 3_600_000, months: 0 })),
	{ length: day, months: 0 },
	{ length: 2 * day, months: 0 },
	{ length: 7 * day, months: 0 },
	...[1, 3, 6, 12, 60, 120, 600, 1200].map((months) => ({ length: 0, months }))
]

/** The tick spacing `tickInterval` asks for. */
function stepOf(interval: { count: number; unit: TickUnit }): TickStep {
	const lengths: Record<TickUnit, number> = { millisecond: 1, second: 1000, minute: 60_000, hour: 3_600_000, day, week: 7 * day, month: 0 }
	return interval.unit === 'month' ? { length: 0, months: interval.count } : { length: interval.count * lengths[interval.unit], months: 0 }
}

/**
 * The ticks from `from` to `to`, each on a whole step: midnight for days, the week's first day for
 * weeks (`weekday`), the 1st for months, 1 January for years.
 */
function ticksOf(from: number, to: number, step: TickStep, weekday: number): number[] {
	const ticks: number[] = []
	if (step.months) {
		const first = new Date(from)
		const months = first.getUTCFullYear() * 12 + first.getUTCMonth()
		for (let month = Math.floor(months / step.months) * step.months; ticks.length < 500; month += step.months) {
			const tick = Date.UTC(Math.floor(month / 12), month % 12, 1)
			if (tick > to) break
			if (tick >= from) ticks.push(tick)
		}
		return ticks
	}
	// (1 January 1970 was a Thursday, so a week's start is offset from the epoch.)
	const offset = step.length % (7 * day) === 0 ? ((weekday - 4 + 7) % 7) * day : 0
	for (let tick = Math.ceil((from - offset) / step.length) * step.length + offset; tick <= to && ticks.length < 500; tick += step.length) ticks.push(tick)
	return ticks
}

const shortMonths = monthNames.map((name) => name[0].toUpperCase() + name.slice(1, 3))
const shortDays = weekdayNames.map((name) => name[0].toUpperCase() + name.slice(1, 3))

/**
 * A date written with a d3 time format (`%Y-%m-%d`, `%H:%M`, `%b %d` …), in UTC.
 * @param leftOut - Gets each directive the canvas can't write (kept as written).
 */
function formatDate(time: number, format: string, leftOut: Set<string>): string {
	const date = new Date(time)
	const pad = (value: number, size = 2) => String(value).padStart(size, '0')
	const hour = date.getUTCHours()
	const startOfYear = Date.UTC(date.getUTCFullYear(), 0, 1)
	const write = (directive: string): string => {
		switch (directive) {
			case 'Y':
				return String(date.getUTCFullYear())
			case 'y':
				return pad(date.getUTCFullYear() % 100)
			case 'm':
				return pad(date.getUTCMonth() + 1)
			case 'd':
				return pad(date.getUTCDate())
			case 'e':
				return String(date.getUTCDate()).padStart(2, ' ')
			case 'H':
				return pad(hour)
			case 'I':
				return pad(hour % 12 || 12)
			case 'M':
				return pad(date.getUTCMinutes())
			case 'S':
				return pad(date.getUTCSeconds())
			case 'L':
				return pad(date.getUTCMilliseconds(), 3)
			case 'p':
				return hour < 12 ? 'AM' : 'PM'
			case 'b':
				return shortMonths[date.getUTCMonth()]
			case 'B':
				return monthNames[date.getUTCMonth()][0].toUpperCase() + monthNames[date.getUTCMonth()].slice(1)
			case 'a':
				return shortDays[date.getUTCDay()]
			case 'A':
				return weekdayNames[date.getUTCDay()][0].toUpperCase() + weekdayNames[date.getUTCDay()].slice(1)
			case 'j':
				return pad(Math.floor((time - startOfYear) / day) + 1, 3)
			case 'w':
				return String(date.getUTCDay())
			case 'x':
				return `${write('m')}/${write('d')}/${write('Y')}`
			case 'X':
				return `${write('H')}:${write('M')}:${write('S')}`
			case 'c':
				return `${write('a')} ${write('b')} ${write('e')} ${write('X')} ${write('Y')}`
			case 's':
				return String(Math.floor(time / 1000))
			case 'Q':
				return String(time)
			case '%':
				return '%'
			default:
				leftOut.add(`%${directive}`)
				return `%${directive}`
		}
	}
	// (d3's padding modifiers, `%-d` and `%_d`, are read as the plain directive.)
	return format.replace(/%[-_0]?(.)/g, (_, directive: string) => write(directive))
}

/*
	──────────────────────────────
	          Drawing it
	──────────────────────────────
*/

/** Room left above a frame for its name, which the editor draws above the frame. */
const frameNameRoom = 24
/** A task row's height, and the bar's height in it. */
const row = { h: 36, bar: 28 }
/** Room between a frame and what's in it. */
const framePad = 10
/** The narrowest and widest the time axis is drawn. */
const axisWidth = { least: 800, most: 1600 }

/** A bar's look for its tags: done grey, active light, critical outlined red, others blue. */
function barLook(tags: Set<Tag>): BoxLook {
	const crit = tags.has('crit')
	if (tags.has('done')) return { fill: 'muted/30', stroke: crit ? 'red' : 'muted', ...(crit ? { strokeWidth: 2 } : {}) }
	if (tags.has('active')) return { fill: crit ? 'red/15' : 'blue/15', stroke: crit ? 'red' : 'blue', ...(crit ? { strokeWidth: 2 } : {}) }
	return crit ? { fill: 'red/30', stroke: 'red', strokeWidth: 2 } : { fill: 'blue/40' }
}

/**
 * The canvas elements for Mermaid `gantt` code: a bar per task on a time axis, sections as frames,
 * milestones as diamonds, `vert` markers as dashed lines, and the axis with its ticks and dates.
 * @param at - Where the chart's top-left corner goes.
 * @param measure - Measures labels, so a task's name goes inside its bar only when it fits.
 * @throws MermaidError when the code isn't a Gantt chart, its date format can't be read, or no task can be placed.
 */
export function ganttToElements(source: string, at: Point, measure: MeasureLabel, random: () => number): MermaidResult {
	const script = readGantt(source)
	const { warnings } = script
	if (!script.tasks.length) throw new MermaidError('This Gantt chart has no tasks to draw.')
	const read = dateReader(script.dateFormat.trim())
	if (!read) throw new MermaidError(`This Gantt chart’s date format (“${script.dateFormat}”) isn’t one the canvas can read: use parts like YYYY, MM, DD, HH and mm.`)
	const { spans, unplaced } = scheduleTasks(script, read, warnings)
	if (unplaced.length === script.tasks.length) throw new MermaidError('None of this Gantt chart’s tasks could be placed: check their dates against its date format.')
	if (unplaced.length) warnings.add(`Tasks whose dates couldn’t be worked out were left out: ${unplaced.map((name) => `“${name}”`).join(', ')}.`)
	if (script.excludes.length) warnings.add('Excluded days lengthen tasks as in Mermaid, but aren’t shaded on the chart.')

	// The time scale: wide enough that the shortest task is about 16 wide, within the axis's limits.
	const placed = spans.filter((span): span is Span => span !== undefined)
	const from = Math.min(...placed.map((span) => span.start))
	let to = Math.max(...placed.map((span) => span.end))
	if (to <= from) to = from + day
	const shortest = Math.min(...placed.map((span) => span.end - span.start).filter((length) => length > 0), to - from)
	const width = Math.round(Math.min(axisWidth.most, Math.max(axisWidth.least, (16 * (to - from)) / shortest)))
	const xOf = (time: number) => ((time - from) / (to - from)) * width

	const shapes = new Shapes(random)
	const title = script.title ? measure(script.title, fontSize) : undefined
	const verts = script.tasks.flatMap((task, index) => (task.tags.has('vert') && spans[index] ? [{ task, span: spans[index]! }] : []))
	let cursor = title ? title.h + 16 : 0
	const labelHeight = measure('M', fontSize).h
	// A row above the chart for the markers' labels.
	const vertLabels = verts.length ? cursor : undefined
	if (verts.length) cursor += labelHeight + 8
	const chartTop = cursor

	// Rows, section by section; a section's frame is made once its rows (and so its width) are known.
	const sectionRows = new Map<number | undefined, { top: number; bottom: number }>()
	let left = 0
	let right = width
	let section: number | undefined = -1
	script.tasks.forEach((task, index) => {
		const span = spans[index]
		if (!span || task.tags.has('vert')) return
		if (task.section !== section) {
			if (section !== undefined && section >= 0) cursor += framePad + 12
			section = task.section
			if (section !== undefined) {
				cursor += frameNameRoom
				sectionRows.set(section, { top: cursor, bottom: cursor })
				cursor += framePad
			}
		}
		const y = cursor + (row.h - row.bar) / 2
		const label = measure(task.text, fontSize)
		const look = barLook(task.tags)
		if (task.tags.has('milestone')) {
			const centre = xOf(span.start + (span.end - span.start) / 2)
			shapes.box('diamond', { x: centre - row.bar / 2, y, w: row.bar, h: row.bar }, '', look)
			shapes.text({ x: centre + row.bar / 2 + 6, y: y + (row.bar - label.h) / 2, w: label.w, h: label.h }, task.text)
			left = Math.min(left, centre - row.bar / 2)
			right = Math.max(right, centre + row.bar / 2 + 6 + label.w)
		} else {
			const x = xOf(span.start)
			const w = Math.max(2, xOf(span.end) - x)
			const fits = label.w + 16 <= w
			shapes.box('rectangle', { x, y, w, h: row.bar }, fits ? task.text : '', { ...look, radius: 4 })
			if (!fits) {
				// Beside the bar: to its right, or to its left near the chart's right end (as Mermaid places it).
				const after = x + w + 6 + label.w <= width
				const labelX = after ? x + w + 6 : x - 6 - label.w
				shapes.text({ x: labelX, y: y + (row.bar - label.h) / 2, w: label.w, h: label.h }, task.text)
				left = Math.min(left, labelX)
				right = Math.max(right, labelX + label.w)
			}
		}
		cursor += row.h
		if (section !== undefined) sectionRows.get(section)!.bottom = cursor
	})
	if (section !== undefined && section >= 0) cursor += framePad
	const chartBottom = cursor + 8

	for (const [index, rows] of sectionRows) {
		shapes.frame({ x: left - framePad, y: rows.top, w: right - left + 2 * framePad, h: rows.bottom + framePad - rows.top }, script.sections[index!].replace(/[|#^[\]]/g, ''))
	}

	for (const { task, span } of verts) {
		const x = xOf(span.start)
		shapes.path(
			[
				{ x, y: chartTop },
				{ x, y: chartBottom }
			],
			{ strokeStyle: 'dashed', stroke: 'red' }
		)
		const label = measure(task.text, fontSize)
		shapes.text({ x: x - label.w / 2, y: vertLabels!, w: label.w, h: label.h }, task.text, { stroke: 'red' })
	}

	drawAxis(shapes, script, { from, to, width, y: chartBottom }, measure)
	if (script.title && title) shapes.text({ x: (width - title.w) / 2, y: 0, w: title.w, h: title.h }, script.title)

	// Labels and frames can reach left of the axis's start; everything moves right so the leftmost edge is at 0.
	const all = [...shapes.frames, ...shapes.boxes, ...shapes.lines]
	const leftmost = Math.min(...all.map((el) => el.x))
	for (const el of all) el.x -= leftmost
	return shapes.result(at, 'This Gantt chart has no tasks to draw.', warnings)
}

/** Where the axis goes and what it covers. */
interface AxisPlace {
	/** The first and last instant shown. */
	from: number
	to: number
	/** Its length, from x 0. */
	width: number
	/** Its height. */
	y: number
}

/**
 * The time axis: a line, a tick and a date label at each tick. Ticks are `tickInterval`'s, or the
 * shortest even spacing whose labels don't run into each other.
 */
function drawAxis(shapes: Shapes, script: GanttScript, place: AxisPlace, measure: MeasureLabel): void {
	const { from, to, width, y } = place
	const leftOut = new Set<string>()
	// Without `axisFormat`, Mermaid's own default, or the time alone when dates are written as times of day.
	const timeOnly = !/[YQMDXx]/.test(script.dateFormat.replace(/\[[^\]]*\]/g, ''))
	const format = script.axisFormat ?? (timeOnly ? '%H:%M' : '%Y-%m-%d')
	const labelWidth = measure(formatDate(from, format, leftOut), fontSize).w + 24
	const roomy = (step: TickStep) => ticksOf(from, to, step, script.weekday).length <= Math.max(2, Math.floor(width / labelWidth))
	const step = script.tickInterval ? stepOf(script.tickInterval) : (tickSteps.find(roomy) ?? tickSteps[tickSteps.length - 1])
	const xOf = (time: number) => ((time - from) / (to - from)) * width

	shapes.path(
		[
			{ x: 0, y },
			{ x: width, y }
		],
		{}
	)
	for (const tick of ticksOf(from, to, step, script.weekday)) {
		const x = xOf(tick)
		shapes.path(
			[
				{ x, y },
				{ x, y: y + 6 }
			],
			{}
		)
		const text = plainLabel(formatDate(tick, format, leftOut))
		const size = measure(text, fontSize - 2)
		shapes.text({ x: x - size.w / 2, y: y + 8, w: size.w, h: size.h }, text, { fontSize: fontSize - 2 })
	}
	if (leftOut.size) script.warnings.add(`Parts of the axis format the canvas can’t write (${[...leftOut].join(', ')}) were left as written.`)
}
