import { describe, expect, test } from 'bun:test'
import { codeLanguage } from './format-code-locale'
import { formatCellDisplay } from './number-format'

// (Norwegian groups thousands with a no-break space, so a number never breaks across lines.)
describe('a format code’s language tag sets the marks it shows (mutant: the tag ignored, or Obsidian’s language winning)', () => {
	const shown = (code: string, locale: string) => formatCellDisplay(12500, { kind: 'custom', code }, locale).text

	test('`kr. 12 500,00` in every language, from `[$kr.-414] #,##0.00`', () => {
		for (const locale of ['en-GB', 'da-DK', 'de-DE']) expect(shown('[$kr.-414] #,##0.00', locale)).toBe('kr. 12\u00a0500,00')
	})

	test('Danish marks pinned with `[$-406]`, also with a quoted symbol', () => {
		expect(shown('[$-406]"kr. "#,##0.00', 'en-GB')).toBe('kr. 12.500,00')
	})

	test('present/absent: without a tag, or with an unknown one, Obsidian’s language decides as before', () => {
		expect(shown('"kr. "#,##0.00', 'en-GB')).toBe('kr. 12,500.00')
		expect(shown('"kr. "#,##0.00', 'da-DK')).toBe('kr. 12.500,00')
		expect(shown('[$kr.-9999] #,##0.00', 'en-GB')).toBe('kr. 12,500.00')
	})

	test('which tags name a language', () => {
		expect(codeLanguage('[$kr.-414] #,##0.00')).toBe('nb-NO')
		expect(codeLanguage('[$-10409]d mmmm yyyy')).toBe('en-US')
		expect(codeLanguage('"[$-406]" 0')).toBeNull()
		expect(codeLanguage('[$€] 0')).toBeNull()
		expect(codeLanguage('[Red]0;[$-406]0')).toBe('da-DK')
	})

	test('month names follow the tag too', () => {
		expect(formatCellDisplay(46000, { kind: 'custom', code: '[$-406]d. mmmm yyyy' }, 'en-GB').text).toMatch(/^\d+\. [a-zæøå]+ \d{4}$/)
	})
})
