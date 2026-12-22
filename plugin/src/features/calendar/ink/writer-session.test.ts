import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compileModule } from 'svelte/compiler'
import type { Day } from '@oxidian/calendar'
import { parseInkDay } from '@oxidian/drawing/ink-day'
import type { StrokeElement } from '@oxidian/drawing/model'
import { dayGrid } from './geometry'
import { type LoadedDay, planSave } from './plan'
import type { InkSession as Session } from './writer-session.svelte'

/*
	The real `InkSession`, compiled for bun as `format-painter.test.ts` compiles its painter: its `$state`
	only runs once Svelte's compiler has turned it into runtime calls. Its imports are made absolute, so
	the plan and pen modules are the ones the other tests load.
*/

const here = import.meta.dir
let InkSession: typeof Session
let folder = ''

beforeAll(async () => {
	folder = mkdtempSync(join(tmpdir(), 'oxidian-ink-session-'))
	const source = await Bun.file(join(here, 'writer-session.svelte.ts')).text()
	const javascript = new Bun.Transpiler({ loader: 'ts' }).transformSync(source)
	const code = compileModule(javascript, { filename: 'writer-session.svelte.js', generate: 'client' }).js.code.replace(/from\s*["']([^"']+)["']/g, (_, specifier: string) => {
		const path = specifier.startsWith('.') ? join(here, specifier) : Bun.resolveSync(specifier, here)
		return `from ${JSON.stringify(path.replace(/\\/g, '/'))}`
	})
	await Bun.write(join(folder, 'writer-session.svelte.js'), code)
	InkSession = (await import(join(folder, 'writer-session.svelte.js'))).InkSession
})

afterAll(() => rmSync(folder, { recursive: true, force: true }))

/** A one-day writer 1000 × 600 px with one horizontal line drawn across its middle, saved as the start. */
function sessionWithLine(): Session {
	const session = new InkSession('2026-12-16', new Map(), new Map(), '2026-12-16')
	session.layout(1000, 600)
	session.penDown(10, 30, null, 0)
	session.penMove(90, 30, null, 10)
	session.penUp()
	return session
}

describe('the eraser, cut short', () => {
	test('a pinch begun with the eraser gives back what the first finger had cut, as one gesture never made', () => {
		const session = sessionWithLine()
		const drawn = session.page
		session.eraseStart()
		session.eraseAt(50, 30)
		// Cut in two by the first finger...
		expect(session.page).toHaveLength(2)
		// ...then a second finger lands: it was a pinch all along.
		session.cancelGesture()
		expect(session.page).toBe(drawn)
		// Nothing to undo but the line itself.
		session.undo()
		expect(session.page).toHaveLength(0)
		expect(session.canUndo).toBe(false)
	})

	test('an eraser gesture that ends normally is kept, as one undo step', () => {
		const session = sessionWithLine()
		const drawn = session.page
		session.eraseStart()
		session.eraseAt(50, 30)
		session.eraseEnd()
		expect(session.page).toHaveLength(2)
		session.undo()
		expect(session.page).toBe(drawn)
	})
})

/**
 * A stroke as the one-day writer makes it: absolute page points, the one-day pen (0.6).
 * @param id - its id
 * @param points - absolute [x, y] page points
 */
function written(id: string, points: [number, number][]): StrokeElement {
	const x = Math.min(...points.map((p) => p[0]))
	const y = Math.min(...points.map((p) => p[1]))
	const w = Math.max(...points.map((p) => p[0])) - x
	const h = Math.max(...points.map((p) => p[1])) - y
	return { id, type: 'stroke', x, y, w, h, points: points.map(([px, py]) => [px - x, py - y, 0.5]), size: 0.6, stroke: 'default' }
}

/**
 * The day's note after saving these strokes on a one-day page of this height, as the next session reads it.
 * @param date - the day
 * @param pageHeight - the page's height in day units (the window's shape it was written in)
 * @param strokes - absolute page strokes
 */
function savedOn(date: Day, pageHeight: number, strokes: StrokeElement[]): Map<Day, LoadedDay> {
	const [change] = planSave(dayGrid(date, pageHeight), new Map(), strokes.map((stroke) => ({ stroke }))).changes
	if (change?.kind !== 'create') throw new Error('expected a new note')
	return new Map([[date, { date, path: `Ink/${date}.md`, text: change.text, ink: parseInkDay(change.text) }]])
}

describe('the one-day writer reopening writing taller than the screen', () => {
	const date: Day = '2026-12-16'
	// Written in a window snapped to half the screen (a page 100 × 112): "milk" at the top, "eggs" at the bottom.
	const loaded = () => savedOn(date, 112, [written('milk', [[40, 5], [55, 8]]), written('eggs', [[40, 100], [55, 104]])])

	test('reopened full screen, it keeps its pen and the camera starts zoomed out far enough to show all of it', () => {
		const session = new InkSession(date, loaded(), new Map(), date)
		// Full screen: a page 100 × 56.
		session.layout(1000, 560)
		expect(session.zoom).toBeLessThan(1)
		const [left, top] = session.toWorld(0, 0)
		const [right, bottom] = session.toWorld(1000, 560)
		for (const { stroke } of session.page) {
			expect(stroke.size).toBeCloseTo(0.6, 2)
			expect(stroke.x - stroke.size / 2).toBeGreaterThanOrEqual(left - 1e-6)
			expect(stroke.y - stroke.size / 2).toBeGreaterThanOrEqual(top - 1e-6)
			expect(stroke.x + stroke.w + stroke.size / 2).toBeLessThanOrEqual(right + 1e-6)
			expect(stroke.y + stroke.h + stroke.size / 2).toBeLessThanOrEqual(bottom + 1e-6)
		}
	})

	test('a pinch zooms out no further than all of the writing, and back in as before', () => {
		const session = new InkSession(date, loaded(), new Map(), date)
		session.layout(1000, 560)
		const whole = session.zoom
		session.zoomAt(0.01, 500, 280)
		expect(session.zoom).toBeCloseTo(whole, 9)
		session.zoomAt(2, 500, 280)
		expect(session.zoom).toBe(2)
		session.zoomAt(0.01, 500, 280)
		expect(session.zoom).toBeCloseTo(whole, 9)
	})

	test('writing that fits the page opens at zoom 1 and cannot be zoomed out past it', () => {
		const session = new InkSession(date, savedOn(date, 56, [written('milk', [[40, 20], [55, 23]])]), new Map(), date)
		session.layout(1000, 560)
		expect(session.zoom).toBe(1)
		session.zoomAt(0.5, 500, 280)
		expect(session.zoom).toBe(1)
		// The page fills the screen, corner to corner.
		expect(session.pan.x).toBeCloseTo(0, 9)
		expect(session.pan.y).toBeCloseTo(0, 9)
	})
})

describe('the pen, as it writes', () => {
	/** The numbers of SVG path data, as points. */
	const pointsOf = (d: string) => {
		const n = (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number)
		return Array.from({ length: n.length / 2 }, (_, i) => [n[2 * i], n[2 * i + 1]])
	}

	test('the ink shown while writing is the ink kept when the pen lifts', () => {
		const session = new InkSession('2026-12-16', new Map(), new Map(), '2026-12-16')
		session.layout(1000, 600)
		// Small loops, a few pixels across (10 px a unit here).
		session.penDown(20, 20, 0.3, 0)
		for (let i = 1; i < 120; i++) session.penMove(20 + i * 0.05 + Math.sin(i / 4) * 0.8, 20 + Math.cos(i / 4) * 0.8, 0.3 + 0.1 * Math.sin(i / 10), i * 8)
		const shown = pointsOf(session.livePath())
		session.penUp()
		const { stroke } = session.page[0]
		const kept = pointsOf(session.pathOf(stroke)).map(([x, y]) => [x + stroke.x, y + stroke.y])
		expect(shown.length).toBeGreaterThan(50)
		for (const p of kept) expect(Math.min(...shown.map((q) => Math.hypot(p[0] - q[0], p[1] - q[1]))) * session.scale).toBeLessThan(3)
	})
})
