import { describe, expect, test } from 'bun:test'
import type { Rect } from './geometry'
import { MermaidError, type MeasureLabel, type MermaidResult } from './mermaid-common'
import { ishikawaToElements } from './mermaid-ishikawa'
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

const convert = (source: string) => ishikawaToElements(source, { x: 0, y: 0 }, measure, seeded(3))
const boxesOf = (result: MermaidResult) => result.elements.filter((el): el is BoxElement => isBox(el))
const linesOf = (result: MermaidResult) => result.elements.filter((el): el is PathElement => isPath(el))
const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

/** The one box labelled `text`. */
function box(result: MermaidResult, text: string): BoxElement {
	const found = boxesOf(result).filter((el) => el.text === text)
	if (found.length !== 1) throw new Error(`expected one box labelled ${JSON.stringify(text)}, found ${found.length}`)
	return found[0]
}

/** The docs' example (mermaid.js.org/syntax/ishikawa.html). */
const blurryPhoto = `ishikawa-beta
    Blurry Photo
    Process
        Out of focus
        Shutter speed too slow
        Protective film not removed
        Beautification filter applied
    User
        Shaky hands
    Equipment
        LENS
            Inappropriate lens
            Damaged lens
            Dirty lens
        SENSOR
            Damaged sensor
            Dirty sensor
    Environment
        Subject moved too quickly
        Too dark`

describe('ishikawa', () => {
	test('the effect is a box at the head, with the spine arrow attached to it', () => {
		const result = convert(blurryPhoto)
		const effect = box(result, 'Blurry Photo')
		expect(effect.type).toBe('rectangle')
		const spine = linesOf(result).filter((line) => line.end?.id === effect.id)
		expect(spine).toHaveLength(1)
		expect(spine[0].type).toBe('arrow')
		expect(spine[0].endHead).toBe('arrow')
		// The head is the rightmost thing.
		for (const el of boxesOf(result)) expect(el.x + el.w).toBeLessThanOrEqual(effect.x + effect.w)
		expect(result.warnings).toEqual([])
	})

	test('categories are boxes alternating above and below the spine, each with a bone attached to it', () => {
		const result = convert(blurryPhoto)
		const spineY = box(result, 'Blurry Photo').y + box(result, 'Blurry Photo').h / 2
		const categories = ['Process', 'User', 'Equipment', 'Environment'].map((text) => box(result, text))
		categories.forEach((category, i) => {
			expect(category.type).toBe('rectangle')
			if (i % 2 === 0) expect(category.y + category.h).toBeLessThan(spineY)
			else expect(category.y).toBeGreaterThan(spineY)
			const bones = linesOf(result).filter((line) => line.start?.id === category.id)
			expect(bones).toHaveLength(1)
			// The bone reaches the spine, leaning towards the head.
			const end = { x: bones[0].x + bones[0].points[1][0], y: bones[0].y + bones[0].points[1][1] }
			expect(end.y).toBeCloseTo(spineY, 5)
			expect(end.x).toBeGreaterThan(category.x + category.w / 2)
		})
		// Pairs share a column; the next pair comes after.
		expect(categories[0].x + categories[0].w / 2).toBeCloseTo(categories[1].x + categories[1].w / 2, 5)
		expect(categories[2].x).toBeGreaterThan(categories[0].x + categories[0].w)
	})

	test('causes are text on their side of the spine, each with a line attached to it; causes of causes sit under theirs', () => {
		const result = convert(blurryPhoto)
		const spineY = box(result, 'Blurry Photo').y + box(result, 'Blurry Photo').h / 2
		for (const text of ['Out of focus', 'Shutter speed too slow', 'LENS', 'Inappropriate lens', 'Dirty sensor']) {
			const cause = box(result, text)
			expect(cause.type).toBe('text')
			expect(cause.y + cause.h).toBeLessThan(spineY)
			expect(linesOf(result).filter((line) => line.start?.id === cause.id)).toHaveLength(1)
		}
		for (const text of ['Shaky hands', 'Too dark']) expect(box(result, text).y).toBeGreaterThan(spineY)
		// A cause of a cause is smaller, under its parent and no further right than it.
		const lens = box(result, 'LENS')
		const inappropriate = box(result, 'Inappropriate lens')
		expect(inappropriate.fontSize).toBe(14)
		expect(lens.fontSize).toBe(16)
		expect(inappropriate.y).toBeGreaterThan(lens.y)
		expect(inappropriate.x + inappropriate.w).toBeLessThan(lens.x + lens.w)
	})

	test('nothing overlaps, and the elements come shapes first, then lines', () => {
		const result = convert(blurryPhoto)
		const boxes = boxesOf(result)
		expect(boxes).toHaveLength(1 + 4 + 14)
		for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) expect(overlaps(boxes[i], boxes[j]), `${boxes[i].text} / ${boxes[j].text}`).toBe(false)
		const firstLine = result.elements.findIndex((el) => isPath(el))
		expect(result.elements.slice(firstLine).every((el) => isPath(el))).toBe(true)
		const ids = result.elements.map((el) => el.id)
		expect(new Set(ids).size).toBe(ids.length)
	})

	test('the effect may be on the header line; `ishikawa` and `fishbone` headers work; uneven indents nest by the nearest shallower line', () => {
		const onHeader = convert('ishikawa-beta Late delivery\n  People\n    Too few drivers')
		box(onHeader, 'Late delivery')
		box(onHeader, 'People')
		expect(box(onHeader, 'Too few drivers').type).toBe('text')
		const plain = convert('ishikawa\n  Effect\n  Cause\n      Deep\n    Shallower')
		const deep = box(plain, 'Deep')
		const shallower = box(plain, 'Shallower')
		// Both are causes of "Cause" (the nearest line above indented less), so neither is a cause of the other.
		expect(deep.fontSize).toBe(16)
		expect(shallower.fontSize).toBe(16)
		box(convert('fishbone\n  Effect\n  Category'), 'Category')
	})

	test('labels are read as Mermaid reads them', () => {
		const result = convert('ishikawa-beta\n  "A #quot;quoted#quot; effect"\n  Two<br>lines')
		box(result, 'A "quoted" effect')
		box(result, 'Two\nlines')
	})

	test('an effect alone still draws; no effect, or the wrong header, is an error for the person', () => {
		const alone = convert('ishikawa-beta\n  Just the effect')
		expect(boxesOf(alone)).toHaveLength(1)
		expect(linesOf(alone)).toHaveLength(1)
		expect(() => convert('ishikawa-beta')).toThrow(MermaidError)
		expect(() => convert('ishikawa-beta\n  %% only a comment')).toThrow('has no effect')
		expect(() => convert('mindmap\n  root')).toThrow(MermaidError)
	})
})
