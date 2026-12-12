import { describe, expect, test } from 'bun:test'
import type { Rect } from './geometry'
import { MermaidError, type MeasureLabel, type MermaidResult } from './mermaid-common'
import { ganttToElements } from './mermaid-gantt'
import { type BoxElement, isBox, isPath } from './model'

/** A stand-in for the editor's text measuring: half the font size a character, 1.25 a line. */
const measure: MeasureLabel = (text, size) => {
	const lines = text.split('\n')
	return { w: Math.max(...lines.map((line) => line.length)) * size * 0.5, h: lines.length * size * 1.25 }
}

/** A repeatable random source (mulberry32), so ids are the same every run. */
function seeded(seed: number): () => number {
	let state = seed >>> 0
	return () => {
		state = (state + 0x6d2b79f5) >>> 0
		let t = state
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

const convert = (source: string, at = { x: 0, y: 0 }) => ganttToElements(source, at, measure, seeded(7))
const shapesOf = (result: MermaidResult) => result.elements.filter((el): el is BoxElement => isBox(el) && el.type !== 'frame')
const framesOf = (result: MermaidResult) => result.elements.filter((el): el is BoxElement => el.type === 'frame')
const linesOf = (result: MermaidResult) => result.elements.filter(isPath)
const barsOf = (result: MermaidResult) => shapesOf(result).filter((el) => el.type === 'rectangle')

/**
 * The bar of the task named `name`: the rectangle labelled with it, or the one in the same row as the
 * text beside it.
 */
function bar(result: MermaidResult, name: string): BoxElement {
	const labelled = shapesOf(result).filter((el) => el.text === name)
	if (labelled.length !== 1) throw new Error(`expected one shape labelled ${JSON.stringify(name)}, found ${labelled.length}`)
	const [found] = labelled
	if (found.type !== 'text') return found
	const row = shapesOf(result).filter((el) => (el.type === 'rectangle' || el.type === 'diamond') && el.y < found.y + found.h && found.y < el.y + el.h)
	if (row.length !== 1) throw new Error(`expected one bar beside ${JSON.stringify(name)}, found ${row.length}`)
	return row[0]
}

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
const encloses = (outer: Rect, inner: Rect) => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h
const end = (el: Rect) => el.x + el.w
const bottom = (el: Rect) => el.y + el.h
/** Within a pixel and a half: positions and sizes are rounded to whole numbers one by one. */
const expectNear = (actual: number, expected: number) => expect(Math.abs(actual - expected)).toBeLessThanOrEqual(1.5)

/** Frames first, then shapes and text, then lines. */
function expectDrawingOrder(result: MermaidResult) {
	const rank = (el: MermaidResult['elements'][number]) => (el.type === 'frame' ? 0 : isPath(el) ? 2 : 1)
	const ranks = result.elements.map(rank)
	expect(ranks).toEqual([...ranks].sort((a, b) => a - b))
}

/** No two shapes or texts overlap. */
function expectApart(result: MermaidResult) {
	const boxes = shapesOf(result)
	for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) expect(overlaps(boxes[i], boxes[j])).toBe(false)
}

/** The axis's date labels, left to right. */
const axisLabels = (result: MermaidResult) =>
	shapesOf(result)
		.filter((el) => el.type === 'text' && el.fontSize === 14)
		.sort((a, b) => a.x - b.x)
		.map((el) => el.text)

describe('the docs’ first example', () => {
	const source = `gantt
    title A Gantt Diagram
    dateFormat YYYY-MM-DD
    section Section
        A task          :a1, 2014-01-01, 30d
        Another task    :after a1, 20d
    section Another
        Task in Another :2014-01-12, 12d
        another task    :24d`

	test('tasks are bars placed by date and sized by length, each in its own row', () => {
		const result = convert(source)
		const first = bar(result, 'A task')
		const after = bar(result, 'Another task')
		const another = bar(result, 'Task in Another')
		const next = bar(result, 'another task')
		const perDay = first.w / 30
		expect(after.x).toBe(end(first))
		expectNear(after.w, 20 * perDay)
		expectNear(another.x - first.x, 11 * perDay)
		expect(next.x).toBe(end(another))
		expectNear(next.w, 24 * perDay)
		const rows = [first, after, another, next].map((el) => el.y)
		expect(rows).toEqual([...rows].sort((a, b) => a - b))
		expect(new Set(rows).size).toBe(4)
		expect(result.warnings).toEqual([])
	})

	test('sections are frames holding their rows; the title is above; frames come first, then shapes, then lines', () => {
		const result = convert(source)
		const [section, another] = framesOf(result)
		expect(section.name).toBe('Section')
		expect(another.name).toBe('Another')
		expect(encloses(section, bar(result, 'A task'))).toBe(true)
		expect(encloses(section, bar(result, 'Another task'))).toBe(true)
		expect(encloses(another, bar(result, 'Task in Another'))).toBe(true)
		expect(overlaps(section, another)).toBe(false)
		// Room for the second frame's name, which the editor draws above it.
		expect(another.y - bottom(section)).toBeGreaterThanOrEqual(24)
		const title = shapesOf(result).find((el) => el.text === 'A Gantt Diagram')!
		expect(title.type).toBe('text')
		expect(title.y + title.h).toBeLessThanOrEqual(section.y - 20)
		expectDrawingOrder(result)
		expectApart(result)
	})

	test('the axis is a free line under the chart with ticks and date labels', () => {
		const result = convert(source)
		const axis = linesOf(result).find((line) => line.w > 100)!
		expect(axis.start).toBeUndefined()
		expect(axis.end).toBeUndefined()
		expect(axis.h).toBe(0)
		const [section, another] = framesOf(result)
		expect(axis.y).toBeGreaterThan(bottom(another))
		expect(axis.x).toBe(bar(result, 'A task').x)
		expect(end(axis)).toBe(end(bar(result, 'Another task')))
		const ticks = linesOf(result).filter((line) => line.w === 0)
		const labels = axisLabels(result)
		expect(ticks.length).toBe(labels.length)
		expect(labels.length).toBeGreaterThanOrEqual(2)
		for (const label of labels) expect(label).toMatch(/^2014-0[12]-\d\d$/)
		expect(section.x).toBeLessThan(axis.x)
	})

	test('everything is moved to where the chart goes', () => {
		const here = convert(source)
		const there = convert(source, { x: 100, y: 50 })
		here.elements.forEach((el, i) => {
			expect(there.elements[i].x).toBe(el.x + 100)
			expect(there.elements[i].y).toBe(el.y + 50)
		})
	})
})

describe('the docs’ syntax example', () => {
	const source = `gantt
    dateFormat  YYYY-MM-DD
    title       Adding GANTT diagram functionality to mermaid
    excludes    weekends
    %% (\`excludes\` accepts specific dates in YYYY-MM-DD format, days of the week ("sunday") or "weekends", but not the word "weekdays".)

    section A section
    Completed task            :done,    des1, 2014-01-06,2014-01-08
    Active task               :active,  des2, 2014-01-09, 3d
    Future task               :         des3, after des2, 5d
    Future task2              :         des4, after des3, 5d

    section Critical tasks
    Completed task in the critical line :crit, done, 2014-01-06,24h
    Implement parser and jison          :crit, done, after des1, 2d
    Create tests for parser             :crit, active, 3d
    Future task in critical line        :crit, 5d
    Create tests for renderer           :2d
    Add to mermaid                      :until isadded
    Functionality added                 :milestone, isadded, 2014-01-25, 0d

    section Documentation
    Describe gantt syntax               :active, a1, after des1, 3d
    Add gantt diagram to demo page      :after a1  , 20h
    Add another diagram to demo page    :doc1, after a1  , 48h`

	test('excluded weekend days lengthen a task, but not one whose end is written as a date', () => {
		const result = convert(source)
		const done = bar(result, 'Completed task')
		const perDay = done.w / 2
		// Thursday 9th + 3 days crosses a weekend: it ends on Tuesday the 14th.
		expectNear(bar(result, 'Active task').w, 5 * perDay)
		expect(bar(result, 'Future task').x).toBe(end(bar(result, 'Active task')))
		expect(bar(result, 'Implement parser and jison').x).toBe(end(done))
		expect(result.warnings).toEqual(['Excluded days lengthen tasks as in Mermaid, but aren’t shaded on the chart.'])
	})

	test('tags set the look; a milestone is a small diamond; until ends a task where another starts', () => {
		const result = convert(source)
		expect(bar(result, 'Completed task')).toMatchObject({ fill: 'muted/30', stroke: 'muted' })
		expect(bar(result, 'Active task')).toMatchObject({ fill: 'blue/15', stroke: 'blue' })
		expect(bar(result, 'Future task').fill).toBe('blue/40')
		expect(bar(result, 'Completed task in the critical line')).toMatchObject({ fill: 'muted/30', stroke: 'red', strokeWidth: 2 })
		expect(bar(result, 'Create tests for parser')).toMatchObject({ fill: 'red/15', stroke: 'red' })
		expect(bar(result, 'Future task in critical line')).toMatchObject({ fill: 'red/30', stroke: 'red' })
		const milestone = bar(result, 'Functionality added')
		expect(milestone.type).toBe('diamond')
		expect(milestone.w).toBe(milestone.h)
	})

	test('a name that fits goes inside its bar; one that doesn’t goes beside it, clear of everything', () => {
		const result = convert(source)
		const future = shapesOf(result).find((el) => el.text === 'Future task')!
		expect(future.type).toBe('rectangle')
		const beside = shapesOf(result).find((el) => el.text === 'Completed task')!
		expect(beside.type).toBe('text')
		expect(beside.x).toBeGreaterThanOrEqual(end(bar(result, 'Completed task')))
		expectApart(result)
		for (const frame of framesOf(result)) for (const other of framesOf(result)) if (frame !== other) expect(overlaps(frame, other)).toBe(false)
	})
})

describe('scheduling', () => {
	test('after several tasks starts at the latest end; until several ends at the earliest start (the docs’ example)', () => {
		const result = convert(`gantt
    apple :a, 2017-07-20, 1w
    banana :crit, b, 2017-07-23, 1d
    cherry :active, c, after b a, 1d
    kiwi   :d, 2017-07-20, until b c`)
		expect(bar(result, 'cherry').x).toBe(end(bar(result, 'apple')))
		expect(end(bar(result, 'kiwi'))).toBe(bar(result, 'banana').x)
		expect(framesOf(result)).toHaveLength(0)
	})

	test('a task may refer to one written after it', () => {
		const result = convert(`gantt
			first :x, after y, 2d
			second :y, 2020-01-01, 3d`)
		expect(bar(result, 'first').x).toBe(end(bar(result, 'second')))
	})

	test('times of day (the docs’ milestones example): milestones sit at their start plus half their length; the axis shows times', () => {
		const result = convert(`gantt
    dateFormat HH:mm
    axisFormat %H:%M
    Initial milestone : milestone, m1, 17:49, 2m
    Task A : 10m
    Task B : 5m
    Final milestone : milestone, m2, 18:08, 4m`)
		const initial = bar(result, 'Initial milestone')
		const taskA = bar(result, 'Task A')
		const taskB = bar(result, 'Task B')
		const final = bar(result, 'Final milestone')
		const perMinute = taskA.w / 10
		expect(initial.type).toBe('diamond')
		expect(final.type).toBe('diamond')
		expectNear(initial.x + initial.w / 2, taskA.x - perMinute)
		expectNear(taskB.x, end(taskA))
		expectNear(final.x + final.w / 2 - (initial.x + initial.w / 2), 20 * perMinute)
		const labels = axisLabels(result)
		expect(labels.length).toBeGreaterThanOrEqual(2)
		for (const label of labels) expect(label).toMatch(/^1[78]:\d\d$/)
	})

	test('vertical markers (the docs’ example) are dashed lines across the chart, labelled above it, taking no row', () => {
		const result = convert(`gantt
    dateFormat HH:mm
    axisFormat %H:%M
    Initial vert : vert, v1, 17:30, 2m
    Task A : 3m
    Task B : 8m
    Final vert : vert, v2, 17:58, 4m`)
		const markers = linesOf(result).filter((line) => line.strokeStyle === 'dashed')
		expect(markers).toHaveLength(2)
		const taskA = bar(result, 'Task A')
		const taskB = bar(result, 'Task B')
		for (const marker of markers) {
			expect(marker.w).toBe(0)
			expect(marker.y).toBeLessThanOrEqual(taskA.y)
			expect(marker.y + marker.h).toBeGreaterThanOrEqual(bottom(taskB))
		}
		const perMinute = taskA.w / 3
		expectNear(taskA.x - markers[0].x, 2 * perMinute)
		const label = shapesOf(result).find((el) => el.text === 'Initial vert')!
		expect(label.y + label.h).toBeLessThanOrEqual(markers[0].y)
		expect(barsOf(result)).toHaveLength(2)
	})

	test('Unix times (the docs’ bar chart example): bars from 0 by their seconds, labelled inside', () => {
		const result = convert(`gantt
    title Git Issues - days since last update
    dateFormat X
    axisFormat %s
    section Issue19062
    71   : 0, 71
    section Issue19401
    36   : 0, 36
    section Issue193
    34   : 0, 34
    section Issue7441
    9    : 0, 9
    section Issue1300
    5    : 0, 5`)
		const longest = bar(result, '71')
		expect(longest.text).toBe('71')
		expect(bar(result, '36').x).toBe(longest.x)
		expect(bar(result, '36').w / longest.w).toBeCloseTo(36 / 71, 2)
		expect(framesOf(result).map((frame) => frame.name)).toEqual(['Issue19062', 'Issue19401', 'Issue193', 'Issue7441', 'Issue1300'])
		expect(axisLabels(result)[0]).toBe('0')
		expectApart(result)
	})

	test('inclusive end dates make a written end date the task’s last day', () => {
		const plain = convert('gantt\nA :2020-01-01, 2020-01-03\nB :2020-01-01, 1d')
		const inclusive = convert('gantt\ninclusiveEndDates\nA :2020-01-01, 2020-01-03\nB :2020-01-01, 1d')
		expect(bar(plain, 'A').w / bar(plain, 'B').w).toBeCloseTo(2, 1)
		expect(bar(inclusive, 'A').w / bar(inclusive, 'B').w).toBeCloseTo(3, 1)
	})

	test('other date formats, weeks and months', () => {
		const result = convert(`gantt
			dateFormat DD.MM.YYYY
			excludes 03.01.2020
			R :r, 10.01.2020, 1d
			B :02.01.2020, 2d
			W :after r, 1w
			C :after r, 1M`)
		const perDay = bar(result, 'R').w
		// The 3rd is excluded, so B's two days become three.
		expectNear(bar(result, 'B').w, 3 * perDay)
		expectNear(bar(result, 'W').w, 7 * perDay)
		// From 11 January to 11 February.
		expectNear(bar(result, 'C').w, 31 * perDay)
	})
})

describe('settings and faults', () => {
	test('tickInterval spaces the ticks; axis directives the canvas can’t write are kept and named', () => {
		const result = convert(`gantt
			tickInterval 1day
			axisFormat %d %U
			A :2020-01-01, 4d`)
		expect(axisLabels(result)).toEqual(['01 %U', '02 %U', '03 %U', '04 %U', '05 %U'])
		expect(result.warnings).toEqual(['Parts of the axis format the canvas can’t write (%U) were left as written.'])
	})

	test('weekly ticks start on the weekday asked for', () => {
		const result = convert(`gantt
			tickInterval 1week
			weekday monday
			axisFormat %a %d
			A :2020-01-01, 20d`)
		expect(axisLabels(result)).toEqual(['Mon 06', 'Mon 13', 'Mon 20'])
	})

	test('what can’t be drawn is left out with a warning; lines that can’t be read are skipped', () => {
		const result = convert(`gantt
			accTitle: A title
			accDescr {
				Over two lines
			}
			todayMarker stroke-width:5px
			topAxis
			A :a, 2020-01-01, 2d
			B :2020-13-45, 1d
			C :after missing, 1d
			D :2020-01-01, 3dX
			just some words
			E :b, 2020-01-01, 1d, extra
			click a href "https://example.com"`)
		expect(result.warnings).toEqual([
			'The today marker was left out.',
			'The time axis was drawn below the chart (topAxis was left out).',
			'A line that couldn’t be read was skipped: "just some words".',
			'A line that couldn’t be read was skipped: "E :b, 2020-01-01, 1d, extra".',
			'Click actions (click) were left out.',
			'References to tasks that don’t exist (in “after” or “until”) were left out.',
			'A task length that couldn’t be read was taken as zero, as Mermaid does.',
			'Tasks whose dates couldn’t be worked out were left out: “B”, “C”.'
		])
		expect(barsOf(result).map((el) => el.text || shapesOf(result).find((text) => text.type === 'text' && text.y > el.y - 10 && text.y < el.y + el.h)?.text)).toEqual(['A', 'D'])
		expect(bar(result, 'D').w).toBe(2)
	})

	test('code that isn’t a Gantt chart, has no tasks, an unreadable date format or no task that can be placed is refused', () => {
		expect(() => convert('sequenceDiagram\nA->>B: hi')).toThrow(MermaidError)
		expect(() => convert('gantt\ntitle Empty')).toThrow('This Gantt chart has no tasks to draw.')
		expect(() => convert('gantt\ndateFormat YYYY-MM-DD ZZ\nA :2020-01-01 +01:00, 1d')).toThrow('date format')
		expect(() => convert('gantt\nA :5d')).toThrow('None of this Gantt chart’s tasks could be placed')
	})

	test('a character code’s ; doesn’t split a task line; names show as written', () => {
		const result = convert('gantt\nI #9829; *gantt* :2020-01-01, 1d; B :1d')
		expect(shapesOf(result).some((el) => el.text === 'I ♥ \\*gantt\\*')).toBe(true)
		expect(shapesOf(result).some((el) => el.text === 'B')).toBe(true)
	})
})
