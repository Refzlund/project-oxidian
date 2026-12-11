import { describe, expect, test } from 'bun:test'
import { diffEdit, findStyledSpans, parseSpec, setColor, specOf, styleAttributes } from './extended'

describe('parseSpec', () => {
	test('theme colours, hex colours and underlines, combined with commas', () => {
		expect(parseSpec('purple')).toEqual({ color: 'purple' })
		expect(parseSpec('#FA0')).toEqual({ color: '#fa0' })
		expect(parseSpec('#ff8800')).toEqual({ color: '#ff8800' })
		expect(parseSpec('underline')).toEqual({ underline: 'underline' })
		expect(parseSpec('orange,double-underline')).toEqual({ color: 'orange', underline: 'double-underline' })
	})

	test('anything unknown is not a style', () => {
		expect(parseSpec('magenta')).toBeNull()
		expect(parseSpec('#ff88')).toBeNull()
		expect(parseSpec('red,')).toBeNull()
		expect(parseSpec('')).toBeNull()
	})

	test('written back', () => {
		expect(specOf({ color: 'red', underline: 'underline' })).toBe('red,underline')
		expect(specOf({})).toBe('')
	})
})

describe('findStyledSpans', () => {
	const spans = (text: string, skip?: (i: number) => boolean) =>
		findStyledSpans(text, skip).map((s) => [text.slice(s.from, s.to), text.slice(s.openTo, s.closeFrom), s.spec])

	test("Fast Text Color's syntax", () => {
		expect(spans('Fun - ~={purple}but to what end=~? Yes')).toEqual([
			['~={purple}but to what end=~', 'but to what end', 'purple']
		])
	})

	test('several, nested and empty', () => {
		expect(spans('~={red}a=~~={blue}b=~')).toEqual([
			['~={red}a=~', 'a', 'red'],
			['~={blue}b=~', 'b', 'blue']
		])
		expect(spans('~={red}a ~={underline}b=~ c=~')).toEqual([
			['~={red}a ~={underline}b=~ c=~', 'a ~={underline}b=~ c', 'red'],
			['~={underline}b=~', 'b', 'underline']
		])
		expect(spans('x ~={red}=~ y')).toEqual([['~={red}=~', '', 'red']])
	})

	test('unknown styles, unclosed and escaped markers, and skipped text are left alone', () => {
		expect(spans('~={magenta}a=~')).toEqual([])
		expect(spans('~={red}a')).toEqual([])
		expect(spans('\\~={red}a=~')).toEqual([])
		expect(spans('a=~ b')).toEqual([])
		const code = (i: number) => i >= 8 && i < 13
		expect(spans('~={red}a`=~`b=~', code)).toEqual([['~={red}a`=~`b=~', 'a`=~`b', 'red']])
	})

	test('a theme colour is a class, a hex colour a style', () => {
		expect(styleAttributes({ color: 'red', underline: 'double-underline' })).toEqual({
			cls: ['oxidian-styled', 'oxidian-color-red', 'oxidian-double-underline'],
			css: {}
		})
		expect(styleAttributes({ color: '#f80' })).toEqual({ cls: ['oxidian-styled'], css: { color: '#f80' } })
	})
})

describe('setColor', () => {
	const show = (c: { text: string; anchor: number; head: number }) =>
		c.anchor === c.head
			? c.text.slice(0, c.anchor) + '|' + c.text.slice(c.anchor)
			: c.text.slice(0, c.anchor) + '[' + c.text.slice(c.anchor, c.head) + ']' + c.text.slice(c.head)

	test('colours a selection', () => {
		expect(show(setColor('one two', 4, 7, 'red'))).toBe('one ~={red}[two]=~')
	})

	test('replaces another colour', () => {
		expect(show(setColor('~={blue}one two=~', 12, 15, 'red'))).toBe('~={blue}one=~ ~={red}[two]=~')
		expect(show(setColor('~={blue}one=~', 8, 11, 'red'))).toBe('~={red}[one]=~')
	})

	test('null removes the colour', () => {
		expect(show(setColor('~={blue}one two=~', 12, 15, null))).toBe('~={blue}one=~ [two]')
		expect(show(setColor('~={blue}one two=~', 10, 10, null))).toBe('on|e two')
	})

	test('no selection: type in that colour', () => {
		expect(show(setColor('ab', 1, 1, 'green'))).toBe('a~={green}|=~b')
	})

	test('leaves stretches that also underline alone', () => {
		expect(setColor('~={blue,underline}one=~', 18, 21, null).text).toBe('~={blue,underline}one=~')
	})
})

describe('diffEdit', () => {
	test('the part that changed', () => {
		expect(diffEdit('abc', 'abc')).toBeNull()
		expect(diffEdit('one two', 'one ~={red}two=~')).toEqual({ from: 4, to: 7, insert: '~={red}two=~' })
		expect(diffEdit('a**b**', 'ab')).toEqual({ from: 1, to: 6, insert: 'b' })
	})
})
