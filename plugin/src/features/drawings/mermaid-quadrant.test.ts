import { describe, expect, test } from 'bun:test'
import type { Rect } from './geometry'
import { MermaidError, type MeasureLabel, type MermaidResult } from './mermaid-common'
import { quadrantToElements } from './mermaid-quadrant'
import { type BoxElement, isPath } from './model'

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

const convert = (source: string, at = { x: 0, y: 0 }) => quadrantToElements(source, at, measure, seeded(7))
const boxesOf = (result: MermaidResult) => result.elements as BoxElement[]

/** The one element whose text is `text`. */
function labelled(result: MermaidResult, text: string): BoxElement {
	const found = boxesOf(result).filter((el) => el.text === text)
	if (found.length !== 1) throw new Error(`expected one element labelled ${JSON.stringify(text)}, found ${found.length}`)
	return found[0]
}

/** The box an element covers on screen: a quarter-turned box swaps its width and height about its centre. */
function onScreen(el: BoxElement): Rect {
	if (Math.abs(el.angle ?? 0) !== 90) return el
	return { x: el.x + el.w / 2 - el.h / 2, y: el.y + el.h / 2 - el.w / 2, w: el.h, h: el.w }
}

const centreOf = (el: Rect) => ({ x: el.x + el.w / 2, y: el.y + el.h / 2 })
const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
const encloses = (outer: Rect, inner: Rect) => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h

const campaigns = `quadrantChart
    title Reach and engagement of campaigns
    x-axis Low Reach --> High Reach
    y-axis Low Engagement --> High Engagement
    quadrant-1 We should expand
    quadrant-2 Need to promote
    quadrant-3 Re-evaluate
    quadrant-4 May be improved
    Campaign A: [0.3, 0.6]
    Campaign B: [0.45, 0.23]
    Campaign C: [0.57, 0.69]
    Campaign D: [0.78, 0.34]
    Campaign E: [0.40, 0.34]
    Campaign F: [0.35, 0.78]`

describe('quadrant chart', () => {
	test('the docs’ example: four quadrants numbered as Mermaid numbers them, without gaps or overlaps', () => {
		const result = convert(campaigns)
		expect(result.warnings).toEqual([])
		const q1 = labelled(result, 'We should expand')
		const q2 = labelled(result, 'Need to promote')
		const q3 = labelled(result, 'Re-evaluate')
		const q4 = labelled(result, 'May be improved')
		for (const quadrant of [q1, q2, q3, q4]) {
			expect(quadrant.type).toBe('rectangle')
			expect([quadrant.w, quadrant.h]).toEqual([200, 200])
			// With points on the chart, the quadrants' text sits at their tops.
			expect(quadrant.valign).toBe('top')
		}
		// 1 top right, 2 top left, 3 bottom left, 4 bottom right; edge to edge.
		expect([q2.x + q2.w, q2.y]).toEqual([q1.x, q1.y])
		expect([q3.x, q3.y]).toEqual([q2.x, q2.y + q2.h])
		expect([q4.x, q4.y]).toEqual([q1.x, q3.y])
		const quadrants = [q1, q2, q3, q4]
		for (const a of quadrants) for (const b of quadrants) if (a !== b) expect(overlaps(a, b)).toBe(false)
		// Only shapes and text: nothing is a line.
		expect(result.elements.some(isPath)).toBe(false)
	})

	test('the title above, the x-axis labels below, the y-axis labels turned on the left', () => {
		const result = convert(campaigns)
		const square = { x: labelled(result, 'Need to promote').x, y: labelled(result, 'Need to promote').y, w: 400, h: 400 }
		const title = labelled(result, 'Reach and engagement of campaigns')
		expect(title.y + title.h).toBeLessThanOrEqual(square.y)
		expect(centreOf(title).x).toBeCloseTo(square.x + 200)
		const low = labelled(result, 'Low Reach')
		const high = labelled(result, 'High Reach')
		expect(low.y).toBeGreaterThanOrEqual(square.y + square.h)
		expect(low.x).toBeLessThan(square.x + 200)
		expect(high.x).toBeGreaterThanOrEqual(square.x + 200)
		const bottom = labelled(result, 'Low Engagement')
		const top = labelled(result, 'High Engagement')
		for (const label of [bottom, top]) {
			expect(label.angle).toBe(-90)
			expect(onScreen(label).x).toBeGreaterThanOrEqual(0)
			expect(onScreen(label).x + onScreen(label).w).toBeLessThanOrEqual(square.x)
		}
		expect(centreOf(bottom).y).toBeGreaterThan(square.y + 200)
		expect(centreOf(top).y).toBeLessThan(square.y + 200)
		// The text around the square overlaps neither it nor each other.
		const around = [title, low, high, bottom, top].map(onScreen)
		for (const a of around) {
			expect(overlaps(a, square)).toBe(false)
			for (const b of around) if (a !== b) expect(overlaps(a, b)).toBe(false)
		}
	})

	test('each point is a circle at its place, its name below it, the two grouped', () => {
		const result = convert(campaigns)
		const q2 = labelled(result, 'Need to promote')
		const origin = { x: q2.x, y: q2.y + 400 }
		const name = labelled(result, 'Campaign A')
		const dots = boxesOf(result).filter((el) => el.type === 'ellipse')
		expect(dots).toHaveLength(6)
		const dot = dots.find((el) => el.groups?.[0] === name.groups?.[0])!
		expect(dot).toBeDefined()
		expect(centreOf(dot).x).toBeCloseTo(origin.x + 0.3 * 400)
		expect(centreOf(dot).y).toBeCloseTo(origin.y - 0.6 * 400)
		expect([dot.w, dot.h]).toEqual([10, 10])
		expect(name.y).toBeGreaterThanOrEqual(dot.y + dot.h)
		expect(centreOf(name).x).toBeCloseTo(centreOf(dot).x)
		expect(name.fontSize).toBe(12)
		// Campaign A (0.3, 0.6) is in quadrant 2, Campaign D (0.78, 0.34) in quadrant 4.
		expect(encloses(q2, dot)).toBe(true)
		const nameD = labelled(result, 'Campaign D')
		const dotD = dots.find((el) => el.groups?.[0] === nameD.groups?.[0])!
		expect(encloses(labelled(result, 'May be improved'), dotD)).toBe(true)
		// Every point and name is drawn after the quadrants, so above them.
		const order = result.elements.map((el) => el.id)
		expect(order.indexOf(dot.id)).toBeGreaterThan(order.indexOf(q2.id))
	})

	test('the docs’ styling example: own styles over class styles, as Mermaid orders them', () => {
		const result = convert(`quadrantChart
  title Reach and engagement of campaigns
  x-axis Low Reach --> High Reach
  y-axis Low Engagement --> High Engagement
  quadrant-1 We should expand
  quadrant-2 Need to promote
  quadrant-3 Re-evaluate
  quadrant-4 May be improved
  Campaign A: [0.9, 0.0] radius: 12
  Campaign B:::class1: [0.8, 0.1] color: #ff3300, radius: 10
  Campaign C: [0.7, 0.2] radius: 25, color: #00ff33, stroke-color: #10f0f0
  Campaign D: [0.6, 0.3] radius: 15, stroke-color: #00ff0f, stroke-width: 5px ,color: #ff33f0
  Campaign E:::class2: [0.5, 0.4]
  Campaign F:::class3: [0.4, 0.5] color: #0000ff
  classDef class1 color: #109060
  classDef class2 color: #908342, radius : 10, stroke-color: #310085, stroke-width: 10px
  classDef class3 color: #f00fff, radius : 10`)
		expect(result.warnings).toEqual([])
		const dotOf = (name: string) => {
			const label = labelled(result, name)
			return boxesOf(result).find((el) => el.type === 'ellipse' && el.groups?.[0] === label.groups?.[0])!
		}
		expect(dotOf('Campaign A').w).toBe(24)
		expect([dotOf('Campaign B').fill, dotOf('Campaign B').w]).toEqual(['#ff3300', 20])
		expect([dotOf('Campaign C').fill, dotOf('Campaign C').stroke, dotOf('Campaign C').w]).toEqual(['#00ff33', '#10f0f0', 50])
		expect([dotOf('Campaign D').strokeWidth, dotOf('Campaign D').stroke, dotOf('Campaign D').fill]).toEqual([5, '#00ff0f', '#ff33f0'])
		const e = dotOf('Campaign E')
		expect([e.fill, e.stroke, e.strokeWidth, e.w]).toEqual(['#908342', '#310085', 10, 20])
		expect([dotOf('Campaign F').fill, dotOf('Campaign F').w]).toEqual(['#0000ff', 20])
	})

	test('the docs’ chart without points: quadrant text and axis labels centred, a quoted label kept', () => {
		const result = convert(`---
config:
  quadrantChart:
    chartWidth: 400
    chartHeight: 400
  themeVariables:
    quadrant1TextFill: "ff0000"
---
quadrantChart
  x-axis Urgent --> Not Urgent
  y-axis Not Important --> "Important ❤"
  quadrant-1 Plan
  quadrant-2 Do
  quadrant-3 Delegate
  quadrant-4 Delete`)
		const plan = labelled(result, 'Plan')
		expect(plan.valign).toBe('middle')
		const urgent = labelled(result, 'Urgent')
		const doQuadrant = labelled(result, 'Do')
		expect(centreOf(urgent).x).toBeCloseTo(doQuadrant.x + 100)
		const important = labelled(result, 'Important ❤')
		expect(centreOf(important).y).toBeCloseTo(plan.y + 100)
		expect(boxesOf(result).some((el) => el.type === 'ellipse')).toBe(false)
	})

	test('goes where it is pasted; the front matter’s title is used when the code has none', () => {
		const result = convert('---\ntitle: Priorities\n---\nquadrantChart\n  quadrant-1 Plan', { x: 50, y: 70 })
		const title = labelled(result, 'Priorities')
		expect(title.y).toBe(70)
		expect(Math.min(...result.elements.map((el) => el.x))).toBe(50)
	})

	test('text is shown as written: Markdown characters escaped', () => {
		const result = convert('quadrantChart\n  quadrant-1 Costs in $ *now*\n  Item_1: [0.5, 0.5]')
		expect(labelled(result, 'Costs in \\$ \\*now\\*')).toBeDefined()
		expect(labelled(result, 'Item\\_1')).toBeDefined()
	})

	test('a point outside 0–1 or a line that can’t be read is skipped; unknown styles and classes are warned about', () => {
		const result = convert(`quadrantChart
  A: [1.5, 0.2]
  B: [0.5, 0.5] opacity: 0.4
  C:::nothing: [0.2, 0.2]
  frobnicate the axes`)
		expect(boxesOf(result).filter((el) => el.type === 'ellipse')).toHaveLength(2)
		expect(result.warnings).toEqual([
			'A line that couldn’t be read was skipped: "A: [1.5, 0.2]".',
			'Point styles other than color, radius, stroke-color and stroke-width (with colours as #rgb or #rrggbb) were left out.',
			'A line that couldn’t be read was skipped: "frobnicate the axes".',
			'A point’s class that was never defined (classDef) was left out.'
		])
	})

	test('accessibility lines are passed over; an empty chart or another diagram is an error', () => {
		expect(convert('quadrantChart\n accTitle: A\n accDescr {\n  b\n }\n quadrant-1 Q').warnings).toEqual([])
		expect(() => convert('quadrantChart')).toThrow('This quadrant chart is empty: it has no title, labels or points to draw.')
		expect(() => convert('quadrantChart\n accTitle: only this')).toThrow(MermaidError)
		expect(() => convert('pie\n"A" : 1')).toThrow('This doesn’t look like a Mermaid quadrant chart: it should start with “quadrantChart”.')
	})
})
