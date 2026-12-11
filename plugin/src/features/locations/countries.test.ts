import { describe, expect, test } from 'bun:test'
import { countryOf, isDanishSearch } from './countries'

describe('which country a search is for', () => {
	test('no country: Danish', () => {
		expect(countryOf('Østergade 11G')).toBeNull()
		expect(countryOf('Østergade 11G, 5492 Vissenbjerg')).toBeNull()
		expect(isDanishSearch('Jagtvej 120, 1. tv')).toBe(true)
	})

	test('street names containing a country stay Danish', () => {
		for (const street of ['Sverigevej 3, Middelfart', 'Norgesvej 12', 'Tysklandsvej 4, 5500 Middelfart', 'Englandsvej 1', 'Sverigevej']) {
			expect(isDanishSearch(street)).toBe(true)
		}
	})

	test('a country as the last part, in English, Danish or its own language', () => {
		expect(countryOf('Streetname 13, Poland')?.code).toBe('PL')
		expect(countryOf('Streetname 13, Polen')?.code).toBe('PL')
		expect(countryOf('ul. Marszałkowska 1, Polska')?.code).toBe('PL')
		expect(countryOf('Rue de Rivoli 1, 75001 Paris, France')?.code).toBe('FR')
		expect(countryOf('Drottninggatan 5, Stockholm, Sverige')?.code).toBe('SE')
		expect(countryOf('Main Street 1, USA')?.code).toBe('US')
		expect(countryOf('10 Downing Street, London, United Kingdom')?.code).toBe('GB')
		expect(countryOf('Königsallee 1, Deutschland')?.code).toBe('DE')
	})

	test("today's country code, never a retired one named the same", () => {
		expect(countryOf('Unter den Linden 1, Germany')?.code).toBe('DE')
		expect(countryOf('Unter den Linden 1, Tyskland')?.code).toBe('DE')
		expect(countryOf('Unter den Linden 1, Allemagne')?.code).toBe('DE')
		expect(countryOf('Unter den Linden 1, Niemcy')?.code).toBe('DE')
		expect(countryOf('Main 1, Vietnam')?.code).toBe('VN')
		expect(countryOf('Main 1, Serbia')?.code).toBe('RS')
		expect(countryOf('Main 1, Yemen')?.code).toBe('YE')
		expect(countryOf('Main 1, Zimbabwe')?.code).toBe('ZW')
		expect(countryOf('Main 1, France')?.code).toBe('FR')
		expect(countryOf('Main 1, United Kingdom')?.code).toBe('GB')
		expect(countryOf('Calle 1, Canary Islands')).toBeNull()
	})

	test('without a comma, words after the number stay part of the Danish address', () => {
		expect(countryOf('Streetname 13 Poland')).toBeNull()
		expect(isDanishSearch('Strandvejen 3 Holland')).toBe(true)
		expect(isDanishSearch('Hovedgaden 4 Island')).toBe(true)
	})

	test('a trailing comma is ignored', () => {
		expect(countryOf('Streetname 13, Poland,')?.code).toBe('PL')
	})

	test('Denmark named: still Danish', () => {
		expect(countryOf('Østergade 11G, Danmark')?.code).toBe('DK')
		expect(isDanishSearch('Østergade 11G, Denmark')).toBe(true)
	})

	test('a town as the last part is not a country', () => {
		expect(countryOf('Damrak 1, Amsterdam')).toBeNull()
		expect(countryOf('Paris')).toBeNull()
	})
})
