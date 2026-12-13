import { describe, expect, test } from 'bun:test'
import { formatSize, isJpeg, isPng, numbersPreviewPage, pageNumberLabel, parsePages, parseRangeList, readDpi, readNewPassword, readNumberFields, readWatermarkFields } from './options'

describe('pages as typed', () => {
	test('lists, ranges and open ends, in the order typed', () => {
		expect(parsePages('1-3, 5, 8-', 10).value).toEqual([1, 2, 3, 5, 8, 9, 10])
		expect(parsePages('-2 4', 5).value).toEqual([1, 2, 4])
		expect(parsePages('5 - 7', 9).value).toEqual([5, 6, 7])
		expect(parsePages('3,1', 5).value).toEqual([3, 1])
	})

	test('empty means every page', () => {
		expect(parsePages('  ', 3).value).toEqual([1, 2, 3])
	})

	test('a page twice is kept twice only when repeats are allowed (merge)', () => {
		expect(parsePages('1, 1-2', 3).value).toEqual([1, 2])
		expect(parsePages('1, 1-2', 3, true).value).toEqual([1, 1, 2])
	})

	test('mistakes are named, never thrown', () => {
		expect(parsePages('4', 3).error).toContain('there is no page 4')
		expect(parsePages('0', 3).error).toContain('from 1')
		expect(parsePages('5-2', 9).error).toContain('runs backwards')
		expect(parsePages('two', 9).error).toContain('“two”')
		expect(parsePages('-', 9).error).toContain('“-”')
		expect(parsePages('1-99999999', 99_999_999).error).toBe('That is too many pages.')
	})

	test('a split’s ranges are separated by semicolons or lines', () => {
		expect(parseRangeList('1-3; 4-\n6', 6).value).toEqual([[1, 2, 3], [4, 5, 6], [6]])
		expect(parseRangeList(' ; ', 6).error).toContain('at least one range')
		expect(parseRangeList('1-3; 9', 6).error).toContain('no page 9')
	})
})

describe('numbers and passwords', () => {
	test('resolution stays where pictures are readable and not enormous', () => {
		expect(readDpi('150').value).toBe(150)
		expect(readDpi('35').error).toContain('between 36 and 600')
		expect(readDpi('601').error).toContain('between 36 and 600')
		expect(readDpi('1.5').error).toContain('whole number')
	})

	test('a new password must be typed twice alike; an owner password may be left out', () => {
		expect(readNewPassword('a', 'a', true).value).toBe('a')
		expect(readNewPassword('a', 'b', true).error).toContain('aren’t the same')
		expect(readNewPassword('', '', true).error).toBe('Type a password.')
		expect(readNewPassword('', '', false)).toEqual({ value: undefined })
	})

	test('page numbers: the first numbered page is inside the PDF; roman numerals start at 1', () => {
		const fields = { from: '2', firstNumber: '0', fontSize: '10', margin: '28', format: 'number' as const }
		expect(readNumberFields(fields, 5).value).toEqual({ from: 2, firstNumber: 0, fontSize: 10, margin: 28 })
		expect(readNumberFields({ ...fields, format: 'roman' }, 5).error).toContain('between 1 and')
		expect(readNumberFields({ ...fields, from: '6' }, 5).error).toContain('between 1 and 5')
		expect(readNumberFields({ ...fields, fontSize: '3' }, 5).error).toContain('size')
	})
})

describe('watermark fields', () => {
	const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])
	const base = { kind: 'text' as const, text: ' DRAFT ', fontSize: '48', opacity: 30, angle: '45' }

	test('text, its size, opacity as a share and the angle', () => {
		expect(readWatermarkFields(base).value).toEqual({ text: 'DRAFT', fontSize: 48, opacity: 0.3, angle: 45 })
		expect(readWatermarkFields({ ...base, angle: '-90' }).value?.angle).toBe(-90)
	})

	test('a watermark needs its text or a PNG or JPEG picture', () => {
		expect(readWatermarkFields({ ...base, text: '  ' }).error).toContain('text')
		expect(readWatermarkFields({ ...base, kind: 'image' }).error).toBe('Choose a picture.')
		expect(readWatermarkFields({ ...base, kind: 'image', image: new Uint8Array([1, 2, 3]) }).error).toContain('PNG or a JPEG')
		expect(readWatermarkFields({ ...base, kind: 'image', image: png }).value).toEqual({ image: png, fontSize: 48, opacity: 0.3, angle: 45 })
	})

	test('an angle that isn’t a whole number of degrees is named', () => {
		expect(readWatermarkFields({ ...base, angle: '45deg' }).error).toContain('angle')
		expect(readWatermarkFields({ ...base, angle: '400' }).error).toContain('angle')
	})

	test('picture types and sizes', () => {
		expect(isPng(png)).toBe(true)
		expect(isJpeg(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe(true)
		expect(isJpeg(png)).toBe(false)
		expect(formatSize(512)).toBe('512 B')
		expect(formatSize(812 * 1024)).toBe('812 KB')
		expect(formatSize(4.25 * 1024 * 1024)).toBe('4.3 MB')
	})
})

describe('Page numbers preview', () => {
	test('the page in view is previewed when it gets a number', () => {
		expect(numbersPreviewPage(2, 10, 7)).toBe(7)
		expect(numbersPreviewPage(2, 10, 2)).toBe(2)
	})

	test('a page in view before the first numbered page, past the end, or none: the first numbered page', () => {
		expect([numbersPreviewPage(3, 10, 1), numbersPreviewPage(3, 10, 11), numbersPreviewPage(3, 10)]).toEqual([3, 3, 3])
	})

	test('the label is that page’s own number, as the copy will have it', () => {
		const numbering = { from: 3, firstNumber: 1, format: 'number' as const }
		expect(pageNumberLabel(7, numbering, 10)).toBe('5')
		expect(pageNumberLabel(7, { ...numbering, format: 'page-of' }, 10)).toBe('Page 5 of 8')
		expect(pageNumberLabel(7, { ...numbering, format: 'roman' }, 10)).toBe('v')
	})
})
