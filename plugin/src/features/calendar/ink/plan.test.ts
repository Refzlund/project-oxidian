import { describe, expect, test } from 'bun:test'
import { addStrokes, fitsInkLimit, inkNoteLimit, newInkNote, parseInkDay, type InkDay } from '@oxidian/drawing/ink-day'
import { emptyDrawing, type StrokeElement } from '@oxidian/drawing/model'
import type { Day } from '@oxidian/calendar'
import { cellAt, cellOfStroke, containFit, dayGrid, monthGrid, type MonthGrid, transformStroke } from './geometry'
import { cropToWriting, type DayChange, fullDays, type LoadedDay, type PageStroke, pageFrom, pageZoomOf, planSave, resolveChange } from './plan'
import { inkPreview, pathBox } from './preview'

/**
 * A stroke from absolute points, as the writer makes them (corner at the points' minimum).
 * @param id - its id
 * @param points - absolute [x, y] pairs
 */
function stroke(id: string, points: [number, number][]): StrokeElement {
	const x = Math.min(...points.map((p) => p[0]))
	const y = Math.min(...points.map((p) => p[1]))
	return {
		id,
		type: 'stroke',
		x,
		y,
		w: Math.max(...points.map((p) => p[0])) - x,
		h: Math.max(...points.map((p) => p[1])) - y,
		points: points.map(([px, py]) => [px - x, py - y, 0.5]),
		size: 1.5,
		stroke: 'default'
	}
}

/**
 * A note read for a day, as the writer would have it.
 * @param date - the day
 * @param ink - its handwriting
 */
function loadedDay(date: Day, ink: InkDay): LoadedDay {
	const text = newInkNote(date, ink)
	return { date, path: `Calendar/Ink/${date}.md`, text, ink: parseInkDay(text) }
}

/** The bounding box of SVG path data (every number pair in it). */
function pathBounds(d: string) {
	const numbers = (d.match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g) ?? []).map(Number)
	const xs = numbers.filter((_, i) => i % 2 === 0)
	const ys = numbers.filter((_, i) => i % 2 === 1)
	return { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) }
}

describe('the month grid', () => {
	test('December 2026 runs Monday 30 November to Sunday 3 January, 100 units a day', () => {
		const grid = monthGrid('2026-12-17', 150, 4)
		expect(grid.cells[0].date).toBe('2026-11-30')
		expect(grid.cells.at(-1)!.date).toBe('2027-01-03')
		expect(grid.rows).toBe(5)
		expect(grid.cells.filter((c) => c.inMonth).length).toBe(31)
		const tenth = grid.cells.find((c) => c.date === '2026-12-10')!
		expect([tenth.row, tenth.col, tenth.x, tenth.y, tenth.w, tenth.h]).toEqual([1, 3, 312, 154, 100, 150])
	})

	test('a month starting on a Monday starts its grid on the 1st', () => {
		expect(monthGrid('2027-02-01', 100, 0).cells[0].date).toBe('2027-02-01')
	})
})

describe('which day a stroke belongs to', () => {
	const grid = monthGrid('2026-12-01', 150, 4)

	test('the day its first point is in, even when it runs on into the next', () => {
		const tenth = grid.cells.find((c) => c.date === '2026-12-10')!
		// Starts near the 10th's right edge, ends well inside the 11th.
		const s = stroke('a', [[tenth.x + 95, tenth.y + 40], [tenth.x + 180, tenth.y + 60]])
		expect(cellOfStroke(grid.cells, s).date).toBe('2026-12-10')
	})

	test('a point in the gap between days, or past the grid, goes to the nearest day', () => {
		expect(cellAt(grid.cells, 101.5, 10).date).toBe('2026-11-30')
		expect(cellAt(grid.cells, 102.5, 10).date).toBe('2026-12-01')
		expect(cellAt(grid.cells, -50, -50).date).toBe('2026-11-30')
		expect(cellAt(grid.cells, 5000, 5000).date).toBe('2027-01-03')
	})
})

describe('day units', () => {
	test('a word written in a tall phone day keeps its proportions in a wide desktop day (contain)', () => {
		// Written on the phone: a 115 × 280 px cell, so the day is [100, 243.48] in day units.
		const phoneCell = { w: 115, h: 280 }
		const dayHeight = (phoneCell.h / phoneCell.w) * 100
		const grid = monthGrid('2026-12-01', dayHeight, 4)
		const tenth = grid.cells.find((c) => c.date === '2026-12-10')!
		// A word 70 px wide and 20 px tall on the phone's screen, drawn in screen pixels then put in day units.
		const px = 100 / phoneCell.w
		const word = stroke('w', [[10 * px, 60 * px], [45 * px, 80 * px], [80 * px, 60 * px]])
		const page: PageStroke[] = [{ stroke: transformStroke(word, { scale: 1, dx: tenth.x, dy: tenth.y }) }]
		const plan = planSave(grid, new Map(), page)
		expect(plan.changes).toHaveLength(1)
		const created = plan.changes[0]
		if (created.kind !== 'create') throw new Error('expected a new note')
		expect(created.ink.day[1]).toBeCloseTo(243.48, 1)

		// Shown on the desktop: a 170 × 110 px cell.
		const preview = inkPreview(created.text)!
		const fit = containFit({ w: preview.width, h: preview.height }, { w: 170, h: 110 })
		const bounds = pathBounds(preview.paths[0].d)
		const shown = { w: bounds.w * fit.scale, h: bounds.h * fit.scale }
		const written = { w: 70, h: 20 }
		const ratio = shown.w / shown.h / (written.w / written.h)
		expect(Math.abs(ratio - 1)).toBeLessThan(0.1)
		// The whole day fits the cell: nothing is cut off.
		expect(preview.height * fit.scale).toBeLessThanOrEqual(110 + 1e-9)
		expect(preview.width * fit.scale).toBeLessThanOrEqual(170 + 1e-9)
	})

	test('a day written on another screen is fitted into the cell, and new strokes are saved in its shape', () => {
		const phoneDay: InkDay = addStrokes({ day: [100, 240], strokes: [], drawing: emptyDrawing() }, [stroke('old', [[10, 10], [50, 200]])])
		const loaded = loadedDay('2026-12-10', phoneDay)
		// The desktop's cells are 60 tall: the 240-tall day is drawn at a quarter, centred across.
		const grid = monthGrid('2026-12-01', 60, 4)
		const tenth = grid.cells.find((c) => c.date === '2026-12-10')!
		const page = pageFrom(grid, new Map([[loaded.date, loaded]]))
		expect(page[0].stroke.x).toBeCloseTo(tenth.x + 37.5 + 10 * 0.25, 5)
		// A new stroke 20 world units long becomes 80 units in the phone's day.
		const added = stroke('new', [[tenth.x + 40, tenth.y + 30], [tenth.x + 60, tenth.y + 30]])
		const plan = planSave(grid, new Map([[loaded.date, loaded]]), [...page, { stroke: added }])
		const change = plan.changes[0]
		if (change.kind !== 'write') throw new Error('expected a rewrite')
		expect(change.ink.day).toEqual([100, 240])
		const saved = change.ink.strokes.find((s) => s.id === 'new')!
		expect(saved.w).toBeCloseTo(80, 5)
		expect(saved.x).toBeCloseTo(10, 5)
		// The old stroke went back exactly as it was read.
		expect(change.ink.strokes[0]).toBe(loaded.ink.strokes[0])
	})
})

describe('saving', () => {
	const grid = monthGrid('2026-12-01', 150, 4)
	const cell = (date: Day) => grid.cells.find((c) => c.date === date)!
	const day = (strokes: StrokeElement[]) => addStrokes({ day: [100, 150], strokes: [], drawing: emptyDrawing() }, strokes)

	test('opening and saving without changes changes nothing', () => {
		const loaded = loadedDay('2026-12-10', day([stroke('a', [[10, 10], [40, 30]])]))
		const page = pageFrom(grid, new Map([[loaded.date, loaded]]))
		expect(planSave(grid, new Map([[loaded.date, loaded]]), page)).toEqual({ changes: [], full: [] })
	})

	test('erasing a day\'s last stroke deletes its note', () => {
		const loaded = loadedDay('2026-12-10', day([stroke('a', [[10, 10], [40, 30]])]))
		const plan = planSave(grid, new Map([[loaded.date, loaded]]), [])
		expect(plan.changes.map((c) => [c.kind, c.date])).toEqual([['delete', '2026-12-10']])
		expect(resolveChange(loaded.text, plan.changes[0] as Extract<typeof plan.changes[0], { kind: 'delete' }>)).toEqual({ kind: 'delete' })
	})

	test('erasing one of two strokes rewrites the note with the other', () => {
		const loaded = loadedDay('2026-12-10', day([stroke('a', [[10, 10], [40, 30]]), stroke('b', [[50, 50], [70, 60]])]))
		const page = pageFrom(grid, new Map([[loaded.date, loaded]])).filter((p) => p.stroke.id !== 'a')
		const plan = planSave(grid, new Map([[loaded.date, loaded]]), page)
		expect(plan.changes.map((c) => c.kind)).toEqual(['write'])
		const resolved = resolveChange(loaded.text, plan.changes[0] as Extract<typeof plan.changes[0], { kind: 'write' }>)
		if (resolved.kind !== 'write') throw new Error('expected a write')
		expect(parseInkDay(resolved.text).strokes.map((s) => s.id)).toEqual(['b'])
	})

	test('a stroke moved by the lasso to another day leaves its old note and joins the new one', () => {
		const loaded = loadedDay('2026-12-10', day([stroke('a', [[10, 10], [40, 30]])]))
		const page = pageFrom(grid, new Map([[loaded.date, loaded]]))
		const shift = cell('2026-12-11').x - cell('2026-12-10').x
		const moved = page.map((p) => ({ ...p, stroke: { ...p.stroke, x: p.stroke.x + shift } }))
		const plan = planSave(grid, new Map([[loaded.date, loaded]]), moved)
		expect(plan.changes.map((c) => [c.kind, c.date])).toEqual([
			['delete', '2026-12-10'],
			['create', '2026-12-11']
		])
		const created = plan.changes[1]
		if (created.kind !== 'create') throw new Error('expected a new note')
		expect(created.ink.strokes[0].x).toBeCloseTo(10, 5)
		expect(created.text).toContain('Start: 2026-12-11')
	})

	test('a day past 256 KB is reported full and not saved', () => {
		const tenth = cell('2026-12-10')
		const long = (id: string) =>
			stroke(
				id,
				Array.from({ length: 400 }, (_, i) => [tenth.x + 5 + (i % 90), tenth.y + 5 + ((i * 37) % 140)] as [number, number])
			)
		const page: PageStroke[] = Array.from({ length: 60 }, (_, i) => ({ stroke: long(`s${i}`) }))
		const plan = planSave(grid, new Map(), page)
		expect(plan.changes).toEqual([])
		expect(plan.full).toEqual(['2026-12-10'])
		expect(inkNoteLimit).toBe(256 * 1024)
	})

	test('a note changed elsewhere since it was read keeps both devices\' strokes', () => {
		const loaded = loadedDay('2026-12-10', day([stroke('a', [[10, 10], [40, 30]])]))
		const tenth = cell('2026-12-10')
		const page = [...pageFrom(grid, new Map([[loaded.date, loaded]])), { stroke: stroke('desktop', [[tenth.x + 20, tenth.y + 90], [tenth.x + 60, tenth.y + 95]]) }]
		const plan = planSave(grid, new Map([[loaded.date, loaded]]), page)
		// Meanwhile the phone added a stroke to the same note.
		const phone = newInkNote('2026-12-10', addStrokes(loaded.ink, [stroke('phone', [[5, 100], [30, 120]])]))
		const resolved = resolveChange(phone, plan.changes[0] as Extract<typeof plan.changes[0], { kind: 'write' }>)
		if (resolved.kind !== 'write') throw new Error('expected a write')
		expect(parseInkDay(resolved.text).strokes.map((s) => s.id).sort()).toEqual(['a', 'desktop', 'phone'])
	})

	test('erasing the last stroke while another device added one keeps the note', () => {
		const loaded = loadedDay('2026-12-10', day([stroke('a', [[10, 10], [40, 30]])]))
		const plan = planSave(grid, new Map([[loaded.date, loaded]]), [])
		const phone = newInkNote('2026-12-10', addStrokes(loaded.ink, [stroke('phone', [[5, 100], [30, 120]])]))
		const resolved = resolveChange(phone, plan.changes[0] as Extract<typeof plan.changes[0], { kind: 'delete' }>)
		if (resolved.kind !== 'write') throw new Error('expected a write')
		expect(parseInkDay(resolved.text).strokes.map((s) => s.id)).toEqual(['phone'])
	})
})

test('a note deleted on another device comes back with only what was written since', () => {
	const grid = monthGrid('2026-12-01', 150, 4)
	const tenth = grid.cells.find((c) => c.date === '2026-12-10')!
	const loaded = loadedDay('2026-12-10', addStrokes({ day: [100, 150], strokes: [], drawing: emptyDrawing() }, [stroke('old', [[10, 10], [40, 30]])]))
	const page = [...pageFrom(grid, new Map([[loaded.date, loaded]])), { stroke: stroke('new', [[tenth.x + 20, tenth.y + 90], [tenth.x + 60, tenth.y + 95]]) }]
	const plan = planSave(grid, new Map([[loaded.date, loaded]]), page)
	const resolved = resolveChange('', plan.changes[0] as Extract<typeof plan.changes[0], { kind: 'write' }>)
	if (resolved.kind !== 'write') throw new Error('expected a write')
	expect(parseInkDay(resolved.text).strokes.map((s) => s.id)).toEqual(['new'])
})

describe('the small picture of a day', () => {
	test('writing inside the day: the box is exactly the day', () => {
		const text = newInkNote('2026-12-10', addStrokes({ day: [100, 120], strokes: [], drawing: emptyDrawing() }, [stroke('a', [[10, 10], [60, 40]])]))
		const preview = inkPreview(text)!
		expect([preview.x, preview.y, preview.width, preview.height]).toEqual([0, 0, 100, 120])
	})

	test('a word that ran past the day\'s right and top edges is shown whole: the box grows to take it in', () => {
		const text = newInkNote('2026-12-10', addStrokes({ day: [100, 120], strokes: [], drawing: emptyDrawing() }, [stroke('w', [[80, -6], [150, 30]])]))
		const preview = inkPreview(text)!
		const covered = pathBox(preview.paths[0].d)!
		const box = { left: preview.x ?? 0, top: preview.y ?? 0, right: (preview.x ?? 0) + preview.width, bottom: (preview.y ?? 0) + preview.height }
		// Every point of the outline is inside the box shown, and the day's own box is too.
		expect(covered.right).toBeGreaterThan(150)
		expect(box.right).toBeCloseTo(covered.right, 6)
		expect(box.top).toBeCloseTo(covered.top, 6)
		expect(box.top).toBeLessThan(-6)
		expect([box.left, box.bottom]).toEqual([0, 120])
	})
})

describe('the one-day writer: writing cropped to fit its date', () => {
	/** A day written on a big page 100 × 56 (a wide screen), with the given strokes. */
	const page = (strokes: StrokeElement[]): InkDay => ({ day: [100, 56], strokes, drawing: emptyDrawing() })

	test('a word written small in a corner becomes the whole day, so a view fits the word onto the date', () => {
		const word = stroke('w', [[60, 40], [90, 48]])
		const cropped = cropToWriting(page([word]))
		expect(cropped.day[0]).toBe(100)
		const [box] = cropped.strokes
		// The word spans the day's width less the margins, and sits inside the day.
		expect(box.x).toBeGreaterThan(0)
		expect(box.x + box.w).toBeLessThan(100)
		expect(box.w).toBeGreaterThan(80)
		expect(box.y).toBeGreaterThanOrEqual(0)
		expect(box.y + box.h).toBeLessThanOrEqual(cropped.day[1])
		// Its pen grew with it, so it keeps its look.
		// (Sizes are rounded to 1/1000 in files.)
		expect(box.size / 1.5).toBeCloseTo(box.w / 30, 2)
	})

	test('the cropped day keeps the writing in proportion: drawn into any cell it is the same shape', () => {
		const cropped = cropToWriting(page([stroke('a', [[10, 10], [40, 20]]), stroke('b', [[10, 30], [40, 35]])]))
		const [a, b] = cropped.strokes
		// a was 30 × 10 and b 30 × 5: one scale for both, in both directions.
		expect(a.w / a.h).toBeCloseTo(3, 6)
		expect(b.w / b.h).toBeCloseTo(6, 6)
		expect(b.y - a.y).toBeCloseTo((20 * a.w) / 30, 6)
	})

	test('one dot never fills the whole date: cropping zooms in at most three times', () => {
		const cropped = cropToWriting(page([stroke('dot', [[50, 28], [50.2, 28.2]])]))
		const [dot] = cropped.strokes
		expect(dot.size / 1.5).toBeLessThanOrEqual(3 + 1e-9)
		expect(cropped.day[1]).toBeCloseTo((56 / 3) * 3, 3)
	})

	test('an empty day is left as it is; a delete is not cropped', () => {
		const empty = page([])
		expect(cropToWriting(empty)).toBe(empty)
		const grid = dayGrid('2026-12-16', 56)
		const loaded = loadedDay('2026-12-16', page([stroke('a', [[1, 1], [2, 2]])]))
		const plan = planSave(grid, new Map([[loaded.date, loaded]]), [])
		expect(plan.changes).toEqual([{ kind: 'delete', date: '2026-12-16', loaded }])
	})

	test("a new note's text is written from the cropped day", () => {
		const plan = planSave(dayGrid('2026-12-16', 56), new Map(), [{ stroke: stroke('w', [[60, 40], [90, 48]]) }])
		const change = plan.changes[0]
		if (change.kind !== 'create') throw new Error('expected a new note')
		// Cropped: the 30-wide word is zoomed in, not left on the 100-wide page.
		expect(change.ink.strokes[0].w).toBeGreaterThan(80)
		expect(parseInkDay(change.text).day).toEqual(change.ink.day)
		expect(parseInkDay(change.text).strokes[0].x).toBeCloseTo(change.ink.strokes[0].x, 2)
	})

	test('the page is one cell as big as the screen, and saving it plans that day alone', () => {
		const grid = dayGrid('2026-12-16', 56)
		expect(grid.cells).toHaveLength(1)
		expect(grid.cells[0]).toMatchObject({ date: '2026-12-16', x: 0, y: 0, w: 100, h: 56 })
		const plan = planSave(grid, new Map(), [{ stroke: stroke('w', [[60, 40], [90, 48]]) }])
		expect(plan.changes.map((c) => [c.kind, c.date])).toEqual([['create', '2026-12-16']])
	})

	test('a day full only once cropped is reported full as each stroke is finished, as Save would', () => {
		const grid = dayGrid('2026-12-16', 56)
		// Whole-number points print short; cropped, they are scaled and print longer (about 7%).
		const word = (i: number): StrokeElement => ({ ...stroke(`s${i}`, [[40, 20], [60, 30]]), points: Array.from({ length: 40 }, (_, k) => [k % 20, (k * 7) % 10, 0.5]) })
		const strokes = Array.from({ length: 490 }, (_, i) => word(i))
		const page = strokes.map((s) => ({ stroke: s }))
		// The premise: uncropped, the note would still fit; cropped, it doesn't.
		expect(fitsInkLimit(newInkNote('2026-12-16', { day: [100, 56], strokes, drawing: emptyDrawing() }))).toBe(true)
		expect(planSave(grid, new Map(), page).full).toEqual(['2026-12-16'])
		expect(fullDays(grid, new Map(), page, ['2026-12-16'])).toEqual(['2026-12-16'])
	})
})

describe('the one-day writer: save, reopen, save', () => {
	const date: Day = '2026-12-16'
	/** The one-day writer's page on a wide screen: one cell 100 × 60. */
	const grid = dayGrid(date, 60)
	/** The one-day writer's pen, in page units. */
	const pen = 0.6

	/**
	 * A stroke as the one-day writer makes it: absolute page points, its pen.
	 * @param id - its id
	 * @param points - absolute [x, y] page points
	 */
	const written = (id: string, points: [number, number][]): StrokeElement => ({ ...stroke(id, points), size: pen })

	/**
	 * The note's text after a change, as the writer leaves it in the vault (none for a delete).
	 * @param change - the planned change
	 */
	function applied(change: DayChange): string | null {
		if (change.kind === 'create') return change.text
		const resolved = resolveChange(change.loaded.text, change)
		return resolved.kind === 'write' ? resolved.text : null
	}

	/**
	 * Saves the page and reads the note back as the next session opens it.
	 * @param loaded - the notes read when the page was opened
	 * @param page - the page now
	 * @param on - the page's grid (the screen's shape it was written on); the wide screen's by default
	 * @returns the notes the next session reads
	 */
	function saveAndReopen(loaded: Map<Day, LoadedDay>, page: PageStroke[], on: MonthGrid = grid): Map<Day, LoadedDay> {
		const plan = planSave(on, loaded, page)
		expect(plan.full).toEqual([])
		expect(plan.changes).toHaveLength(1)
		const text = applied(plan.changes[0])!
		return new Map([[date, { date, path: `Calendar/Ink/${date}.md`, text, ink: parseInkDay(text) }]])
	}

	/** A page stroke's size and width on the page, by id. */
	const shownSizes = (page: PageStroke[]) => new Map(page.map((p) => [p.stroke.id, { size: p.stroke.size, w: p.stroke.w }]))

	test('earlier writing comes back at the size and pen it was written with, and a new word saves at the same pen', () => {
		// Session 1: "milk", 10 wide, in the middle of the page.
		let loaded = saveAndReopen(new Map(), [{ stroke: written('milk', [[45, 29], [55, 31]]) }])
		expect(pageZoomOf(loaded.get(date)!.ink)).toBeCloseTo(3, 6)

		// Session 2: reopened, milk is drawn with the pen it was written with, not 3x it.
		let page = pageFrom(grid, loaded)
		expect(page[0].stroke.size).toBeCloseTo(pen, 3)
		expect(page[0].stroke.w).toBeCloseTo(10, 3)

		// "eggs" in the same hand, further down; on save both carry ONE pen size in the day's units.
		page = [...page, { stroke: written('eggs', [[10, 50], [20, 52]]) }]
		loaded = saveAndReopen(loaded, page)
		const [milk, eggs] = loaded.get(date)!.ink.strokes
		expect(milk.size / eggs.size).toBeCloseTo(1, 2)
		expect(milk.w / eggs.w).toBeCloseTo(1, 2)

		// Session 3: both come back at the pen and width they were written with.
		const shown = shownSizes(pageFrom(grid, loaded))
		for (const id of ['milk', 'eggs']) {
			expect(shown.get(id)!.size).toBeCloseTo(pen, 2)
			expect(shown.get(id)!.w).toBeCloseTo(10, 2)
		}
	})

	test('a dot touched in five sessions keeps its size: on the page and in the note', () => {
		let loaded = saveAndReopen(new Map(), [{ stroke: written('dot', [[50, 30], [50.05, 30.05]]) }])
		const savedSize = loaded.get(date)!.ink.strokes[0].size
		// Capped at 3x within one save, against the page.
		expect(savedSize).toBeCloseTo(pen * 3, 3)
		for (let session = 2; session <= 5; session++) {
			const [dot] = pageFrom(grid, loaded)
			expect(dot.stroke.size).toBeCloseTo(pen, 3)
			// Nudged, so the day changed and is cropped again.
			loaded = saveAndReopen(loaded, [{ stroke: { ...dot.stroke, x: dot.stroke.x + 0.01 } }])
			expect(loaded.get(date)!.ink.strokes[0].size).toBeCloseTo(savedSize, 3)
			expect(pageZoomOf(loaded.get(date)!.ink)).toBeCloseTo(3, 4)
		}
	})

	test('a word added in each of five sessions: every word keeps its pen and width', () => {
		let loaded = new Map<Day, LoadedDay>()
		let page: PageStroke[] = []
		for (let session = 0; session < 5; session++) {
			const y = 8 + session * 10
			page = [...pageFrom(grid, loaded), { stroke: written(`w${session}`, [[20 + session * 5, y], [32 + session * 5, y + 3]]) }]
			loaded = saveAndReopen(loaded, page)
			const shown = shownSizes(pageFrom(grid, loaded))
			for (let k = 0; k <= session; k++) {
				expect(shown.get(`w${k}`)!.size).toBeCloseTo(pen, 2)
				expect(shown.get(`w${k}`)!.w).toBeCloseTo(12, 2)
			}
			// In the note, one pen for every word: the date shows them all at one thickness.
			const sizes = loaded.get(date)!.ink.strokes.map((s) => s.size)
			expect(Math.max(...sizes) / Math.min(...sizes)).toBeCloseTo(1, 2)
		}
	})

	test('reopened on a shorter screen, writing taller than the page comes back at its written size, centred', () => {
		const loaded = saveAndReopen(new Map(), [{ stroke: written('tall', [[40, 5], [60, 55]]) }])
		const short = dayGrid(date, 20)
		const [tall] = pageFrom(short, loaded)
		// Past the 20-tall page at both ends: the writer's camera zooms out to show it (writer-session.test.ts).
		// (Sizes are rounded to 1/1000.)
		expect(tall.stroke.size).toBeCloseTo(pen, 3)
		expect(tall.stroke.h).toBeCloseTo(50, 2)
		expect(tall.stroke.y + tall.stroke.h / 2).toBeCloseTo(10, 2)
	})

	test('saved in a tall window, reopened in a wide one and back: old and new writing keep one pen in the note', () => {
		// A window snapped to half the screen gives a page 100 × 112; full screen, 100 × 56.
		const tall = dayGrid(date, 112)
		const wide = dayGrid(date, 56)
		// Session 1, tall: "milk" at the top and "eggs" at the bottom, farther apart than the wide page is tall.
		let loaded = saveAndReopen(new Map(), [{ stroke: written('milk', [[40, 5], [55, 8]]) }, { stroke: written('eggs', [[40, 100], [55, 104]]) }], tall)
		for (const [session, screen] of [wide, tall, wide, tall].entries()) {
			const page = pageFrom(screen, loaded)
			// Every earlier word comes back with the pen it was written with, whether it fits this page or not.
			for (const item of page) expect(item.stroke.size).toBeCloseTo(pen, 3)
			loaded = saveAndReopen(loaded, [...page, { stroke: written(`new${session}`, [[45, 30], [55, 33]]) }], screen)
			// One pen for all of it in the note: the date shows old and new writing at one thickness.
			const sizes = loaded.get(date)!.ink.strokes.map((s) => s.size)
			expect(Math.max(...sizes) / Math.min(...sizes)).toBeCloseTo(1, 2)
		}
	})

	test('a line written past the page edge, saved and reopened on the same screen, keeps the pen of the word beside it', () => {
		let loaded = saveAndReopen(new Map(), [{ stroke: written('wide', [[-30, 28], [130, 30]]) }, { stroke: written('word', [[45, 40], [55, 42]]) }])
		const shown = shownSizes(pageFrom(grid, loaded))
		expect(shown.get('wide')!.size).toBeCloseTo(pen, 2)
		expect(shown.get('wide')!.w).toBeCloseTo(160, 1)
		expect(shown.get('word')!.size).toBeCloseTo(pen, 2)
		loaded = saveAndReopen(loaded, [...pageFrom(grid, loaded), { stroke: written('more', [[45, 50], [55, 52]]) }])
		const sizes = loaded.get(date)!.ink.strokes.map((s) => s.size)
		expect(Math.max(...sizes) / Math.min(...sizes)).toBeCloseTo(1, 2)
	})

	test('a recorded zoom of zero, below zero or not a number is no zoom: the day is fitted into the page', () => {
		const saved = saveAndReopen(new Map(), [{ stroke: written('milk', [[45, 29], [55, 31]]) }]).get(date)!
		for (const bad of [0, -3, '3', null]) {
			const ink = { ...saved.ink, drawing: { ...saved.ink.drawing, pageZoom: bad } }
			expect(pageZoomOf(ink)).toBeNull()
			// Contain: the cropped day fills the page's width, so milk is drawn at the crop's 3x, never at 1 / 0.
			const [milk] = pageFrom(grid, new Map([[date, { ...saved, ink }]]))
			expect(milk.stroke.w).toBeCloseTo(30, 1)
		}
	})

	test('a day without a recorded zoom (the month writer or the phone made it) is fitted into the page as before', () => {
		const phone = loadedDay(date, addStrokes({ day: [100, 240], strokes: [], drawing: emptyDrawing() }, [stroke('old', [[10, 10], [50, 200]])]))
		expect(pageZoomOf(phone.ink)).toBeNull()
		const [old] = pageFrom(grid, new Map([[date, phone]]))
		// Contain: the 240-tall day in the 60-tall page is drawn at a quarter.
		expect(old.stroke.size).toBeCloseTo(1.5 * 0.25, 3)
	})

	test('the month writer leaves the zoom alone and still fits a cropped day onto its cell', () => {
		const loaded = saveAndReopen(new Map(), [{ stroke: written('milk', [[45, 29], [55, 31]]) }])
		const month = monthGrid(date, 60, 4)
		const cell = month.cells.find((c) => c.date === date)!
		const [milk] = pageFrom(month, loaded)
		// Fitted as the date shows it: the cropped day fills the cell, so milk is the zoomed 30 wide.
		expect(milk.stroke.w).toBeCloseTo(30, 1)
		expect(milk.stroke.x).toBeGreaterThan(cell.x)
		const added = stroke('more', [[cell.x + 5, cell.y + 5], [cell.x + 15, cell.y + 7]])
		const plan = planSave(month, loaded, [...pageFrom(month, loaded), { stroke: added }])
		const change = plan.changes[0]
		if (change.kind !== 'write') throw new Error('expected a rewrite')
		expect(change.ink.day).toEqual(loaded.get(date)!.ink.day)
		expect(pageZoomOf(change.ink)).toBeCloseTo(3, 6)
	})
})
