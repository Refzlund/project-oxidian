import { expect, test } from 'bun:test'
import { readMemory } from './view-memory'

test("a stored view is read back, and what doesn't fit is dropped", () => {
	expect(readMemory({ cx: 300, cy: 4000, zoom: 1.5, layout: 'spread', fit: 'width', mode: 'sepia', rotation: 90 })).toEqual({ cx: 300, cy: 4000, zoom: 1.5, layout: 'spread', fit: 'width', mode: 'sepia', rotation: 90 })
	expect(readMemory({ cx: 1, cy: 2, zoom: 1, layout: 'diagonal', fit: 'snug', mode: 'neon', rotation: 45 })).toEqual({ cx: 1, cy: 2, zoom: 1 })
	expect(readMemory({ cx: 1, cy: 2, zoom: 0 })).toBeNull()
	expect(readMemory({ cx: 'a', cy: 2, zoom: 1 })).toBeNull()
	expect(readMemory(null)).toBeNull()
})

test('room to write is kept only as one of its widths', () => {
	expect(readMemory({ cx: 1, cy: 2, zoom: 1, roomToWrite: 0.5 })?.roomToWrite).toBe(0.5)
	expect(readMemory({ cx: 1, cy: 2, zoom: 1, roomToWrite: 3 })?.roomToWrite).toBeUndefined()
})
