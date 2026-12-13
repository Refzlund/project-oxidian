import { describe, expect, test } from 'bun:test'
import { fillLanguages, fillLists, sheetOptionsFrom } from './sheet-options'

describe('the settings a sheet follows', () => {
	test('custom fill lists: one per line, entries at commas, a line of one entry left out', () => {
		expect(fillLists('Low, Medium, High\n\n North ,South\nalone\r\nA,,B')).toEqual([
			['Low', 'Medium', 'High'],
			['North', 'South'],
			['A', 'B']
		])
		expect(fillLists('')).toEqual([])
	})

	test('names are read in the app’s language, then English', () => {
		expect(fillLanguages('da')).toEqual(['da', 'en'])
		expect(fillLanguages('en-gb')).toEqual(['en'])
		expect(fillLanguages(undefined)).toEqual(['en'])
	})

	test('from the plugin’s settings', () => {
		const options = sheetOptionsFrom({ wysiwyg: { formatBarHover: false, formatBarActive: true }, spreadsheets: { fillLists: 'a, b', flashFillPreview: false } }, 'de')
		expect(options).toEqual({ menusOnHover: false, showActiveStyle: true, fill: { lists: [['a', 'b']], languages: ['de', 'en'], flashFillPreview: false }, typesetAnswers: 'needed', comments: true })
	})

	test('the Comments setting: off, the sheet offers no comment UI (mutant: comments always on)', () => {
		expect(sheetOptionsFrom({ comments: { enabled: false } }, 'en').comments).toBe(false)
		expect(sheetOptionsFrom({ comments: { enabled: true } }, 'en').comments).toBe(true)
	})
})
