import { describe, expect, test } from 'bun:test'
import type { Rect } from './geometry'
import { MermaidError, type MeasureLabel, type MermaidResult } from './mermaid-common'
import { timelineToElements } from './mermaid-timeline'
import { type BoxElement, isBox, isPath, type PathElement } from './model'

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

const convert = (source: string, at = { x: 0, y: 0 }) => timelineToElements(source, at, measure, seeded(7))
const shapesOf = (result: MermaidResult) => result.elements.filter((el): el is BoxElement => isBox(el) && el.type !== 'frame')
const framesOf = (result: MermaidResult) => result.elements.filter((el): el is BoxElement => el.type === 'frame')
const linesOf = (result: MermaidResult) => result.elements.filter(isPath)
const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
const encloses = (outer: Rect, inner: Rect) => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h

/** The shape whose label is `text`. */
function shape(result: MermaidResult, text: string): BoxElement {
	const found = shapesOf(result).filter((el) => el.text === text)
	if (found.length !== 1) throw new Error(`expected one shape labelled ${JSON.stringify(text)}, found ${found.length}`)
	return found[0]
}

/** The attached line from `from` to `to`, which must exist. */
function link(result: MermaidResult, from: BoxElement, to: BoxElement): PathElement {
	const found = linesOf(result).filter((line) => line.start?.id === from.id && line.end?.id === to.id)
	expect(found).toHaveLength(1)
	return found[0]
}

/** Frames come before shapes, and shapes before lines. */
function expectDrawingOrder(result: MermaidResult) {
	const rank = (el: MermaidResult['elements'][number]) => (el.type === 'frame' ? 0 : isPath(el) ? 2 : 1)
	const ranks = result.elements.map(rank)
	expect(ranks).toEqual([...ranks].sort((a, b) => a - b))
}

/** No two shapes (text boxes included) overlap. */
function expectNoOverlaps(result: MermaidResult) {
	const shapes = shapesOf(result)
	for (let i = 0; i < shapes.length; i++) for (let j = i + 1; j < shapes.length; j++) expect(overlaps(shapes[i], shapes[j])).toBe(false)
}

describe('timeline', () => {
	test('the docs’ first example: periods in a row, events stacked under them, each joined to the one before', () => {
		const result = convert(`timeline
    title History of Social Media Platform
    2002 : LinkedIn
    2004 : Facebook
         : Google
    2005 : YouTube
    2006 : Twitter`)
		const title = shape(result, 'History of Social Media Platform')
		expect(title.type).toBe('text')
		const years = ['2002', '2004', '2005', '2006'].map((year) => shape(result, year))
		for (let i = 1; i < years.length; i++) {
			expect(years[i].y).toBe(years[0].y)
			expect(years[i].x).toBeGreaterThan(years[i - 1].x + years[i - 1].w)
		}
		expect(years[0].y).toBeGreaterThan(title.y + title.h)
		const [facebook, google] = [shape(result, 'Facebook'), shape(result, 'Google')]
		expect(facebook.x).toBe(years[1].x)
		expect(facebook.y).toBeGreaterThan(years[1].y + years[1].h)
		expect(google.y).toBeGreaterThan(facebook.y + facebook.h)
		link(result, years[1], facebook)
		link(result, facebook, google)
		link(result, years[0], shape(result, 'LinkedIn'))
		// No sections: each period has its own colour, shared with its events.
		expect(new Set(years.map((year) => year.fill)).size).toBe(4)
		expect(facebook.fill).toBe(years[1].fill)
		expect(google.fill).toBe(years[1].fill)
		expect(framesOf(result)).toHaveLength(0)
		expect(result.warnings).toEqual([])
		expectDrawingOrder(result)
		expectNoOverlaps(result)
	})

	test('events written on the period’s line split where a colon is followed by a blank', () => {
		const result = convert('timeline\n  2004 : Facebook : Google\n  10:30 meeting : Coffee: strong : Talk')
		link(result, shape(result, '2004'), shape(result, 'Facebook'))
		link(result, shape(result, 'Facebook'), shape(result, 'Google'))
		// A period stops at its first colon, as Mermaid's does; an event's own `a:b` stays whole.
		shape(result, '10')
		const result2 = convert('timeline\n  Morning : Coffee:strong : Talk')
		link(result2, shape(result2, 'Coffee:strong'), shape(result2, 'Talk'))
	})

	test('an axis arrow runs free through the gap between the periods and their events', () => {
		const result = convert('timeline\n  2002 : LinkedIn\n  2004 : Facebook')
		const axes = linesOf(result).filter((line) => !line.start && !line.end)
		expect(axes).toHaveLength(1)
		const axis = axes[0]
		expect(axis.type).toBe('arrow')
		expect(axis.endHead).toBe('arrow')
		const [period, event] = [shape(result, '2002'), shape(result, 'LinkedIn')]
		expect(axis.y).toBeGreaterThan(period.y + period.h)
		expect(axis.y).toBeLessThan(event.y)
		expect(axis.x).toBeLessThanOrEqual(period.x)
		expect(axis.x + axis.w).toBeGreaterThan(shape(result, '2004').x + shape(result, '2004').w)
	})

	test('the docs’ sections example: each section a frame around its periods, sharing one colour', () => {
		const result = convert(`timeline
    title Timeline of Industrial Revolution
    section 17th-20th century
        Industry 1.0 : Machinery, Water power, Steam <br>power
        Industry 2.0 : Electricity, Internal combustion engine, Mass production
        Industry 3.0 : Electronics, Computers, Automation
    section 21st century
        Industry 4.0 : Internet, Robotics, Internet of Things
        Industry 5.0 : Artificial intelligence, Big data, 3D printing`)
		const frames = framesOf(result)
		expect(frames.map((frame) => frame.name)).toEqual(['17th-20th century', '21st century'])
		const first = ['Industry 1.0', 'Industry 2.0', 'Industry 3.0'].map((text) => shape(result, text))
		const second = ['Industry 4.0', 'Industry 5.0'].map((text) => shape(result, text))
		for (const period of first) expect(encloses(frames[0], period)).toBe(true)
		for (const period of second) expect(encloses(frames[1], period)).toBe(true)
		expect(new Set(first.map((period) => period.fill)).size).toBe(1)
		expect(first[0].fill).not.toBe(second[0].fill)
		expect(frames[1].x).toBeGreaterThan(frames[0].x + frames[0].w)
		// The events are inside their frame too, and the frames are as tall as each other.
		const events = shapesOf(result).filter((el) => el.type === 'rectangle' && !/^Industry/.test(el.text ?? ''))
		expect(events).toHaveLength(5)
		for (const event of events) expect(frames.some((frame) => encloses(frame, event))).toBe(true)
		expect(frames[0].h).toBe(frames[1].h)
		// `<br>` breaks the line; long events wrap to the column’s width.
		const steam = events.find((event) => event.text!.includes('Steam'))!
		expect(steam.text).toContain('\npower')
		for (const event of events) expect(event.w).toBe(first[0].w)
		expectDrawingOrder(result)
		expectNoOverlaps(result)
	})

	test('the docs’ long-text example: wrapped events, sections, and continuation lines', () => {
		const result = convert(`timeline
        title England's History Timeline
        section Stone Age
          7600 BC : Britain's oldest known house was built in Orkney, Scotland
          6000 BC : Sea levels rise and Britain becomes an island.<br> The people who live here are hunter-gatherers.
        section Bronze Age
          2300 BC : People arrive from Europe and settle in Britain. <br>They bring farming and metalworking.
                  : New styles of pottery and ways of burying the dead appear.
          2200 BC : The last major building works are completed at Stonehenge.<br> People now bury their dead in stone circles.
                  : The first metal objects are made in Britain.Some other nice things happen. it is a good time to be alive.`)
		expect(framesOf(result).map((frame) => frame.name)).toEqual(['Stone Age', 'Bronze Age'])
		const period = shape(result, '2300 BC')
		const events = linesOf(result).filter((line) => line.start?.id === period.id)
		expect(events).toHaveLength(1)
		const lines = shapesOf(result)
			.filter((el) => el.type === 'rectangle')
			.flatMap((el) => el.text!.split('\n'))
		// Every wrapped line fits inside a 180 wide box, less its padding.
		for (const line of lines) expect(measure(line, 16).w).toBeLessThanOrEqual(156 + 0.001)
		expectNoOverlaps(result)
	})

	test('timeline TD: periods in a column, each one’s events in a row to its right', () => {
		const result = convert(`timeline TD
  title MermaidChart 2023 Timeline
    section 2023 Q1 <br> Release Personal Tier
      Bullet 1 : sub-point 1a : sub-point 1b
      Bullet 2 : sub-point 2a : sub-point 2b
    section 2023 Q2 <br> Release XYZ Tier
      Bullet 3 : sub-point <br> 3a : sub-point 3b
      Bullet 4 : sub-point 4a : sub-point 4b`)
		const bullets = [1, 2, 3, 4].map((n) => shape(result, `Bullet ${n}`))
		for (let i = 1; i < bullets.length; i++) {
			expect(bullets[i].x).toBe(bullets[0].x)
			expect(bullets[i].y).toBeGreaterThan(bullets[i - 1].y + bullets[i - 1].h)
		}
		const [a, b] = [shape(result, 'sub-point 1a'), shape(result, 'sub-point 1b')]
		expect(a.y).toBe(bullets[0].y)
		expect(a.x).toBeGreaterThan(bullets[0].x + bullets[0].w)
		expect(b.x).toBeGreaterThan(a.x + a.w)
		link(result, bullets[0], a)
		link(result, a, b)
		shape(result, 'sub-point\n3a')
		const frames = framesOf(result)
		expect(frames.map((frame) => frame.name)).toEqual(['2023 Q1 Release Personal Tier', '2023 Q2 Release XYZ Tier'])
		expect(frames[1].y).toBeGreaterThan(frames[0].y + frames[0].h)
		expect(frames[0].w).toBe(frames[1].w)
		expect(encloses(frames[1], shape(result, 'sub-point 4b'))).toBe(true)
		// The axis runs down, between the periods and their events.
		const axis = linesOf(result).find((line) => !line.start && !line.end)!
		expect(axis.w).toBe(0)
		expect(axis.x).toBeGreaterThan(bullets[0].x + bullets[0].w)
		expect(axis.x).toBeLessThan(a.x)
		expectDrawingOrder(result)
		expectNoOverlaps(result)
	})

	test('periods written before the first section stand outside every frame', () => {
		const result = convert('timeline\n  1990 : Before\n  section Later\n  2000 : After')
		const frame = framesOf(result)[0]
		expect(encloses(frame, shape(result, '1990'))).toBe(false)
		expect(encloses(frame, shape(result, '2000'))).toBe(true)
		expect(shape(result, '1990').x + shape(result, '1990').w).toBeLessThan(frame.x)
	})

	test('disableMulticolor in the settings gives every period one colour', () => {
		const result = convert(`---
config:
  logLevel: 'debug'
  theme: 'base'
  timeline:
    disableMulticolor: true
---
    timeline
        title History of Social Media Platform
          2002 : LinkedIn
          2004 : Facebook : Google`)
		expect(shape(result, '2002').fill).toBe(shape(result, '2004').fill)
	})

	test('a front-matter title is the title when the code has none', () => {
		const result = convert('---\ntitle: "From the front"\n---\ntimeline\n  2002 : LinkedIn')
		expect(shape(result, 'From the front').type).toBe('text')
	})

	test('labels show as written: Markdown characters escaped, Markdown strings kept', () => {
		const result = convert('timeline\n  C# 1.0 : *a* List<int>\n  "`**2004**`" : fine')
		shape(result, 'C\\# 1.0')
		shape(result, '\\*a\\* List\\<int\\>')
		shape(result, '**2004**')
	})

	test('lines that can’t be read are skipped with a warning; accessibility lines and comments quietly', () => {
		const result = convert('timeline\n  accTitle: An accessible title\n  : An event before any period\n  2002 : LinkedIn %% a comment\n  %% a comment line')
		expect(result.warnings).toEqual(['A line that couldn’t be read was skipped: ": An event before any period".'])
		shape(result, 'LinkedIn')
		expect(shapesOf(result)).toHaveLength(2)
	})

	test('the diagram is placed at the given point', () => {
		const result = convert('timeline\n  2002 : LinkedIn', { x: 100, y: 50 })
		expect(Math.min(...result.elements.map((el) => el.x))).toBe(100)
		expect(Math.min(...result.elements.map((el) => el.y))).toBe(50)
	})

	test('a timeline with no periods is an error', () => {
		expect(() => convert('timeline')).toThrow(MermaidError)
		expect(() => convert('timeline\n  title Only a title')).toThrow('This timeline has no time periods to draw.')
	})
})
