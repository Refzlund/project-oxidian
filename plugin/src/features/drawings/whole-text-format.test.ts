import { describe, expect, test } from 'bun:test'
import { allFormatted, toggleWholeTexts } from './whole-text-format'

describe('bold or italic on several whole texts', () => {
	test("a text's own rules section (its table cells' looks) is left as it is", () => {
		const rules = '\n\n<!-- oxidian-format\no-1: fill red\n-->'
		const table = '| A |\n| - |\n| <o-1>1</o-1> |'
		expect(toggleWholeTexts([table + rules, 'hello'], 'bold')).toEqual([table + rules, '**hello**'])
		expect(toggleWholeTexts(['Note' + rules, 'hello'], 'bold')).toEqual(['**Note**' + rules, '**hello**'])
		expect(allFormatted(['**Note**' + rules], 'bold')).toBe(true)
	})

	test('wraps each text in Markdown, and unwraps when all already are', () => {
		const bold = toggleWholeTexts(['One', 'Two words'], 'bold')
		expect(bold).toEqual(['**One**', '**Two words**'])
		expect(toggleWholeTexts(bold, 'bold')).toEqual(['One', 'Two words'])
		expect(toggleWholeTexts(['A', 'B'], 'italic')).toEqual(['*A*', '*B*'])
	})

	test('a mix is made all formatted first (as a word processor does), not flipped one by one', () => {
		expect(toggleWholeTexts(['**One**', 'Two'], 'bold')).toEqual(['**One**', '**Two**'])
	})

	test('line by line, list, heading and quote marks staying outside; table rows and blank lines left alone', () => {
		const text = '- first\n\n## Title\n> quoted\n| a | b |\n- [ ] task'
		expect(toggleWholeTexts([text], 'bold')).toEqual(['- **first**\n\n## **Title**\n> **quoted**\n| a | b |\n- [ ] **task**'])
	})

	test('italic is told apart from bold: bold alone is not italic, bold italic is', () => {
		expect(allFormatted(['**x**'], 'italic')).toBe(false)
		expect(allFormatted(['***x***'], 'italic')).toBe(true)
		expect(toggleWholeTexts(['**x**'], 'italic')).toEqual(['***x***'])
		expect(toggleWholeTexts(['***x***'], 'italic')).toEqual(['**x**'])
	})

	test('texts with nothing to wrap stay as they are, and nothing is "all formatted"', () => {
		expect(allFormatted(['', '| a |'], 'bold')).toBe(false)
		expect(toggleWholeTexts(['', '| a |'], 'bold')).toEqual(['', '| a |'])
	})
})
