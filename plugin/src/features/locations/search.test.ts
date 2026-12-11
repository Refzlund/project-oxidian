import { describe, expect, mock, test } from 'bun:test'

/** The URLs the search asked for, and the register's answer: every `Odensevej 18` it has, in three towns. */
const asked: string[] = []
const hit = (titel: string, id: string) => ({ type: 'husnummer', titel, id })
const register = {
	fund: [hit('Odensevej 18, 5260 Odense S', 'a'), hit('Odensevej 18, 5550 Langeskov', 'b'), hit('Odensevej 18, 5000 Odense C', 'c'), hit('Odensevej 18, 5700 Svendborg', 'd')]
}

mock.module('obsidian', () => ({
	requestUrl: async ({ url }: { url: string }) => {
		asked.push(url)
		return { status: 200, json: url.includes('/husnumre/') ? register : { fund: [] }, text: '' }
	}
}))

const { PlaceSearch } = await import('./search')

describe('a Danish address with its town written by name', () => {
	test('the register is asked without the town, for many, and only that town\'s are kept', async () => {
		asked.length = 0
		const search = new PlaceSearch({ apiKey: () => null, danish: () => true })
		const found = await search.search('Odensevej 18, Odense', false)
		expect(found.map((s) => s.detail)).toEqual(['5260 Odense S', '5000 Odense C'])
		const tekst = asked.map((url) => new URL(url).searchParams)
		expect(tekst.map((p) => [p.get('tekst'), p.get('maksimum')])).toEqual([
			['Odensevej 18', '100'],
			['Odensevej 18', '100']
		])
	})

	test('a town the register has none in keeps the nearest six, as without one', async () => {
		const search = new PlaceSearch({ apiKey: () => null, danish: () => true })
		const found = await search.search('Odensevej 18, Aarhus', false)
		expect(found).toHaveLength(4)
	})
})
