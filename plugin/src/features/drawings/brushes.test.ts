import { describe, expect, test } from 'bun:test'
import { isPenOf, isSavedBrush, maxBrushes, newBrushName, savedBrushesOf, withBrush, type SavedBrush } from './brushes'

const brush = (over: Partial<SavedBrush> = {}): SavedBrush => ({ id: 'b1', name: 'Ink', brush: 'clean', widthBy: ['pressure'], size: 4, stroke: 'default', ...over })

describe('saved brushes', () => {
	test('a well-formed brush is kept; colours may be names or hex, with an opacity', () => {
		expect(isSavedBrush(brush())).toBe(true)
		expect(isSavedBrush(brush({ stroke: 'red/60' }))).toBe(true)
		expect(isSavedBrush(brush({ stroke: '#12abef' }))).toBe(true)
		expect(isSavedBrush(brush({ stroke: '#12abef/40' }))).toBe(true)
		expect(isSavedBrush(brush({ widthBy: ['nib', 'speed'] }))).toBe(true)
	})

	test('anything this version cannot draw is left out', () => {
		expect(isSavedBrush(brush({ brush: 'watercolour' as never }))).toBe(false)
		expect(isSavedBrush(brush({ widthBy: ['tilt' as never] }))).toBe(false)
		expect(isSavedBrush(brush({ size: 0 }))).toBe(false)
		expect(isSavedBrush(brush({ size: Number.NaN }))).toBe(false)
		expect(isSavedBrush(brush({ stroke: 'javascript:1' }))).toBe(false)
		expect(isSavedBrush(brush({ id: '' }))).toBe(false)
		expect(isSavedBrush(null)).toBe(false)
		expect(savedBrushesOf([brush(), { nope: 1 }, brush({ id: 'b2' })]).map((b) => b.id)).toEqual(['b1', 'b2'])
		expect(savedBrushesOf('x')).toEqual([])
	})

	test('a new brush gets a free name and its own copy of the pen', () => {
		const pen = { brush: 'pencil' as const, widthBy: ['speed' as const], size: 8, stroke: 'blue' }
		const saved = withBrush([brush({ name: 'Brush 1' })], pen, '  ', () => 0.5)!
		expect(saved).toHaveLength(2)
		expect(saved[1]).toMatchObject({ name: 'Brush 2', brush: 'pencil', widthBy: ['speed'], size: 8, stroke: 'blue' })
		expect(saved[1].widthBy).not.toBe(pen.widthBy)
		expect(isSavedBrush(saved[1])).toBe(true)
		expect(newBrushName([])).toBe('Brush 1')
	})

	test('there is a most, past which nothing is added', () => {
		const full = Array.from({ length: maxBrushes }, (_, i) => brush({ id: `b${i}` }))
		expect(withBrush(full, brush(), 'One more')).toBeNull()
	})

	test('the pen is a brush only when set up exactly as it, width sources in any order', () => {
		const b = brush({ widthBy: ['pressure', 'nib'] })
		expect(isPenOf(b, { brush: 'clean', widthBy: ['nib', 'pressure'], size: 4, stroke: 'default' })).toBe(true)
		expect(isPenOf(b, { brush: 'clean', widthBy: ['nib'], size: 4, stroke: 'default' })).toBe(false)
		expect(isPenOf(b, { brush: 'clean', widthBy: ['nib', 'pressure'], size: 8, stroke: 'default' })).toBe(false)
		expect(isPenOf(b, { brush: 'clean', widthBy: ['nib', 'pressure'], fadeBy: 'pressure', size: 4, stroke: 'default' })).toBe(false)
	})

	test('one whose opacity follows pressure keeps that; one without it says nothing of it', () => {
		const pen = { brush: 'clean' as const, widthBy: [], size: 4, stroke: 'default' }
		const [fading] = withBrush([], { ...pen, fadeBy: 'pressure' }, 'Soft')!
		expect(fading.fadeBy).toBe('pressure')
		expect(savedBrushesOf([fading])).toEqual([fading])
		expect(isPenOf(fading, { ...pen, fadeBy: 'pressure' })).toBe(true)
		expect('fadeBy' in withBrush([], { ...pen, fadeBy: undefined }, 'Solid')![0]).toBe(false)
		expect(isSavedBrush(brush({ fadeBy: 'tilt' as never }))).toBe(false)
	})
})
