import { expect, test } from 'bun:test'
import { maxPaletteColors, paletteHas, savedPaletteOf, withoutPaletteColor, withPaletteColor } from './color-palette'

// Mutants killed: entries not made long and lower case; repeats kept; non-hex entries kept; no cap.
test('a saved palette keeps its hex colours long and lower case, each once, in order, at most the cap', () => {
	expect(savedPaletteOf(['#EF4444', '#f80', 'red', 42, '#ef4444', '#12345', '#ff8800/50', null])).toEqual(['#ef4444', '#ff8800'])
	expect(savedPaletteOf('#ef4444')).toEqual([])
	expect(savedPaletteOf(undefined)).toEqual([])
	const many = Array.from({ length: maxPaletteColors + 5 }, (_, i) => `#0000${i.toString(16).padStart(2, '0')}`)
	expect(savedPaletteOf(many)).toEqual(many.slice(0, maxPaletteColors))
})

test('a colour is added at the end once, however it is spelt; not past the cap; and taken out by any spelling', () => {
	expect(withPaletteColor(['#111111'], '#ABC')).toEqual(['#111111', '#aabbcc'])
	expect(withPaletteColor(['#aabbcc'], '#ABC')).toEqual(['#aabbcc'])
	expect(withPaletteColor([], 'red')).toEqual([])
	const full = Array.from({ length: maxPaletteColors }, (_, i) => `#0000${i.toString(16).padStart(2, '0')}`)
	expect(withPaletteColor(full, '#abcdef')).toEqual(full)
	expect(withoutPaletteColor(['#111111', '#aabbcc'], '#ABC')).toEqual(['#111111'])
	expect([paletteHas(['#aabbcc'], '#ABC'), paletteHas(['#aabbcc'], 'red'), paletteHas([], '#abc')]).toEqual([true, false, false])
})
