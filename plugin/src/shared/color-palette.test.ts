import { expect, test } from 'bun:test'
import { maxPaletteColors, paletteColorOf, paletteHas, savedPaletteOf, withoutPaletteColor, withPaletteColor } from './color-palette'

// Mutants killed: entries not made long and lower case; repeats kept; entries a palette can't hold kept (an
// opacity, `none`, a name that is no theme colour's); theme names refused; no cap.
test('a saved palette keeps its hex colours long and lower case and theme colours by name, each once, in order, at most the cap', () => {
	expect(savedPaletteOf(['#EF4444', '#f80', 'red', 42, '#ef4444', '#12345', '#ff8800/50', 'red/50', 'none', 'crimson', 'red', 'accent', null])).toEqual(['#ef4444', '#ff8800', 'red', 'accent'])
	expect(savedPaletteOf('#ef4444')).toEqual([])
	expect(savedPaletteOf(undefined)).toEqual([])
	const many = Array.from({ length: maxPaletteColors + 5 }, (_, i) => `#0000${i.toString(16).padStart(2, '0')}`)
	expect(savedPaletteOf(many)).toEqual(many.slice(0, maxPaletteColors))
})

test('a colour is added at the end once, however it is spelt; not past the cap; and taken out by any spelling', () => {
	expect(withPaletteColor(['#111111'], '#ABC')).toEqual(['#111111', '#aabbcc'])
	expect(withPaletteColor(['#aabbcc'], '#ABC')).toEqual(['#aabbcc'])
	expect(withPaletteColor([], 'crimson')).toEqual([])
	const full = Array.from({ length: maxPaletteColors }, (_, i) => `#0000${i.toString(16).padStart(2, '0')}`)
	expect(withPaletteColor(full, '#abcdef')).toEqual(full)
	expect(withoutPaletteColor(['#111111', '#aabbcc'], '#ABC')).toEqual(['#111111'])
	expect([paletteHas(['#aabbcc'], '#ABC'), paletteHas(['#aabbcc'], 'red'), paletteHas([], '#abc')]).toEqual([true, false, false])
})

// Mutants killed: a theme name refused, or found and taken out only as a hex code (a drawing's kept `accent`
// would stay for good); a colour with its opacity kept as it is.
test('a theme colour is kept by name: added, found and taken out as a hex code is; an opacity or `none` never', () => {
	expect(withPaletteColor(['#111111'], 'accent')).toEqual(['#111111', 'accent'])
	expect(withPaletteColor(['accent'], 'accent')).toEqual(['accent'])
	expect([paletteHas(['accent'], 'accent'), paletteHas(['accent'], 'red')]).toEqual([true, false])
	expect(withoutPaletteColor(['red', '#111111'], 'red')).toEqual(['#111111'])
	expect([paletteColorOf('red/50'), paletteColorOf('#ff8800/50'), paletteColorOf('none'), paletteColorOf('crimson')]).toEqual([undefined, undefined, undefined, undefined])
	expect([paletteColorOf('#F80'), paletteColorOf('pink')]).toEqual(['#ff8800', 'pink'])
})
