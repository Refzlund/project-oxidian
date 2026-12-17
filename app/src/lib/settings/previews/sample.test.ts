import { describe, expect, test } from 'bun:test'
import type { DeadlineOptions } from '#lib/native/contract.ts'
import { DEADLINE_DEFAULTS } from '#lib/settings/widget-options.ts'
import {
	accentOf,
	cardColor,
	dayHeading,
	fillOf,
	monthGrid,
	moreLine,
	needsTextShadow,
	noteLook,
	pickDeadlines,
	progressOf,
	SAMPLE_DEADLINES,
	type SampleDeadline,
	scheduleDays,
	scheduleSection,
	stripSection,
	tintOn,
	WIDGET_COLORS
} from './sample.ts'

/** A Wednesday, as in the design: "Today, Wed, Dec 16". December 2026 starts on a Tuesday. */
const TODAY = new Date(2026, 11, 16)

/** @description The defaults with some options changed. */
function options(changes: Partial<DeadlineOptions> = {}): DeadlineOptions {
	return { ...DEADLINE_DEFAULTS, ...changes }
}

/** @description The titles of what was picked, in order. */
function titles(list: { title: string }[]): string[] {
	return list.map((d) => d.title)
}

/** @description A sample deadline for a case, in a neutral colour. */
function sample(title: string, daysLeft: number, extra: Partial<SampleDeadline> = {}): SampleDeadline {
	return { title, daysLeft, leadDays: 10, color: '#123456', ...extra }
}

describe('the card', () => {
	test('is the widget card colour at the opacity, clamped', () => {
		expect(cardColor(0)).toBe('rgb(28 27 31 / 0)')
		expect(cardColor(70)).toBe('rgb(28 27 31 / 0.7)')
		expect(cardColor(140)).toBe('rgb(28 27 31 / 1)')
	})

	test('carries a text shadow below half opacity', () => {
		expect(needsTextShadow(49)).toBe(true)
		expect(needsTextShadow(50)).toBe(false)
	})
})

describe('which deadlines show, and in what order', () => {
	test('within 30 days keeps the three of the design; the overdue one at any reach', () => {
		expect(titles(pickDeadlines(SAMPLE_DEADLINES, options({ within: 30 })))).toEqual([
			'Sign Poland trip insurance',
			'Order Christmas gifts',
			'Dinero bookkeeping Q4'
		])
		expect(titles(pickDeadlines(SAMPLE_DEADLINES, options({ within: 1 })))).toEqual(['Sign Poland trip insurance'])
	})

	test('a reach of 60 days takes in the one due in 40, and puts it last', () => {
		expect(titles(pickDeadlines(SAMPLE_DEADLINES, options({ within: 60 }))).at(-1)).toBe('Renew passport')
		expect(titles(pickDeadlines(SAMPLE_DEADLINES, options({ within: 39 })))).not.toContain('Renew passport')
	})

	test('overdue first lifts an overdue deadline over a running one that was due earlier', () => {
		const samples = [sample('trip', -4, { running: true }), sample('late', -2), sample('soon', 3)]
		expect(titles(pickDeadlines(samples, options({ overdueFirst: true })))).toEqual(['late', 'trip', 'soon'])
		expect(titles(pickDeadlines(samples, options({ overdueFirst: false })))).toEqual(['trip', 'late', 'soon'])
	})

	test('an overdue deadline carries the late pill; a running one says Now', () => {
		const [late, trip] = pickDeadlines([sample('late', -2), sample('trip', -4, { running: true })], options({ overdueFirst: true }))
		expect([late.overdue, late.countdown, late.ringText]).toEqual([true, '2d late', '2d!'])
		expect([trip.overdue, trip.countdown]).toEqual([false, 'Now'])
	})

	test('countdowns read as the widget writes them', () => {
		const shown = pickDeadlines([sample('a', 0), sample('b', 1), sample('c', 5)], options())
		expect(shown.map((d) => d.countdown)).toEqual(['Today', 'Tomorrow', '5d'])
	})
})

describe('how full and in what colour', () => {
	test('the fill is the share of the lead-up used, or the share left', () => {
		const gifts = sample('gifts', 2, { leadDays: 8 })
		expect(progressOf(gifts)).toBe(0.75)
		expect(fillOf(progressOf(gifts), true)).toBe(0.75)
		expect(fillOf(progressOf(gifts), false)).toBe(0.25)
		expect(progressOf(sample('late', -2))).toBe(1)
		expect(progressOf(sample('trip', -4, { running: true }))).toBe(1)
	})

	test('time used flows through to what is drawn', () => {
		const used = pickDeadlines([sample('x', 5)], options({ timeUsed: true }))[0].fill
		const left = pickDeadlines([sample('x', 5)], options({ timeUsed: false }))[0].fill
		expect(used).toBe(0.5)
		expect(left).toBe(0.5)
		const nearlyDue = sample('y', 2)
		expect(pickDeadlines([nearlyDue], options({ timeUsed: true }))[0].fill).toBeCloseTo(0.8)
		expect(pickDeadlines([nearlyDue], options({ timeUsed: false }))[0].fill).toBeCloseTo(0.2)
	})

	test('by urgency the colour follows the stage; otherwise it is the note’s own', () => {
		expect(accentOf('near', '#123456', true)).toBe('#ff8a4c')
		expect(accentOf('soon', '#123456', true)).toBe('#f5b14c')
		expect(accentOf('overdue', '#123456', true)).toBe('#ff4d5e')
		expect(accentOf('far', '#123456', true)).toBe(WIDGET_COLORS.text)
		expect(accentOf('near', '#123456', false)).toBe('#123456')
		expect(pickDeadlines([sample('x', 2)], options({ urgency: false }))[0].accent).toBe('#123456')
		expect(pickDeadlines([sample('x', 2)], options({ urgency: true }))[0].accent).toBe('#ff8a4c')
	})
})

describe('the Schedule widget’s Deadlines section', () => {
	const shown = pickDeadlines(SAMPLE_DEADLINES, options({ within: 365 }))

	test('shows `max` bars and folds the rest into "+N more"', () => {
		const section = scheduleSection(shown, options({ max: 1 }))
		expect(section?.rings).toBe(false)
		expect(titles(section?.shown ?? [])).toEqual(['Sign Poland trip insurance'])
		expect(moreLine(section?.folded ?? [])).toBe('+3 more · Order Christmas gifts · Dinero bookkeeping Q4 · Renew passport')
	})

	test('folds nothing when everything fits', () => {
		const section = scheduleSection(shown, options({ max: 5 }))
		expect(section?.folded).toEqual([])
		expect(moreLine([])).toBeNull()
	})

	test('as rings puts them all in one row, whatever `max` says', () => {
		const section = scheduleSection(shown, options({ style: 'rings', max: 1 }))
		expect(section?.rings).toBe(true)
		expect(section?.shown).toHaveLength(4)
	})

	test('is gone when switched off, or when nothing is kept', () => {
		expect(scheduleSection(shown, options({ show: false }))).toBeNull()
		expect(scheduleSection([], options())).toBeNull()
	})
})

describe('the strip', () => {
	test('draws up to three as bars and four or more as rings', () => {
		expect(stripSection(pickDeadlines(SAMPLE_DEADLINES, options({ within: 30 })), options()).rings).toBe(false)
		expect(stripSection(pickDeadlines(SAMPLE_DEADLINES, options({ within: 60 })), options()).rings).toBe(true)
	})

	test('always rings when asked, even for one', () => {
		expect(stripSection(pickDeadlines(SAMPLE_DEADLINES, options({ within: 1 })), options({ alwaysRings: true })).rings).toBe(true)
	})
})

describe('the Schedule widget’s days', () => {
	test('today alone has no heading of its own: the header names it', () => {
		const days = scheduleDays(1, TODAY)
		expect(days).toHaveLength(1)
		expect(days[0].heading).toBeNull()
		expect(days[0].events.length).toBeGreaterThan(0)
	})

	test('more days add a heading per later day that has events', () => {
		expect(scheduleDays(7, TODAY).map((d) => d.heading)).toEqual([null, 'Tomorrow, Thu, Dec 17', 'Fri, Dec 18'])
		expect(scheduleDays(2, TODAY).map((d) => d.heading)).toEqual([null, 'Tomorrow, Thu, Dec 17'])
	})

	test('headings read as the design’s', () => {
		expect(dayHeading(TODAY, TODAY)).toBe('Today, Wed, Dec 16')
	})
})

describe('the month', () => {
	const cells = (style: DeadlineOptions['monthStyle'], show = true) => monthGrid(TODAY, options({ monthStyle: style, show })).flat()
	const day = (all: ReturnType<typeof cells>, date: number) => all.find((c) => c.date === date)

	test('is this month, Monday first, with today marked and Sundays known', () => {
		const weeks = monthGrid(TODAY, options())
		expect(weeks[0].map((c) => c.date)).toEqual([null, 1, 2, 3, 4, 5, 6])
		expect(weeks.flat().filter((c) => c.date !== null)).toHaveLength(31)
		expect(day(cells('one'), 16)?.today).toBe(true)
		expect(day(cells('one'), 20)?.sunday).toBe(true)
	})

	test('one at a time tints the selected deadline from today to its due day, deepening, and flags due days', () => {
		const all = cells('one')
		const tinted = all.filter((c) => c.tint > 0).map((c) => c.date)
		expect(tinted).toEqual([16, 17, 18])
		expect(day(all, 18)?.tint).toBeGreaterThan(day(all, 16)?.tint ?? 1)
		expect(day(all, 21)?.flags).toEqual(['#4fc3f7'])
		expect(all.every((c) => c.lanes.length === 0)).toBe(true)
	})

	test('lanes draw a line per deadline that ends on its due day; an overdue one runs on to today', () => {
		const all = cells('lanes')
		const gifts = '#7fd67a'
		const late = '#b388ff'
		expect(day(all, 18)?.lanes.find((l) => l.color === gifts)?.end).toBe(true)
		expect(day(all, 19)?.lanes.some((l) => l.color === gifts)).toBe(false)
		expect(day(all, 16)?.lanes.find((l) => l.color === late)?.end).toBe(true)
		// Three lanes, the soonest due: the passport, due in 40 days, gets none.
		expect(all.some((c) => c.lanes.some((l) => l.color === '#ff5c8a'))).toBe(false)
		expect(all.every((c) => c.tint === 0 && c.flags.length === 0)).toBe(true)
	})

	test('shows no deadline at all when they are off', () => {
		for (const style of ['one', 'lanes'] as const) {
			expect(cells(style, false).every((c) => c.tint === 0 && c.flags.length === 0 && c.lanes.length === 0)).toBe(true)
		}
	})

	test('an overdue deadline tints its whole lead-up up to its due day', () => {
		const late = sample('late', -2, { leadDays: 3 })
		expect([-6, -5, -2, -1, 0].map((offset) => tintOn(late, offset) > 0)).toEqual([false, true, true, false, false])
	})
})

describe('the note', () => {
	test('none picked shows the pick button', () => {
		expect(noteLook(null, TODAY)).toEqual({ title: 'Note', pick: true })
	})

	test('a picked note is titled by its name, without folders or .md', () => {
		expect(noteLook({ kind: 'note', fileId: 'f', path: 'Lists/Shopping/Groceries.md' }, TODAY).title).toBe('Groceries')
	})

	test('a daily note is titled by its file name, so it follows the date format', () => {
		const daily = { kind: 'daily' as const, folder: 'Calendar/Notes', format: 'YYYY-MM-DD', path: 'Calendar/Notes/2026-12-16.md' }
		expect(noteLook(daily, TODAY).title).toBe('2026-12-16')
		expect(noteLook({ ...daily, path: '' }, TODAY).title).toBe('16 Dec 2026')
	})
})
