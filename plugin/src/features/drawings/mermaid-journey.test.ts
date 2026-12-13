import { describe, expect, test } from 'bun:test'
import type { Rect } from './geometry'
import { journeyToElements } from './mermaid-journey'
import { MermaidError, type MeasureLabel, type MermaidResult } from './mermaid-common'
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

const convert = (source: string, at = { x: 0, y: 0 }) => journeyToElements(source, at, measure, seeded(7))
const shapesOf = (result: MermaidResult) => result.elements.filter((el): el is BoxElement => isBox(el) && el.type !== 'frame')
const framesOf = (result: MermaidResult) => result.elements.filter((el): el is BoxElement => el.type === 'frame')
const linesOf = (result: MermaidResult) => result.elements.filter(isPath)
const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
const encloses = (outer: Rect, inner: Rect) => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h

/** The task whose label starts with `name` (its first line). */
function task(result: MermaidResult, name: string): BoxElement {
	const found = shapesOf(result).filter((el) => el.type === 'rectangle' && el.text?.split('\n')[0] === name)
	if (found.length !== 1) throw new Error(`expected one task named ${JSON.stringify(name)}, found ${found.length}`)
	return found[0]
}

/** The docs' example. */
const workingDay = `journey
    title My working day
    section Go to work
      Make tea: 5: Me
      Go upstairs: 3: Me
      Do work: 1: Me, Cat
    section Go home
      Go downstairs: 5: Me
      Sit down: 5: Me`

describe('user journey', () => {
	test('the docs’ example: a title, sections as frames, tasks in a row in the order written', () => {
		const result = convert(workingDay)
		const title = shapesOf(result).find((el) => el.type === 'text')!
		expect(title.text).toBe('My working day')
		const names = ['Make tea', 'Go upstairs', 'Do work', 'Go downstairs', 'Sit down']
		const tasks = names.map((name) => task(result, name))
		for (let i = 1; i < tasks.length; i++) {
			expect(tasks[i].y).toBe(tasks[0].y)
			expect(tasks[i].h).toBe(tasks[0].h)
			expect(tasks[i].x).toBeGreaterThan(tasks[i - 1].x + tasks[i - 1].w)
		}
		const frames = framesOf(result)
		expect(frames.map((frame) => frame.name)).toEqual(['Go to work', 'Go home'])
		for (const inside of tasks.slice(0, 3)) expect(encloses(frames[0], inside)).toBe(true)
		for (const inside of tasks.slice(3)) expect(encloses(frames[1], inside)).toBe(true)
		expect(frames[0].y).toBeGreaterThan(title.y + title.h)
		for (const shape of shapesOf(result)) for (const other of shapesOf(result)) if (shape !== other) expect(overlaps(shape, other)).toBe(false)
		expect(frames[1].x).toBeGreaterThan(frames[0].x + frames[0].w)
		expect(result.warnings).toEqual([])
	})

	test('each task is joined to the next by an attached arrow, across sections too', () => {
		const result = convert(workingDay)
		const tasks = ['Make tea', 'Go upstairs', 'Do work', 'Go downstairs', 'Sit down'].map((name) => task(result, name))
		const lines = linesOf(result)
		expect(lines).toHaveLength(4)
		lines.forEach((line, i) => {
			expect(line.type).toBe('arrow')
			expect(line.endHead).toBe('arrow')
			expect(line.start?.id).toBe(tasks[i].id)
			expect(line.end?.id).toBe(tasks[i + 1].id)
		})
		// Frames first, then shapes, then arrows.
		const ranks = result.elements.map((el) => (el.type === 'frame' ? 0 : isPath(el) ? 2 : 1))
		expect(ranks).toEqual([...ranks].sort((a, b) => a - b))
	})

	test('a task shows its face and score and its actors, and is filled red to green by score', () => {
		const result = convert(workingDay)
		expect(task(result, 'Make tea').text).toBe('Make tea\n🙂 5\nMe')
		expect(task(result, 'Go upstairs').text).toBe('Go upstairs\n😐 3\nMe')
		expect(task(result, 'Do work').text).toBe('Do work\n🙁 1\nMe, Cat')
		expect(task(result, 'Do work').fill).toBe('#f4a6a6')
		expect(task(result, 'Go upstairs').fill).toBe('#fbe7a1')
		expect(task(result, 'Make tea').fill).toBe('#a7e3b0')
		// Between the stops, the fill is a blend.
		const four = convert('journey\n  A: 4: Me')
		expect(task(four, 'A').fill).toBe('#d1e5a9')
		expect(task(four, 'A').text).toBe('A\n🙂 4\nMe')
	})

	test('a task without actors has no actors line; long names wrap', () => {
		const result = convert('journey\n  Make a very long cup of tea for everyone: 4')
		expect(task(result, 'Make a very long').text).toBe('Make a very long\ncup of tea for\neveryone\n🙂 4')
	})

	test('tasks before the first section are drawn first, outside every frame', () => {
		const result = convert('journey\n  Wake up: 2: Me\n  section Morning\n  Shower: 4: Me')
		const [wake, shower] = [task(result, 'Wake up'), task(result, 'Shower')]
		const frame = framesOf(result)[0]
		expect(encloses(frame, wake)).toBe(false)
		expect(encloses(frame, shower)).toBe(true)
		expect(wake.x + wake.w).toBeLessThan(frame.x)
		expect(linesOf(result)[0].start?.id).toBe(wake.id)
	})

	test('a score out of range or not a number is drawn within the scale, with a warning', () => {
		const result = convert('journey\n  section S\n  High: 9: Me\n  Odd: x: Me')
		expect(task(result, 'High').fill).toBe('#a7e3b0')
		expect(task(result, 'Odd').text).toBe('Odd\n😐 3\nMe')
		expect(result.warnings).toEqual(['Task scores outside 1 to 5 were coloured as the nearest end of the scale.', 'A task score that isn’t a number was drawn as 3, the middle of the scale.'])
	})

	test('lines that can’t be read are skipped with a warning; accessibility lines quietly', () => {
		const result = convert('journey\n  accTitle: Day\n  accDescr: A day\n  Just a name\n  No score:\n  Tea: 5: Me')
		expect(result.warnings).toEqual(['A line that couldn’t be read was skipped: "Just a name".', 'A line that couldn’t be read was skipped: "No score:".'])
		expect(shapesOf(result)).toHaveLength(1)
	})

	test('names are shown as written, Markdown characters escaped', () => {
		const result = convert('journey\n  title Day #1\n  Read *docs*: 4: Me_too')
		expect(shapesOf(result).find((el) => el.type === 'text')!.text).toBe('Day \\#1')
		expect(task(result, 'Read \\*docs\\*').text).toBe('Read \\*docs\\*\n🙂 4\nMe\\_too')
	})

	test('the journey is placed at the given point', () => {
		const result = convert(workingDay, { x: 200, y: -40 })
		expect(Math.min(...result.elements.map((el) => el.x))).toBe(200)
		expect(Math.min(...result.elements.map((el) => el.y))).toBe(-40)
	})

	test('a journey with no tasks is an error', () => {
		expect(() => convert('journey')).toThrow(MermaidError)
		expect(() => convert('journey\n  title Nothing\n  section Empty')).toThrow('This user journey has no tasks to draw.')
	})
})
