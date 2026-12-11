import { describe, expect, test } from 'bun:test'
import { getProperty, parsePictureStyle, parsePictureValue } from './parse'

describe('parsePictureValue', () => {
	test('plain vault path', () => {
		expect(parsePictureValue('People/Avatars/Arthur Refslund.png')).toEqual({
			kind: 'path',
			linkpath: 'People/Avatars/Arthur Refslund.png'
		})
	})

	test('wikilink, embed, alias and size', () => {
		expect(parsePictureValue('[[Arthur Refslund.png]]')).toEqual({ kind: 'path', linkpath: 'Arthur Refslund.png' })
		expect(parsePictureValue('![[Arthur Refslund.png|187]]')).toEqual({ kind: 'path', linkpath: 'Arthur Refslund.png' })
	})

	test('markdown image with encoded spaces', () => {
		expect(parsePictureValue('![](People/Avatars/Arthur%20Refslund.png)')).toEqual({
			kind: 'path',
			linkpath: 'People/Avatars/Arthur Refslund.png'
		})
	})

	test('urls', () => {
		expect(parsePictureValue('https://example.com/a.png')).toEqual({ kind: 'url', url: 'https://example.com/a.png' })
		expect(parsePictureValue('![x](https://example.com/a.png)')).toEqual({ kind: 'url', url: 'https://example.com/a.png' })
	})

	test('lists use the first usable entry', () => {
		expect(parsePictureValue(['', null, 'a.png', 'b.png'])).toEqual({ kind: 'path', linkpath: 'a.png' })
	})

	test('empty and non-string values', () => {
		expect(parsePictureValue('')).toBeNull()
		expect(parsePictureValue('   ')).toBeNull()
		expect(parsePictureValue(null)).toBeNull()
		expect(parsePictureValue(42)).toBeNull()
		expect(parsePictureValue([])).toBeNull()
	})

	test('a literal percent sign that is not an escape is kept', () => {
		expect(parsePictureValue('100% me.png')).toEqual({ kind: 'path', linkpath: '100% me.png' })
	})
})

describe('parsePictureStyle', () => {
	test('known styles, any case', () => {
		expect(parsePictureStyle('Rounded', 'square')).toBe('rounded')
		expect(parsePictureStyle('CIRCLE', 'square')).toBe('circle')
		expect(parsePictureStyle('square', 'circle')).toBe('square')
	})

	test('unknown or missing falls back', () => {
		expect(parsePictureStyle('wobbly', 'circle')).toBe('circle')
		expect(parsePictureStyle(undefined, 'rounded')).toBe('rounded')
	})
})

describe('getProperty', () => {
	test('exact and case-insensitive keys', () => {
		const fm = { Picture: 'a.png', 'Picture Style': 'Rounded' }
		expect(getProperty(fm, 'Picture')).toBe('a.png')
		expect(getProperty(fm, 'picture style')).toBe('Rounded')
		expect(getProperty(fm, 'cover')).toBeUndefined()
		expect(getProperty(undefined, 'Picture')).toBeUndefined()
	})
})
