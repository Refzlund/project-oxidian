import { describe, expect, test } from 'bun:test'
import { matchProperties, type PropertyChoice } from './property-suggest'

const all: PropertyChoice[] = [
	{ name: 'Start Date', icon: 'lucide-calendar-clock' },
	{ name: 'Start', icon: 'lucide-text' },
	{ name: 'Restart', icon: null },
	{ name: 'End Date', icon: null },
	{ name: 'tags', icon: null }
]
const names = (list: PropertyChoice[]) => list.map((p) => p.name)

describe('which properties are suggested', () => {
	test('names starting with the text first, then names containing it; capitals ignored', () => {
		expect(names(matchProperties(all, 'sta'))).toEqual(['Start', 'Start Date', 'Restart'])
		expect(names(matchProperties(all, 'DATE'))).toEqual(['End Date', 'Start Date'])
	})

	test('nothing typed suggests every property, alphabetically', () => {
		expect(names(matchProperties(all, '  '))).toEqual(['End Date', 'Restart', 'Start', 'Start Date', 'tags'])
	})

	test('a name the field already holds is not suggested again, whatever its capitals', () => {
		expect(names(matchProperties(all, 'start', ['start date', ' Start ']))).toEqual(['Restart'])
	})

	test('no match, no suggestions', () => {
		expect(matchProperties(all, 'zzz')).toEqual([])
	})
})
