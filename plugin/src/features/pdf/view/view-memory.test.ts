import { expect, test } from 'bun:test'
import { pageOfSubpath, readMemory } from './view-memory'

test("a stored view is read back, and what doesn't fit is dropped", () => {
	expect(readMemory({ cx: 300, cy: 4000, zoom: 1.5, layout: 'spread', fit: 'width', mode: 'sepia', rotation: 90 })).toEqual({ cx: 300, cy: 4000, zoom: 1.5, layout: 'spread', fit: 'width', mode: 'sepia', rotation: 90 })
	expect(readMemory({ cx: 1, cy: 2, zoom: 1, layout: 'diagonal', fit: 'snug', mode: 'neon', rotation: 45 })).toEqual({ cx: 1, cy: 2, zoom: 1 })
	expect(readMemory({ cx: 1, cy: 2, zoom: 0 })).toBeNull()
	expect(readMemory({ cx: 'a', cy: 2, zoom: 1 })).toBeNull()
	expect(readMemory(null)).toBeNull()
})

test("a link's page is read as Obsidian's own viewer reads it", () => {
	expect(pageOfSubpath('#page=3')).toBe(3)
	// A range opens its first page, there and here.
	expect(pageOfSubpath('#page=3-5')).toBe(3)
	expect(pageOfSubpath('#page=12&selection=1,0,2,4&id=h1')).toBe(12)
	expect(pageOfSubpath('page=7')).toBe(7)
	expect(pageOfSubpath('#chapter2')).toBeNull()
	expect(pageOfSubpath('#page=0')).toBeNull()
	expect(pageOfSubpath('')).toBeNull()
})
